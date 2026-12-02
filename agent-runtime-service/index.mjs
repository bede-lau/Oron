import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { verifier } from "./auth.mjs";
import { openAIRequest, relayRequestLimit, relayResponse } from "./openai-relay.mjs";
import { publicApiReaders } from "./public-apis.mjs";
import { approvedBrowserOrigins, readWithPlaywright, websiteReader } from "./website.mjs";

const apiEndpoint = "https://api.openai.com/v1/responses";
const maxRequest = 512 * 1024;
const maxResponse = 2 * 1024 * 1024;
const terra = /^gpt-6\.1-terra(?:-\d{4}-\d{2}-\d{2})?$/;
const roles = new Set(["turn_router", "action_classifier", "action_preparation", "form_field_draft",
  "form_private_evidence", "form_public_drafter", "form_revision", "dining_request", "workflow_planner",
  "behavior_classifier", "whatsapp_meeting_extraction", "email_invitation_booking",
  "email_commitment_extraction", "document_commitment_extraction", "shopping_intent"]);

const object = (value) => value && typeof value === "object" && !Array.isArray(value);

function reply(res, status, body) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(body);
}
const fail = (res, status, code) => reply(res, status, JSON.stringify({ error: { code } }));

async function boundedBytes(stream, maximum) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream ?? []) {
    total += chunk.byteLength;
    if (total > maximum) throw new Error("stream_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createAgentRuntime({ secret, openAIKey, website, request = fetch, now }) {
  const validate = verifier(secret, now);
  if (!openAIKey) throw new Error("Missing OpenAI runtime key");
  const server = createServer(async (req, res) => {
    const pending = new AbortController();
    res.once("close", () => pending.abort());
    const openAI = req.url === "/v1/openai";
    const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(openAI ? 120_000 : 22_000)]);
    try {
      if (req.method === "GET" && req.url === "/healthz") return reply(res, 200, '{"status":"ok"}');
      if (req.method !== "POST" || !openAI && !["/v1/interpretation", "/v1/website"].includes(req.url)) {
        return fail(res, 404, "not_found");
      }
      const body = await boundedBytes(req, openAI ? relayRequestLimit : maxRequest);
      if (!validate(req.headers, req.url, body)) return fail(res, 401, "unauthorized");
      let input;
      try { input = JSON.parse(body); } catch { return fail(res, 400, "invalid_json"); }
      if (!object(input)) return fail(res, 400, "invalid_request");
      if (openAI) {
        const upstream = await openAIRequest(input, request, openAIKey, signal);
        if (!upstream) return fail(res, 400, "unsupported_operation");
        return await relayResponse(res, upstream, signal);
      }
      if (req.url === "/v1/website") {
        try {
          return reply(res, 200, JSON.stringify(await website(input.url, signal)));
        } catch {
          return fail(res, 422, "website_unavailable");
        }
      }
      const { role, response } = input;
      if (!roles.has(role) || !object(response) || !terra.test(String(response.model)) ||
          response.stream || response.background || response.previous_response_id ||
          (response.tools !== undefined && (!Array.isArray(response.tools) ||
            response.tools.length > 32 || response.tools.some((tool) => !object(tool) || tool.type !== "function")))) {
        return fail(res, 400, "unsupported_interpretation");
      }
      const upstream = await request(apiEndpoint, {
        method: "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${openAIKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...response, store: false }),
      });
      const data = await boundedBytes(upstream.body, maxResponse);
      return reply(res, upstream.status, data);
    } catch (error) {
      if (error.message === "stream_too_large") return fail(res, 413, "payload_too_large");
      return fail(res, signal.aborted ? 504 : 502, "runtime_unavailable");
    }
  });
  server.requestTimeout = 25_000;
  server.headersTimeout = 10_000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const website = websiteReader({
    apiReaders: publicApiReaders(),
    browserOrigins: approvedBrowserOrigins(process.env.ORON_PLAYWRIGHT_ORIGINS),
    browserRead: readWithPlaywright,
  });
  createAgentRuntime({
    secret: process.env.ORON_AGENT_RUNTIME_SECRET,
    openAIKey: process.env.OPENAI_API_KEY,
    website,
  }).listen(Number(process.env.PORT || 8787), "0.0.0.0");
}
