import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, open, lstat, readFile, rename, unlink, readdir, chmod } from 'node:fs/promises';
import path from 'node:path';

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_TEXT_CHARS = 12_000;
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
let queueSequence = 0;

function matchesImageMime(data, mimeType) {
  if (mimeType === 'image/jpeg') return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (mimeType === 'image/png') return data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mimeType === 'image/webp') return data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

export function validateSiteOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('ORON_SITE_ORIGIN must be a valid HTTPS origin'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !/(^|\.)chatgpt\.site$/i.test(url.hostname)) {
    throw new Error('ORON_SITE_ORIGIN must be a credential-free HTTPS origin on *.chatgpt.site');
  }
  return url.origin;
}

export function validatePrivateJid(jid) {
  return typeof jid === 'string' && /^[0-9a-z][0-9a-z._-]*@(s\.whatsapp\.net|lid)$/i.test(jid) && !jid.includes('@g.us');
}

export function normalizeJid(jid) {
  if (typeof jid !== 'string') return null;
  const at = jid.lastIndexOf('@');
  if (at <= 0) return null;
  const normalized = `${jid.slice(0, at).split(':', 1)[0]}@${jid.slice(at + 1)}`;
  return validatePrivateJid(normalized) ? normalized : null;
}

export function boundedTimestamp(value, now = Date.now()) {
  let seconds;
  try { seconds = Number(value); } catch { return now; }
  const millis = seconds * 1000;
  return Number.isFinite(millis) && millis >= 0 && millis <= now + 5 * 60_000 ? millis : now;
}

export function unwrapMessage(message) {
  let node = message;
  for (let i = 0; i < 6 && node; i++) {
    const key = Object.keys(node).find((k) => /^(ephemeralMessage|viewOnceMessage|viewOnceMessageV2|documentWithCaptionMessage)$/.test(k));
    if (!key) break;
    node = node[key]?.message;
  }
  return node ?? {};
}

export function extractMessageText(message) {
  const msg = unwrapMessage(message);
  return msg.conversation ?? msg.extendedTextMessage?.text ?? msg.imageMessage?.caption;
}

export function normalizeIncoming(m, { accountId, selfJids = [accountId], receivedAt = Date.now(), image, generation } = {}) {
  const key = m?.key ?? {};
  const chatId = key.remoteJid;
  const normalizedChatId = normalizeJid(chatId);
  const normalizedAccountId = normalizeJid(accountId);
  if (!normalizedAccountId || key.fromMe || m?.fromMe || !normalizedChatId || selfJids.map(normalizeJid).includes(normalizedChatId) || !m?.message || !key.id) return null;
  const msg = unwrapMessage(m.message);
  const text = extractMessageText(m.message);
  const imageNode = msg.imageMessage;
  if (typeof text !== 'string' && !imageNode) return null;
  if (typeof text === 'string' && text.length > MAX_TEXT_CHARS) throw new RangeError(`WhatsApp text exceeds ${MAX_TEXT_CHARS} characters`);
  const senderId = normalizedChatId;
  if (!validatePrivateJid(senderId)) return null;
  const item = {
    provider: 'whatsapp', accountId: normalizedAccountId, chatId: normalizedChatId, senderId, messageId: String(key.id),
    ...(Number.isSafeInteger(generation) || (typeof generation === 'string' && generation) ? { generation } : {}),
    receivedAt: Number.isFinite(receivedAt) ? receivedAt : Date.now(), chatType: 'private',
    incoming: true, isBot: false, text: typeof text === 'string' ? text : '',
  };
  if (typeof m.pushName === 'string' && m.pushName.trim()) item.senderName = m.pushName.trim().slice(0, 100);
  if (imageNode && image) {
    const mimeType = String(image.mimeType || '').toLowerCase();
    const data = Buffer.isBuffer(image.data) ? image.data : Buffer.from(image.data ?? '');
    if (IMAGE_MIMES.has(mimeType) && data.length > 0 && data.length <= MAX_IMAGE_BYTES && matchesImageMime(data, mimeType)) {
      item.image = { mimeType, data: data.toString('base64'), name: `whatsapp-${createHash('sha256').update(key.id).digest('hex').slice(0, 16)}` };
    }
  }
  return item;
}

