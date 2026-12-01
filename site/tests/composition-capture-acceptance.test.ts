import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store.ts';

/**
 * Narrow fixture acceptance for the matrix rows which are deliberately not
 * covered by C-21's all-success graph.  Every network request below is owned
 * by this file; no account or external destination is contacted.
 */
const environment: Data = { OPENAI_API_KEY: 'capture-fixture-key', TOKEN_ENCRYPTION_KEY: btoa('m'.repeat(32)), MODEL_FIRST_ROUTER: 'false' };
(globalThis as unknown as Data).__oronCaptureAcceptanceEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-capture-acceptance:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-capture-acceptance:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-capture-acceptance:env') return { format: 'module', source: 'export const env=globalThis.__oronCaptureAcceptanceEnv;export const waitUntil=()=>{};', shortCircuit: true };
    if (url === 'oron-capture-acceptance:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});

const { seal } = await import('../lib/oron/store.ts');
const { ownerActions } = await import('../lib/oron/actions.ts');
const { inboxStore } = await import('../lib/oron/inbox.ts');
const { ask } = await import('../lib/oron/agent.ts');
const { createSource } = await import('../lib/oron/sources.ts');

type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: <T>() => Promise<T | null>; all: <T>() => Promise<{ results: T[] }>; run: () => Promise<{ meta: { changes: number } }> };
function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async <T>() => (sqlite.prepare(sql).get(...values) ?? null) as T | null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  environment.DB = { prepare, batch: async (steps: Statement[]) => { sqlite.exec('BEGIN'); try { const result = []; for (const step of steps) result.push(await step.run()); sqlite.exec('COMMIT'); return result; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } };
  const insert = (id: string, kind: string, data: unknown) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'owner', kind, JSON.stringify(data), 1, 1);
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; sqlite.close(); });
  return { sqlite, insert };
}

// Entry/extraction evidence is intentionally separate: workflow-chat.test.ts,
// "ask(): multi-action request makes separate exact drafts...", exercises the
// real Gmail/event-extraction ask() path. This fixture owns its write-time race.
const calendarPayload = { kind: 'calendar' as const, calendarId: 'primary', title: 'Acme invitation', start: '2031-05-03T09:00:00.000Z', end: '2031-05-03T10:00:00.000Z', timeZone: 'Europe/London', description: '', location: '', allDay: false };
const page = '282ee538-94e2-8056-97de-e5f26f7e96a1';
const compactPage = page.replace(/-/g, '');

test('C-01 write boundary: a manually seeded invitation-provenance London event is approval-gated and a provider conflict immediately before execution prevents the write', async t => {
  const f = fixture(t), token = await seal('calendar-fixture-token', 'owner');
  f.insert('invite', 'source', { provider: 'gmail', status: 'ready', accessStatus: 'available', revision: 7, title: 'Acme invitation', content: '3 May 2031, 10:00 BST / 09:00 UTC' });
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ googleAccessToken: token, googleExpires: Date.now() + 3_600_000, googleConnectionId: 'acceptance-calendar', googleScopes: ['https://www.googleapis.com/auth/calendar.events'] }), 1);
  const requests: Array<{ method: string; path: string }> = [];
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input)); const method = init?.method || 'GET'; requests.push({ method, path: url.pathname });
    if (url.hostname === 'gmail.googleapis.com' && url.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'owner@example.test' });
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/calendar/v3/calendars/primary/events' && method === 'GET') return Response.json({ items: [{ id: 'new-conflict', start: { dateTime: calendarPayload.start }, end: { dateTime: calendarPayload.end } }] });
    throw new Error(`unexpected calendar fixture request ${method} ${url}`);
  }) as typeof fetch;
  const actions = ownerActions();
  const draft = await actions.create('owner', calendarPayload, { sourceRevisions: [{ id: 'invite', revision: 7 }], availabilityCheck: { calendars: ['primary'], start: Date.parse(calendarPayload.start), end: Date.parse(calendarPayload.end), checkedAt: Date.now() } });
  assert.equal(draft.status, 'draft');
  const inspected = await actions.inspect('owner', draft.id, draft.revision);
  const approved = await actions.approve('owner', inspected.id, inspected.revision);
  const blocked = await actions.execute('owner', approved.id, approved.revision);
  assert.equal(blocked.status, 'failed');
  assert.match(blocked.error || '', /no longer free/i);
  assert.ok(requests.some(request => request.path === '/calendar/v3/calendars/primary/events' && request.method === 'GET'), 'the exact interval is re-read after approval');
  assert.equal(requests.filter(request => request.method === 'POST').length, 0, 'a newly busy interval never reaches Calendar mutation');
});

