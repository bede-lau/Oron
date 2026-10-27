import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';
import type { CompositionIntent } from '../lib/oron/integration-admission';

const environment: Data = { OPENAI_API_KEY: 'fixture-key', MODEL_FIRST_ROUTER: 'false' };
(globalThis as unknown as Data).__oronConflictEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-conflicts:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-conflicts:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-conflicts:env') return { format: 'module', source: 'export const env=globalThis.__oronConflictEnv;export const waitUntil=()=>{};', shortCircuit: true };
    if (url === 'oron-conflicts:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});

const { ask } = await import('../lib/oron/agent.ts');
const { seal } = await import('../lib/oron/store.ts');
const { compareLabelledEvidence, labelledEvidenceClaims, conflictingActionFields } = await import('../lib/oron/evidence-conflicts.ts');
const { reserveComposition, claimComposition, compositionChildren, compositionParent } = await import('../lib/oron/composition-store.ts');
const { runComposition } = await import('../lib/oron/composition-runner.ts');
const { defaultCompositionAdapters } = await import('../lib/oron/composition.ts');
type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: () => Promise<unknown>; all: () => Promise<{ results: unknown[] }>; run: () => Promise<{ meta: { changes: number } }> };

function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...bound) => prepare(sql, bound), first: async () => sqlite.prepare(sql).get(...values) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  environment.DB = { prepare, batch: async (steps: Statement[]) => { sqlite.exec('BEGIN'); try { const result = []; for (const step of steps) result.push(await step.run()); sqlite.exec('COMMIT'); return result; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } };
  environment.TOKEN_ENCRYPTION_KEY = btoa('c'.repeat(32));
  const insert = (id: string, kind: string, data: unknown) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'owner', kind, JSON.stringify(data), 1, 1);
  insert('conversation', 'conversation', { title: 'Conflicts', preview: '', messageCount: 0 });
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  return { sqlite, insert };
}

test('combined Notion reads accept one validated page URL and retain provider and selected-source boundaries', async t => {
  const f=fixture(t), page='282ee53894e2805697dee5f26f7e96a1', url=`https://www.notion.so/${page}`;
  const notionToken=await seal('fixture-notion-token','owner');
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner',JSON.stringify({notionToken}),1);
  f.insert('url-page','source',{provider:'notion',title:'Launch Brief',pageId:page,status:'ready',accessStatus:'available',revision:3});
  const calls:string[]=[];
  globalThis.fetch=async input=>{
    const target=new URL(String(input));calls.push(target.href);assert.equal(target.hostname,'api.notion.com');
    if(target.pathname.startsWith('/v1/pages/'))return Response.json({object:'page',id:'282ee538-94e2-8056-97de-e5f26f7e96a1',properties:{Name:{type:'title',title:[{plain_text:'Launch Brief'}]}}});
    return Response.json({results:[{id:'url-block',type:'paragraph',paragraph:{rich_text:[{plain_text:'Current owned fixture'}]}}],has_more:false});
  };
  const read=await defaultCompositionAdapters('owner').notion!({scope:`read my Notion page ${url}`} as never);
  assert.equal(read.documents?.[0]?.content,'Current owned fixture');assert.equal(calls.length,2);
  calls.length=0;
  for(const scope of [`read my Notion page https://evil.example/${page}`,`read my Notion page ${url} and https://www.notion.so/${'a'.repeat(32)}`])await assert.rejects(()=>defaultCompositionAdapters('owner').notion!({scope} as never));
  await assert.rejects(()=>defaultCompositionAdapters('owner',[]).notion!({scope:`read my Notion page ${url}`} as never));
  assert.equal(calls.length,0,'untrusted, ambiguous or out-of-scope references never reach a provider');
});

