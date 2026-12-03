import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';
import { createBrowserFixtureServer } from './browser-fixture-server.mjs';
import { browserForms, type BrowserReviewedField } from '../lib/oron/browser-forms';
import { BridgeRuntime } from '../scripts/personal-inbox-bridge/runtime.mjs';
import { LocalSpool } from '../scripts/personal-inbox-bridge/core.mjs';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';

/**
 * C-21 is intentionally an acceptance harness, not a second implementation of
 * the individual providers.  The fixture owns every endpoint below and the
 * request log is the assertion that the normal adapters, rather than invented
 * application receipts, performed the reads/writes.
 */
const environment: Data = { OPENAI_API_KEY: 'c21-fixture-key', SITE_ORIGIN: 'https://oron.fixture.test', MODEL_FIRST_ROUTER: 'false' };
(globalThis as unknown as Data).__oronC21Env = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-c21:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-c21:identity', shortCircuit: true };
    if (specifier === './inbox-generation' && context.parentURL?.endsWith('/lib/oron/inbox.ts')) return { url: 'oron-c21:inbox-generation', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-c21:env') return { format: 'module', source: 'export const env=globalThis.__oronC21Env;export const waitUntil=()=>{};', shortCircuit: true };
    if (url === 'oron-c21:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    if (url === 'oron-c21:inbox-generation') return { format: 'module', source: 'export async function generateInboxDraft(...args){return globalThis.__oronC21InboxDraft(...args)};export async function verifyInboxCalendar(){return true;}', shortCircuit: true };
    return next(url, context);
  },
});

const { ask } = await import('../lib/oron/agent.ts');
const { seal } = await import('../lib/oron/store.ts');
const { ownerActions } = await import('../lib/oron/actions.ts');
const { inboxStore, ownerInbox } = await import('../lib/oron/inbox.ts');
const { deliverTelegramInbox } = await import('../lib/oron/inbox-telegram.ts');
const vault = await import('../lib/oron/composition-vault.ts');
const { compositionChildren, compositionParent } = await import('../lib/oron/composition-store.ts');
const { reserveComposition, claimComposition, cancelComposition } = await import('../lib/oron/composition-store.ts');
const { runComposition } = await import('../lib/oron/composition-runner.ts');
const { admitComposedIntent } = await import('../lib/oron/integration-admission.ts');
const { advanceComposition } = await import('../lib/oron/composition.ts');

type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: () => Promise<unknown>; all: () => Promise<{ results: unknown[] }>; run: () => Promise<{ meta: { changes: number } }> };
function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT,updated_at INTEGER,payload TEXT,reply TEXT,attempts INTEGER DEFAULT 0)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  environment.DB = { prepare, batch: async (steps: Statement[]) => { sqlite.exec('BEGIN'); try { const out = []; for (const step of steps) out.push(await step.run()); sqlite.exec('COMMIT'); return out; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } };
  environment.TOKEN_ENCRYPTION_KEY = btoa('c'.repeat(32));
  const insert = (id: string, kind: string, data: unknown, time = 1) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'owner', kind, JSON.stringify(data), time, time);
  insert('c21', 'conversation', { title: 'C21', preview: '', messageCount: 0 });
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch=(async(input,init)=>{const url=new URL(input instanceof Request?input.url:String(input));if(['127.0.0.1','localhost','[::1]'].includes(url.hostname))return original(input,init);throw new Error('Provider fixture was not installed before an external request');}) as typeof fetch;
  return { sqlite, insert };
}

const output = (value: unknown) => Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }] });
const gmailMessage = () => Response.json({ id: 'atlas-mail', threadId: 'atlas-thread', internalDate: '1790000000000', payload: { mimeType: 'text/plain', headers: [{ name: 'Subject', value: 'Atlas launch' }, { name: 'From', value: 'team@example.test' }, { name: 'Date', value: '24 October 2026' }], body: { data: btoa('PRIVATE_ATLAS_BRIEF. Launch on 1 November.') } } });

