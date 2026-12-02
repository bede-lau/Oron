// The compiled candidate (`next build`, then separate `next start` processes) over synthetic transport only:
// a fake libSQL server for the store, a mock VM server wrapping the Site's fixture provider, and a scripted
// OpenAI-shaped endpoint. tests/intercept.mjs sends every outbound fetch to this file's local server, so no
// request leaves the machine. Synthetic owners; no browser, no real VM, no model. Run `npm run build` first.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as netServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { fixtureProvider } from '../../site/lib/oron/computer/adapters/fixture-provider.ts';
import { ownerRef, sign } from '../../site/lib/oron/computer/wire.ts';
import { PRODUCTS, START, ORIGIN, computerCall, fnCall, report, say } from '../../site/tests/computer-harness.mjs';
import { hranaPipeline } from './hrana.mjs';

const root = fileURLToPath(new URL('../', import.meta.url)), preload = fileURLToPath(new URL('./intercept.mjs', import.meta.url));
const SECRET = 'synthetic-executor-secret-0123456789abcdef', STORE_HOST = 'oron-computer-store.invalid', STORE_TOKEN = 'synthetic-store-token-0123456789abcdef', VM_HOST = 'mock-vm.invalid', MODEL_KEY = 'synthetic-model-key';
const freePort = () => new Promise((resolve, reject) => { const probe = netServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// --- synthetic services -------------------------------------------------------------------------------------
const sqlite = new DatabaseSync(':memory:'), vms = fixtureProvider({ products: PRODUCTS }), drivers = new Map(), seen = { model: [], store: [], vm: [], other: [] };
const jobs = new Map(); // job id -> { instruction, outer, inner }
const never = new AbortController().signal;
function model(body) {
  // The outer conversation starts with the job as JSON; the inner one names the owner's task in its text.
  let jobId = null;
  if (typeof body.input === 'string' && body.input.startsWith('{')) { const first = JSON.parse(body.input); jobId = first.job_id; jobs.set(jobId, { instruction: first.task, outer: 0, inner: 0 }); }
  else if (typeof body.previous_response_id === 'string') jobId = body.previous_response_id.split(':')[1];
  else jobId = [...jobs.entries()].reverse().find(([, job]) => String(body.input).includes(job.instruction))?.[0];
  const job = jobs.get(jobId); if (!job) return null;
  const inner = Array.isArray(body.tools) && body.tools.some(tool => tool.type === 'computer'), leaseId = `lease_${jobId}`;
  if (inner && /slow/.test(job.instruction)) return 'hang';
  const step = inner ? [[computerCall([{ type: 'screenshot' }])], [computerCall([{ type: 'click', button: 'left', x: 400, y: 220 }])], [report([{ title: PRODUCTS[0].title, price: PRODUCTS[0].price, url: `${ORIGIN}${PRODUCTS[0].path}` }])]][job.inner++]
    : [[fnCall('create_sandbox_vm', { job_id: jobId })], [fnCall('run_computer_task', { job_id: jobId, lease_id: leaseId, instruction: 'Open the first towel and note its price.' })], [fnCall('destroy_sandbox_vm', { job_id: jobId, lease_id: leaseId })], [say('Done')]][job.outer++];
  return step ? { id: `resp:${jobId}:${inner ? 'i' : 'o'}${job.inner + job.outer}`, output: step } : null;
}
async function vm(method, path, body) {
  const [, id, operation] = /^\/vm(?:\/([^/]+))?(?:\/(\w+))?$/.exec(path) ?? [];
  if (method === 'POST' && !id) { const driver = await vms.create(body, never); drivers.set(driver.externalId, driver); return { externalId: driver.externalId }; }
  if (method === 'GET' && !id) return { sandboxes: await vms.list(never) };
  if (method === 'DELETE') { await vms.destroy(id, never); drivers.delete(id); return {}; }
  const driver = drivers.get(id); if (!driver || !vms.alive().includes(id)) throw Error('The sandbox is gone.');
  if (operation === 'screenshot') return { png: Buffer.from(await driver.screenshot(never)).toString('base64') };
  if (operation === 'act') { await driver.act(body, never); return {}; }
  if (operation === 'location') return { url: await driver.guard.location(never) };
  if (operation === 'hit') return { target: await driver.guard.hitTest(body, never) };
  throw Error('unknown operation');
}
const server = createServer((request, response) => {
  const host = request.headers['x-fixture-host'] ?? '', chunks = [];
  request.on('data', chunk => chunks.push(chunk));
  request.on('end', async () => {
    const text = Buffer.concat(chunks).toString(), send = (status, data) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(data)); };
    try {
      if (host === STORE_HOST) { seen.store.push(request.headers.authorization); return request.headers.authorization === `Bearer ${STORE_TOKEN}` && request.url === '/v2/pipeline' ? send(200, hranaPipeline(sqlite, JSON.parse(text))) : send(401, {}); }
      if (host === 'api.openai.com') {
        seen.model.push({ authorization: request.headers.authorization, text });
        const answer = model(JSON.parse(text));
        if (answer === 'hang') return; // Never answers; the executor's abort closes the connection.
        return answer ? send(200, answer) : send(500, { error: { message: 'script exhausted' } });
      }
      if (host === VM_HOST) { seen.vm.push(`${request.method} ${request.url}`); return send(200, await vm(request.method, request.url, text ? JSON.parse(text) : undefined)); }
      seen.other.push(`${host}${request.url}`); send(404, {});
    } catch (error) { send(500, { error: String(error.message) }); }
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${server.address().port}`, children = [];
test.after(() => { for (const child of children) child.kill('SIGKILL'); server.closeAllConnections(); server.close(); });

// --- the candidate ------------------------------------------------------------------------------------------
const settings = { ORON_COMPUTER_EXECUTOR: 'vercel', COMPUTER_EXECUTOR_SECRET: SECRET, OPENAI_API_KEY: MODEL_KEY, OPENAI_COMPUTER_MODEL: 'synthetic-model', COMPUTER_ALLOWED_HOSTS: 'shop.example', COMPUTER_PROVIDER: 'fixture', ORON_COMPUTER_FIXTURE: '1', ORON_COMPUTER_FIXTURE_VM: `http://${VM_HOST}`, ORON_COMPUTER_STORE_URL: `https://${STORE_HOST}`, ORON_COMPUTER_STORE_TOKEN: STORE_TOKEN };
async function instance(env = settings) {
  assert.ok(existsSync(new URL('../.next/BUILD_ID', import.meta.url)), 'Run npm run build first.');
  const port = await freePort();
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', NODE_OPTIONS: `--import ${preload}`, SOCIAL_FIXTURE_ORIGIN: fixtureOrigin, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const item = { child, output: '' };
  child.stdout.on('data', chunk => { item.output += chunk; }); child.stderr.on('data', chunk => { item.output += chunk; });
  item.raw = (method, path, headers = {}, body) => new Promise((resolve, reject) => {
    const bytes = body === undefined ? undefined : Buffer.from(body);
    const outgoing = httpRequest({ host: '127.0.0.1', port, method, path, headers: { ...headers, ...(bytes ? { 'content-length': bytes.length } : {}) } }, incoming => { const parts = []; incoming.on('data', part => parts.push(part)); incoming.on('end', () => { const text = Buffer.concat(parts).toString(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: incoming.statusCode, text, json }); }); });
    outgoing.on('error', reject); outgoing.end(bytes);
  });
  item.signed = async (method, path, data, timestamp = String(Date.now())) => { const body = data === undefined ? '' : JSON.stringify(data); return { headers: { 'content-type': 'application/json', 'x-oron-timestamp': timestamp, 'x-oron-signature': await sign(SECRET, timestamp, method, path, body) }, body: body || undefined }; };
  item.call = async (method, path, data) => { const request = await item.signed(method, path, data); return item.raw(method, path, request.headers, request.body); };
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (child.exitCode !== null) throw Error(`next start exited:\n${item.output}`);
    try { await item.raw('GET', '/health'); return item; } catch { await pause(250); }
  }
  throw Error(`no answer:\n${item.output}`);
}
const alice = await ownerRef(SECRET, 'synthetic-owner-alice'), bob = await ownerRef(SECRET, 'synthetic-owner-bob');
const task = (instruction, key) => ({ instruction, startUrl: START, kind: 'shopping_discovery', ...(key ? { key } : {}) });
const jobOn = async (instance, owner, id) => (await instance.call('GET', `/job?id=${id}&owner=${owner}`)).json?.job;
async function until(instance, owner, id, done) { for (let attempt = 0; attempt < 200; attempt += 1) { const job = await jobOn(instance, owner, id); if (job && done(job)) return job; await pause(100); } throw Error('the job did not reach the expected state'); }
const one = await instance(), two = await instance();

test('default off, and nothing but the five paths is served', async () => {
  for (const change of [{ ORON_COMPUTER_EXECUTOR: '' }, { COMPUTER_EXECUTOR_SECRET: 'short' }, { ORON_COMPUTER_STORE_TOKEN: '' }, { ORON_COMPUTER_FIXTURE: '' }, { VERCEL_ENV: 'production' }]) {
    const off = await instance({ ...settings, ...change });
    for (const [method, path] of [['GET', '/health'], ['POST', '/jobs'], ['GET', '/jobs'], ['POST', '/reconcile']]) assert.equal((await off.call(method, path, method === 'POST' ? { owner: alice } : undefined)).status, 404, `${JSON.stringify(change)} ${path}`);
    off.child.kill('SIGKILL');
  }
  for (const path of ['/_next/image?url=%2Fx.png&w=64&q=75', '/_next/static/x.js', '/', '/favicon.ico', '/jobs/extra']) assert.equal((await one.raw('GET', path)).status, 404, path);
  assert.deepEqual((await one.raw('GET', '/health')).json, { ok: true });
  assert.equal((await one.raw('POST', '/jobs', { 'content-type': 'application/json' }, JSON.stringify({ owner: alice, input: task('Find a towel') }))).status, 401, 'unsigned');
});

test('a job submitted to one instance is run once and read from the other; a replayed request is refused everywhere', async () => {
  const before = vms.created.length, request = await one.signed('POST', '/jobs', { owner: alice, input: task('Find a cotton towel', 'compiled-key-0001') });
  const accepted = await one.raw('POST', '/jobs', request.headers, request.body);
  assert.equal(accepted.status, 202);
  const id = accepted.json.job.id;
  for (const instance of [one, two]) assert.equal((await instance.raw('POST', '/jobs', request.headers, request.body)).status, 401, 'the same signed request again');
  // Both instances are asked to reconcile while it runs: neither starts it a second time.
  await Promise.all([one.call('POST', '/reconcile', { owner: alice }), two.call('POST', '/reconcile', { owner: alice })]);
  const done = await until(two, alice, id, job => job.status === 'done');
  assert.deepEqual([done.result.leads.length, done.cleanup.status, done.provider], [1, 'released', 'fixture']);
  assert.equal(JSON.stringify(done).includes('fx_'), false, 'no provider handle in the owner view');
  assert.deepEqual([vms.created.length - before, vms.alive().length], [1, 0], 'one VM, destroyed');
  const repeat = await two.call('POST', '/jobs', { owner: alice, input: task('Find a cotton towel', 'compiled-key-0001') });
  assert.deepEqual([repeat.status, repeat.json.job.id], [200, id], 'the Site\'s retry is the same job');
  assert.equal((await two.call('GET', `/job?id=${id}&owner=${bob}`)).status, 404, 'another owner');
  assert.equal((await two.call('POST', '/cancel', { owner: bob, id })).status, 404);
});

test('cancel on another instance stops the run and destroys its VM', async () => {
  const before = vms.destroyed.length;
  const id = (await one.call('POST', '/jobs', { owner: alice, input: task('Find a slow towel') })).json.job.id;
  for (let attempt = 0; attempt < 100 && vms.alive().length === 0; attempt += 1) await pause(50);
  assert.equal(vms.alive().length, 1);
  assert.equal((await one.call('POST', '/jobs', { owner: alice, input: task('Another towel') })).status, 429, 'one active job per owner, whichever instance');
  assert.equal((await two.call('POST', '/cancel', { owner: alice, id })).status, 200);
  const ended = await until(two, alice, id, job => job.status === 'cancelled' && job.cleanup.status === 'released');
  assert.equal(ended.status, 'cancelled');
  assert.deepEqual([vms.alive().length, vms.destroyed.length - before], [0, 1]);
});

test('restart: an instance killed mid-run leaves its job to reconciliation, which fails it and destroys exactly its VM', { timeout: 90_000 }, async () => {
  const doomed = await instance(), created = vms.created.length;
  const id = (await doomed.call('POST', '/jobs', { owner: bob, input: task('Find a slow towel for bob') })).json.job.id;
  for (let attempt = 0; attempt < 100 && vms.alive().length === 0; attempt += 1) await pause(50);
  const [vmId] = vms.alive();
  doomed.child.kill('SIGKILL');
  // While the dead runner's claim is live nothing is touched.
  const early = await two.call('POST', '/reconcile', { owner: bob });
  assert.deepEqual([early.json, vms.alive(), (await jobOn(two, bob, id)).status], [{ destroyed: [], failed: [] }, [vmId], 'running']);
  const started = Date.now(); let outcome;
  for (;;) { outcome = (await (Date.now() % 2 ? one : two).call('POST', '/reconcile', { owner: bob })).json; if (outcome.destroyed.length || Date.now() - started > 60_000) break; await pause(2000); }
  assert.deepEqual(outcome, { destroyed: [vmId], failed: [] });
  assert.ok(Date.now() - started > 20_000, 'only after the claim expired on the store clock');
  const failed = await jobOn(one, bob, id);
  assert.deepEqual([failed.status, failed.error, failed.cleanup.status], ['failed', 'The executor stopped while this task was running.', 'released']);
  await two.call('POST', '/reconcile', { owner: bob }); await pause(500);
  assert.deepEqual([vms.created.length - created, vms.alive().length], [1, 0], 'never run again');
});

test('credentials stay where they belong', () => {
  assert.ok(seen.model.length > 0 && seen.model.every(call => call.authorization === `Bearer ${MODEL_KEY}` && !call.text.includes(SECRET) && !call.text.includes(STORE_TOKEN)));
  assert.ok(seen.store.length > 0 && seen.store.every(authorization => authorization === `Bearer ${STORE_TOKEN}`));
  assert.deepEqual(seen.other, []);
  for (const instance of [one, two]) for (const secret of [SECRET, STORE_TOKEN, MODEL_KEY]) assert.equal(instance.output.includes(secret), false);
  assert.deepEqual(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name), ['computer_jobs', 'computer_leases', 'computer_replay']);
});
