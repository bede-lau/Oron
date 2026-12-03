// Operator launch for a local acceptance run. Reads the private env file named by ORON_EXECUTOR_ENV (default
// ~/.oron/executor.env), refuses unsafe settings, prints which settings are present (never their values) and starts the service.
// Provider keys may stay out of the file: OPENAI_API_KEY from the environment, E2B_API_KEY from the environment or the macOS login Keychain.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { localSettings } from './local-secrets.mjs';

const here = dirname(fileURLToPath(import.meta.url)), repo = resolve(here, '..');
const file = resolve(process.env.ORON_EXECUTOR_ENV ?? join(homedir(), '.oron/executor.env'));
const stop = message => { console.error(`Not starting: ${message}`); process.exit(1); };
if (!existsSync(file)) stop(`${file} does not exist. Copy local.env.example there and fill it in.`);
if (file.startsWith(repo + sep)) stop('the env file must live outside the repository.');
if (process.platform !== 'win32' && (statSync(file).mode & 0o077)) stop(`${file} is readable by other users. Run: chmod 600 ${file}`);
const { env, source } = localSettings({ fileEnv: parseEnv(readFileSync(file, 'utf8')) });
const loopback = value => { try { return ['127.0.0.1', 'localhost'].includes(new URL(value).hostname); } catch { return false; } };
if ((env.HOST ?? '127.0.0.1') !== '127.0.0.1' || (env.HANDOFF_HOST ?? '127.0.0.1') !== '127.0.0.1') stop('local acceptance listens on 127.0.0.1 only.');
if (env.COMPUTER_HANDOFF === 'on' && !loopback(env.COMPUTER_HANDOFF_URL ?? '')) stop('COMPUTER_HANDOFF_URL must be a loopback address for local acceptance.');
for (const name of ['COMPUTER_ASSET_HOSTS', 'COMPUTER_HANDOFF_SIGNIN_HOSTS', 'COMPUTER_HANDOFF_CHECKOUT_HOSTS']) if (/\*/.test(env[name] ?? '')) stop(`${name} must list exact hosts, no wildcard.`);
const names = ['COMPUTER_EXECUTOR_SECRET', 'OPENAI_API_KEY', 'OPENAI_COMPUTER_MODEL', 'E2B_API_KEY', 'COMPUTER_ALLOWED_HOSTS', 'COMPUTER_HANDOFF', 'COMPUTER_HANDOFF_URL'];
console.log(names.map(name => `${name}: ${env[name] ? (/KEY|SECRET/.test(name) ? `set (${source[name]})` : env[name]) : 'missing'}`).join('\n'));
console.log('Boundary: Oron never signs in, pays or orders. Sandbox time is billed by E2B and model calls by OpenAI on your own accounts.');
const absent = names.slice(0, 5).filter(name => !env[name]);
if (process.argv.includes('--check')) process.exit(absent.length ? 1 : 0);
if (absent.length) stop(`missing ${absent.join(', ')}.`);
const child = spawn(process.execPath, ['server.ts'], { cwd: here, env: { ...process.env, ...env }, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', code => process.exit(code ?? 1));
