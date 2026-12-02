#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import path from 'node:path';
import { chmod, mkdir, readdir, lstat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { LocalSpool, bindInstallationAccount, loadInstallationState, eventRequest, serviceRequest, validateIngressOrigin, validateIngressSecret, validatePrivateJid, validateSiteOrigin, unwrapMessage, MAX_IMAGE_BYTES } from './core.mjs';
import { BridgeRuntime } from './runtime.mjs';
import { createConnectionLifecycle, formatDisconnectDiagnostic } from './connection.mjs';

const defaultData = path.join(process.env.HOME || '.', '.oron', 'personal-inbox-whatsapp');

export function receiveOnlyRequested(env = process.env) {
  return env.ORON_WA_RECEIVE_ONLY === '1';
}

async function secretToken() {
  if (process.env.ORON_SERVICE_TOKEN?.trim()) return process.env.ORON_SERVICE_TOKEN.trim();
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Set ORON_SERVICE_TOKEN or run in a terminal to enter it privately');
  stdout.write('ORON service token (input hidden): ');
  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  const old = stdout.write;
  stdout.write = function (chunk, ...args) { if (String(chunk).includes('\n')) return old.call(this, '\n', ...args); return true; };
  try { const token = await rl.question(''); return token.trim(); }
  finally { stdout.write = old; rl.close(); }
}

async function setupCheck() {
  // Signed mode (a host without the Sites edge): the secret comes from the environment only, and the Sites
  // service token is neither asked for nor sent.
  const ingress = process.env.ORON_INBOX_INGRESS_SECRET ? { secret: validateIngressSecret(process.env.ORON_INBOX_INGRESS_SECRET) } : undefined;
  const origin = ingress ? validateIngressOrigin(process.env.ORON_SITE_ORIGIN || '') : validateSiteOrigin(process.env.ORON_SITE_ORIGIN || '');
  const token = ingress ? '' : await secretToken();
  const dir = path.resolve(process.env.ORON_WA_DATA_DIR || defaultData);
  await ensurePrivateDirectory(dir);
  for (const n of await readdir(dir)) { const e = await lstat(path.join(dir, n)); if (e.isSymbolicLink()) throw new Error('Data directory contains a symlink'); }
  return { origin, token, ingress, dir };
}

export async function ensurePrivateDirectory(directory) {
  const absolute = path.resolve(directory);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { await mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('State path must contain only real directories');
  }
  await chmod(absolute, 0o700);
}

async function secureTree(directory) {
  const s = await lstat(directory);
  if (s.isSymbolicLink()) throw new Error('State directory must not contain symlinks');
  if (s.isDirectory()) {
    await chmod(directory, 0o700);
    for (const name of await readdir(directory)) await secureTree(path.join(directory, name));
  } else if (s.isFile()) await chmod(directory, 0o600);
  else throw new Error('Unsupported file in state directory');
}

async function readBoundedStream(stream, limit) {
  const chunks = []; let size = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) { stream.destroy?.(); return null; }
      chunks.push(bytes);
    }
  } catch { return null; }
  return Buffer.concat(chunks, size);
}