test('C-02/C-15: a known Drive-backed Notion target refuses missing permission, succeeds once after a fresh inspection, and changed source lineage fences approval', async t => {
  const f = fixture(t), token = await seal('notion-fixture-token', 'owner');
  f.insert('drive-plan', 'source', { provider: 'drive', status: 'ready', accessStatus: 'available', revision: 3, title: 'Launch Plan' });
  const vaultSource = await createSource('owner', { provider: 'manual', reference: 'vault:Desktop/2nd Brain/Launch.md', title: 'Imported Launch Note', content: 'Selected local launch evidence' });
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ notionToken: token }), 1);
  let shared = false, writes = 0, capture = '', lastNotionRequest = '';
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input)); const method = init?.method || 'GET'; lastNotionRequest = `${method} ${url.pathname}`;
    if (url.hostname !== 'api.notion.com') throw new Error(`unexpected provider ${url}`);
    if (url.pathname === `/v1/pages/${compactPage}`) return shared ? Response.json({ object: 'page', id: page, in_trash: false, archived: false, properties: { Name: { type: 'title', title: [{ plain_text: 'Project Log' }] } } }) : new Response('not shared', { status: 403 });
    if (url.pathname === `/v1/blocks/${compactPage}/children` && method === 'PATCH') { writes++; capture = String((JSON.parse(String(init?.body)) as Data).children[0].paragraph.rich_text[0].text.content); return Response.json({ results: [{ id: '11111111-2222-3333-4444-555555555555' }] }); }
    if (url.pathname === '/v1/blocks/11111111-2222-3333-4444-555555555555') return Response.json({ id: '11111111-2222-3333-4444-555555555555', in_trash: false, parent: { type: 'page_id', page_id: page }, type: 'paragraph', paragraph: { rich_text: [{ text: { content: capture } }] } });
    throw new Error(`unexpected Notion fixture request ${method} ${url}`);
  }) as typeof fetch;
  const actions = ownerActions();
  const draft = await actions.create('owner', { kind: 'notion', pageId: page, text: 'Cited launch capture' }, { sourceRevisions: [{ id: 'drive-plan', revision: 3 }, { id: vaultSource.id, revision: vaultSource.revision }] });
  await assert.rejects(actions.inspect('owner', draft.id, draft.revision), /Notion|target|shared|request|provider/i, 'an unknown or unshared page cannot enter review');
  assert.equal(writes, 0);
  shared = true;
  let inspected;
  try { inspected = await actions.inspect('owner', draft.id, draft.revision); }
  catch { assert.fail(`shared Notion target could not be inspected: ${lastNotionRequest}`); }
  const reimportedVault = await createSource('owner', { provider: 'manual', reference: 'vault:Desktop/2nd Brain/Launch.md', title: 'Imported Launch Note', content: 'Changed exported app note' });
  assert.equal(reimportedVault.id, vaultSource.id); assert.equal(reimportedVault.revision, vaultSource.revision + 1, 'a selected vault re-import advances its durable source revision');
  await assert.rejects(actions.approve('owner', inspected.id, inspected.revision), /source context changed/i, 'a changed imported vault source invalidates the pending capture');
  assert.equal(writes, 0);
  const afterVaultRefresh = await actions.create('owner', { kind: 'notion', pageId: page, text: 'Cited launch capture' }, { sourceRevisions: [{ id: 'drive-plan', revision: 3 }, { id: reimportedVault.id, revision: reimportedVault.revision }] });
  const afterVaultInspection = await actions.inspect('owner', afterVaultRefresh.id, afterVaultRefresh.revision);
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',4),updated_at=2 WHERE id='drive-plan'").run();
  await assert.rejects(actions.approve('owner', afterVaultInspection.id, afterVaultInspection.revision), /source context changed/i, 'a changed Drive source also invalidates the pending capture');
  const fresh = await actions.create('owner', { kind: 'notion', pageId: page, text: 'Cited launch capture' }, { sourceRevisions: [{ id: 'drive-plan', revision: 4 }, { id: reimportedVault.id, revision: reimportedVault.revision }] });
  const freshInspection = await actions.inspect('owner', fresh.id, fresh.revision);
  const replacementToken = await seal('notion-fixture-token-reconnected', 'owner');
  f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ notionToken: replacementToken }), 'settings:owner');
  await assert.rejects(actions.approve('owner', freshInspection.id, freshInspection.revision), /Verify and review|connection changed|current/i, 'a Notion reconnect after inspection cannot consume the stale review');
  const reinspection = await actions.inspect('owner', fresh.id, freshInspection.revision);
  const approved = await actions.approve('owner', reinspection.id, reinspection.revision);
  const done = await actions.execute('owner', approved.id, approved.revision);
  assert.equal(done.status, 'succeeded'); assert.equal(done.receipt?.verified, true); assert.equal(writes, 1); assert.match(capture, /Cited launch capture$/);
});

