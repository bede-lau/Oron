// Oron iMessage bridge core. No Photon import here: the transport is injected, so the same logic runs against the
// real Spectrum SDK (index.mjs) and against a scripted provider in tests. Logs carry reason codes only, never
// message text, phone numbers or credentials.
import { createHash, createHmac, randomBytes } from "node:crypto";

export const PATHS = { inbound: "/api/imessage/inbound", delivery: "/api/imessage/delivery", pending: "/api/imessage/pending" };
export const LIMITS = { maxTextChars: 4000, siteTimeoutMs: 60_000, sendTimeoutMs: 20_000, sitePosts: 4, inboundRounds: 8, deliveryRounds: 4, maxWaitMs: 30_000, queuePerSender: 20, reconnectMinMs: 1_000, reconnectMaxMs: 60_000, authFailures: 3, sweepMs: 60_000 };
const E164 = /^\+[1-9]\d{6,14}$/;
// gRPC codes for which the provider definitely did not accept the message. Anything else is an unknown outcome.
const DEFINITE_REJECTION = new Set([3, 5, 7, 8, 9, 16]);
const AUTH_REJECTION = new Set([7, 16]);

export class BridgeAuthError extends Error {}

export function readConfig(env) {
  const fail = name => { throw new Error(`Missing or invalid ${name}`); };
  const secret = env.IMESSAGE_BRIDGE_SECRET || "";
  if (secret.length < 32) fail("IMESSAGE_BRIDGE_SECRET (32+ characters)");
  const projectId = env.SPECTRUM_PROJECT_ID || "";
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) fail("SPECTRUM_PROJECT_ID");
  if (!env.SPECTRUM_PROJECT_SECRET) fail("SPECTRUM_PROJECT_SECRET");
  const line = (env.IMESSAGE_LINE_E164 || "").trim();
  if (!E164.test(line)) fail("IMESSAGE_LINE_E164");
  const senders = (env.IMESSAGE_ALLOWED_SENDERS || "").split(",").map(value => value.trim()).filter(Boolean);
  if (!senders.length || senders.length > 20 || senders.some(value => !E164.test(value))) fail("IMESSAGE_ALLOWED_SENDERS");
  let base;
  try { base = new URL(env.ORON_BASE_URL || ""); } catch { fail("ORON_BASE_URL"); }
  const local = base.hostname === "localhost" || base.hostname === "127.0.0.1";
  if (base.protocol !== "https:" && !(local && base.protocol === "http:")) fail("ORON_BASE_URL (https, or http on localhost)");
  return { secret, projectId, projectSecret: env.SPECTRUM_PROJECT_SECRET, line, senders, baseUrl: base.origin };
}

export const identityKey = (secret, kind, e164) => createHmac("sha256", secret).update(`imessage-${kind}:${e164}`).digest("hex");
export function signRequest(secret, timestamp, nonce, path, body) {
  return createHmac("sha256", secret).update(`v1.${timestamp}.${nonce}.${path}.${createHash("sha256").update(body).digest("hex")}`).digest("hex");
}
const errorCode = error => (typeof error?.code === "number" ? error.code : undefined);
export const isAuthError = error => error instanceof BridgeAuthError || AUTH_REJECTION.has(errorCode(error)) || /unauthenticated|unauthori[sz]ed|invalid (project )?(secret|credential|token)|\b40[13]\b/i.test(String(error?.message || ""));