test('C-21: actual ask() admission dispatches real bounded provider reads, keeps public research private-free, and replay performs no repeat reads', async t => {
  const f = fixture(t);
  const googleToken = await seal('c21-google-token', 'owner');
  const notionToken = await seal('c21-notion-token', 'owner');
  const githubToken = await seal('c21-github-token', 'owner');
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ googleAccessToken: googleToken, googleExpires: Date.now() + 3_600_000, googleConnectionId: 'c21-google', googleScopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/calendar.events.readonly'], notionToken, githubToken, timeZone: 'Europe/London' }), 1);
  f.insert('gmail', 'source', { provider: 'gmail', title: 'C21 Gmail', status: 'ready', accessStatus: 'available', revision: 1 });
  f.insert('drive', 'source', { provider: 'drive', title: 'Launch Plan', status: 'ready', accessStatus: 'available', revision: 2, docSyncToken: 'c21-drive', selection: { folderId: 'c21-folder', mimeTypes: ['application/vnd.google-apps.document'] } });
  const page = '282ee53894e2805697dee5f26f7e96a1';
  f.insert('notion', 'source', { provider: 'notion', title: 'Project Log', pageId: page, status: 'ready', accessStatus: 'available', revision: 3 });
  f.insert('github', 'source', { provider: 'github', repo: 'example/repo', selection: {}, title: 'C21 issue', status: 'ready', accessStatus: 'available', revision: 4, docSyncToken: 'c21-github' });
  f.insert('vault', 'source', { provider: 'note', origin: 'vault', title: 'C21 vault', status: 'ready', accessStatus: 'available', revision: 5, docSyncToken: 'c21-vault' });
  f.insert('vault-document', 'source-document', { sourceId: 'vault', parentRevision: 5, syncToken: 'c21-vault', title: 'C21 vault profile', content: 'Owner profile: Alex Example', url: 'vault:Desktop/C21.md', provider: 'note' });
  f.insert('calendar', 'source', { provider: 'calendar', title: 'Primary', status: 'ready', accessStatus: 'available', revision: 6, selection: { calendarId: 'primary' } });

  const requests: Array<{ host: string; path: string; body: string }> = [];
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input)); const body = String(init?.body || ''); requests.push({ host: url.hostname, path: url.pathname, body });
    if (url.hostname === 'api.openai.com') {
      const parsed = body ? JSON.parse(body) as Data : {};
      if (Array.isArray(parsed.tools) && parsed.tools.some((tool: Data) => tool.type === 'web_search')) {
        assert.doesNotMatch(body, /PRIVATE_ATLAS_BRIEF|Alex Example|c21-google-token/i, 'public research must receive only public input');
        return Response.json({ output: [{ type: 'web_search_call', action: { sources: [{ url: 'https://public.example.test/atlas' }] } }, { type: 'message', content: [{ type: 'output_text', text: 'Atlas launches publicly on 1 November.', annotations: [{ type: 'url_citation', title: 'Public Atlas', url: 'https://public.example.test/atlas', start_index: 0, end_index: 33 }] }] }] });
      }
      if (parsed.text?.format?.name === 'gmail_queries') return output({ queries: ['Atlas launch'] });
      throw new Error(`unexpected model request ${parsed.text?.format?.name || 'unknown'}`);
    }
    if (url.hostname === 'api.github.com' && url.pathname === '/repos/example/repo') return Response.json({ default_branch: 'main', description: 'GitHub issue evidence', private: true, updated_at: '2026-10-24T12:00:00Z' });
    if (url.hostname === 'api.github.com' && url.pathname === '/repos/example/repo/commits/main') return Response.json({ sha: 'a'.repeat(40) });
    if (url.hostname === 'api.github.com' && url.pathname === '/repos/example/repo/contents/README.md') return Response.json({ content: btoa('Pinned GitHub README evidence'), encoding: 'base64' });
    if (url.hostname === 'api.github.com' && url.pathname === '/repos/example/repo/issues') return Response.json([{ number: 1, title: 'Auth issue', body: 'GitHub issue evidence', state: 'open', updated_at: '2026-10-24T12:00:00Z' }]);
    if (url.hostname === 'api.github.com' && (url.pathname === '/repos/example/repo/pulls' || url.pathname === '/repos/example/repo/releases')) return Response.json([]);
    if (url.hostname === 'gmail.googleapis.com') return url.pathname.endsWith('/messages') ? Response.json({ messages: [{ id: 'atlas-mail' }] }) : gmailMessage();
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files') return Response.json({ files: [{ id: 'c21file', name: 'Launch Plan', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs.google.com/document/d/c21file', modifiedTime: '2026-10-24T12:00:00.000Z' }] });
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files/c21file') return Response.json({ id: 'c21file', name: 'Launch Plan', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs.google.com/document/d/c21file', modifiedTime: '2026-10-24T12:00:00.000Z', ownedByMe: true });
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files/c21file/export') return new Response('Drive launch plan evidence', { headers: { 'content-type': 'text/plain' } });
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/calendar/v3/calendars/primary/events') return Response.json({ items: [{ id: 'c21-event', summary: 'Atlas review', start: { dateTime: '2030-01-03T09:00:00Z' }, end: { dateTime: '2030-01-03T10:00:00Z' }, htmlLink: 'https://calendar.google.com/calendar/event?eid=c21', etag: 'c21-revision' }] });
    if (url.hostname === 'api.notion.com' && url.pathname.startsWith('/v1/blocks/')) return Response.json({ results: [{ id: 'block-1', type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'Notion Project Log evidence' }] } }], has_more: false });
    if (url.hostname === 'api.notion.com' && url.pathname.startsWith('/v1/pages/')) return Response.json({ object: 'page', id: '282ee538-94e2-8056-97de-e5f26f7e96a1', properties: { Name: { type: 'title', title: [{ plain_text: 'Project Log' }] } } });
    throw new Error(`unexpected fixture provider request ${url}`);
  }) as typeof fetch;

  const request = 'Read Gmail for Atlas, Google Drive file "Launch Plan", Notion page "Project Log", GitHub issue, check my calendar on 3 January 2030 and vault. Search the web for Atlas public launch date.';
  await ask('owner', request, false, undefined, 'c21', { workflowRequestId: 'c21-read-retry-01' });
  const parentRow = f.sqlite.prepare("SELECT id FROM records WHERE owner='owner' AND kind='composition-parent'").get() as { id?: string } | undefined;
  assert.ok(parentRow?.id, 'ask() must use composition admission, not a synthetic answer path');
  const parent = await compositionParent('owner', parentRow!.id!); const children = await compositionChildren('owner', parentRow!.id!);
  assert.equal(parent?.budget.reservedChildren, 7, 'the read-only half remains separately scoped real provider children');
  assert.equal(parent?.budget.reservedInvocations, 7);
  assert.equal(parent?.budget.invocations, 7, JSON.stringify(children));
  assert.equal(parent?.budget.writes, 0);
  assert.deepEqual(children.map(child => child.lane).sort(), ['calendar', 'drive', 'github', 'gmail', 'notion', 'public_research', 'vault']);
  assert.ok(children.every(child => child.status === 'succeeded'), JSON.stringify({ children, requests }));
  assert.ok(requests.some(item => item.host === 'gmail.googleapis.com'));
  assert.ok(requests.some(item => item.path === '/drive/v3/files'));
  assert.ok(requests.some(item => item.host === 'api.notion.com'));
  assert.ok(requests.some(item => item.path === '/calendar/v3/calendars/primary/events'));
  assert.ok(requests.some(item => item.host === 'api.openai.com' && item.body.includes('web_search')));
  const providerCalls = requests.length;
  await ask('owner', request, false, undefined, 'c21', { workflowRequestId: 'c21-read-retry-01' });
  const replayParent = f.sqlite.prepare("SELECT id FROM records WHERE owner='owner' AND kind='composition-parent'").get() as { id?: string } | undefined;
  assert.equal(replayParent?.id, parentRow!.id);
  assert.equal(requests.length, providerCalls, 'the same transport request reuses durable completed C21 evidence without repeated provider reads');
});

test('C-21: the full request admits eight bounded children, exact inbox references, and no private text can become the public query', () => {
  const whatsappDraft = 'a'.repeat(32), telegramDraft = 'b'.repeat(32);
  const request = `Read Gmail, Google Drive file "Launch Plan", Notion page "Project Log", GitHub issue, my calendar tomorrow and vault. Search the web for Atlas public launch date. Email the brief to owner@example.test and create a calendar event, Google Task and save it to Notion. Fill this application form, reply in WhatsApp inbox draft ${whatsappDraft} and Telegram Business inbox draft ${telegramDraft}, and export the vault to GitHub.`;
  const intent = admitComposedIntent(request);
  assert.ok(intent);
  assert.deepEqual(intent!.lanes, ['action_batch_a', 'action_batch_b', 'browser_form', 'inbox_telegram_business', 'inbox_whatsapp', 'private_reads', 'public_research', 'vault_export']);
  assert.equal(intent!.publicQuery, 'Atlas public launch date');
  assert.doesNotMatch(intent!.scopes.public_research || '', /gmail|drive|notion|vault|owner@example/i);
  assert.match(intent!.scopes.inbox_whatsapp || '', new RegExp(whatsappDraft));
  assert.match(intent!.scopes.inbox_telegram_business || '', new RegExp(telegramDraft));
});