test('C-03: ask() compares explicitly labelled GitHub and public OAuth claims without creating an action', async t => {
  const f = fixture(t);
  const githubToken = await seal('fixture-github-token', 'owner');
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ githubToken }), 1);
  f.insert('github', 'source', { provider: 'github', repo: 'example/repo', selection: {}, title: 'Example repo', status: 'ready', accessStatus: 'available', revision: 1 });
  const calls: string[] = [];
  globalThis.fetch = (async (input, _init) => {
    void _init;
    const url = new URL(input instanceof Request ? input.url : String(input)); calls.push(url.hostname + url.pathname);
    if (url.hostname === 'api.openai.com') return Response.json({ output: [{ type: 'web_search_call', action: { sources: [{ url: 'https://public.example.test/oauth' }] } }, { type: 'message', content: [{ type: 'output_text', text: 'OAuth version: OAuth 2.1', annotations: [{ type: 'url_citation', title: 'Public OAuth guidance', url: 'https://public.example.test/oauth', start_index: 0, end_index: 24 }] }] }] });
    if (url.hostname === 'api.github.com' && url.pathname === '/repos/example/repo') return Response.json({ default_branch: 'main', description: 'fixture', private: true, updated_at: '2026-10-25T00:00:00Z' });
    if (url.hostname === 'api.github.com' && url.pathname === '/repos/example/repo/commits/main') return Response.json({ sha: 'a'.repeat(40) });
    if (url.hostname === 'api.github.com' && url.pathname === '/repos/example/repo/contents/README.md') return Response.json({ type: 'file', content: btoa('OAuth version: OAuth 2.0'), encoding: 'base64' });
    if (url.hostname === 'api.github.com' && /\/(issues|pulls|releases)$/.test(url.pathname)) return Response.json([]);
    throw new Error(`unexpected provider request ${url}`);
  }) as typeof fetch;
  await ask('owner', 'Compare GitHub issue in example/repo with public OAuth guidance. Search the web for OAuth version.', false, undefined, 'conversation', { workflowRequestId: 'c03' });
  const messages = f.sqlite.prepare("SELECT data FROM records WHERE kind='message' ORDER BY created_at DESC,id DESC").all() as Array<{ data: string }>;
  const assistant = messages.map(row => JSON.parse(row.data) as Data).find(row => row.role === 'assistant');
  assert.match(JSON.stringify(assistant), /Sources disagree on OAuth version/);
  assert.match(JSON.stringify(assistant), /github\.com\/example\/repo/i);
  assert.match(JSON.stringify(assistant), /public\.example\.test\/oauth/i);
  assert.equal((f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='action'").get() as { n: number }).n, 0);
  assert.ok(calls.some(call => call.startsWith('api.github.com/')), 'normal GitHub adapter was called');
  assert.ok(calls.some(call => call.startsWith('api.openai.com/')), 'normal public research adapter was called');
});

test('C-09: labelled date and normalized budget conflicts are order invariant, while equivalent values agree', () => {
  const documents = [
    { id: 'gmail-1', provider: 'gmail', title: 'Gmail', content: 'Launch date: 2026/11/01\nBudget: $1,200.00' },
    { id: 'drive-1', provider: 'drive', title: 'Drive', content: 'Launch date: 2026-11-02\nBudget: USD 1200' },
    { id: 'notion-1', provider: 'notion', title: 'Notion', content: 'Launch date: 2026-11-01\nBudget: USD 1,200.0' },
  ];
  const forward = compareLabelledEvidence(documents), reverse = compareLabelledEvidence([...documents].reverse());
  assert.deepEqual(reverse, forward, 'reader/result order cannot choose a winner');
  assert.deepEqual(forward.map(item => [item.field, item.conflicted, item.values.map(value => value.value)]), [['Budget', false, ['USD:120000']], ['Launch date', true, ['2026-11-01', '2026-11-02']]]);
  assert.deepEqual(labelledEvidenceClaims(documents).map(claim => [claim.field, claim.value, claim.provider, claim.id]), [...labelledEvidenceClaims(documents)].map(claim => [claim.field, claim.value, claim.provider, claim.id]).sort((a, b) => a.join('\u0000').localeCompare(b.join('\u0000'))));
  assert.deepEqual(conflictingActionFields('Create a literal follow-up task', forward), [], 'unrelated literal actions remain eligible');
  assert.deepEqual(labelledEvidenceClaims([{ id: 'bad', provider: 'gmail', content: 'Budget: roughly twelve hundred\nBudget: USD 1,2\nBudget: USD 1,234,56\nOAuth version 2.1\nDate: 2026-02-30' }]), [], 'unlabelled and malformed values are not inferred');
  const precise = compareLabelledEvidence([{ id: 'oauth-a', provider: 'github', content: 'OAuth version: OAuth 9007199254740992.0\nBudget: USD 9007199254740993' }, { id: 'oauth-b', provider: 'public_research', content: 'OAuth version: OAuth 9007199254740993.0' }]);
  assert.equal(precise.find(finding => finding.field === 'OAuth version')?.conflicted, true, 'large OAuth components are compared textually, not through Number()');
  assert.equal(labelledEvidenceClaims([{ id: 'large-budget', provider: 'drive', content: 'Budget: USD 9007199254740993' }])[0]?.display, 'USD 9,007,199,254,740,993', 'large money display does not round');
});

