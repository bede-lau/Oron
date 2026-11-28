// Independent check after a run: asks E2B directly which sandboxes carrying this deployment's tag still exist.
// It does not go through the executor service or its records. Prints ids and start times only, never the key.
// Usage: npm run verify:teardown            exit 0 when none remain, 2 when some do
//        npm run verify:teardown -- --kill  also kills what it found, then lists again
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

const file = resolve(process.env.ORON_EXECUTOR_ENV ?? join(homedir(), '.oron/executor.env'));
const env = { ...(existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}), ...process.env };
if (!env.E2B_API_KEY) { console.error('E2B_API_KEY is not set in the env file or the environment.'); process.exit(1); }
const { Sandbox } = await import('@e2b/desktop'), tag = env.COMPUTER_TAG ?? 'oron-computer', apiKey = env.E2B_API_KEY;
const listed = async () => { const found = [], pages = Sandbox.list({ apiKey, query: { metadata: { oron: tag } } }); while (pages.hasNext) found.push(...await pages.nextItems()); return found.filter(item => item.metadata?.oron === tag); };
let left = await listed();
if (left.length && process.argv.includes('--kill')) { for (const item of left) await Sandbox.kill(item.sandboxId, { apiKey }); left = await listed(); }
console.log(JSON.stringify({ tag, remaining: left.map(item => ({ id: item.sandboxId, startedAt: item.startedAt })) }, null, 1));
process.exit(left.length ? 2 : 0);