test('C-21: browser fill and owned submission use distinct approvals and an actual fixture HTTP receipt', async t => {
  const fixture = await createBrowserFixtureServer(); t.after(fixture.close);
  const forms = browserForms(fixture.database as D1Database, { siteOrigin: fixture.origin });
  const deviceId = crypto.randomUUID(), extensionId = 'c'.repeat(32);
  const pairing = await forms.pairing('owner', { deviceId, extensionId });
  const connected = await forms.connect('owner', { code: pairing.code, deviceId, extensionId });
  const snapshot = {
    url: fixture.origin + '/browser-fixture', tabId: 7, navigationId: crypto.randomUUID(),
    form: { id: 'fixture', action: fixture.origin + '/api/browser/fixture-submit', method: 'post' },
    fields: [
      { id: 'name', name: 'name', label: 'Name', type: 'text', autocomplete: 'name', visible: true, disabled: false, readOnly: false },
      { id: 'email', name: 'email', label: 'Email', type: 'email', autocomplete: 'email', visible: true, disabled: false, readOnly: false },
    ],
  };
  const inspection = await forms.inspect('owner', deviceId, snapshot);
  const fields: BrowserReviewedField[] = [
    { id: 'name', value: 'Alex Example', evidence: { kind: 'owner' } },
    { id: 'email', value: 'alex@example.test', evidence: { kind: 'owner' } },
  ];
  const binding = { url: snapshot.url, tabId: snapshot.tabId, navigationId: snapshot.navigationId, schemaHash: inspection.schemaHash };
  const fill = await forms.approve('owner', { inspectionId: inspection.id, operation: 'browser.form.fill', fields });
  await forms.claim('owner', deviceId, { grantId: fill.id, binding });
  const filled = await forms.receipt('owner', deviceId, { grantId: fill.id, status: 'filled', fieldHash: fill.fieldHash });
  assert.equal(filled.status, 'filled');

  const submit = await forms.approve('owner', { inspectionId: inspection.id, operation: 'browser.form.submit_owned', fields });
  const claim = await forms.claim('owner', deviceId, { grantId: submit.id, binding });
  const posted = await fetch(fixture.origin + '/api/browser/fixture-submit', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grantId: submit.id, receiptNonce: claim.receiptNonce!, name: 'Alex Example', email: 'alex@example.test' }),
  });
  assert.equal(posted.status, 200); assert.match(await posted.text(), /Test submission received/);
  assert.equal(fixture.stats.submissions, 1, 'the only form POST is to the disposable owned fixture');
  assert.equal((await forms.status('owner', deviceId, submit.id) as { status: string }).status, 'submitted');
  const replay = await fetch(fixture.origin + '/api/browser/fixture-submit', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grantId: submit.id, receiptNonce: claim.receiptNonce!, name: 'Alex Example', email: 'alex@example.test' }) });
  assert.equal(replay.status, 403, 'a consumed receipt nonce can never make a second submission');
  void connected;
});

test('C-21: every normal action is independently inspected, approved, executed once, and provider-read-back verified', async t => {
  const f = fixture(t), google = await seal('c21-action-google', 'owner'), notion = await seal('c21-action-notion', 'owner');
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ googleAccessToken: google, googleExpires: Date.now() + 3_600_000, googleConnectionId: 'c21-actions', googleScopes: ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/tasks'], notionToken: notion }), 1);
  const writes: string[] = []; let calendarBody: Data | null = null, taskBody: Data | null = null, notionText = '';
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input)); const method = init?.method || 'GET'; const body = init?.body ? JSON.parse(String(init?.body)) as Data : {};
    if (url.hostname === 'gmail.googleapis.com' && url.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'owner@example.test' });
    if (url.hostname === 'gmail.googleapis.com' && url.pathname.endsWith('/send') && method === 'POST') { writes.push('email'); return Response.json({ id: 'c21mail' }); }
    if (url.hostname === 'gmail.googleapis.com' && url.pathname.endsWith('/c21mail')) return Response.json({ id: 'c21mail', labelIds: ['SENT'], payload: { mimeType: 'text/plain', headers: [{ name: 'To', value: 'owner@example.test' }, { name: 'From', value: 'owner@example.test' }, { name: 'Subject', value: 'C21 email' }], body: { data: btoa('C21 email body').replace(/=+$/,'') } } });
    // The live duplicate read before approval/execution: an empty day listing (no existing copy).
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/calendar/v3/calendars/primary/events' && method === 'GET') return Response.json({ items: [] });
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/calendar/v3/calendars/primary/events' && method === 'POST') { writes.push('calendar'); calendarBody = body; return Response.json({ id: body.id }); }
    if (url.hostname === 'www.googleapis.com' && /\/calendar\/v3\/calendars\/primary\/events\/a[a-f0-9]{40}$/.test(url.pathname)) return Response.json({ ...(calendarBody || {}), id: url.pathname.split('/').at(-1), htmlLink: 'https://calendar.google.com/calendar/event?eid=c21' });
    if (url.hostname === 'tasks.googleapis.com' && /^\/tasks\/v1\/users\/@me\/lists\/(?:@|%40)default$/.test(url.pathname)) return Response.json({ id: 'c21-list', title: 'My Tasks' });
    if (url.hostname === 'tasks.googleapis.com' && url.pathname === '/tasks/v1/lists/c21-list/tasks' && method === 'POST') { writes.push('task'); taskBody = body; return Response.json({ id: 'c21task' }); }
    if (url.hostname === 'tasks.googleapis.com' && url.pathname === '/tasks/v1/lists/c21-list/tasks/c21task') return Response.json({ ...(taskBody || {}), id: 'c21task', webViewLink: 'https://tasks.google.com/task/c21task' });
    if (url.hostname === 'api.notion.com' && url.pathname.startsWith('/v1/pages/')) return Response.json({ object: 'page', id: '282ee538-94e2-8056-97de-e5f26f7e96a1', in_trash: false, archived: false, properties: { Name: { type: 'title', title: [{ plain_text: 'Project Log' }] } } });
    if (url.hostname === 'api.notion.com' && url.pathname.endsWith('/children') && method === 'PATCH') { writes.push('notion'); notionText = String((body.children as Data[])[0]?.paragraph && ((body.children as Data[])[0]?.paragraph as Data).rich_text ? ((((body.children as Data[])[0]?.paragraph as Data).rich_text as Data[])[0]?.text as Data).content : ''); return Response.json({ results: [{ id: '11111111-2222-3333-4444-555555555555' }] }); }
    if (url.hostname === 'api.notion.com' && url.pathname === '/v1/blocks/11111111-2222-3333-4444-555555555555') return Response.json({ id: '11111111-2222-3333-4444-555555555555', in_trash: false, parent: { type: 'page_id', page_id: '282ee53894e2805697dee5f26f7e96a1' }, type: 'paragraph', paragraph: { rich_text: [{ text: { content: notionText } }] } });
    throw new Error(`unexpected action fixture request ${method} ${url}`);
  }) as typeof fetch;
  const actions = ownerActions();
  const payloads = [
    { kind: 'email' as const, to: 'owner@example.test', subject: 'C21 email', body: 'C21 email body' },
    { kind: 'calendar' as const, calendarId: 'primary', title: 'C21 meeting', start: '2030-01-03T09:00:00.000Z', end: '2030-01-03T10:00:00.000Z', timeZone: 'Europe/London', description: '', location: '', allDay: false },
    { kind: 'task' as const, taskListId: '@default', title: 'C21 task', notes: '', due: null },
    { kind: 'notion' as const, pageId: '282ee53894e2805697dee5f26f7e96a1', text: 'C21 Notion capture' },
  ];
  const completed: string[] = [];
  for (const payload of payloads) {
    const drafted = await actions.create('owner', payload, { conversationId: 'c21', idempotencyKey: `c21:${payload.kind}` });
    const inspected = await actions.inspect('owner', drafted.id, drafted.revision);
    const approved = await actions.approve('owner', inspected.id, inspected.revision);
    const done = await actions.execute('owner', approved.id, approved.revision);
    assert.equal(done.status, 'succeeded', `${payload.kind}: ${done.error || done.receipt?.detail || ''}`); assert.equal(done.receipt?.verified, true); completed.push(done.id);
    const replay = await actions.get('owner', done.id);
    assert.equal(replay.status, 'succeeded');
  }
  assert.deepEqual(writes.sort(), ['calendar', 'email', 'notion', 'task']);
  assert.equal(new Set(completed).size, 4, 'each action retains an independent approval and receipt record');
});