async function run() {
  const config = await setupCheck();
  const spool = new LocalSpool(path.join(config.dir, 'spool'));
  await spool.acquireLock();
  const installation = await loadInstallationState(config.dir);
  await ensurePrivateDirectory(path.join(config.dir, 'auth'));
  const authStat = await lstat(path.join(config.dir, 'auth')); if (!authStat.isDirectory() || authStat.isSymbolicLink()) throw new Error('Auth path must be a real directory');
  await secureTree(path.join(config.dir, 'auth'));
  process.umask(0o077);
  const [baileys, qr] = await Promise.all([
    import('@whiskeysockets/baileys'), import('qrcode-terminal'),
  ]);
  const { default: makeWASocket, DisconnectReason, downloadMediaMessage, fetchLatestWaWebVersion } = baileys;
  const qrTerminal = qr.default ?? qr;
  const { default: pino } = await import('pino');
  const logger = pino({ level: 'silent' });
  const auth = await baileys.useMultiFileAuthState(path.join(config.dir, 'auth'));
  let sock;
  let closing = false;
  let lifecycle;
  let socketOpenedAt = null;
  const access = { origin: config.origin, token: config.token, ingress: config.ingress };
  const req = (endpoint, body) => endpoint === 'events' ? eventRequest({ ...access, body }) : serviceRequest({ ...access, endpoint, body });
  const receiveOnly = receiveOnlyRequested();
  const runtime = new BridgeRuntime({ spool, request: req, sendMessage: (...args) => sock.sendMessage(...args), sessionId: installation.sessionId, receiveOnly });
  let classMonitor = null, classBrowser = null, classRefreshTimer = null, refreshingClassWindow = false, classConnection = 0, classReady = false;
  const refreshClassWindow = async () => {
    if (!classMonitor || refreshingClassWindow) return;
    if (!runtime.generation || !classReady || closing) { classMonitor.setWindow(null); return; }
    refreshingClassWindow = true;
    const connection = classConnection;
    try {
      const window = await req('class-window',{accountId:runtime.accountId,generation:runtime.generation});
      if (classReady && connection === classConnection && !closing) await classBrowser?.prepare(window);
      classMonitor.setWindow(classReady && connection === classConnection && !closing ? window : null);
    } catch { classMonitor.setWindow(null); console.error('Class calendar unavailable; group code input is paused.'); }
    finally { refreshingClassWindow = false; }
  };
  if (process.env.ORON_CLASS_MONITOR === '1') {
    const {createClassMonitor} = await import('./class-monitor.mjs');
    const {openClassBrowser} = await import('./class-browser.mjs');
    const browserDirectory = path.resolve(process.env.ORON_CLASS_BROWSER_DIR || path.join(config.dir,'class-browser'));
    await ensurePrivateDirectory(browserDirectory);
    classBrowser = await openClassBrowser({directory:browserDirectory,modulePath:process.env.ORON_PLAYWRIGHT_MODULE});
    classMonitor = createClassMonitor({spool,fill:classBrowser.fill,report:result=>console.log('oron.class_monitor',JSON.stringify(result))});
    classRefreshTimer = setInterval(()=>{void refreshClassWindow();},15_000);
  }
  if (receiveOnly) console.log('WhatsApp bridge receive-only mode enabled; incoming messages will be recorded and new outgoing deliveries will not be claimed.');
  const imageFor = async (m) => {
    let image;
    const message = unwrapMessage(m.message).imageMessage;
    if (message && ['image/jpeg', 'image/png', 'image/webp'].includes(String(message.mimetype).toLowerCase()) && Number(message.fileLength) <= MAX_IMAGE_BYTES) {
      try {
        const stream = await downloadMediaMessage(m, 'stream', {}, { logger, reuploadRequest: sock.updateMediaMessage });
        const data = await readBoundedStream(stream, MAX_IMAGE_BYTES);
        if (data) image = { mimeType: message.mimetype, data };
      } catch { /* Keep the message text/caption when media cannot be safely fetched. */ }
    }
    return image;
  };
  runtime.imageFor = imageFor;
  const connectSocket = (version) => {
    console.log('WhatsApp web revision resolved.');
    sock = makeWASocket({ version, auth: { creds: auth.state.creds, keys: auth.state.keys }, logger, browser: ['Oron', 'Chrome', '1.0.0'] });
    sock.ev.on('creds.update', auth.saveCreds);
    sock.ev.on('connection.update', ({ connection, qr: qrData, lastDisconnect }) => {
      void handleConnectionUpdate({ connection, qr: qrData, lastDisconnect }).catch(() => {});
    });
    sock.ev.on('messages.upsert', ({ type, messages }) => {
      // The selected group observer starts before the private draft queue and its network calls.
      void classMonitor?.onUpsert(type,messages).catch(()=>console.error('Class code input failed.'));
      void runtime.onUpsert(type,messages).catch(() => {});
    });
    sock.ev.on('messages.update', (updates) => runtime.onMessageUpdates(updates).catch(() => {}));
  };
  const handleConnectionUpdate = async ({ connection, qr: qrData, lastDisconnect }) => {
      if (qrData) qrTerminal.generate(qrData, { small: true });
      if (connection === 'close') {
        classReady = false; classConnection++;
        classMonitor?.setWindow(null);
        lifecycle.stopPolling();
        const code = lastDisconnect?.error?.output?.statusCode;
        const openDuration = socketOpenedAt === null ? null : Date.now() - socketOpenedAt;
        socketOpenedAt = null;
        const loggedOut = code === DisconnectReason.loggedOut;
        const retryDelay = !closing && !loggedOut ? lifecycle.reconnect() : null;
        console.warn(formatDisconnectDiagnostic(code, openDuration, retryDelay));
        if (loggedOut) console.error('WhatsApp session was logged out; remove the private auth folder and run again to relink.');
        return;
      }
      if (connection === 'open') {
        console.log('WhatsApp linked-device connection established.');
        socketOpenedAt = Date.now();
        lifecycle.markConnected();
        const own = sock.user?.id;
        const ownLid = sock.user?.lid;
        if (!validatePrivateJid(own?.replace(/:\d+@/, '@'))) { console.error('WhatsApp linked account has an unsupported identity'); await sock.logout(); return; }
        try { await bindInstallationAccount(config.dir, installation, own); }
          catch { console.error('WhatsApp account does not match this data directory; choose a new directory for this account.'); closing = true; lifecycle.stop(); sock?.end(undefined); await spool.releaseLock(); return; }
        runtime.setIdentity(own, [ownLid]);
        try { await runtime.connected(); }
        catch (error) {
          if (error?.status === 409) console.error('This Oron account is linked to another bridge session; disconnect that session in Oron before retrying.');
          else console.error('Could not connect bridge to Oron service; queued messages will retry.');
        }
        if (classMonitor) {
          try {
            const {resolveClassGroups} = await import('./class-monitor.mjs');
            classMonitor.setGroups(resolveClassGroups(await sock.groupFetchAllParticipating()));
            classReady = true;
            await refreshClassWindow();
          } catch { classMonitor.setWindow(null); console.error('Selected class groups could not be resolved uniquely; monitoring is paused.'); }
        }
        lifecycle.startPolling();
      }
  };
  lifecycle = createConnectionLifecycle({
    fetchVersion: ({ signal }) => fetchLatestWaWebVersion({ signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) }),
    connect: connectSocket,
    poll: () => { if (!closing) return runtime.generation === null ? runtime.connected() : runtime.pump(); },
    onPollUnavailable: (status, delay) => console.error(`Oron inbox service unavailable${status ? ` (HTTP ${status})` : ''}; retrying in ${Math.round(delay / 1_000)} seconds.`),
    onPollUnauthorized: status => console.error(`Oron bridge authorization failed (HTTP ${status}); reconnect the bridge in Oron settings.`),
    onUnavailable: () => console.error('Could not validate the current WhatsApp web revision; retrying shortly.'),
  });
  const stop = async () => { closing = true; classMonitor?.stop(); clearInterval(classRefreshTimer); lifecycle.stop(); await runtime.serial; try { sock?.end(undefined); } catch {} await classBrowser?.close(); await spool.releaseLock(); };
  process.once('SIGINT', () => stop().finally(() => process.exit(0)));
  process.once('SIGTERM', () => stop().finally(() => process.exit(0)));
  await lifecycle.start();
  console.log('WhatsApp personal bridge started. Scan the QR code with your WhatsApp linked devices.');
}

async function main() {
  try {
    if (process.argv.includes('--check')) { const c = await setupCheck(); console.log(`Setup valid for ${c.origin}; account data directory is ready.`); }
    else if (process.argv.includes('--run')) await run();
    else console.log('Personal WhatsApp linked-device bridge\nUse --check to validate setup or --run to start and display a QR code.');
  } catch { console.error('Bridge setup or runtime failed; check local configuration and service availability.'); process.exitCode = 1; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