export function createBridge({ config, transport, fetch = globalThis.fetch, log = () => undefined, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, limits = LIMITS }) {
  const lineKey = identityKey(config.secret, "line", config.line);
  const senderKeys = new Map(config.senders.map(sender => [sender, identityKey(config.secret, "sender", sender)]));
  const queues = new Map();
  let stopping = false, fatal = null, session = null;
  const stats = { received: 0, forwarded: 0, dropped: {}, sent: 0, uncertain: 0, rejected: 0, reconnects: 0 };
  const drop = reason => { stats.dropped[reason] = (stats.dropped[reason] || 0) + 1; log({ event: "drop", reason }); };
  const wait = ms => sleep(Math.min(Math.max(Number(ms) || 1000, 100), limits.maxWaitMs));

  async function post(path, payload) {
    const body = Buffer.from(JSON.stringify({ v: 1, projectId: config.projectId, lineKey, ...payload }), "utf8");
    let lastError = "unreachable";
    for (let attempt = 0; attempt < limits.sitePosts; attempt++) {
      if (attempt) await wait(500 * 2 ** attempt);
      // A fresh nonce and timestamp per attempt: the Site refuses a replayed request, and every endpoint is idempotent.
      const timestamp = String(Math.floor(now() / 1000)), nonce = randomBytes(16).toString("hex");
      let response;
      try {
        response = await fetch(config.baseUrl + path, { method: "POST", redirect: "error", signal: AbortSignal.timeout(limits.siteTimeoutMs), body,
          headers: { "content-type": "application/json", "x-oron-timestamp": timestamp, "x-oron-nonce": nonce, authorization: `Oron-HMAC ${signRequest(config.secret, timestamp, nonce, path, body)}` } });
      } catch { lastError = "network"; continue; }
      if (response.status === 401 || response.status === 403) throw new BridgeAuthError("The Site rejected the bridge credentials.");
      if (response.status === 429 || response.status >= 500) { lastError = `http_${response.status}`; continue; }
      if (!response.ok) return { status: "ignored", reason: `http_${response.status}` };
      try { return await response.json(); } catch { lastError = "unreadable"; }
    }
    return { status: "unreachable", reason: lastError };
  }

  async function sendParts(space, parts) {
    for (let index = 0; index < parts.length; index++) {
      let timer;
      try {
        await Promise.race([space.send(parts[index]), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("send timeout")), limits.sendTimeoutMs); })]);
      } catch (error) {
        // Only a first-part, definite provider rejection may be retried. A timeout, a dropped response or a partial
        // send has an unknown outcome and is never resent.
        return { phase: index === 0 && DEFINITE_REJECTION.has(errorCode(error)) ? "failed" : "uncertain", auth: AUTH_REJECTION.has(errorCode(error)) };
      } finally { clearTimeout(timer); }
    }
    return { phase: "sent" };
  }

  async function deliver(senderKey, deliveryId, space) {
    for (let round = 0; round < limits.deliveryRounds; round++) {
      const begin = await post(PATHS.delivery, { senderKey, deliveryId, phase: "begin" });
      if (begin.status !== "send" || !Array.isArray(begin.parts) || typeof begin.claim !== "string") { log({ event: "delivery_skipped", status: String(begin.status), state: begin.state }); return; }
      const outcome = await sendParts(space, begin.parts.filter(part => typeof part === "string" && part));
      const report = await post(PATHS.delivery, { senderKey, deliveryId, phase: outcome.phase, claim: begin.claim });
      if (outcome.phase === "sent") stats.sent++; else if (outcome.phase === "uncertain") stats.uncertain++; else stats.rejected++;
      log({ event: "delivery", phase: outcome.phase, status: String(report.status) });
      if (outcome.auth) { fatal = new BridgeAuthError("The provider rejected the bridge credentials."); return; }
      if (report.status !== "retry") return;
      await wait(report.retryAfterMs * 2 ** round);
    }
  }

  async function forward(sender, senderKey, space, payload) {
    for (let round = 0; round < limits.inboundRounds; round++) {
      const result = await post(PATHS.inbound, { senderKey, ...payload });
      if (result.status === "ready") { stats.forwarded++; return deliver(senderKey, result.deliveryId, space); }
      if (result.status !== "processing" && result.status !== "retry") { log({ event: "inbound", status: String(result.status), reason: result.reason, state: result.state }); return; }
      await wait(result.retryAfterMs);
    }
    log({ event: "inbound", status: "left_for_recovery" });
  }

  function enqueue(sender, task) {
    const queue = queues.get(sender) || { size: 0, tail: Promise.resolve() };
    if (queue.size >= limits.queuePerSender) return drop("queue_full");
    queue.size++; queues.set(sender, queue);
    queue.tail = queue.tail.then(task).catch(error => { if (isAuthError(error)) fatal = error; else log({ event: "task_error" }); }).finally(() => { queue.size--; });
    return queue.tail;
  }

  /** Local fail-closed filter, then one signed request to the Site. Returns the queued work for tests to await. */
  function handle(space, message) {
    stats.received++;
    if (message?.platform !== "imessage") return drop("unsupported_platform");
    if (message.direction !== "inbound") return drop("outbound_echo");
    if (space?.type !== "dm") return drop("group");
    if (space.phone !== config.line) return drop("wrong_line");
    const sender = message.sender?.id, senderKey = senderKeys.get(sender);
    if (!senderKey) return drop("unauthorized_sender");
    const type = message.content?.type;
    let content;
    if (type === "text" && typeof message.content.text === "string") {
      if (!message.content.text.trim()) return drop("blank");
      // One unit over the cap is enough for the Site to answer "too long" without ever receiving the full text.
      content = { type: "text", text: message.content.text.slice(0, limits.maxTextChars + 1) };
    } else if (type === "attachment" || type === "voice" || type === "group" || type === "contact" || type === "richlink") content = { type: "attachment" };
    else return drop("unsupported_content");
    const sentAt = message.timestamp instanceof Date ? message.timestamp.getTime() : NaN;
    if (typeof message.id !== "string" || !message.id || message.id.length > 200 || !Number.isSafeInteger(sentAt)) return drop("malformed");
    return enqueue(sender, () => forward(sender, senderKey, space, { platform: "imessage", direction: "inbound", chat: "dm", messageId: message.id, sentAt, content }));
  }

  /** Finishes work left by a restart: saved replies that were never claimed and messages whose processing stopped. */
  async function sweep() {
    if (!session) return;
    for (const [sender, senderKey] of senderKeys) {
      const pending = await post(PATHS.pending, { senderKey });
      if (pending.status !== "ok" || !Array.isArray(pending.ready) || !pending.ready.length) continue;
      const space = await session.dmSpace(sender, config.line);
      if (space?.type !== "dm" || space.phone !== config.line) { drop("wrong_line"); continue; }
      for (const deliveryId of pending.ready.slice(0, 10)) await enqueue(sender, () => deliver(senderKey, deliveryId, space));
    }
  }

  async function run() {
    let backoff = limits.reconnectMinMs, authFailures = 0;
    while (!stopping && !fatal) {
      let timer;
      try {
        session = await transport.start();
        log({ event: "connected" });
        await sweep();
        timer = setInterval(() => { sweep().catch(error => { if (isAuthError(error)) fatal = error; }); }, limits.sweepMs);
        timer.unref?.();
        for await (const [space, message] of session.messages) {
          backoff = limits.reconnectMinMs; authFailures = 0;
          if (stopping || fatal) break;
          handle(space, message);
        }
      } catch (error) {
        if (error instanceof BridgeAuthError) fatal = error;
        else if (isAuthError(error) && ++authFailures >= limits.authFailures) fatal = new BridgeAuthError("Photon rejected the project credentials.");
        log({ event: "disconnected", auth: isAuthError(error) });
      } finally {
        clearInterval(timer);
        try { await session?.stop(); } catch { /* already closed */ }
        session = null;
      }
      if (stopping || fatal) break;
      stats.reconnects++;
      await sleep(backoff); backoff = Math.min(backoff * 2, limits.reconnectMaxMs);
    }
    await idle();
    if (fatal) { log({ event: "stopped", reason: "invalid_credentials" }); throw fatal; }
  }
  const idle = () => Promise.all([...queues.values()].map(queue => queue.tail));
  return { run, handle, sweep, idle, stats, stop: async () => { stopping = true; try { await session?.stop(); } catch { /* already closed */ } }, attach: value => { session = value; } };
}
