// Compiled-application check for staged chat attachments on the Vercel host: the real `next start` server on
// the native build (npm run build:vercel) behind a local proxy that refuses any request body over the Vercel
// Functions cap, as the platform does before a function runs. Driven over real HTTP and by a real browser.
// Identities, secrets and files are synthetic. The preview composition exposes no model credential, so a
// send here ends at the model step with 503: that the turn was saved is fixture evidence in
// tests/chat-upload-staging.test.ts, never claimed from this file.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createServer as netServer } from "node:net";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";

const root = fileURLToPath(new URL("../", import.meta.url));
const SECRET = "synthetic-preview-identity-secret-0123456789";
const COOKIE = "__Host-oron-preview-session";
const HOST_CAP = 4_500_000;
const MiB = 1024 * 1024;
const NO_MODEL = /OpenAI connection needs an API key/;

async function token(name = "owner") {
  const issuedAt = Math.floor(Date.now() / 1000);
  return new SignJWT({ email: `${name}@oron-preview.invalid` }).setProtectedHeader({ alg: "HS256" }).setSubject(`vercel-preview-synthetic:${name}`)
    .setIssuer("oron-vercel-preview").setAudience("oron-vercel-preview-session").setIssuedAt(issuedAt).setExpirationTime(issuedAt + 600).sign(new TextEncoder().encode(SECRET));
}
const freePort = () => new Promise((resolve, reject) => { const server = netServer(); server.once("error", reject); server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });

/** `next start` behind the capped proxy. Returns the public origin and the proxy's request log. */
async function start(t) {
  assert.ok(existsSync(new URL("../.next/BUILD_ID", import.meta.url)), "Run npm run build:vercel first.");
  const [port, publicPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${publicPort}`;
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", ORON_HOST: "vercel", SITE_ORIGIN: origin, VERCEL_ENV: "preview", ORON_VERCEL_STORAGE: "synthetic-fixture", ORON_PREVIEW_IDENTITY_SECRET: SECRET, SITE_OWNER_PRIVATE: "true" };
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  t.after(() => new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once("exit", resolve); child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5000).unref(); }));
  const log = [];
  const proxy = createServer((incoming, outgoing) => {
    const entry = { method: incoming.method, path: incoming.url, bytes: 0, status: 0 };
    if (incoming.url.startsWith("/api/")) log.push(entry);
    const refuse = () => { if (entry.status) return; entry.status = 413; outgoing.writeHead(413, { "content-type": "text/plain", connection: "close" }).end("FUNCTION_PAYLOAD_TOO_LARGE"); incoming.resume(); };
    if (Number(incoming.headers["content-length"]) > HOST_CAP) return refuse();
    const upstream = httpRequest({ host: "127.0.0.1", port, method: incoming.method, path: incoming.url, headers: incoming.headers }, response => {
      if (entry.status) return response.resume();
      entry.status = response.statusCode;
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on("error", () => { if (!entry.status) { entry.status = 502; outgoing.writeHead(502).end(); } });
    incoming.on("data", chunk => { entry.bytes += chunk.length; if (entry.bytes > HOST_CAP) { refuse(); upstream.destroy(); } else if (!entry.status) upstream.write(chunk); });
    incoming.on("end", () => { if (!entry.status) upstream.end(); });
  });
  await new Promise(resolve => proxy.listen(publicPort, "127.0.0.1", resolve));
  t.after(() => { proxy.closeAllConnections(); proxy.close(); });
  const deadline = Date.now() + Number(process.env.ORON_E2E_TIMEOUT_MS || 60000);
  for (;;) {
    if (child.exitCode !== null) throw new Error(`next start exited early:\n${output}`);
    try { const probe = await fetch(`${origin}/host-access/other`, { redirect: "manual" }); if (probe.status !== 502) break; } catch { /* not listening yet */ }
    if (Date.now() > deadline) throw new Error(`next start did not answer:\n${output}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  log.length = 0;
  return { origin, log };
}

const SIGNATURES = { "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "application/pdf": [0x25, 0x50, 0x44, 0x46, 0x2d], "text/plain": [0x73, 0x79, 0x6e] };
function synthetic(name, type, size, seed = 1) {
  const bytes = Buffer.alloc(size);
  for (let index = 0; index < size; index += 1) bytes[index] = (index * 31 + seed * 17) & 0x7f | 0x20;
  bytes.set(SIGNATURES[type]);
  return { name, type, bytes };
}
const sixMiB = () => [synthetic("scan.png", "image/png", 4 * MiB, 1), synthetic("paper.pdf", "application/pdf", MiB, 2), synthetic("notes.txt", "text/plain", MiB / 2, 3), synthetic("chart.png", "image/png", MiB / 4, 4), synthetic("appendix.pdf", "application/pdf", MiB / 4, 5)];
const shape = entry => `${entry.method} ${entry.path.replace(/[0-9a-f]{32}/, "REF")} ${entry.status}`;
const stagedShape = ["POST /api/chat-uploads 201", "POST /api/chat-uploads/REF/0 200", "POST /api/chat-uploads/REF/1 200", "POST /api/chat-uploads/REF/2 200", "POST /api/chat-uploads/REF/3 200", "POST /api/chat-uploads/REF/4 200", "POST /api/chat-uploads/REF/send 503"];

test("real HTTP under next start: 6 MiB whole is refused by the host cap; staged, every request fits and all five files reach the chat handler", async t => {
  const { origin, log } = await start(t);
  const cookie = `${COOKIE}=${await token()}`;
  const call = (path, init = {}) => fetch(origin + path, { ...init, headers: { cookie, ...(init.method && init.method !== "GET" ? { origin } : {}), ...(init.headers ?? {}) } });
  const post = (path, body, headers = {}) => call(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const files = sixMiB();
  assert.equal(files.reduce((sum, file) => sum + file.bytes.length, 0), 6 * MiB);
  const conversationId = (await (await post("/api/conversations", {})).json()).id;
  assert.equal(typeof conversationId, "string");

  const whole = new FormData();
  whole.set("message", "whole"); whole.set("conversationId", conversationId); whole.set("requestId", crypto.randomUUID());
  for (const file of files) whole.append("files", new File([file.bytes], file.name, { type: file.type }), file.name);
  const refused = await call("/api/chat", { method: "POST", body: whole }).catch(() => null);
  assert.ok(!refused || refused.status === 413);
  assert.deepEqual(log.filter(entry => entry.path === "/api/chat").map(entry => entry.status), [413]);

  assert.deepEqual(await (await call("/api/chat-uploads")).json(), { transport: "staged", maxFiles: 5, maxFileBytes: 4 * MiB, maxTotalBytes: 6 * MiB });
  const requestId = crypto.randomUUID(), manifest = files.map(file => ({ name: file.name, type: file.type, size: file.bytes.length }));
  log.length = 0;
  const opened = await post("/api/chat-uploads", { requestId, conversationId, files: manifest });
  assert.equal(opened.status, 201);
  const { reference } = await opened.json();
  const part = (ref, index, file, extra = {}) => { const body = new FormData(); body.set("file", new File([file.bytes], file.name, { type: file.type })); return call(`/api/chat-uploads/${ref}/${index}`, { method: "POST", body, ...extra }); };
  for (const [index, file] of files.entries()) assert.equal((await part(reference, index, file)).status, 200, file.name);
  const sent = await post(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: "Summarise these", web: false });
  // 503 is the model step of the existing chat handler, which runs only after all five files passed its own
  // count, size, type and content checks and were stored as attachments.
  assert.equal(sent.status, 503);
  assert.match((await sent.json()).error, NO_MODEL);
  assert.deepEqual(log.map(shape), stagedShape);
  assert.ok(Math.max(...log.map(entry => entry.bytes)) < HOST_CAP, "every staged request fits under the host cap");
  assert.equal(Math.max(...log.map(entry => entry.bytes)) > 4 * MiB, true, "the 4 MiB file travelled in one request");
  // The unsaved turn keeps its session: the same request ID resumes with nothing to upload.
  assert.deepEqual((await (await post("/api/chat-uploads", { requestId, conversationId, files: manifest })).json()).uploaded, [true, true, true, true, true]);

  // Negative cases through the same server.
  const anonymous = (path, init = {}) => fetch(origin + path, { ...init, headers: { "oai-authenticated-user-id": "vercel-preview-synthetic:owner", "oai-authenticated-user-email": "owner@oron-preview.invalid", ...(init.headers ?? {}) } });
  assert.equal((await anonymous("/api/chat-uploads")).status, 401);
  assert.equal((await anonymous(`/api/chat-uploads/${reference}/send`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ requestId, conversationId, message: "x" }) })).status, 401);
  const stranger = { cookie: `${COOKIE}=${await token("student-1")}` };
  assert.equal((await part(reference, 0, files[0], { headers: stranger })).status, 403);
  assert.equal((await post(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: "x" }, stranger)).status, 403);
  assert.equal((await post("/api/chat-uploads", { requestId: crypto.randomUUID(), conversationId, files: manifest }, { origin: "https://attacker.example.test" })).status, 403);
  assert.equal((await post("/api/chat-uploads", { requestId: crypto.randomUUID(), conversationId, files: [...manifest, { name: "sixth.txt", type: "text/plain", size: 1 }] })).status, 400);
  assert.equal((await post("/api/chat-uploads", { requestId: crypto.randomUUID(), conversationId, files: [{ name: "a.png", type: "image/png", size: 4 * MiB }, { name: "b.png", type: "image/png", size: 2 * MiB + 1 }] })).status, 400);
  assert.equal((await post("/api/chat-uploads", { requestId: crypto.randomUUID(), conversationId, files: [{ name: "a.png", type: "image/png", size: 4 * MiB + 1 }] })).status, 400);
  assert.equal((await post("/api/chat-uploads", { requestId, conversationId, files: manifest.slice(0, 2) })).status, 409, "same request ID, different files");
  assert.equal((await part("0".repeat(32), 0, files[1])).status, 410);
  assert.equal((await part(reference, 1, synthetic("paper.pdf", "application/pdf", MiB, 9))).status, 409, "stored bytes cannot be replaced");
  assert.equal((await post(`/api/chat-uploads/${reference}/send`, { requestId: crypto.randomUUID(), conversationId, message: "x" })).status, 409);
  // Above the application's per-file bound but under the host cap: the application answers, in its own words.
  const fat = await part(reference, 0, synthetic("scan.png", "image/png", 4 * MiB + 100 * 1024));
  assert.equal(fat.status, 413);
  assert.match((await fat.json()).error, /4 MB or smaller/);
  assert.deepEqual(await (await call(`/api/chat-uploads/${reference}`, { method: "DELETE" })).json(), { ok: true });
  assert.equal((await post(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: "x" })).status, 410);

  // A forget (deleting another chat) ends a staged generation: its bytes are not sent under the new revision.
  const small = [synthetic("a.png", "image/png", 4096)], smallManifest = [{ name: "a.png", type: "image/png", size: 4096 }], second = crypto.randomUUID();
  const generation = (await (await post("/api/chat-uploads", { requestId: second, conversationId, files: smallManifest })).json()).reference;
  assert.equal((await part(generation, 0, small[0])).status, 200);
  const other = (await (await post("/api/conversations", {})).json()).id;
  assert.equal((await call(`/api/conversations/${other}`, { method: "DELETE" })).status, 200);
  const revision = (await (await call("/api/privacy-revision")).json()).privacyRevision;
  assert.equal((await post(`/api/chat-uploads/${generation}/send`, { requestId: second, conversationId, message: "x", privacyRevision: revision })).status, 410);
  assert.notEqual((await (await post("/api/chat-uploads", { requestId: second, conversationId, files: smallManifest })).json()).reference, generation);
  // A discarded message cannot be staged or sent.
  const third = crypto.randomUUID();
  const discarded = (await (await post("/api/chat-uploads", { requestId: third, conversationId, files: smallManifest })).json()).reference;
  assert.equal((await call(`/api/turns/${third}?conversationId=${encodeURIComponent(conversationId)}`, { method: "DELETE" })).status, 200);
  assert.equal((await part(discarded, 0, small[0])).status, 410);
  assert.deepEqual(await (await call(`/api/chat-uploads/request/${third}`, { method: "DELETE" })).json(), { ok: true, closed: 1 });
  // Twenty concurrent opens: the cap admits exactly six sessions in total (one is already held above).
  const burst = await Promise.all(Array.from({ length: 20 }, () => post("/api/chat-uploads", { requestId: crypto.randomUUID(), conversationId, files: smallManifest })));
  assert.equal(burst.filter(response => response.status === 201).length, 5);
  assert.equal(burst.filter(response => response.status === 429).length, 15);
});