test('C-05: ask() routes public research to a known Notion target only after cited evidence; empty and timed-out provider responses never create a capture draft', async t => {
  const request = 'Search the web for competitor announcements and save a cited summary to my Notion page Project Log.';
  const plan = { status: 'plan', question: null, unsupported: [], family: 'research-and-capture', objective: 'Capture cited public research', slots: [
    { name: 'request', type: 'request_text', value: request }, { name: 'query', type: 'public_query', value: 'competitor announcements' }, { name: 'target', type: 'notion_page', value: page },
  ], steps: [
    { id: 'research', module: 'web.research', version: 2, dependsOn: [], inputs: [{ name: 'query', source: 'slot', slot: 'query' }], required: true },
    { id: 'summary', module: 'evidence.synthesize', version: 1, dependsOn: ['research'], inputs: [{ name: 'evidence', source: 'step', fromStep: 'research', field: 'evidence' }, { name: 'question', source: 'slot', slot: 'request' }], required: true },
    { id: 'capture', module: 'action.notion', version: 1, dependsOn: ['summary'], inputs: [{ name: 'pageId', source: 'slot', slot: 'target' }, { name: 'text', source: 'step', fromStep: 'summary', field: 'summary' }], required: true },
  ] };
  for (const mode of ['empty', 'timeout', 'cited'] as const) await t.test(mode, async subtest => {
    const f = fixture(subtest), notion = await seal('notion-c05-token', 'owner');
    f.insert('conversation', 'conversation', { title: 'C05', preview: '', messageCount: 0 });
    f.insert('project-log', 'source', { provider: 'notion', pageId: page, title: 'Project Log', status: 'ready', accessStatus: 'available', revision: 1 });
    f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ notionToken: notion, memoryLearning: { enabled: false } }), 1);
    let researchCalls = 0, actionWrites = 0;
    globalThis.fetch = (async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === 'api.notion.com' && url.pathname === '/v1/users/me') return Response.json({ object: 'user', id: 'fixture-notion-user' });
      if (url.hostname === 'api.openai.com') {
        const body = JSON.parse(String(init?.body)) as Data;
        if (Array.isArray(body.tools) && body.tools.some((tool: Data) => tool.type === 'web_search')) {
          researchCalls++;
          assert.equal(body.input, 'competitor announcements', 'the public provider gets only the validated public query');
          if (mode === 'timeout') return new Response('{}', { status: 503 });
          if (mode === 'empty') return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'No current announcement was found.', annotations: [] }] }] });
          const text = 'Competitor announced a public launch.';
          return Response.json({ output: [{ type: 'web_search_call', action: { sources: [{ url: 'https://news.example.test/launch' }] } }, { type: 'message', content: [{ type: 'output_text', text, annotations: [{ type: 'url_citation', title: 'Competitor newsroom', url: 'https://news.example.test/launch', start_index: 0, end_index: text.length }] }] }] });
        }
        if (body.text?.format?.name === 'oron_workflow_synthesis') return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ abstained: false, summary: 'Competitor announced a public launch.', points: [{ text: 'Competitor announced a public launch.', evidenceIds: ['web-1'] }] }) }] }] });
        throw new Error(`unexpected OpenAI fixture request ${body.text?.format?.name || 'unknown'}`);
      }
      if ((init?.method || 'GET') !== 'GET') actionWrites++;
      throw new Error(`unexpected C05 provider request ${init?.method || 'GET'} ${url}`);
    }) as typeof fetch;
    const result = await ask('owner', request, false, undefined, 'conversation', { workflowRequestId: `c05-${mode}-request`, workflowPlanner: async () => ({ status: 'ok', output: plan }) as never }) as Awaited<ReturnType<typeof ask>> & { workflow?: { status: string } };
    const drafts = Number((f.sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='action'").get() as { count: number }).count);
    assert.ok(researchCalls >= 1);
    assert.equal(actionWrites, 0, 'workflow admission and draft preparation never mutate Notion');
    if (mode === 'cited') { assert.equal(result.workflow?.status, 'awaiting_approval'); assert.equal(drafts, 1); assert.equal(result.completion.status, 'approval_required'); }
    else { assert.notEqual(result.workflow?.status, 'awaiting_approval'); assert.equal(drafts, 0, 'unavailable research cannot make a persistence draft'); }
  });
});