test('C-21: WhatsApp and Telegram Business replies are separately approved, provider-bound, and non-replayable', async t => {
  fixture(t);
  const inbox = inboxStore(environment.DB as D1Database, { now: () => 10_000, generate: async (_owner, event) => ({ text: `Approved reply to ${event.provider}`, needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: 70_000 }), notify: async () => ({ chatId: 'owner-chat', userId: 'owner-user', messageId: 1, nonce: 'c21-review', expiresAt: 70_000 }) });
  await inbox.connect('owner', 'whatsapp', '447700900001@s.whatsapp.net', crypto.randomUUID());
  await inbox.connect('owner', 'telegram', 'c21-telegram-business'); await inbox.configure('owner', true);
  const events = [
    { provider: 'whatsapp' as const, accountId: '447700900001@s.whatsapp.net', chatId: '447700900002@s.whatsapp.net', senderId: '447700900002@s.whatsapp.net', messageId: 'c21-wa-inbound', receivedAt: 9_000, chatType: 'private' as const, incoming: true, isBot: false, text: 'WhatsApp customer', senderName: 'WA contact' },
    { provider: 'telegram' as const, accountId: 'c21-telegram-business', chatId: '9002', senderId: '9002', messageId: 'c21-tg-inbound', receivedAt: 9_000, chatType: 'private' as const, incoming: true, isBot: false, text: 'Telegram customer', senderName: 'TG contact' },
  ];
  const drafts = []; for (const event of events) { const queued = await inbox.ingest('owner', event); assert.ok(queued); const draft = await inbox.process('owner', queued!.id); await inbox.approve('owner', draft.id, draft.revision); drafts.push(draft); }
  const wa = await inbox.claimDelivery('owner', 'whatsapp', events[0].accountId), tg = await inbox.claimDelivery('owner', 'telegram', events[1].accountId);
  assert.ok(wa && tg); assert.equal(wa!.chatId, events[0].chatId); assert.equal(tg!.chatId, events[1].chatId);
  await inbox.acknowledge('owner', { ...wa!, status: 'sent', providerMessageId: 'c21-wa-sent' }); await inbox.acknowledge('owner', { ...tg!, status: 'sent', providerMessageId: 'c21-tg-sent' });
  assert.equal(await inbox.claimDelivery('owner', 'whatsapp', events[0].accountId), null); assert.equal(await inbox.claimDelivery('owner', 'telegram', events[1].accountId), null);
  assert.equal((await inbox.get('owner', wa!.id)).delivery?.providerMessageId, 'c21-wa-sent'); assert.equal((await inbox.get('owner', tg!.id)).delivery?.providerMessageId, 'c21-tg-sent');
});

test('C-21: reviewed vault export writes once, verifies GitHub read-back, and privacy changes fence approval', async t => {
  const f = fixture(t), token = await seal('c21-vault-token', 'owner');
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ githubToken: token }), 1);
  f.insert('c21-parent', 'composition-parent', { cancelled: false, privacyRevision: 0, status: 'awaiting_approval' });
  f.insert('c21-vault-child', 'composition-child', { parentId: 'c21-parent', conversationId: 'c21', lane: 'vault_export', status: 'awaiting_approval', sourceRevisions: [] });
  f.insert('c21-wiki', 'wiki-page', { title: 'Launch', content: 'C21 approved launch brief', version: 1, sourceIds: [], links: [], reviewed: true });
  let remote = 'old export', puts = 0;
  const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => { if ((init?.method || 'GET') === 'PUT') { puts++; remote = atob((JSON.parse(String(init?.body)) as Data).content as string); return Response.json({ content: { sha: 'b'.repeat(40) }, commit: { sha: 'c21-commit' } }); } return Response.json({ type: 'file', encoding: 'base64', size: remote.length, content: btoa(remote), sha: 'a'.repeat(40) }); };
  const prepared = await vault.prepareCompositionVault('owner', { parentId: 'c21-parent', id: 'c21-vault-child', idempotencyKey: 'c21-vault' });
  const inspected = await vault.inspectCompositionVault('owner', prepared.reviewId, { repository: 'example/vault', branch: 'main', path: 'pages/c21-wiki.md' }, fetcher as typeof fetch);
  await vault.approveCompositionVault('owner', prepared.reviewId, { revision: inspected.revision });
  const done = await vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch);
  assert.equal(done.status, 'verified'); assert.equal(puts, 1); assert.match(remote, /C21 approved launch brief/);
  await vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch); assert.equal(puts, 1, 'verified export replay never sends another PUT');
  f.insert('c21-vault-stale', 'composition-child', { parentId: 'c21-parent', conversationId: 'c21', lane: 'vault_export', status: 'awaiting_approval', sourceRevisions: [] });
  const stale = await vault.prepareCompositionVault('owner', { parentId: 'c21-parent', id: 'c21-vault-stale', idempotencyKey: 'c21-vault-stale' });
  const staleInspection = await vault.inspectCompositionVault('owner', stale.reviewId, { repository: 'example/vault', branch: 'main', path: 'pages/c21-wiki.md' }, fetcher as typeof fetch);
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.privacyRevision',1) WHERE id='c21-parent'").run();
  await assert.rejects(vault.approveCompositionVault('owner', stale.reviewId, { revision: staleInspection.revision }), /no longer current/);
});

