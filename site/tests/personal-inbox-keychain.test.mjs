import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync as realSpawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BRIDGE_ENTRYPOINT, EXIT_CONFIG, EXIT_UNAVAILABLE, KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE, RunnerError, SECURITY_BINARY,
  SERVICE_TOKEN_ENV, SITE_ORIGIN_ENV, createRunner, main, validateSiteOrigin, validateToken,
} from '../scripts/personal-inbox-bridge/keychain-runner.mjs';

const TOKEN = 'svc_live_0123456789abcdefABCDEF';
const ORIGIN = 'https://oron-demo.chatgpt.site';
const bridgePath = fileURLToPath(BRIDGE_ENTRYPOINT);

function fakeChild() {
  const child = new EventEmitter();
  child.kills = [];
  child.kill = (signal) => { child.kills.push(signal); return true; };
  return child;
}
function harness({ security = { status: 0, stdout: `${TOKEN}\n`, stderr: '' }, platform = 'darwin', env = { [SITE_ORIGIN_ENV]: ORIGIN, HOME: '/Users/owner', PATH: '/usr/bin' } } = {}) {
  const calls = { spawnSync: [], spawn: [] };
  const signals = new Map();
  const child = fakeChild();
  const stderrWrites = [];
  const runner = createRunner({
    platform,
    execPath: '/opt/node/bin/node',
    env,
    spawnSync: (file, args, options) => { calls.spawnSync.push({ file, args, options }); return security; },
    spawn: (file, args, options) => { calls.spawn.push({ file, args, options }); return child; },
    onSignal: (signal, handler) => { signals.set(signal, handler); },
    offSignal: (signal) => { signals.delete(signal); },
    stdio: 'ignore',
  });
  return { runner, calls, signals, child, env, stderr: { write: (text) => { stderrWrites.push(text); } }, stderrWrites };
}
const serialized = (value) => JSON.stringify(value);

test('importing the module has no side effects (no Keychain read, no spawn, no output)', () => {
  const runnerUrl = new URL('../scripts/personal-inbox-bridge/keychain-runner.mjs', import.meta.url).href;
  const probe = realSpawnSync(process.execPath, ['--input-type=module', '-e', `import ${JSON.stringify(runnerUrl)}; console.log('imported');`], { encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 20_000 });
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(probe.stdout.trim(), 'imported');
  assert.equal(probe.stderr, '');
});