test("real browser under next start: five files, 6 MiB combined, attached and sent from the chat composer; Retry uploads nothing again", { timeout: 180_000 }, async t => {
  const require = createRequire(import.meta.url);
  let playwright;
  for (const name of ["playwright", "playwright-core", ...(process.env.ORON_PLAYWRIGHT_DIR ? [join(process.env.ORON_PLAYWRIGHT_DIR, "playwright-core")] : [])]) { try { playwright = require(name); break; } catch { /* next location */ } }
  if (!playwright) return t.skip("Playwright is not installed; set ORON_PLAYWRIGHT_DIR to a node_modules directory that has playwright-core.");
  const { origin, log } = await start(t);
  const executablePath = process.env.ORON_CHROME_PATH || undefined;
  const browser = await playwright.chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  t.after(() => browser.close());
  // The preview cookie is `__Host-` and Secure; over local HTTP the session is supplied as a request header.
  const context = await browser.newContext({ extraHTTPHeaders: { cookie: `${COOKIE}=${await token()}` } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.goto(`${origin}/`);
  const composer = page.getByLabel("Message Oron");
  await composer.waitFor({ timeout: 60_000 });
  const files = sixMiB();
  await page.locator(".composer-wrap input[type=file]").nth(1).setInputFiles(files.map(file => ({ name: file.name, mimeType: file.type, buffer: file.bytes })));
  await page.locator(".composer-attachment").nth(4).waitFor();
  assert.equal(await page.locator(".composer-attachment").count(), 5);
  await composer.fill("Summarise these");
  log.length = 0;
  await page.getByRole("button", { name: "Send message" }).click();
  const failed = page.locator('.chat-turn-status[data-status="failed"]');
  await failed.waitFor({ timeout: 90_000 });
  const uploads = () => log.filter(entry => entry.path.startsWith("/api/chat-uploads"));
  assert.deepEqual(uploads().map(shape), ["GET /api/chat-uploads 200", ...stagedShape]);
  assert.equal(log.some(entry => entry.path === "/api/chat"), false, "the browser never sent the whole multipart request");
  assert.ok(Math.max(...log.map(entry => entry.bytes)) < HOST_CAP);
  assert.equal(uploads().reduce((sum, entry) => sum + entry.bytes, 0) > 6 * MiB, true, "all 6 MiB crossed the host");
  assert.match(await page.locator("body").innerText(), NO_MODEL);
  // Owner Retry: same request ID, the staged files are reused.
  log.length = 0;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await page.waitForFunction(() => true);
  const deadline = Date.now() + 60_000;
  while (!uploads().some(entry => entry.path.endsWith("/send") && entry.status) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(uploads().map(shape), ["POST /api/chat-uploads 201", "POST /api/chat-uploads/REF/send 503"]);
  assert.deepEqual(pageErrors, []);
});

test("real HTTP under next start: the export and inbox image-event routes are the ones the compiled build serves", async t => {
  const { origin } = await start(t);
  const cookie = `${COOKIE}=${await token()}`;
  const call = (path, init = {}) => fetch(origin + path, { ...init, headers: { cookie, ...(init.method && init.method !== "GET" ? { origin } : {}), ...(init.headers ?? {}) } });
  // Synthetic source rows, saved through the application itself: 100 note sources of 58,000 characters.
  for (let index = 0; index < 100; index += 1) {
    const line = `Synthetic source ${index} line.\n`;
    const saved = await call("/api/sources", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "note", title: `Synthetic source ${index}`, content: line.repeat(Math.floor(58000 / line.length)) }) });
    assert.equal(saved.status, 200, await saved.text());
  }
  for (const [path, type] of [["/api/export", "text/markdown; charset=utf-8"], ["/api/wiki/export", "application/json"]]) {
    const response = await call(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), type);
    assert.equal(response.headers.get("content-length"), null, `${path} is sent without a declared length`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const sizes = []; for await (const chunk of response.body) sizes.push(chunk.byteLength);
    const total = sizes.reduce((sum, size) => sum + size, 0);
    assert.ok(total > HOST_CAP, `${path} is over the host cap (${total} bytes)`);
    assert.ok(sizes.length > 10, `${path} arrived in ${sizes.length} chunks`);
    console.log(`${path}: ${total} bytes in ${sizes.length} chunks`);
    assert.equal((await fetch(origin + path)).status, 401);
  }
  assert.equal((await call("/api/export")).headers.get("content-disposition"), 'attachment; filename="Oron.md"');
  // The preview has no private service access, so the image-event route refuses; its marker shows it answered.
  const form = new FormData(); form.set("event", "{}"); form.set("image", new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47])]), "image");
  const refused = await fetch(`${origin}/api/service/inbox/image-event`, { method: "POST", headers: { "OAI-Sites-Authorization": "Bearer synthetic" }, body: form });
  assert.ok(refused.status >= 400 && refused.status < 500, `status ${refused.status}`);
  assert.equal(refused.headers.get("x-oron-inbox-image-event"), "1");
});