test('C-21: cancelling the parent fences all queued integration calls before dispatch', async t => {
  fixture(t); const intent = admitComposedIntent('Check Gmail for Atlas and my calendar tomorrow.')!;
  const reserved = await reserveComposition('owner', { conversationId: 'c21', intent, head: null }); const claimed = await claimComposition('owner', reserved.parent.id); assert.ok(claimed);
  await cancelComposition('owner', reserved.parent.id); let calls = 0;
  await runComposition('owner', reserved.parent.id, { gmail: async () => { calls++; return {}; }, calendar: async () => { calls++; return {}; } }, claimed!.lease.fence);
  assert.equal(calls, 0); assert.equal((await compositionParent('owner', reserved.parent.id))?.status, 'cancelled');
});

test('C-21: one owner Telegram turn completes every integration lane with real owned transports, review records, receipts, and replay fences', async t => {
  const f = fixture(t);
  const browser = await createBrowserFixtureServer(); t.after(browser.close);
  const originalFetch = globalThis.fetch, originalOrigin = environment.SITE_ORIGIN;
  environment.SITE_ORIGIN = browser.origin; t.after(() => { environment.SITE_ORIGIN = originalOrigin; });
  const google = await seal('c21-joined-google', 'owner'), notion = await seal('c21-joined-notion', 'owner'), github = await seal('c21-joined-github', 'owner'), telegram = await seal('55555:c21-joined', 'owner');
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner','owner',1);
  const page = '282ee53894e2805697dee5f26f7e96a1', waAccount = '447700900001@s.whatsapp.net', waContact = '447700900002@s.whatsapp.net', tgAccount = 'c21-business', tgChat = '777001';
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ googleAccessToken: google, googleExpires: Date.now() + 3_600_000, googleConnectionId: 'c21-joined', googleScopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/calendar.events.readonly', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/tasks'], notionToken: notion, githubToken: github, telegramToken: telegram, telegramChatId: tgChat, telegramUserId: tgChat, timeZone: 'Europe/London' }), 1);
  f.insert('gmail', 'source', { provider: 'gmail', title: 'C21 Gmail', status: 'ready', accessStatus: 'available', revision: 1 });
  f.insert('drive', 'source', { provider: 'drive', title: 'Launch Plan', status: 'ready', accessStatus: 'available', revision: 2, docSyncToken: 'joined-drive', selection: { folderId: 'joined-folder', mimeTypes: ['application/vnd.google-apps.document'] } });
  f.insert('notion', 'source', { provider: 'notion', title: 'Project Log', pageId: page, status: 'ready', accessStatus: 'available', revision: 3 });
  f.insert('github', 'source', { provider: 'github', repo: 'example/repo', selection: {}, title: 'C21 issue', status: 'ready', accessStatus: 'available', revision: 4, docSyncToken: 'joined-github' });
  f.insert('vault', 'source', { provider: 'note', origin: 'vault', title: 'C21 vault', status: 'ready', accessStatus: 'available', revision: 5, docSyncToken: 'joined-vault' });
  f.insert('vault-document', 'source-document', { sourceId: 'vault', parentRevision: 5, syncToken: 'joined-vault', title: 'Vault owner profile', content: 'Vault profile\nName: Alex Example\nEmail: alex@example.test', url: 'vault:Desktop/Profile.md', provider: 'note' });
  f.insert('calendar', 'source', { provider: 'calendar', title: 'Primary', status: 'ready', accessStatus: 'available', revision: 6, selection: { calendarId: 'primary' } });
  f.insert('c21-wiki', 'wiki-page', { title: 'Launch', content: 'C21 approved launch brief', version: 1, sourceIds: [], links: [], reviewed: true });

  const forms = browserForms(environment.DB as D1Database, { siteOrigin: browser.origin });
  const deviceId = crypto.randomUUID(), extensionId = 'd'.repeat(32), pairing = await forms.pairing('owner', { deviceId, extensionId });
  await forms.connect('owner', { code: pairing.code, deviceId, extensionId });
  const snapshot = { url: browser.origin + '/browser-fixture', tabId: 21, navigationId: crypto.randomUUID(), form: { id: 'fixture', action: browser.origin + '/api/browser/fixture-submit', method: 'post' }, fields: [{ id: 'name', name: 'name', label: 'Name', type: 'text', autocomplete: 'name', visible: true, disabled: false, readOnly: false }, { id: 'email', name: 'email', label: 'Email', type: 'email', autocomplete: 'email', visible: true, disabled: false, readOnly: false },{id:'message',name:'message',label:'Message',type:'textarea',autocomplete:'',visible:true,disabled:false,readOnly:false}] };
  const inspection = await forms.inspect('owner', deviceId, snapshot);

  (globalThis as unknown as Data).__oronC21InboxDraft = async (_owner: string, event: { provider: string }) => ({ text: `Owned ${event.provider} reply`, needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: Date.now() + 60_000 });
  const inbox = ownerInbox(); await inbox.connect('owner', 'whatsapp', waAccount, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'); await inbox.connect('owner', 'telegram', tgAccount); await inbox.configure('owner', true);
  const makeDraft = async (provider: 'whatsapp' | 'telegram', accountId: string, chatId: string) => { const queued = await inbox.ingest('owner', { provider, accountId, chatId, senderId: chatId, messageId: `${provider}-joined`, receivedAt: Date.now(), chatType: 'private', incoming: true, isBot: false, text: `${provider} customer`, senderName: 'Customer' }); assert.ok(queued); return inbox.process('owner', queued!.id); };
  const waDraft = await makeDraft('whatsapp', waAccount, waContact), tgDraft = await makeDraft('telegram', tgAccount, '9002');

  const writes: string[] = [],ownerMessages:Data[]=[],ownerReviewEdits:Data[]=[]; let calendarPayload: Data = {}, taskPayload: Data = {}, notionText = '', vaultRemote = 'old export', telegramSends = 0, whatsappSends = 0;
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input)); const method = init?.method || 'GET'; const raw = String(init?.body || '');
    if (url.origin === browser.origin) return originalFetch(input, init);
    if (url.hostname === 'api.openai.com') { const body = raw ? JSON.parse(raw) as Data : {}; if (Array.isArray(body.tools) && body.tools.some((tool: Data) => tool.type === 'web_search')) { assert.doesNotMatch(raw, /Alex Example|c21-joined-google|PRIVATE_ATLAS/i); return Response.json({ output: [{ type: 'web_search_call', action: { sources: [{ url: 'https://public.example.test/atlas' }] } }, { type: 'message', content: [{ type: 'output_text', text: 'Public Atlas launch', annotations: [{ type: 'url_citation', title: 'Public Atlas', url: 'https://public.example.test/atlas', start_index: 0, end_index: 19 }] }] }] }); }
      if (body.text?.format?.name === 'gmail_queries') return output({ queries: ['Atlas launch'] });
      if (Array.isArray(body.tools) && body.tools.some((tool: Data) => tool.name === 'prepare_external_action')) { const turn = JSON.parse(body.input.find((part: Data) => part.role === 'user').content).currentHumanTurn as string; const kind = /calendar event/i.test(turn) ? 'calendar' : /Google Task/i.test(turn) ? 'task' : /Notion/i.test(turn) ? 'notion' : 'email'; if(kind==='notion'){assert.ok(raw.includes('https://docs.google.com/document/d/c21file'),'the Drive citation is available to the capture model');assert.ok(raw.includes('https://public.example.test/atlas'),'the verified public citation is available to the capture model');assert.match(raw,/Drive launch plan evidence/,'Drive content reaches the capture proposal');assert.match(raw,/Public Atlas launch/,'cited public evidence reaches the same reviewed capture');} const args = kind === 'email' ? { requestedAction: true, kind, to: 'owner@example.test', subject: 'C21 email', body: 'C21 email body' } : kind === 'calendar' ? { requestedAction: true, kind, calendarId: 'primary', title: 'C21 event', start: '2030-01-03T09:00:00.000Z', end: '2030-01-03T10:00:00.000Z', timeZone: 'Europe/London', description: '', location: '', allDay: false } : kind === 'task' ? { requestedAction: true, kind, taskListId: '@default', title: 'C21 task', notes: '', due: null } : { requestedAction: true, kind, pageId: page, text: 'Drive launch plan evidence\nSource: https://docs.google.com/document/d/c21file\nPublic Atlas launch\nSource: https://public.example.test/atlas' }; return Response.json({ output: [{ type: 'function_call', name: 'prepare_external_action', call_id: `c21-${kind}`, arguments: JSON.stringify(args) }] }); }
      throw new Error(`unexpected model fixture ${body.text?.format?.name || 'request'}`); }
    if (url.hostname === 'api.telegram.org') { const methodName = url.pathname.split('/').at(-1); if (methodName === 'getBusinessConnection') return Response.json({ ok: true, result: { id: tgAccount, user: { id: Number(tgChat) }, user_chat_id: Number(tgChat), is_enabled: true, rights: { can_reply: true } } }); if (methodName === 'sendMessage') { const body=JSON.parse(raw); if(String(body.chat_id)===tgChat){ownerMessages.push(body);return Response.json({ok:true,result:{message_id:800+ownerMessages.length,chat:{id:Number(tgChat)}}});} assert.equal(String(body.chat_id),'9002'); assert.equal(body.business_connection_id,tgAccount); assert.equal(body.text,'Owned telegram reply'); telegramSends++; return Response.json({ ok: true, result: { message_id: 600 + telegramSends, chat: { id: Number(body.chat_id) } } }); } if(methodName==='editMessageReplyMarkup'){ownerReviewEdits.push(JSON.parse(raw));return Response.json({ok:true,result:true});} if(methodName==='answerCallbackQuery')return Response.json({ok:true,result:true}); throw new Error(`unexpected telegram ${methodName}`); }
    if (url.hostname === 'gmail.googleapis.com') { if (url.pathname.endsWith('/messages') && method === 'GET') return Response.json({ messages: [{ id: 'atlas-mail' }] }); if (url.pathname.endsWith('/messages/atlas-mail')) return gmailMessage(); if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'owner@example.test' }); if (url.pathname.endsWith('/send') && method === 'POST') { writes.push('email'); return Response.json({ id: 'c21mail' }); } if (url.pathname.endsWith('/messages/c21mail')) return Response.json({ id: 'c21mail', labelIds: ['SENT'], payload: { mimeType: 'text/plain', headers: [{ name: 'To', value: 'owner@example.test' }, { name: 'From', value: 'owner@example.test' }, { name: 'Subject', value: 'C21 email' }], body: { data: btoa('C21 email body') } } }); }
    if (url.hostname === 'www.googleapis.com') { if (url.pathname === '/drive/v3/files') return Response.json({ files: [{ id: 'c21file', name: 'Launch Plan', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs.google.com/document/d/c21file', modifiedTime: '2026-10-24T12:00:00Z' }] }); if (url.pathname === '/drive/v3/files/c21file') return Response.json({ id: 'c21file', name: 'Launch Plan', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs.google.com/document/d/c21file', modifiedTime: '2026-10-24T12:00:00Z', ownedByMe: true }); if (url.pathname === '/drive/v3/files/c21file/export') return new Response('Drive launch plan evidence'); if (url.pathname === '/calendar/v3/calendars/primary/events' && method === 'GET') return Response.json({ items: [{ id: 'c21-event', summary: 'Atlas review', start: { dateTime: '2030-01-03T09:00:00Z' }, end: { dateTime: '2030-01-03T10:00:00Z' }, htmlLink: 'https://calendar.google.com/event', etag: 'c21' }] }); if (url.pathname === '/calendar/v3/calendars/primary/events' && method === 'POST') { writes.push('calendar'); calendarPayload = JSON.parse(raw); return Response.json({ id: calendarPayload.id }); } if (/\/calendar\/v3\/calendars\/primary\/events\//.test(url.pathname)) return Response.json({ ...calendarPayload, id: url.pathname.split('/').at(-1), htmlLink: 'https://calendar.google.com/event' }); }
    if (url.hostname === 'tasks.googleapis.com') {
      if (url.pathname.endsWith('/lists/@default') || url.pathname.endsWith('/lists/%40default')) return Response.json({ id: 'c21-list', title: 'My Tasks' });
      if (url.pathname === '/tasks/v1/lists/c21-list/tasks' && method === 'POST') { writes.push('task'); taskPayload = JSON.parse(raw); return Response.json({ id: 'c21task' }); }
      if (url.pathname === '/tasks/v1/lists/c21-list/tasks/c21task') return Response.json({ ...taskPayload, id: 'c21task', webViewLink: 'https://tasks.google.com/task/c21task' });
    }
    if (url.hostname === 'api.notion.com') { const blockId = '11111111-2222-3333-4444-555555555555'; if (url.pathname.endsWith('/children') && method === 'GET') return Response.json({ results: notionText ? [{ id: blockId, type: 'paragraph', in_trash: false, parent: { type: 'page_id', page_id: page }, paragraph: { rich_text: [{ text: { content: notionText } }] } }] : [{ id: 'block-1', type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'Notion Project Log evidence' }] } }], has_more: false }); if (url.pathname.startsWith('/v1/blocks/') && !url.pathname.endsWith('/children')) return Response.json({ id: blockId, in_trash: false, parent: { type: 'page_id', page_id: page }, type: 'paragraph', paragraph: { rich_text: [{ text: { content: notionText || 'Notion Project Log evidence' } }] } }); if (url.pathname.startsWith('/v1/pages/')) return Response.json({ object: 'page', id: page, in_trash: false, archived: false, properties: { Name: { type: 'title', title: [{ plain_text: 'Project Log' }] } } }); if (url.pathname.endsWith('/children') && method === 'PATCH') { writes.push('notion'); notionText = String((JSON.parse(raw) as Data).children?.[0]?.paragraph?.rich_text?.map((part: Data) => part.text?.content || '').join('') || ''); return Response.json({ results: [{ id: blockId }] }); } }
    if (url.hostname === 'api.github.com') { if (url.pathname === '/repos/example/repo') return Response.json({ default_branch: 'main', private: true, updated_at: '2026-10-24T12:00:00Z' }); if (url.pathname === '/repos/example/repo/commits/main') return Response.json({ sha: 'a'.repeat(40) }); if (url.pathname === '/repos/example/repo/contents/README.md') return Response.json({ content: btoa('GitHub evidence'), encoding: 'base64' }); if (url.pathname === '/repos/example/repo/issues') return Response.json([{ number: 1, title: 'C21 issue', body: 'GitHub issue evidence', state: 'open', updated_at: '2026-10-24T12:00:00Z' }]); if (url.pathname.endsWith('/pulls') || url.pathname.endsWith('/releases')) return Response.json([]); if (url.pathname.startsWith('/repos/example/vault/contents/')) { if (method === 'PUT') { writes.push('vault'); vaultRemote = atob((JSON.parse(raw) as Data).content as string); return Response.json({ content: { sha: 'v'.repeat(40) }, commit: { sha: 'joined-commit' } }); } return Response.json({ type: 'file', encoding: 'base64', size: vaultRemote.length, content: btoa(vaultRemote), sha: 'a'.repeat(40) }); } }
    throw new Error(`unexpected joined fixture ${method} ${url}`);
  }) as typeof fetch;

  const request = `Read Gmail for Atlas, Google Drive file "Launch Plan", Notion page "Project Log", GitHub issue, check my calendar on 3 January 2030 and vault. Search the web for Atlas public launch date. Email the combined brief to owner@example.test, create a calendar event named C21 event on 3 January 2030 from 09:00 to 10:00 UTC, create a Google Task named C21 task and save the combined brief to Notion page ${page}. Fill and submit this application form ${snapshot.url} using the combined brief. Reply in WhatsApp inbox draft ${waDraft.id} and Telegram Business inbox draft ${tgDraft.id}, and export the vault to GitHub.`;
  const {handleUpdate}=await import('../lib/oron/telegram.ts');const background:Promise<unknown>[]=[];const ownerUpdate={update_id:21001,message:{message_id:21001,date:Math.floor(Date.now()/1000),from:{id:Number(tgChat),is_bot:false},chat:{id:Number(tgChat),type:'private'},text:request}};
  await handleUpdate(ownerUpdate,{waitUntil:work=>background.push(work)});await Promise.allSettled(background);
  assert.equal((f.sqlite.prepare('SELECT status FROM telegram_updates WHERE id=21001').get() as {status:string})?.status,'done');
  assert.equal(ownerReviewEdits.filter(message=>message.reply_markup?.inline_keyboard?.length).length,4,'four exact action review cards reach the paired owner');
  const parentId = (f.sqlite.prepare("SELECT id FROM records WHERE kind='composition-parent'").get() as { id: string }).id;
  let children = await compositionChildren('owner', parentId); assert.equal(children.length, 8); assert.ok(children.some(child => child.lane === 'private_reads' && child.status === 'succeeded'), JSON.stringify(children));
  assert.match(children.find(child => child.lane === 'inbox_whatsapp')!.scope, new RegExp(waDraft.id)); assert.match(children.find(child => child.lane === 'inbox_telegram_business')!.scope, new RegExp(tgDraft.id));
  const browserChild = children.find(child => child.lane === 'browser_form')!; const rawProposal = f.sqlite.prepare("SELECT data FROM records WHERE kind='browser-proposal'").get() as { data: string }; const proposal = JSON.parse(rawProposal.data) as { id: string; compositionParentId:string;childId:string;fields: BrowserReviewedField[] }; assert.equal(proposal.fields.length,3);assert.equal(proposal.fields.find(field=>field.id==='message')?.value,'Public Atlas launch');assert.equal(proposal.compositionParentId,parentId);assert.equal(proposal.childId,browserChild.id); const fields = proposal.fields, binding = { url: snapshot.url, tabId: snapshot.tabId, navigationId: snapshot.navigationId, schemaHash: inspection.schemaHash };
  const fill = await forms.approve('owner', { inspectionId: inspection.id, proposalId: proposal.id, operation: 'browser.form.fill', fields }); await forms.claim('owner', deviceId, { grantId: fill.id, binding }); await forms.receipt('owner', deviceId, { grantId: fill.id, status: 'filled', fieldHash: fill.fieldHash });
  const submit = await forms.approve('owner', { inspectionId: inspection.id, proposalId: proposal.id, operation: 'browser.form.submit_owned', fields }); const claim = await forms.claim('owner', deviceId, { grantId: submit.id, binding }); for (const row of f.sqlite.prepare('SELECT * FROM records').all() as Array<{ id: string; owner: string; kind: string; data: string; created_at: number; updated_at: number }>) browser.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(row.id, row.owner, row.kind, row.data, row.created_at, row.updated_at); const sent = await fetch(browser.origin + '/api/browser/fixture-submit', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grantId: submit.id, receiptNonce: claim.receiptNonce!, name: 'Alex Example', email: 'alex@example.test',message:'Public Atlas launch' }) }); assert.equal(sent.status, 200); for (const row of browser.sqlite.prepare("SELECT * FROM records WHERE kind LIKE 'browser-%'").all() as Array<{ id: string; data: string; updated_at: number }>) f.sqlite.prepare('UPDATE records SET data=?,updated_at=? WHERE id=?').run(row.data, row.updated_at, row.id); assert.equal(browser.stats.submissions, 1);
  const actions = ownerActions(); const actionIds = children.filter(child => child.lane.startsWith('action_batch')).flatMap(child => child.receiptRefs); assert.equal(actionIds.length, 4, JSON.stringify(children));
  const approvalCards=ownerReviewEdits.slice();let confirmed=0;
  const firstCard=approvalCards[0],firstCallback=firstCard.reply_markup.inline_keyboard[0][0].callback_data as string;
  const rejectedCallback=(updateId:number,fromId:number,chatId:number,data=firstCallback)=>({update_id:updateId,callback_query:{id:`c21-rejected-${updateId}`,from:{id:fromId,is_bot:false},message:{message_id:firstCard.message_id,chat:{id:chatId,type:'private'}},data}});
  const writesBeforeInvalid=writes.length;
  await handleUpdate(rejectedCallback(21990,Number(tgChat)+1,Number(tgChat)));
  await handleUpdate(rejectedCallback(21991,Number(tgChat),Number(tgChat)+1));
  await handleUpdate(rejectedCallback(21992,Number(tgChat),Number(tgChat),`oa:${'0'.repeat(48)}`));
  const challengeRow=f.sqlite.prepare('SELECT key,value FROM keys WHERE value LIKE ?').get(`%"messageId":${firstCard.message_id},%`) as {key:string;value:string};assert.ok(challengeRow,'the exact owner review challenge is durable');
  f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({...JSON.parse(challengeRow.value),expiresAt:Date.now()-1}),challengeRow.key);
  await handleUpdate(rejectedCallback(21993,Number(tgChat),Number(tgChat)));
  assert.equal(writes.length,writesBeforeInvalid,'wrong owner, wrong chat, changed nonce and expired challenge authorize no mutation');
  assert.ok((await Promise.all(actionIds.map(id=>actions.get('owner',id)))).every(action=>action.status==='draft'));
  f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(challengeRow.value,challengeRow.key);
  for(const card of approvalCards){const callback={update_id:22000+confirmed,callback_query:{id:`c21-owner-${confirmed}`,from:{id:Number(tgChat),is_bot:false},message:{message_id:card.message_id,chat:{id:Number(tgChat),type:'private'}},data:card.reply_markup.inline_keyboard[0][0].callback_data}};await handleUpdate(callback);confirmed++;const current=await Promise.all(actionIds.map(id=>actions.get('owner',id)));assert.equal(current.filter(action=>action.status==='succeeded'&&action.receipt?.verified).length,confirmed,'one Telegram approval runs only its own exact action');const before=writes.length;await handleUpdate(callback);assert.equal(writes.length,before,'duplicate callback delivery cannot repeat a provider mutation');}
  assert.deepEqual((await Promise.all(actionIds.map(id=>actions.get('owner',id)))).map(action=>action.payload.kind).sort(),['calendar','email','notion','task']);
  for (let i = 0; i < 3; i++) await advanceComposition('owner', parentId);
  await inbox.approve('owner', waDraft.id, waDraft.revision); await inbox.approve('owner', tgDraft.id, tgDraft.revision);
  const { inboxServiceRequest } = await import('../lib/oron/inbox-api.ts'); const spoolDir = await mkdtemp(path.join(os.tmpdir(), 'oron-c21-joined-')); t.after(() => rm(spoolDir, { recursive: true, force: true })); const bridge = new BridgeRuntime({ spool: new LocalSpool(spoolDir), sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', request: async (endpoint: string, body: Record<string, unknown>) => inboxServiceRequest('owner', new Request(`https://oron.test/api/service/inbox/${endpoint}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), endpoint) as Promise<Record<string, unknown>>, sendMessage: async (chatId: string,message: {text:string}) => {assert.equal(chatId,waContact);assert.equal(message.text,'Owned whatsapp reply');return {key:{id:`wa-${++whatsappSends}`}};} });
  await bridge.spool.init(); bridge.setIdentity(waAccount); await bridge.connected(); await bridge.pump(); await deliverTelegramInbox('owner'); assert.equal((await inbox.get('owner', waDraft.id)).status, 'sent'); assert.equal((await inbox.get('owner', tgDraft.id)).status, 'sent'); assert.equal(whatsappSends, 1); assert.equal(telegramSends,1);
  children = await compositionChildren('owner', parentId); const vaultChild = children.find(child => child.lane === 'vault_export')!, reviewId = vaultChild.receiptRefs[0]; const inspectedVault = await vault.inspectCompositionVault('owner', reviewId, { repository: 'example/vault', branch: 'main', path: 'pages/c21-wiki.md' }); await vault.approveCompositionVault('owner', reviewId, { revision: inspectedVault.revision }); const vaultDone = await vault.executeCompositionVault('owner', reviewId); assert.equal(vaultDone.status, 'verified');
  for (let i = 0; i < 6; i++) await advanceComposition('owner', parentId);
  const parent = await compositionParent('owner', parentId); children = await compositionChildren('owner', parentId); assert.equal(parent?.status, 'succeeded', JSON.stringify({ parent, children })); assert.equal(children.length, 8); assert.ok(children.every(child => child.status === 'succeeded' && child.receiptRefs.length)); assert.deepEqual(writes.sort(), ['calendar', 'email', 'notion', 'task', 'vault']);
  const captured=(await Promise.all(actionIds.map(id=>actions.get('owner',id)))).find(action=>action.payload.kind==='notion')!;assert.equal(captured.payload.kind,'notion');if(captured.payload.kind==='notion'){assert.match(captured.payload.text,/https:\/\/docs.google.com\/document\/d\/c21file/);assert.match(captured.payload.text,/https:\/\/public.example.test\/atlas/);assert.ok(captured.sourceRevisions?.some(ref=>ref.id==='drive'&&ref.revision===2));} assert.equal(parent?.budget.writes,9);assert.ok(parent!.budget.invocations<=24); const writesBeforeReplay = writes.length + whatsappSends + telegramSends + browser.stats.submissions; const ownerBeforeReplay=ownerMessages.length;await handleUpdate(ownerUpdate);assert.equal(ownerMessages.length,ownerBeforeReplay,'same Telegram update cannot duplicate its reply or review cards'); await advanceComposition('owner', parentId); assert.equal(writes.length + whatsappSends + telegramSends + browser.stats.submissions, writesBeforeReplay, 'all provider writes stay one-shot on replay');
});