// Generation authority is covered by inbox-generation.test.ts,
// "I-TELE-03/I-WA-01 policy...", while inbox-telegram.test.ts,
// "wrong owner, business account, groups, bots, edits, deletions, and owner sends...",
// proves unrelated Telegram updates cannot alter the reviewed draft.
test('C-04/C-16: owner review binds each private inbox draft to its provider target; Telegram can send while an uncertain WhatsApp acknowledgement cannot retry or cross-send', async t => {
  fixture(t);
  const inbox = inboxStore(environment.DB as D1Database, { now: () => 10_000, generate: async (_owner, event) => ({ text: `Exact approved reply for ${event.provider}`, needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: 70_000 }), notify: async (_owner, draft) => ({ chatId: 'owner-review-chat', userId: 'owner-review-user', messageId: 71, nonce: `review-${draft.id}`, expiresAt: 70_000 }) });
  const waAccount = '447700900001@s.whatsapp.net', waChat = '447700900002@s.whatsapp.net', tgAccount = 'accepted-business-connection', tgChat = '9002';
  await inbox.connect('owner', 'whatsapp', waAccount, crypto.randomUUID()); await inbox.connect('owner', 'telegram', tgAccount); await inbox.configure('owner', true);
  const enqueue = async (event: { provider: 'whatsapp' | 'telegram'; accountId: string; chatId: string; messageId: string }) => {
    const queued = await inbox.ingest('owner', { ...event, senderId: event.chatId, receivedAt: 9_000, chatType: 'private', incoming: true, isBot: false, text: `${event.provider} private context`, senderName: 'Contact' }); assert.ok(queued); const draft = await inbox.process('owner', queued.id); return inbox.approve('owner', draft.id, draft.revision, { chatId: 'owner-review-chat', userId: 'owner-review-user', messageId: 71, nonce: `review-${draft.id}` });
  };
  const wa = await enqueue({ provider: 'whatsapp', accountId: waAccount, chatId: waChat, messageId: 'wa-inbound' });
  const tg = await enqueue({ provider: 'telegram', accountId: tgAccount, chatId: tgChat, messageId: 'tg-inbound' });
  assert.equal(await inbox.claimDelivery('owner', 'telegram', 'unrelated-account'), null, 'an unrelated Telegram turn cannot claim either draft');
  const telegramClaim = await inbox.claimDelivery('owner', 'telegram', tgAccount); assert.ok(telegramClaim); assert.equal(telegramClaim.chatId, tgChat); assert.equal(telegramClaim.text, 'Exact approved reply for telegram');
  await inbox.acknowledge('owner', { ...telegramClaim, status: 'sent', providerMessageId: 'tg-provider-message' });
  const whatsappClaim = await inbox.claimDelivery('owner', 'whatsapp', waAccount); assert.ok(whatsappClaim); assert.equal(whatsappClaim.chatId, waChat); assert.equal(whatsappClaim.text, 'Exact approved reply for whatsapp');
  await inbox.acknowledge('owner', { ...whatsappClaim, status: 'unknown' });
  assert.equal((await inbox.get('owner', tg.id)).status, 'sent'); assert.equal((await inbox.get('owner', wa.id)).status, 'unknown');
  assert.equal(await inbox.claimDelivery('owner', 'whatsapp', waAccount), null, 'uncertain WhatsApp delivery is reconciliation-only, never a second send');
  assert.equal(await inbox.claimDelivery('owner', 'telegram', tgAccount), null, 'a successful Telegram delivery cannot be replayed');
});
