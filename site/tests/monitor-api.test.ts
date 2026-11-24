import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';

const environment: Data = {
  OPENAI_API_KEY: 'fixture-openai-key',
  OPENAI_MODEL_DEFAULT: 'gpt-6-luna',
  SITE_OWNER_PRIVATE: 'true',
  SERVICE_TICKS_ENABLED: 'true',
  TELEGRAM_BOT_TOKEN: '12345:abcdefghijklmnopqrstuvwxyz',
};
const user: { userId: string } = { userId: 'owner' };
(globalThis as unknown as Data).__oronMonitorApiEnv = environment;
(globalThis as unknown as Data).__oronMonitorApiUser = user;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-monitor-api:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-monitor-api:identity', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-monitor-api:env') return { format: 'module', source: 'export const env=globalThis.__oronMonitorApiEnv;export const waitUntil=(promise)=>{void promise;};', shortCircuit: true };
    if (url === 'oron-monitor-api:identity') return { format: 'module', source: 'export const getChatGPTUser=async()=>globalThis.__oronMonitorApiUser;', shortCircuit: true };
    return next(url, context);
  },
});

type Statement = {
  bind: (...values: SQLInputValue[]) => Statement;
  first: <T>() => Promise<T | null>;
  all: <T>() => Promise<{ results: T[] }>;
  run: () => Promise<{ meta: { changes: number } }>;
};
function fixture(t: { after: (callback: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
  t.after(() => sqlite.close());
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async <T,>() => (sqlite.prepare(sql).get(...values) as T | undefined) ?? null,
    all: async <T,>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  environment.DB = { prepare, batch: async (statements: Statement[]) => {
    sqlite.exec('BEGIN');
    try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('owner', 'owner', Date.now());
  const originalFetch = globalThis.fetch;
  const originalUser = user.userId;
  t.after(() => { globalThis.fetch = originalFetch; user.userId = originalUser; });
  globalThis.fetch = (async () => { throw new Error('Unexpected network request in this fixture.'); }) as typeof fetch;
  return {
    sqlite,
    insert(id: string, kind: string, data: unknown, owner = 'owner', createdAt = Date.now()) {
      sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id, owner, kind, JSON.stringify(data), createdAt, createdAt);
    },
  };
}

const { GET: apiGet, POST: apiPost } = await import('../app/api/[...path]/route.ts');
function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return apiPost(new Request(`https://oron.test/api/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }));
}

function topicWatch(id: string, sourceId: string, status = 'active') {
  return { title: 'Student startup news', kind: 'watch', condition: 'topic_watch', query: 'student startup news', sourceId, intervalMinutes: 360, status, monitorState: 'watching', dueAt: Date.now() + 86_400_000 };
}

test('Check now is owner- and same-origin protected and validates its digest option and watch ID', async t => {
  const { insert } = fixture(t);
  insert('watch-stopped', 'watch', topicWatch('watch-stopped', 'source', 'stopped'));
  assert.equal((await post('followups/watch-stopped/check', { sendDigest: true }, { origin: 'https://evil.test' })).status, 403);
  user.userId = 'other-owner';
  assert.equal((await post('followups/watch-stopped/check', { sendDigest: true })).status, 403);
  user.userId = 'owner';
  assert.equal((await post('followups/watch-stopped/check', { sendDigest: 'yes' })).status, 400);
  assert.equal((await post('followups/%E0%A4%A/check', { sendDigest: true })).status, 400);
});

test('Check now does not run a stopped or deleted public watch and makes no provider request', async t => {
  const { insert } = fixture(t);
  let fetches = 0;
  globalThis.fetch = (async () => { fetches++; throw new Error('unexpected request'); }) as typeof fetch;
  insert('watch-stopped', 'watch', topicWatch('watch-stopped', 'source', 'stopped'));
  const stopped = await (await post('followups/watch-stopped/check', { sendDigest: true })).json() as Data;
  const deleted = await (await post('followups/watch-deleted/check', { sendDigest: true })).json() as Data;
  assert.equal(stopped.checked, false);
  assert.equal(deleted.checked, false);
  assert.equal(fetches, 0);
});

test('Check now sends an explicitly requested current search-cited digest to Telegram', async t => {
  const { insert, sqlite } = fixture(t);
  const owner = 'owner';
  const sourceId = 'public-source';
  const watchId = 'watch-current-digest';
  const createdAt = Date.now() - 3 * 24 * 60 * 60_000;
  insert(sourceId, 'source', {
    provider: 'web-search-watch', status: 'ready', accessStatus: 'available', revision: 1,
    url: 'https://api.openai.com/v1/responses', title: 'Public search: student startup news',
    query: 'student startup news',
    content: JSON.stringify({ items: [], checkedAt: createdAt, query: 'student startup news', coverage: 'Public web search.' }),
  });
  insert(watchId, 'watch', topicWatch(watchId, sourceId), owner, createdAt);
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('settings:owner', JSON.stringify({ telegramChatId: '1000' }), Date.now());

  const articleUrl = 'https://news.example.org/student-startup-launch';
  const articleTitle = 'Student startup launches a new app';
  const published = new Date(createdAt + 2 * 24 * 60 * 60_000);
  const publishedIso = published.toISOString().slice(0,10);
  const evidenceText = 'Published ' + new Intl.DateTimeFormat('en-GB', {day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(published) + '.';
  const claim = articleTitle + '. ' + evidenceText;
  const payloads: Data[] = [];
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(`${url.hostname}${url.pathname}`);
    if (url.hostname === 'api.openai.com') {
      const body = JSON.parse(String(init?.body || '{}')) as Data;
      assert.equal((body.text as Data | undefined)?.format?.name, 'public_watch_search_items');
      const fact = (value: unknown, evidenceText: string) => ({ value, evidenceText });
      const item = {
        sourceUrl: articleUrl, title: articleTitle, summary: claim,
        publishedAt: fact(publishedIso, evidenceText), updatedAt: null, eventDate: null,
        location: null, price: null, availability: null, variant: null, unknowns: [], conflictingFacts: false,
      };
      return Response.json({ status: 'completed', model: 'gpt-6-luna', usage: { input_tokens: 200, output_tokens: 100 }, output: [
        { type: 'web_search_call', action: { sources: [{ url: articleUrl, title: articleTitle }] } },
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ items: [item] }) }] },
      ] });
    }
    if (url.hostname === 'api.telegram.org') {
      payloads.push(JSON.parse(String(init?.body || '{}')) as Data);
      return Response.json({ ok: true, result: { message_id: payloads.length } });
    }
    throw new Error(`Unexpected host: ${url.hostname}`);
  }) as typeof fetch;

  const response = await post(`followups/${watchId}/check`, { sendDigest: true });
  assert.equal(response.status, 200);
  const result = await response.json() as Data;
  assert.equal(result.checked, true, JSON.stringify({ result, requests, storedSource: sqlite.prepare('SELECT data FROM records WHERE id=?').get(sourceId) }));
  assert.equal(result.notified, true, JSON.stringify({ result, requests }));
  assert.equal(result.matchCount, 1);
  assert.equal(payloads.length, 1);
  assert.match(String(payloads[0]?.text), /Current matches for your watch/);
  assert.match(String(payloads[0]?.text), /search-summary claims, not direct page verification/);
  assert.equal((await sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`monitor-fetch:${watchId}`)), undefined, 'the check lease is released');
});

test('private service watch tick records only monitor state and is separately gated', async t => {
  const { sqlite } = fixture(t);
  environment.SITE_OWNER_PRIVATE = 'false';
  assert.equal((await post('service/watches', {})).status, 403);
  environment.SITE_OWNER_PRIVATE = 'true';
  const response = await post('service/watches', {});
  assert.equal(response.status, 200);
  const result = await response.json() as Data;
  assert.deepEqual(result.result, { checked: 0, notified: 0 });
  const last = JSON.parse(String(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('last-public-watch-tick:owner')?.value)) as Data;
  assert.equal(typeof last.startedAt, 'number');
  assert.equal(typeof last.completedAt, 'number');
  assert.deepEqual(last.result, { checked: 0, notified: 0 });
  assert.equal(last.error, null);
  assert.equal(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('last-service-tick:owner'), undefined);
  assert.equal(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('automation-sync-cursor:owner'), undefined);
});

test('MCP watch check records an isolated tick receipt and status exposes counts without result bodies', async t => {
  const { sqlite } = fixture(t);
  const { POST: mcpPost } = await import('../app/mcp/route.ts');
  const call = (name: string, extraHeaders: Record<string,string> = {}) => mcpPost(new Request('https://oron.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
  }));

  environment.SERVICE_TICKS_ENABLED = 'false';
  assert.equal((await call('oron_check_watches')).status, 403, 'the MCP tool uses the isolated service guard');
  environment.SERVICE_TICKS_ENABLED = 'true';
  const response = await call('oron_check_watches');
  assert.equal(response.status, 200);
  const payload = await response.json() as Data;
  const receipt = payload.result?.structuredContent as Data;
  assert.equal(typeof receipt.startedAt, 'number');
  assert.equal(typeof receipt.completedAt, 'number');
  assert.deepEqual(receipt.result, { checked: 0, notified: 0 });
  assert.equal(receipt.error, null);
  assert.deepEqual(JSON.parse(String(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('last-public-watch-tick:owner')?.value)), receipt);
  assert.equal(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('last-service-tick:owner'), undefined, 'no broad owner tick ran');
  assert.equal(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('automation-sync-cursor:owner'), undefined, 'no connected-source refresh ran');

  sqlite.prepare('INSERT INTO keys VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').run(
    'last-public-watch-tick:owner', JSON.stringify({ startedAt: 10, completedAt: 20, result: { checked: 3, notified: 1, privateBody: 'fixture source body' }, error: null }), Date.now(),
  );
  const statusResponse = await call('oron_status');
  const statusPayload = await statusResponse.json() as Data;
  const status = statusPayload.result?.structuredContent as Data;
  assert.deepEqual(status.lastPublicWatchTick, { startedAt: 10, completedAt: 20, checked: 3, notified: 1, error: null });
  assert.doesNotMatch(JSON.stringify(status), /fixture source body/);
});

test('MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-16T04:00:00Z'));
  const { sqlite, insert } = fixture(t);
  const { POST: mcpPost } = await import('../app/mcp/route.ts');
  const call = (name: string, extraHeaders: Record<string,string> = {}) => mcpPost(new Request('https://oron.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
  }));
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('settings:owner', JSON.stringify({ telegramChatId: '1000', telegramUserId: '1000', timeZone: 'Europe/London' }), Date.now());
  environment.SERVICE_TICKS_ENABLED = 'false';
  assert.equal((await call('oron_check_goals')).status, 403, 'the scoped tool respects private service access');
  environment.SERVICE_TICKS_ENABLED = 'true';
  const created = await (await post('goals', { title: 'Study', nextStep: 'Read a page', tone: 'gentle', timeZone: 'Asia/Tokyo', schedule: { type: 'daily', time: '09:00' } })).json() as Data;
  const linkedJob = sqlite.prepare('SELECT data FROM records WHERE id=?').get(created.jobId) as { data: string };
  const job = JSON.parse(linkedJob.data) as Data;job.nextRunAt = Date.now() - 1;
  sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(job), created.jobId);
  insert('unrelated-due-reminder', 'job', { title: 'Do not run', action: { type: 'reminder', text: 'unrelated' }, schedule: { type: 'daily', time: '09:00' }, timeZone: 'UTC', respectQuietHours: true, missedPolicy: 'catch_up_once', source: 'web', status: 'active', nextRunAt: Date.now() - 1, runCount: 0 });
  let telegramSends = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('api.telegram.org')) return Response.json({ ok: true, result: { message_id: ++telegramSends } });
    throw new Error(`Unexpected network request: ${String(input)}`);
  }) as typeof fetch;
  const response = await call('oron_check_goals', {'x-oron-source-path':'/api/scheduler/tick','x-oron-automation-id':'Automation_forged','x-oron-run-id':'forged-run'});assert.equal(response.status, 200);
  const payload = await response.json() as Data;const receipt = payload.result?.structuredContent as Data;
  assert.equal(receipt.result.sent, 1);assert.equal(receipt.error, null);assert.equal(telegramSends, 1);
  assert.deepEqual(JSON.parse(String(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('last-goal-tick:owner')?.value)), receipt);
  assert.equal(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('last-service-tick:owner'), undefined, 'the broad owner tick did not run');
  assert.equal(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('automation-sync-cursor:owner'), undefined, 'no connected-source refresh ran');
  assert.equal(sqlite.prepare("SELECT id FROM records WHERE kind='job-run' AND json_extract(data,'$.jobId')='unrelated-due-reminder'").get(), undefined, 'the unrelated reminder was untouched');
  const goalsPayload=await (await apiGet(new Request('https://oron.test/api/goals'))).json() as Data;
  const checkin=((goalsPayload.goals as Data[]).find(item=>item.id===created.id)?.lastCheckin) as Data;
  assert.equal(checkin.sourcePath,'/mcp/tools/call#oron_check_goals','untrusted headers cannot impersonate the scheduler ingress');
  assert.match(String(checkin.runId),/^[0-9a-f-]{36}$/i);

  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ startedAt: 10, completedAt: 20, result: { due: 1, sent: 1, privateBody: 'check-in text' }, error: null }), 'last-goal-tick:owner');
  const statusPayload = await (await call('oron_status')).json() as Data;const status = statusPayload.result?.structuredContent as Data;
  assert.deepEqual(status.lastGoalTick, { startedAt: 10, completedAt: 20, due: 1, sent: 1, failed: null, uncertain: null, skipped: null, deferred: null, error: null });
  assert.doesNotMatch(JSON.stringify(status), /check-in text/);
});

test('goal-only HTTP service attribution is fixed by its route and ignores caller-supplied source headers',async t=>{
 const {sqlite}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('settings:owner',JSON.stringify({telegramChatId:'1000',telegramUserId:'1000',timeZone:'Europe/London',quietHours:{start:'23:00',end:'23:30'}}),Date.now());
 const created=await (await post('goals',{title:'Study',nextStep:'Read one page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}})).json() as Data;
 const jobRow=sqlite.prepare('SELECT data FROM records WHERE id=? AND kind=?').get(created.jobId,'job') as {data:string};const job=JSON.parse(jobRow.data) as Data;job.nextRunAt=Date.now()-1;job.respectQuietHours=false;sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(job),created.jobId);
 globalThis.fetch=(async(input:RequestInfo|URL)=>{if(String(input).startsWith('https://api.telegram.org/'))return Response.json({ok:true,result:{message_id:71}});throw new Error(`Unexpected network request: ${String(input)}`);}) as typeof fetch;
 const response=await post('service/goals',{}, {'x-oron-source-path':'/api/scheduler/tick','x-oron-automation-id':'Automation_forged','x-oron-run-id':'forged-run'});
 assert.equal(response.status,200);
 const goalsPayload=await (await apiGet(new Request('https://oron.test/api/goals'))).json() as Data;
 const checkin=((goalsPayload.goals as Data[]).find(item=>item.id===created.id)?.lastCheckin) as Data;
 assert.equal(checkin.sourcePath,'/api/service/goals');assert.notEqual(checkin.runId,'forged-run');assert.equal(checkin.status,'sent');
});

test('broad MCP and HTTP service ticks retain their distinct server route labels',async t=>{
 const {sqlite}=fixture(t);const priorToken=environment.TELEGRAM_BOT_TOKEN;environment.TELEGRAM_BOT_TOKEN='fixture-telegram-token';t.after(()=>{environment.TELEGRAM_BOT_TOKEN=priorToken;});
 sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('settings:owner',JSON.stringify({telegramChatId:'1000',telegramUserId:'1000',timeZone:'Europe/London',quietHours:{start:'23:00',end:'23:30'}}),Date.now());
 globalThis.fetch=(async(input:RequestInfo|URL)=>{const url=String(input);if(url.startsWith('https://api.telegram.org/')){if(url.endsWith('/getWebhookInfo'))return Response.json({ok:true,result:{url:''}});if(url.endsWith('/getUpdates'))return Response.json({ok:true,result:[]});if(url.endsWith('/sendMessage'))return Response.json({ok:true,result:{message_id:88}});return Response.json({ok:true,result:[]});}throw new Error(`Unexpected network request: ${url}`);}) as typeof fetch;
 async function createDueGoal(title:string){
  const created=await (await post('goals',{title,nextStep:'Read one page',tone:'gentle',timeZone:'UTC',schedule:{type:'daily',time:'09:00'}})).json() as Data;
  const jobRow=sqlite.prepare('SELECT data FROM records WHERE id=? AND kind=?').get(created.jobId,'job') as {data:string};const job=JSON.parse(jobRow.data) as Data;job.nextRunAt=Date.now()-1;job.respectQuietHours=false;sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(job),created.jobId);return created;
 }
 const {POST:mcpPost}=await import('../app/mcp/route.ts');
 const mcpGoal=await createDueGoal('MCP broad route attribution');
 const mcpResponse=await mcpPost(new Request('https://oron.test/mcp',{method:'POST',headers:{'content-type':'application/json','x-oron-source-path':'/api/service/tick','x-oron-automation-id':'forged'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'oron_run_updates',arguments:{}}})}));
 assert.equal(mcpResponse.status,200);
 const firstGoals=await (await apiGet(new Request('https://oron.test/api/goals'))).json() as Data;
 const mcpCheckin=((firstGoals.goals as Data[]).find(item=>item.id===mcpGoal.id)?.lastCheckin) as Data;
 assert.equal(mcpCheckin.sourcePath,'/mcp/tools/call#oron_run_updates');assert.notEqual(mcpCheckin.sourcePath,'/api/service/tick');
 const httpGoal=await createDueGoal('HTTP broad route attribution');
 const httpResponse=await post('service/tick',{}, {'x-oron-source-path':'/mcp/tools/call#oron_run_updates','x-oron-automation-id':'forged'});
 assert.equal(httpResponse.status,200);
 const finalGoals=await (await apiGet(new Request('https://oron.test/api/goals'))).json() as Data;
 const httpCheckin=((finalGoals.goals as Data[]).find(item=>item.id===httpGoal.id)?.lastCheckin) as Data;
 assert.equal(httpCheckin.sourcePath,'/api/service/tick');assert.notEqual(httpCheckin.sourcePath,'/mcp/tools/call#oron_run_updates');
});

test('moving the next automatic check changes only that watch’s due time without running it', async t => {
  const { insert, sqlite } = fixture(t);
  const stored = { ...topicWatch('edited-watch', 'source'), observedHash:'baseline', lastCheckedAt:Date.now()-1_000 };
  insert('edited-watch', 'watch', stored);
  insert('paused-watch', 'watch', { ...stored, status:'stopped' });
  insert('foreign-watch', 'watch', stored, 'other-owner');
  insert('unrelated-followup', 'followup', { kind:'followup', status:'active', dueAt:stored.dueAt });
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error('Automatic check edits must never use a provider'); }) as typeof fetch;
  const dueAt = Date.now()+5*60_000;
  const body = { dueAt, expectedDueAt:stored.dueAt };
  assert.equal((await post('followups/edited-watch/schedule',body,{origin:'https://outside.test'})).status,403);
  assert.equal((await post('followups/foreign-watch/schedule',body)).status,404);
  assert.equal((await post('followups/unrelated-followup/schedule',body)).status,404);
  assert.equal((await post('followups/paused-watch/schedule',body)).status,409);
  assert.equal((await post('followups/edited-watch/schedule',{...body,dueAt:Date.now()-1})).status,400);
  const changed = await post('followups/edited-watch/schedule',body);
  assert.equal(changed.status,200);
  assert.equal((await changed.json() as Data).dueAt,dueAt);
  const row=sqlite.prepare('SELECT data FROM records WHERE id=?').get('edited-watch');
  assert.deepEqual(JSON.parse(String(row?.data)),{...stored,dueAt});
  assert.equal((await post('followups/edited-watch/schedule',{...body,dueAt:dueAt+60_000})).status,409);
  assert.equal(calls,0);
});