async function actualC09(t: { after: (fn: () => void) => void }, reverse: boolean) {
  const f = fixture(t);
  const googleToken = await seal('fixture-google-token', 'owner'), notionToken = await seal('fixture-notion-token', 'owner');
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ googleAccessToken: googleToken, googleExpires: Date.now() + 3_600_000, googleConnectionId: 'c09-google', googleScopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/drive.readonly'], notionToken }), 1);
  f.insert('gmail', 'source', { provider: 'gmail', title: 'C09 Gmail', status: 'ready', accessStatus: 'available', revision: 1 });
  f.insert('drive', 'source', { provider: 'drive', title: 'Launch Plan', status: 'ready', accessStatus: 'available', revision: 2, docSyncToken: 'c09-drive', selection: { folderId: 'c09-folder', mimeTypes: ['application/vnd.google-apps.document'] } });
  const page = '282ee53894e2805697dee5f26f7e96a1';
  f.insert('notion', 'source', { provider: 'notion', title: 'Launch Brief', pageId: page, status: 'ready', accessStatus: 'available', revision: 3 });
  const calls: string[] = [];
  globalThis.fetch = (async (input, init) => {
    void init;
    const url = new URL(input instanceof Request ? input.url : String(input)); calls.push(url.hostname + url.pathname);
    // The response order deliberately changes between runs; the public reply
    // must remain a function of the labelled evidence, not completion order.
    if (reverse && url.hostname === 'gmail.googleapis.com') await new Promise(resolve => setTimeout(resolve, 8));
    if (!reverse && url.hostname === 'api.notion.com') await new Promise(resolve => setTimeout(resolve, 8));
    if (url.hostname === 'api.openai.com') return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ queries: ['launch'] }) }] }] });
    if (url.hostname === 'gmail.googleapis.com') {
      if (url.pathname.endsWith('/messages')) return Response.json({ messages: [{ id: 'launch-mail' }] });
      return Response.json({ id: 'launch-mail', threadId: 'launch-thread', internalDate: '1790000000000', payload: { mimeType: 'text/plain', headers: [{ name: 'Subject', value: 'Launch details' }, { name: 'From', value: 'team@example.test' }, { name: 'Date', value: '25 October 2026' }], body: { data: btoa('Date: 2026-11-01\nBudget: USD 1000') } } });
    }
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files') return Response.json({ files: [{ id: 'launch-plan', name: 'Launch Plan', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs.google.com/document/d/launch-plan', modifiedTime: '2026-10-25T00:00:00.000Z' }] });
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files/launch-plan') return Response.json({ id: 'launch-plan', name: 'Launch Plan', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs.google.com/document/d/launch-plan', modifiedTime: '2026-10-25T00:00:00.000Z', ownedByMe: true });
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files/launch-plan/export') return new Response('Date: 2026-11-02\nBudget: USD 1200', { headers: { 'content-type': 'text/plain' } });
    if (url.hostname === 'api.notion.com' && url.pathname.startsWith('/v1/pages/')) return Response.json({ object: 'page', id: '282ee538-94e2-8056-97de-e5f26f7e96a1', properties: { Name: { type: 'title', title: [{ plain_text: 'Launch Brief' }] } } });
    if (url.hostname === 'api.notion.com' && url.pathname.startsWith('/v1/blocks/')) return Response.json({ results: [{ id: 'launch-block', type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'Date: 2026-11-01\nBudget: USD 1000.00' }] } }], has_more: false });
    throw new Error(`unexpected C09 provider request ${url}`);
  }) as typeof fetch;
  await ask('owner', 'Compare Gmail for launch, Google Drive file "Launch Plan", and Notion page "Launch Brief" for date and budget.', false, undefined, 'conversation', { workflowRequestId: `c09-${reverse ? 'reverse' : 'forward'}` });
  const message = (f.sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.role')='assistant' ORDER BY created_at DESC,id DESC LIMIT 1").get() as { data: string }).data;
  const saved = JSON.parse(message) as Data, content = saved.content as Data;
  const children = f.sqlite.prepare("SELECT data FROM records WHERE kind='composition-child' ORDER BY id").all() as Array<{ data: string }>;
  assert.equal(content.summary, 'Sources disagree on Budget and Date.', JSON.stringify({ content, calls, children }));
  assert.deepEqual((content.sections as Array<Data>).map(section => section.title), ['Sources disagree on Budget', 'Sources disagree on Date']);
  assert.deepEqual((content.sources as Array<Data>).map(source => source.title).sort(), ['Launch Brief', 'Launch Plan', 'Launch details'].sort(), 'each displayed claim keeps its distinct source citation');
  const comparison = saved.comparisonEvidence as Array<Data>;
  assert.deepEqual(comparison.map(finding => finding.field), ['Budget', 'Date']);
  assert.deepEqual([...new Set(comparison.flatMap(finding => (finding.values as Array<Data>).flatMap(value => (value.claims as Array<Data>).map(claim => claim.id))))].sort(), ['drive:launch-plan', 'gmail:launch-mail', 'notion-live:notion:3'].sort(), 'durable findings retain source document identifiers');
  assert.ok(calls.some(call => call.startsWith('gmail.googleapis.com/')));
  assert.ok(calls.some(call => call.startsWith('www.googleapis.com/drive/')));
  assert.ok(calls.some(call => call.startsWith('api.notion.com/')));
  assert.equal((f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='action'").get() as { n: number }).n, 0);
  return { summary: content.summary, sections: content.sections };
}

test('C-09: ask() uses bounded Gmail, Drive, and Notion readers; reversed completion order keeps the same labelled conflicts', async t => {
  const forward = await actualC09(t, false);
  const reverse = await actualC09(t, true);
  assert.deepEqual(reverse, forward);
});

test('C-09: a date/budget-dependent action receives the typed pre-write conflict failure and creates no action row', async t => {
  const f = fixture(t);
  const intent: CompositionIntent = {
    request: 'Compare Gmail, Google Drive and Notion then create a calendar event using their launch details.',
    lanes: ['gmail', 'drive', 'notion', 'action_calendar'],
    scopes: {
      gmail: 'Read Gmail for launch', drive: 'Read Google Drive file "Launch Plan"', notion: 'Read Notion page "Launch Brief"',
      action_calendar: 'Create a calendar event using the Gmail, Drive and Notion launch details.',
    },
  };
  const reserved = await reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  const claimed = await claimComposition('owner', reserved.parent.id); assert.ok(claimed);
  const adapters = {
    ...defaultCompositionAdapters('owner'),
    gmail: async () => ({ documents: [{ id: 'g', sourceId: null, provider: 'gmail', content: 'Date: 2026-11-01\nBudget: USD 1000' }] }),
    drive: async () => ({ documents: [{ id: 'd', sourceId: null, provider: 'drive', content: 'Date: 2026-11-02\nBudget: USD 1200' }] }),
    notion: async () => ({ documents: [{ id: 'n', sourceId: null, provider: 'notion', content: 'Date: 2026-11-01\nBudget: USD 1200.00' }] }),
  };
  await runComposition('owner', reserved.parent.id, adapters, claimed!.lease.fence);
  await runComposition('owner', reserved.parent.id, adapters, claimed!.lease.fence);
  await runComposition('owner', reserved.parent.id, adapters, claimed!.lease.fence);
  const action = (await compositionChildren('owner', reserved.parent.id)).find(child => child.lane === 'action_calendar');
  assert.equal(action?.status, 'failed');
  assert.match(action?.detail || '', /^Required evidence: selected sources disagree on Budget and Date\.$/);
  assert.equal((f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='action'").get() as { n: number }).n, 0);
  assert.notEqual((await compositionParent('owner', reserved.parent.id))?.status, 'succeeded', 'a conflicted dependent draft leaves the parent needing attention');
});
