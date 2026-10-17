// Narrow Telegram ingress. The assistant, connected sources and bot token stay in the private Site.
const PRIVATE_ORIGIN = 'https://oron-assistant-260929.bedelau59.chatgpt.site';
const PATH = '/api/telegram/webhook';
const MAX_BYTES = 150000;
const MAX_MESSAGE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_MESSAGE_DATE_SECONDS = 946684800;
function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}
function response(status) {
  return new Response(status === 200 ? 'OK' : 'Request unavailable.', { status, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' } });
}
function safeNow(now) { try { const value = now(); return Number.isFinite(value) ? value : undefined; } catch { return undefined; } }
function elapsedMs(start, end) { return start === undefined || end === undefined || end < start ? undefined : Math.round((end - start) * 10) / 10; }
function safeWallNow() { try { return Date.now(); } catch { return undefined; } }
function messageAgeMs(update, at) {
  const seconds = update?.message?.date;
  if (!Number.isSafeInteger(seconds) || seconds < MIN_MESSAGE_DATE_SECONDS) return undefined;
  const age = at - seconds * 1000;
  if (!Number.isSafeInteger(age) || age < 0 || age > MAX_MESSAGE_AGE_MS) return undefined;
  return Math.round(age / 1000) * 1000;
}
function reportRelayPerformance(values) { try { console.info('oron.telegram.relay.performance', JSON.stringify(values)); } catch { /* Telemetry never changes forwarding. */ } }
async function bodyWithinLimit(request) {
  if (Number(request.headers.get('content-length')) > MAX_BYTES) return null;
  if (!request.body) return null;
  const reader = request.body.getReader(), chunks = [];
  let size = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); return null; }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
export async function relayTelegram(request, env, fetcher = fetch, now = () => performance.now()) {
  const requestStarted = safeNow(now);
  const url = new URL(request.url);
  if (url.pathname !== PATH || url.search) return response(404);
  if (request.method !== 'POST') return response(405);
  if (!env.TELEGRAM_RELAY_SECRET || !env.ORON_SERVICE_ACCESS) return response(503);
  if (!equal(request.headers.get('X-Telegram-Bot-Api-Secret-Token'), env.TELEGRAM_RELAY_SECRET)) return response(401);
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return response(415);
  try {
    const body = await bodyWithinLimit(request);
    if (!body) return response(413);
    let update;
    try { update = JSON.parse(new TextDecoder().decode(body)); } catch { return response(400); }
    if (!update || !Number.isSafeInteger(update.update_id)) return response(400);
    // Caller headers, URLs and redirect destinations can never choose the private target.
    const relayAge = messageAgeMs(update, safeWallNow());
    const forwardStarted = safeNow(now);
    const upstream = await fetcher(PRIVATE_ORIGIN + PATH, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(180000),
      headers: { 'Content-Type': 'application/json', 'OAI-Sites-Authorization': 'Bearer ' + env.ORON_SERVICE_ACCESS, 'X-Telegram-Bot-Api-Secret-Token': env.TELEGRAM_RELAY_SECRET },
      body,
    });
    const forwardMs = elapsedMs(forwardStarted, safeNow(now));
    // Never expose upstream bodies, errors, headers, private URLs or credentials.
    await upstream.body?.cancel();
    const returnAge = messageAgeMs(update, safeWallNow());
    reportRelayPerformance({
      totalMs: elapsedMs(requestStarted, safeNow(now)) ?? 0,
      forwardMs: forwardMs ?? 0,
      upstreamOk: upstream.ok ? 1 : 0,
      ...(relayAge === undefined ? {} : { messageAgeAtRelayMs: relayAge }),
      ...(returnAge === undefined ? {} : { messageAgeAtReturnMs: returnAge }),
    });
    return response(upstream.ok ? 200 : 503);
  } catch { return response(503); }
}