export function eventKind(m) {
  const msg = unwrapMessage(m?.message);
  if (msg.protocolMessage?.type === 0 || msg.protocolMessage?.type === 14 || msg.editedMessage || msg.reactionMessage) return 'invalidate';
  return null;
}

export function shouldAcceptUpsert(type, message) {
  const jid = normalizeJid(message?.key?.remoteJid);
  return type === 'notify' && !message?.key?.fromMe && Boolean(jid);
}

export class LocalSpool {
  constructor(directory) { this.directory = path.resolve(directory); this.lockHandle = null; }
  async init() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Spool path must be a real directory');
    await (await import('node:fs/promises')).chmod(this.directory, 0o700);
  }
  async acquireLock() {
    await this.init();
    const lockPath = path.join(this.directory, '.lock');
    for (let tries = 0; tries < 2; tries++) {
      try { this.lockHandle = await open(lockPath, 'wx', 0o600); await this.lockHandle.writeFile(`${process.pid}\n`); return; }
      catch (e) {
        if (e.code !== 'EEXIST') throw e;
        const lockStat = await lstat(lockPath);
        if (!lockStat.isFile() || lockStat.isSymbolicLink()) throw new Error('Unsafe spool lock');
        const pid = Number((await readFile(lockPath, 'utf8')).trim());
        if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 0); throw new Error('Another bridge process owns this spool'); } catch (probe) { if (probe.code !== 'ESRCH') throw probe; } }
        await unlink(lockPath);
      }
    }
    throw new Error('Could not acquire spool lock');
  }
  async releaseLock() { await this.lockHandle?.close(); this.lockHandle = null; try { await unlink(path.join(this.directory, '.lock')); } catch {} }
  async list(prefix) { return (await import('node:fs/promises')).readdir(this.directory).then((xs) => xs.filter((x) => x.startsWith(prefix) && x.endsWith('.json')).sort()); }
  async write(name, value) {
    const target = path.join(this.directory, name);
    try { const s = await lstat(target); if (s.isSymbolicLink()) throw new Error('Refusing symlink in spool'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const tmp = `${target}.${randomUUID()}.tmp`;
    const h = await open(tmp, 'wx', 0o600);
    try { await h.writeFile(JSON.stringify(value)); await h.sync(); } finally { await h.close(); }
    await rename(tmp, target);
    const directoryHandle = await open(this.directory, 'r');
    try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
  }
  async read(name) { const f = path.join(this.directory, name); const s = await lstat(f); if (!s.isFile() || s.isSymbolicLink()) throw new Error('Unsafe spool entry'); return JSON.parse(await readFile(f, 'utf8')); }
  async remove(name) { await unlink(path.join(this.directory, name)); }
  async putEvent(event) { await this.write(`queue-${Date.now().toString().padStart(13, '0')}-${(++queueSequence).toString().padStart(12, '0')}-${randomUUID()}.json`, { kind: 'event', payload: event }); }
  async putInvalidation(invalidation) { await this.write(`queue-${Date.now().toString().padStart(13, '0')}-${(++queueSequence).toString().padStart(12, '0')}-${randomUUID()}.json`, { kind: 'invalidate', payload: invalidation }); }
  async quarantine(record) { await this.write(`quarantine-${Date.now().toString().padStart(13, '0')}-${randomUUID()}.json`, record); }
}

/** Signed mode targets a host without the Sites edge: any credential-free HTTPS origin, named exactly. */
export function validateIngressOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('ORON_SITE_ORIGIN must be a valid HTTPS origin'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('ORON_SITE_ORIGIN must be a credential-free HTTPS origin');
  return url.origin;
}
export function validateIngressSecret(value) {
  if (typeof value !== 'string' || value.length < 32) throw new Error('ORON_INBOX_INGRESS_SECRET must be at least 32 characters');
  return value;
}
const hmacHex = (secret, message) => createHmac('sha256', secret).update(message).digest('hex');
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** The proof and receipt formats of site/lib/host/vercel/inbox-ingress.ts. */
export function signInboxRequest({ secret, audience, path, operation, timestamp, nonce, contentType, body }) {
  return hmacHex(secret, ['oron-inbox-ingress-v1', 'POST', audience, path, operation, timestamp, nonce, contentType, sha256Hex(body)].join('\n'));
}
export function signInboxReceipt({ secret, operation, nonce, status, body }) {
  return hmacHex(secret, ['oron-inbox-receipt-v1', operation, nonce, String(status), sha256Hex(body)].join('\n'));
}

/**
 * One POST to an inbox service operation. With `ingress` (a signing secret) the request carries a fresh proof
 * over its exact bytes and the Sites bearer is never sent; the answer is used only when its receipt verifies.
 * Without it the request is the original Sites request with the service bearer.
 */
async function post({ origin, token, ingress, operation, contentType, body, fetchImpl, timeoutSignal, now = Date.now }) {
  const signal = timeoutSignal(45_000);
  if (!ingress) {
    const base = validateSiteOrigin(origin);
    if (typeof token !== 'string' || !token.trim()) throw new Error('ORON_SERVICE_TOKEN is required');
    const response = await fetchImpl(`${base}/api/service/inbox/${operation}`, { method: 'POST', redirect: 'error', signal, headers: { ...(contentType ? { 'content-type': contentType } : {}), 'OAI-Sites-Authorization': `Bearer ${token}` }, body });
    return { response, read: () => response.status === 204 ? {} : response.json() };
  }
  const base = validateIngressOrigin(origin), secret = validateIngressSecret(ingress.secret);
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const path = `/api/service/inbox/${operation}`, timestamp = String(Math.floor(now() / 1000)), nonce = randomBytes(16).toString('hex');
  const proof = signInboxRequest({ secret, audience: base, path, operation, timestamp, nonce, contentType, body: bytes });
  const response = await fetchImpl(`${base}${path}`, { method: 'POST', redirect: 'error', signal, headers: { 'content-type': contentType, authorization: `Oron-Inbox-HMAC-v1 ${proof}`, 'x-oron-timestamp': timestamp, 'x-oron-nonce': nonce }, body: bytes });
  const answer = Buffer.from(await response.arrayBuffer());
  const receipt = response.headers.get('x-oron-inbox-receipt') || '';
  const expected = signInboxReceipt({ secret, operation, nonce, status: response.status, body: answer });
  const verified = receipt.length === expected.length && timingSafeEqual(Buffer.from(receipt), Buffer.from(expected));
  return { response, verified, read: () => answer.length ? JSON.parse(answer.toString('utf8')) : {} };
}
function settle({ response, verified, read }, signed) {
  if (signed && !verified) {
    // Nothing in an unreceipted answer is trusted, including its status beyond reporting it.
    const error = new Error(`Service response had no valid receipt (${response.status})`); error.status = response.status; error.unreceipted = true; throw error;
  }
  if (!response.ok) { const error = new Error(`Service request failed (${response.status})`); error.status = response.status; throw error; }
  return read();
}

export async function serviceRequest({ origin, token = '', ingress = /** @type {{ secret: string } | undefined} */ (undefined), endpoint, body, fetchImpl = fetch, timeoutSignal = (milliseconds) => AbortSignal.timeout(milliseconds), now = Date.now }) {
  return settle(await post({ origin, token, ingress, operation: endpoint, contentType: 'application/json', body: JSON.stringify(body), fetchImpl, timeoutSignal, now }), Boolean(ingress));
}

/**
 * Sends one incoming event. An event with an image goes as one multipart request with the image as raw bytes
 * (`image-event`), which stays under a 4.5 MB host request cap; the JSON form with base64 does not for an image
 * over about 3.3 MB. Every answer of that route carries `X-Oron-Inbox-Image-Event`. A server without the route
 * answers from its general handler without that header (400, 404, 405 or 415): it gets the original JSON
 * `events` request instead, authenticated the same way as every other request.
 */
export async function eventRequest({ origin, token = '', ingress = /** @type {{ secret: string } | undefined} */ (undefined), body, fetchImpl = fetch, timeoutSignal = (milliseconds) => AbortSignal.timeout(milliseconds), now = Date.now }) {
  const inline = () => serviceRequest({ origin, token, ingress, endpoint: 'events', body, fetchImpl, timeoutSignal, now });
  if (!body?.image || typeof body.image.data !== 'string' || !body.image.data) return inline();
  const { data, ...image } = body.image;
  const form = new FormData();
  form.set('event', JSON.stringify({ ...body, image }));
  form.set('image', new Blob([Buffer.from(data, 'base64')], { type: 'application/octet-stream' }), 'image');
  // Serialized once, so the bytes that are signed are the bytes that are sent.
  const encoded = new Response(form);
  const sent = await post({ origin, token, ingress, operation: 'image-event', contentType: encoded.headers.get('content-type'), body: Buffer.from(await encoded.arrayBuffer()), fetchImpl, timeoutSignal, now });
  if (!sent.response.headers?.get?.('x-oron-inbox-image-event') && [400, 404, 405, 415].includes(sent.response.status)) {
    if (!ingress) await sent.response.body?.cancel?.().catch(() => undefined);
    return inline();
  }
  return settle(sent, Boolean(ingress));
}

export function validateDelivery(delivery, accountId, selfJids = [accountId]) {
  const chatId = normalizeJid(delivery?.chatId);
  if (!delivery || delivery.provider !== 'whatsapp' || delivery.accountId !== accountId || !chatId || selfJids.map(normalizeJid).includes(chatId) || !/^[a-zA-Z0-9_-]{1,160}$/.test(delivery.id ?? '') || typeof delivery.token !== 'string' || !delivery.token || typeof delivery.text !== 'string' || !delivery.text.trim() || delivery.text.length > MAX_TEXT_CHARS) {
    throw new Error('Server returned an invalid or non-private WhatsApp delivery');
  }
  return delivery;
}

export async function settlePendingReceipts(spool, ack) {
  const files = await spool.list('receipt-');
  for (const file of files) {
    const receipt = await spool.read(file);
    if (receipt.status === 'inflight') { receipt.status = 'unknown'; await spool.write(file, receipt); }
    await ack(receipt);
    await spool.remove(file);
  }
  return files.length;
}

export async function loadInstallationState(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'session.json');
  let state;
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Unsafe installation state file');
    await chmod(file, 0o600);
    state = JSON.parse(await readFile(file, 'utf8'));
    if (typeof state.sessionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(state.sessionId) || !(state.accountId === null || validatePrivateJid(state.accountId))) throw new Error('Invalid installation state');
    return state;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const existing = await readdir(directory);
  for (const name of existing) {
    if (name === 'session.json') continue;
    if (name === 'spool') {
      const spool = path.join(directory, name);
      const info = await lstat(spool);
      if (info.isDirectory() && !info.isSymbolicLink() && (await readdir(spool)).every((entry) => entry === '.lock')) continue;
    }
    throw new Error('Installation state is missing; use a new data directory to avoid rebinding queued messages');
  }
  state = { sessionId: randomUUID(), accountId: null };
  const tmp = `${file}.${randomUUID()}.tmp`;
  const handle = await open(tmp, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(state)); await handle.sync(); } finally { await handle.close(); }
  await rename(tmp, file);
  const dir = await open(directory, 'r'); try { await dir.sync(); } finally { await dir.close(); }
  return state;
}

export async function bindInstallationAccount(directory, state, accountId) {
  const canonical = normalizeJid(accountId);
  if (!canonical) throw new Error('Unsupported provider account identity');
  if (state.accountId && normalizeJid(state.accountId) !== canonical) throw new Error('This data directory is bound to another WhatsApp account; use a new data directory');
  if (!state.accountId) {
    state.accountId = canonical;
    const file = path.join(directory, 'session.json');
    const tmp = `${file}.${randomUUID()}.tmp`;
    const handle = await open(tmp, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(state)); await handle.sync(); } finally { await handle.close(); }
    await rename(tmp, file);
    const dir = await open(directory, 'r'); try { await dir.sync(); } finally { await dir.close(); }
  }
  return canonical;
}