test('loads the existing Keychain item and starts the bridge with the token only in the child environment', async () => {
  const h = harness();
  const run = h.runner.runBridge();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.calls.spawnSync.map((c) => [c.file, c.args]), [[SECURITY_BINARY, ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w']]]);
  assert.deepEqual(h.calls.spawnSync[0].options.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(h.calls.spawnSync[0].options.shell, false);
  assert.equal(h.calls.spawn.length, 1);
  const [{ file, args, options }] = h.calls.spawn;
  assert.equal(file, '/opt/node/bin/node');
  assert.deepEqual(args, [bridgePath, '--run']);
  assert.equal(options.cwd, dirname(bridgePath));
  assert.equal(options.shell, false);
  assert.equal(options.env[SERVICE_TOKEN_ENV], TOKEN);
  assert.equal(options.env[SITE_ORIGIN_ENV], ORIGIN);
  assert.equal(options.env.HOME, '/Users/owner', 'normal environment is inherited');
  assert.ok(!serialized(args).includes(TOKEN), 'token never in argv');
  assert.equal(h.env[SERVICE_TOKEN_ENV], undefined, 'parent environment is not mutated');
  h.child.emit('exit', 0, null);
  assert.deepEqual(await run, { code: 0, signal: null });
  assert.ok(!h.stderrWrites.join('').includes(TOKEN));
});

test('a missing, locked or unstartable Keychain lookup fails closed without echoing security output and without any fallback token', async () => {
  for (const security of [
    { status: 44, stdout: '', stderr: 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.' },
    { status: 36, stdout: '', stderr: 'security: SecKeychainItemCopyContent: User interaction is not allowed.' },
    { status: 51, stdout: '', stderr: 'User interaction is not allowed. secret-looking-text' },
    { status: null, stdout: '', stderr: '', error: new Error('spawnSync /usr/bin/security ENOENT') },
  ]) {
    const h = harness({ security, env: { [SITE_ORIGIN_ENV]: ORIGIN, [SERVICE_TOKEN_ENV]: 'leaked-env-token' } });
    await assert.rejects(h.runner.runBridge(), (error) => error instanceof RunnerError && error.exitCode === EXIT_CONFIG && !/secret-looking|SecKeychain|ENOENT|leaked/.test(error.message));
    assert.equal(h.calls.spawn.length, 0, 'the bridge never starts without a Keychain token');
  }
});

test('malformed Keychain items are rejected: empty, CRLF, multi-line, control characters, oversized', () => {
  assert.equal(validateToken(`${TOKEN}\n`), TOKEN);
  assert.equal(validateToken(TOKEN), TOKEN);
  for (const raw of ['', '\n', `${TOKEN}\r\n`, `${TOKEN}\n\n`, 'a\nb\n', ` ${TOKEN}\n`, `${TOKEN}\t\n`, 'x'.repeat(4097) + '\n', undefined, 42]) {
    assert.equal(validateToken(raw), null, String(raw).slice(0, 40));
  }
  const h = harness({ security: { status: 0, stdout: `${TOKEN}\r\n`, stderr: '' } });
  return assert.rejects(h.runner.runBridge(), /empty or malformed/).then(() => assert.equal(h.calls.spawn.length, 0));
});

test('refuses to run on non-macOS before touching the Keychain', async () => {
  const h = harness({ platform: 'linux' });
  await assert.rejects(h.runner.runBridge(), /only runs on macOS/);
  assert.equal(h.calls.spawnSync.length, 0);
  assert.equal(h.calls.spawn.length, 0);
});

test('site origin must be an exact https://*.chatgpt.site origin; invalid origins fail before any Keychain read', async () => {
  assert.equal(validateSiteOrigin(ORIGIN), ORIGIN);
  assert.equal(validateSiteOrigin(`${ORIGIN}/`), ORIGIN);
  assert.equal(validateSiteOrigin(' https://chatgpt.site '), 'https://chatgpt.site');
  for (const bad of ['http://oron-demo.chatgpt.site', 'https://oron-demo.chatgpt.site:8443', 'https://user:pw@oron-demo.chatgpt.site', 'https://oron-demo.chatgpt.site/api', 'https://oron-demo.chatgpt.site/?x=1', 'https://oron-demo.chatgpt.site/#frag', 'https://oron-demo.chatgpt.site.evil.com', 'https://evil.com/chatgpt.site', 'https://chatgpt.site.', 'ftp://oron-demo.chatgpt.site', 'oron-demo.chatgpt.site', '', undefined, 7]) {
    assert.throws(() => validateSiteOrigin(bad), RunnerError, String(bad));
    const h = harness({ env: { [SITE_ORIGIN_ENV]: bad } });
    await assert.rejects(h.runner.runBridge(), RunnerError);
    assert.equal(h.calls.spawnSync.length, 0, `no Keychain read for ${String(bad)}`);
  }
});

test('SIGTERM and SIGINT are forwarded to the bridge, handlers are released, and the child exit code or signal is preserved', async () => {
  const h = harness();
  const run = h.runner.runBridge();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([...h.signals.keys()].sort(), ['SIGINT', 'SIGTERM']);
  h.signals.get('SIGTERM')();
  h.signals.get('SIGINT')();
  assert.deepEqual(h.child.kills, ['SIGTERM', 'SIGINT']);
  h.child.emit('exit', 3, null);
  assert.deepEqual(await run, { code: 3, signal: null });
  assert.equal(h.signals.size, 0, 'signal handlers removed after exit');

  const killed = harness();
  const runKilled = killed.runner.runBridge();
  await new Promise((r) => setImmediate(r));
  killed.child.emit('exit', null, 'SIGTERM');
  assert.deepEqual(await runKilled, { code: 143, signal: 'SIGTERM' });

  const broken = harness();
  const runBroken = broken.runner.runBridge();
  await new Promise((r) => setImmediate(r));
  broken.child.emit('error', new Error('spawn EACCES /opt/node/bin/node'));
  await assert.rejects(runBroken, (error) => error instanceof RunnerError && error.exitCode === EXIT_UNAVAILABLE && !/EACCES/.test(error.message));
  assert.equal(broken.signals.size, 0);
});

test('main() mirrors the bridge exit code, reports fixed messages only, and takes no arguments', async () => {
  const h = harness();
  const pending = main([], { platform: 'darwin', execPath: '/opt/node/bin/node', env: h.env, spawnSync: () => ({ status: 0, stdout: `${TOKEN}\n`, stderr: '' }), spawn: () => h.child, onSignal: () => {}, offSignal: () => {}, stdio: 'ignore', stderr: h.stderr });
  await new Promise((r) => setImmediate(r));
  h.child.emit('exit', 7, null);
  assert.equal(await pending, 7);
  assert.deepEqual(h.stderrWrites, []);
  assert.equal(await main(['--token', TOKEN], { stderr: h.stderr }), 64);
  assert.equal(await main([], { platform: 'darwin', env: { [SITE_ORIGIN_ENV]: ORIGIN }, spawnSync: () => ({ status: 44, stdout: '', stderr: 'raw-security-stderr' }), stderr: h.stderr }), EXIT_CONFIG);
  assert.ok(h.stderrWrites.every((line) => !line.includes(TOKEN) && !line.includes('raw-security-stderr')));
  assert.match(h.stderrWrites.at(-1), /Keychain item was not found/);
});
