import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

/* Operator launch for local acceptance. Synthetic values only: no provider is contacted and no Keychain is read. */
const executor = resolve(import.meta.dirname, '../../computer-executor');
type Settings = (options: { fileEnv?: Record<string, string>; processEnv?: Record<string, string | undefined>; platform?: string; readKeychain?: () => string }) => { env: Record<string, string>; source: Record<string, string> };

test('local settings: keys come from the environment or the Keychain, and an empty file line never blanks one', async () => {
  const { localSettings } = await import(join(executor, 'local-secrets.mjs')) as { localSettings: Settings };
  const never = () => { throw new Error('the Keychain must not be read'); };
  const fromEnv = localSettings({ fileEnv: { OPENAI_API_KEY: '', E2B_API_KEY: '', COMPUTER_ALLOWED_HOSTS: 'www.temu.com' }, processEnv: { OPENAI_API_KEY: 'openai-synthetic', E2B_API_KEY: 'e2b-synthetic', UNRELATED: 'x' }, platform: 'darwin', readKeychain: never });
  assert.deepEqual(fromEnv.env, { COMPUTER_ALLOWED_HOSTS: 'www.temu.com', OPENAI_API_KEY: 'openai-synthetic', E2B_API_KEY: 'e2b-synthetic' });
  assert.deepEqual(fromEnv.source, { COMPUTER_ALLOWED_HOSTS: 'file', OPENAI_API_KEY: 'environment', E2B_API_KEY: 'environment' });
  const fromKeychain = localSettings({ fileEnv: {}, processEnv: { OPENAI_API_KEY: 'openai-synthetic' }, platform: 'darwin', readKeychain: () => 'e2b-keychain-synthetic' });
  assert.equal(fromKeychain.env.E2B_API_KEY, 'e2b-keychain-synthetic'); assert.equal(fromKeychain.source.E2B_API_KEY, 'keychain');
  // Off macOS the Keychain is never asked; a locked or missing item leaves the key missing rather than failing open.
  assert.equal(localSettings({ processEnv: {}, platform: 'linux', readKeychain: never }).env.E2B_API_KEY, undefined);
  assert.equal(localSettings({ processEnv: {}, platform: 'darwin', readKeychain: () => { throw new Error('locked'); } }).env.E2B_API_KEY, undefined);
});

test('start-local --check: reports sources without values, refuses non-loopback and wildcard settings, and fails on a missing key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oron-launch-'));
  try {
    const run = (lines: string[], extra: Record<string, string> = {}) => {
      const file = join(dir, 'executor.env'); writeFileSync(file, lines.join('\n')); chmodSync(file, 0o600);
      const { PATH, HOME } = process.env;
      return spawnSync(process.execPath, [join(executor, 'start-local.mjs'), '--check'], { encoding: 'utf8', env: { PATH, HOME, NODE_ENV: 'test', ORON_EXECUTOR_ENV: file, ...extra } });
    };
    const base = ['COMPUTER_EXECUTOR_SECRET=' + 's'.repeat(40), 'OPENAI_API_KEY=', 'E2B_API_KEY=', 'OPENAI_COMPUTER_MODEL=model-x', 'COMPUTER_ALLOWED_HOSTS=www.temu.com', 'COMPUTER_HANDOFF=on', 'COMPUTER_HANDOFF_URL=http://127.0.0.1:8788', 'COMPUTER_HANDOFF_SIGNIN_HOSTS={"www.temu.com":[]}'];
    const keys = { OPENAI_API_KEY: 'openai-synthetic-value', E2B_API_KEY: 'e2b-synthetic-value' };
    const ok = run(base, keys);
    assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /OPENAI_API_KEY: set \(environment\)/); assert.match(ok.stdout, /E2B_API_KEY: set \(environment\)/);
    assert.doesNotMatch(ok.stdout + ok.stderr, /synthetic-value|ssssssss/);
    if (process.platform !== 'darwin') { const missing = run(base, { OPENAI_API_KEY: keys.OPENAI_API_KEY }); assert.equal(missing.status, 1); assert.match(missing.stdout, /E2B_API_KEY: missing/); }
    assert.match(run([...base.slice(0, 6), 'COMPUTER_HANDOFF_URL=https://relay.example'], keys).stderr, /loopback/);
    assert.match(run([...base, 'HOST=0.0.0.0'], keys).stderr, /127\.0\.0\.1 only/);
    assert.match(run([...base, 'COMPUTER_ASSET_HOSTS={"www.temu.com":["*.kwcdn.com"]}'], keys).stderr, /no wildcard/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
