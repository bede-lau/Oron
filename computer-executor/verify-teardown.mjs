// Independent check after a run: asks E2B directly which sandboxes carrying this deployment's tag still exist.
// It does not go through the executor service or its records. Prints ids and start times only, never the key.
// Usage: npm run verify:teardown                        exit 0 when none remain, 2 when some do
//        npm run verify:teardown -- --lease lease_cj_…  only that job's lease (the id in the service's `lease_active` line)
//        npm run verify:teardown -- --sandbox <id>      also asks E2B for that exact sandbox; absent only on "not found"
//        npm run verify:teardown -- --kill              also kills what it found, then lists again
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { localSettings } from './local-secrets.mjs';

const file = resolve(process.env.ORON_EXECUTOR_ENV ?? join(homedir(), '.oron/executor.env'));
const { env } = localSettings({ fileEnv: existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {} });
if (!env.E2B_API_KEY) { console.error('E2B_API_KEY is not in the environment, the env file or the login Keychain.'); process.exit(1); }
const option = name => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1] ?? ''; };
const lease = option('--lease'), sandbox = option('--sandbox');
if (lease !== null && !/^lease_[A-Za-z0-9_]{4,80}$/.test(lease)) { console.error('--lease needs a lease id such as lease_cj_…'); process.exit(1); }
if (sandbox !== null && !/^[A-Za-z0-9_-]{6,80}$/.test(sandbox)) { console.error('--sandbox needs an E2B sandbox id.'); process.exit(1); }
const { Sandbox, SandboxNotFoundError } = await import('@e2b/desktop'), tag = 'oron-computer', connection = { apiKey: env.E2B_API_KEY, requestTimeoutMs: 8_000 };
const listed = async () => {
  const found = [], pages = Sandbox.list({ ...connection, query: { metadata: { oron: tag, ...(lease ? { oron_lease: lease } : {}) } } });
  while (pages.hasNext) found.push(...await pages.nextItems());
  return found.filter(item => item.metadata?.oron === tag && (!lease || item.metadata?.oron_lease === lease));
};
// Fails closed: anything other than the provider's own "not found" counts as still present.
const exact = async () => { try { await Sandbox.getInfo(sandbox, connection); return 'present'; } catch (error) { return error instanceof SandboxNotFoundError ? 'not_found' : 'unknown'; } };
let left = await listed();
if (left.length && process.argv.includes('--kill')) { for (const item of left) await Sandbox.kill(item.sandboxId, connection); left = await listed(); }
const lookup = sandbox ? await exact() : null;
console.log(JSON.stringify({ tag, ...(lease ? { lease } : {}), remaining: left.map(item => ({ id: item.sandboxId, lease: item.metadata?.oron_lease ?? null, startedAt: item.startedAt })), ...(sandbox ? { sandbox, lookup } : {}) }, null, 1));
process.exit(left.length || (lookup && lookup !== 'not_found') ? 2 : 0);
