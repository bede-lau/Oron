// Unattended macOS launcher for the personal-inbox WhatsApp bridge.
//
// The Site service bearer never appears in argv, a plist, a file or a log: it is
// read from an existing macOS Keychain Generic Password with /usr/bin/security,
// held in memory, and handed to the bridge child through its environment only.
// Importing this module has no side effects; the CLI runs only when executed
// directly. The LaunchAgent owns restarts; this runner never restarts the bridge.
import {spawn as nodeSpawn, spawnSync as nodeSpawnSync} from 'node:child_process';
import {constants as osConstants} from 'node:os';
import {dirname, resolve as resolvePath} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

/** Keychain item the root operator provisions (hidden stdin + `security add-generic-password`). */
export const KEYCHAIN_SERVICE = 'Oron personal inbox service';
export const KEYCHAIN_ACCOUNT = 'whatsapp-bridge';
export const SECURITY_BINARY = '/usr/bin/security';
export const SITE_ORIGIN_ENV = 'ORON_SITE_ORIGIN';
export const SERVICE_TOKEN_ENV = 'ORON_SERVICE_TOKEN';
export const BRIDGE_ENTRYPOINT = new URL('./bridge.mjs', import.meta.url);
export const MAX_TOKEN_LENGTH = 4096;
/** Exit codes (sysexits): configuration/credential failures vs. a child that could not start. */
export const EXIT_CONFIG = 78;
export const EXIT_UNAVAILABLE = 69;

export class RunnerError extends Error {
  constructor(message, exitCode = EXIT_CONFIG) { super(message); this.name = 'RunnerError'; this.exitCode = exitCode; }
}

/** HTTPS *.chatgpt.site origin only: no credentials, port, path, query or fragment. */
export function validateSiteOrigin(value) {
  if (typeof value !== 'string' || value.length > 253 + 9) throw new RunnerError(`${SITE_ORIGIN_ENV} must be an https://*.chatgpt.site origin.`);
  const text = value.trim();
  let url;
  try { url = new URL(text); } catch { throw new RunnerError(`${SITE_ORIGIN_ENV} must be an https://*.chatgpt.site origin.`); }
  const host = url.hostname;
  const siteHost = host === 'chatgpt.site' || (host.endsWith('.chatgpt.site') && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.chatgpt\.site$/i.test(host));
  if (url.protocol !== 'https:' || !siteHost || url.username || url.password || url.port || url.search || url.hash || (url.pathname !== '/' ) || (text !== url.origin && text !== `${url.origin}/`)) {
    throw new RunnerError(`${SITE_ORIGIN_ENV} must be an https://*.chatgpt.site origin without port, credentials, path, query or fragment.`);
  }
  return url.origin;
}

/** One non-empty single-line token; `security -w` prints the secret followed by one newline. */
export function validateToken(raw) {
  if (typeof raw !== 'string') return null;
  const token = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  if (!token || token.length > MAX_TOKEN_LENGTH) return null;
  // Any remaining newline, carriage return or control character means a malformed item.
  if (/[\u0000-\u001f\u007f]/.test(token) || token !== token.trim()) return null;
  return token;
}

function describeSecurityExit(status) {
  if (status === 44) return 'The Keychain item was not found.';
  if (status === 36 || status === 51) return 'The Keychain is locked or user interaction is not allowed.';
  return `The Keychain lookup failed (security exit ${status}).`;
}

function signalExitCode(signal) {
  const number = osConstants.signals[signal];
  return Number.isInteger(number) ? 128 + number : 1;
}

/**
 * Build a runner with injectable process primitives (tests pass fakes; the CLI
 * passes nothing). Nothing here touches the Keychain or spawns until called.
 */
export function createRunner(deps = {}) {
  const {
    spawn = nodeSpawn,
    spawnSync = nodeSpawnSync,
    platform = process.platform,
    execPath = process.execPath,
    env = process.env,
    bridgePath = fileURLToPath(BRIDGE_ENTRYPOINT),
    onSignal = (signal, handler) => { process.on(signal, handler); },
    offSignal = (signal, handler) => { process.off(signal, handler); },
    stdio = 'inherit',
  } = deps;

  function readKeychainToken() {
    if (platform !== 'darwin') throw new RunnerError('The Keychain runner only runs on macOS.');
    const result = spawnSync(SECURITY_BINARY, ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin' }, timeout: 15_000, shell: false, windowsHide: true,
    });
    // stderr and error details may echo the lookup; only fixed, credential-free text leaves this function.
    if (result.error) throw new RunnerError('The Keychain lookup could not be started.');
    if (result.status !== 0) throw new RunnerError(describeSecurityExit(result.status));
    const token = validateToken(result.stdout);
    if (!token) throw new RunnerError('The Keychain item is empty or malformed (expected one single-line token).');
    return token;
  }

  /**
   * Start the bridge once with the Keychain token in its environment only; resolve
   * with the child's exit code (signal exits map to 128+n). SIGTERM/SIGINT received
   * by the runner are forwarded to the child; the runner never restarts it.
   */
  async function runBridge(options = {}) {
    const siteOrigin = validateSiteOrigin(options.siteOrigin ?? env[SITE_ORIGIN_ENV]);
    const token = readKeychainToken();
    const childEnv = { ...env, [SITE_ORIGIN_ENV]: siteOrigin, [SERVICE_TOKEN_ENV]: token };
    return new Promise((resolveRun, rejectRun) => {
      let child;
      try {
        child = spawn(execPath, [bridgePath, '--run'], { cwd: dirname(bridgePath), env: childEnv, stdio, shell: false, windowsHide: true });
      } catch {
        rejectRun(new RunnerError('The bridge process could not be started.', EXIT_UNAVAILABLE));
        return;
      }
      const handlers = ['SIGTERM', 'SIGINT'].map((signal) => {
        const handler = () => { try { child.kill(signal); } catch { /* already gone */ } };
        onSignal(signal, handler);
        return [signal, handler];
      });
      const cleanup = () => { for (const [signal, handler] of handlers) offSignal(signal, handler); };
      child.once('error', () => { cleanup(); rejectRun(new RunnerError('The bridge process could not be started.', EXIT_UNAVAILABLE)); });
      child.once('exit', (code, signal) => { cleanup(); resolveRun({ code: code ?? signalExitCode(signal), signal: signal ?? null }); });
    });
  }

  return { readKeychainToken, runBridge, validateSiteOrigin, validateToken };
}

/** CLI: `node keychain-runner.mjs` (no arguments). Exit code mirrors the bridge. */
export async function main(argv = process.argv.slice(2), deps = {}) {
  const stderr = deps.stderr ?? process.stderr;
  if (argv.length) { stderr.write('keychain-runner takes no arguments; set ORON_SITE_ORIGIN in the environment.\n'); return 64; }
  try {
    const { code } = await createRunner(deps).runBridge();
    return code;
  } catch (error) {
    stderr.write(`${error instanceof RunnerError ? error.message : 'The bridge runner failed.'}\n`);
    return error instanceof RunnerError ? error.exitCode : 1;
  }
}

const invokedDirectly = typeof process.argv[1] === 'string' && pathToFileURL(resolvePath(process.argv[1])).href === import.meta.url;
if (invokedDirectly) main().then((code) => { process.exitCode = code; });
