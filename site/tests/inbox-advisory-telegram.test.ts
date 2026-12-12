import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

const env: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronAdvisoryTestEnv = env;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-advisory-test:env', shortCircuit: true };
    if (specifier === './actions' && /\/(?:inbox-advisory|telegram)\.ts$/.test(context.parentURL ?? '')) return { url: 'oron-advisory-test:actions', shortCircuit: true };
    if (specifier === './calendar-availability' && context.parentURL?.endsWith('/inbox-advisory.ts')) return { url: 'oron-advisory-test:calendar', shortCircuit: true };
    if (specifier === './openai-decisions-api' && context.parentURL?.endsWith('/inbox-advisory.ts')) return { url: 'oron-advisory-test:decisions', shortCircuit: true };
    if (specifier === './openai-agents-api' && context.parentURL?.endsWith('/inbox-advisory.ts')) return { url: 'oron-advisory-test:agents', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-advisory-test:env') return { format: 'module', source: 'export const env=globalThis.__oronAdvisoryTestEnv;', shortCircuit: true };
    if (url === 'oron-advisory-test:actions') return { format: 'module', source: 'export const ownerActions=()=>globalThis.__oronTestOwnerActions;', shortCircuit: true };
    if (url === 'oron-advisory-test:calendar') return { format: 'module', source: 'export async function readCalendarBusy(...args){return globalThis.__oronCalendarBusy(...args)}', shortCircuit: true };
    if (url === 'oron-advisory-test:decisions') return { format: 'module', source: 'export function createOpenAIDecisionsApi(){return {createDecision:(...args)=>globalThis.__oronDecision(...args)}}', shortCircuit: true };
    if (url === 'oron-advisory-test:agents') return { format: 'module', source: 'export function createOpenAIAgentsApi(){return {createAndRunSession:(...args)=>globalThis.__oronAgent(...args)}}', shortCircuit: true };
    return next(url, context);
  },
});

type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: <T>() => Promise<T | null>; all: <T>() => Promise<{ results: T[] }>; run: () => Promise<{ success: boolean; meta: { changes: number } }> };
const sqlite = new DatabaseSync(':memory:');
sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
  bind: (...bound) => prepare(sql, bound),
  first: async <T>() => (sqlite.prepare(sql).get(...values) ?? null) as T | null,
  all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
  run: async () => {
    if (failNextOwnerSourceMetadataInsert && sql.includes("VALUES(?,?,'source',?,?,?)") && values.some(value => typeof value === 'string' && value.includes('"provider":"owner-supplied"'))) {
      failNextOwnerSourceMetadataInsert = false;
      throw new Error('injected owner source metadata write failure');
    }
    return { success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } };
  },
});
env.DB = { prepare, batch: async (statements: Statement[]) => Promise.all(statements.map(statement => statement.run())) } as unknown as D1Database;
env.TELEGRAM_BOT_TOKEN = '123456:abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM';
const { admitWhatsAppAdvisory, createOwnerSuppliedHikingAdvisory, drainWhatsAppAdvisories, findRetainedWhatsAppMessages, handleWhatsAppAdvisoryTelegramUpdate, processWhatsAppAdvisory, requestWhatsAppAdvisoryLookup, saveOwnerSuppliedWhatsAppMessage } = await import('../lib/oron/inbox-advisory.ts');
const { runWhatsAppMeetingBooking, whatsAppMeetingExecutionGuard } = await import('../lib/oron/whatsapp-meeting-booking.ts');
const OWNER = 'owner', CHAT = 'chat-1', USER = 'user-1', GENERATION = 'wa-gen-1';
let sent: Array<{ method: string; payload: Record<string, unknown> }> = [];
let failNextOwnerSourceMetadataInsert = false;
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input, init) => {
  const method = String(input).split('/').pop()!;
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(String(init?.body ?? '{}')); } catch { /* Telegram test payload is JSON. */ }
  sent.push({ method, payload });
  return Response.json({ ok: true, result: method === 'sendMessage' ? { message_id: 300 } : true });
}) as typeof fetch;

beforeEach(() => {
  sqlite.exec('DELETE FROM records; DELETE FROM keys;');
  sent = [];
  failNextOwnerSourceMetadataInsert = false;
  delete (globalThis as Record<string, unknown>).__oronTestOwnerActions;
  delete (globalThis as Record<string, unknown>).__oronDecision;
  delete (globalThis as Record<string, unknown>).__oronAgent;
  (globalThis as Record<string, unknown>).__oronCalendarBusy = async (_owner: string, _calendars: string[], start: number, end: number, _zone: string, options?: { onConnectionGuard?: (guard: { field: 'googleAccessToken'; value: string }) => void }) => { options?.onConnectionGuard?.({ field: 'googleAccessToken', value: 'calendar-token' }); return { status: 'complete', busy: [], calendars: ['primary'], start, end }; };
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run(`settings:${OWNER}`, JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER }), Date.now());
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run(`inbox-config:${OWNER}`, JSON.stringify({ enabled: false, accounts: { whatsapp: { id: 'wa-account', generation: GENERATION, connectedAt: Date.now() - 1000 } } }), Date.now());
});

test('named WhatsApp invitation lookup states when no retained source exists and asks for resend', async () => {
  const result = await requestWhatsAppAdvisoryLookup(OWNER, 'Find Yan Jin’s WhatsApp invitation to go hiking on 15 November 2026 and check whether I’m free that day.');
  assert.equal(result.handled, true);
  assert.match(result.message || '', /only search WhatsApp messages that Oron has already retained/i);
  assert.match(result.message || '', /forward or resend/i);
  assert.match(result.message || '', /will not invent/i);
  assert.doesNotMatch(result.message || '', /Notion/i);
  assert.equal(sent.length, 0, 'no unrelated source lookup or external message is performed');
});

test('owner-supplied evidence repairs a partial metadata write and rejects conflicting metadata', async () => {
  env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  const input = { text: 'Yan Jin’s family is going for a hike on Monday 9 November 2026. Would you like to come?', senderName: 'Yan Jin', promptMessageId: 44, updateId: 45 };
  failNextOwnerSourceMetadataInsert = true;
  await assert.rejects(() => saveOwnerSuppliedWhatsAppMessage(OWNER, input), /injected owner source metadata write failure/);
  const ownerRow = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='owner-supplied-whatsapp-message'").get(OWNER) as { data: string };
  assert.ok(ownerRow, 'the encrypted owner reply is durable despite the injected metadata failure');
  const repaired = await saveOwnerSuppliedWhatsAppMessage(OWNER, input);
  const evidence = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id=?").get(OWNER, repaired.evidenceSourceId) as { data: string };
  assert.equal(JSON.parse(evidence.data).provider, 'owner-supplied');
  const found = await findRetainedWhatsAppMessages(OWNER, 'hiking with Yan Jin');
  assert.equal(found.length, 1);
  assert.equal(found[0].provenance.provider, 'owner_supplied');
  assert.equal(found[0].receivedAt, null);
  assert.deepEqual(Object.keys(found[0].provenance).sort(), ['eventHash', 'promptMessageId', 'provider']);

  sqlite.prepare("UPDATE records SET data=json_set(data,'$.provider','different-provider') WHERE owner=? AND kind='source' AND id=?").run(OWNER, repaired.evidenceSourceId);
  await assert.rejects(() => saveOwnerSuppliedWhatsAppMessage(OWNER, input), /could not be safely retained/);
  const stillConflicting = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id=?").get(OWNER, repaired.evidenceSourceId) as { data: string };
  assert.equal(JSON.parse(stillConflicting.data).provider, 'different-provider', 'repair never overwrites a conflicting source row');
});

test('owner-supplied evidence cleanup is bounded and retains any action-referenced source', async () => {
  env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  const now = Date.now();
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER, actionConnectionRevision: '1' }), `settings:${OWNER}`);
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('expired-source-action-context', OWNER, 'conversation', JSON.stringify({ title: 'Expired source test' }), now, now);
  for (let index = 0; index < 25; index++) {
    const sourceId = `expired-owner-source-${index}`, ownerId = `expired-owner-text-${index}`;
    const data = { provider: 'owner-supplied', origin: 'private-owner-supplied', internalOnly: true, title: 'Owner-supplied WhatsApp text (unverified)', content: '', url: '', status: 'ready', accessStatus: 'available', revision: 1, expiresAt: now - 1, eventHash: `hash-${index}` };
    sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(sourceId, OWNER, 'source', JSON.stringify(data), now - 1000 + index, now - 1000 + index);
    sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(ownerId, OWNER, 'owner-supplied-whatsapp-message', JSON.stringify({ sourceRecordId: sourceId, eventHash: `hash-${index}`, status: 'ready', expiry: now - 1 }), now - 1000 + index, now - 1000 + index);
  }
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('action-referencing-expired-source', OWNER, 'action', JSON.stringify({ status: 'succeeded', sourceRevisions: [{ id: 'expired-owner-source-0', revision: 1 }] }), now, now);
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('active-action-referencing-expired-source', OWNER, 'action', JSON.stringify({ status: 'draft', sourceRevisions: [{ id: 'expired-owner-source-1', revision: 1 }] }), now, now);
  for (let index = 0; index < 105; index++) sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(`unrelated-action-${index}`, OWNER, 'action', JSON.stringify({ status: 'succeeded', sourceIds: [] }), now, now);
  const result = await saveOwnerSuppliedWhatsAppMessage(OWNER, { text: 'Synthetic hiking invitation on 9 November 2026', promptMessageId: 90, updateId: 91 });
  assert.ok(result.id);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='owner-supplied-whatsapp-message' AND id LIKE 'expired-owner-text-%'").get(OWNER)?.count, 5, 'one bounded pass removes the 20 oldest of 25 expired owner text rows');
  assert.ok(sqlite.prepare("SELECT 1 FROM records WHERE owner=? AND kind='source' AND id='expired-owner-source-0'").get(OWNER), 'terminal action source metadata is retained for audit');
  const terminalSource = JSON.parse((sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id='expired-owner-source-0'").get(OWNER) as { data: string }).data);
  assert.equal(terminalSource.expiresAt, undefined, 'minimal audit metadata does not invalidate the terminal action source revision');
  assert.equal(sqlite.prepare("SELECT 1 FROM records WHERE owner=? AND kind='owner-supplied-whatsapp-message' AND id='expired-owner-text-0'").get(OWNER), undefined, 'raw text is removed after its action is terminal');
  assert.equal(sqlite.prepare("SELECT 1 FROM records WHERE owner=? AND kind='owner-supplied-whatsapp-message' AND id='expired-owner-text-1'").get(OWNER), undefined, 'expired ciphertext is removed even while a pending action depends on the stable source metadata');
  assert.ok(sqlite.prepare("SELECT 1 FROM records WHERE owner=? AND kind='action' AND id='action-referencing-expired-source'").get(OWNER), 'cleanup does not delete actions');
  assert.equal(JSON.parse((sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='action' AND id='active-action-referencing-expired-source'").get(OWNER) as { data: string }).data).status, 'cancelled', 'expired unattempted actions are terminalized before their evidence expires');
  const activeSourceBeforeDrain = JSON.parse((sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id='expired-owner-source-1'").get(OWNER) as { data: string }).data);
  const unprocessedBeforeDrain = JSON.parse((sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id='expired-owner-source-24'").get(OWNER) as { data: string }).data);
  await drainWhatsAppAdvisories(OWNER);
  const terminalSourceAfterDrain = JSON.parse((sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id='expired-owner-source-0'").get(OWNER) as { data: string }).data);
  const activeSourceAfterDrain = JSON.parse((sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id='expired-owner-source-1'").get(OWNER) as { data: string }).data);
  const unprocessedAfterDrain = JSON.parse((sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id='expired-owner-source-24'").get(OWNER) as { data: string }).data);
  assert.equal(terminalSourceAfterDrain.revision, terminalSource.revision, 'drain does not bump legacy expired metadata retained by a terminal action');
  assert.equal(terminalSourceAfterDrain.eventHash, terminalSource.eventHash);
  assert.equal(activeSourceAfterDrain.revision, activeSourceBeforeDrain.revision, 'drain keeps a pending action source revision valid after its TTL');
  assert.equal(activeSourceAfterDrain.eventHash, activeSourceBeforeDrain.eventHash);
  assert.equal(activeSourceAfterDrain.expiresAt, undefined, 'expired legacy source no longer triggers generic source revocation');
  assert.equal(unprocessedAfterDrain.revision, unprocessedBeforeDrain.revision, 'a second drain during the six-hour cleanup lease leaves rows beyond the 20-row batch unchanged');
  assert.equal(unprocessedAfterDrain.status, 'ready');
  assert.equal(unprocessedAfterDrain.expiresAt, unprocessedBeforeDrain.expiresAt);
  assert.ok(sqlite.prepare("SELECT 1 FROM records WHERE owner=? AND kind='owner-supplied-whatsapp-message' AND id='expired-owner-text-24'").get(OWNER), 'unprocessed owner text remains for the next owner-specific cleanup pass');
  const { actions } = await installRealActionsStore();
  await assert.rejects(() => (actions.create as (owner: string, payload: unknown, context: unknown) => Promise<unknown>)(OWNER, {
    kind: 'calendar', calendarId: 'primary', title: 'Oron TEST expired-source action', start: '2026-11-09T12:30:00+00:00', end: '2026-11-09T12:45:00+00:00', timeZone: 'Europe/London', description: 'Synthetic expired-source guard test.',
  }, { conversationId: 'expired-source-action-context', sourceRevisions: [{ id: 'expired-owner-source-24', revision: 1 }], memoryRevisions: [], wikiRevisions: [] }), /Source context changed/);
  assert.equal(sqlite.prepare("SELECT 1 FROM records WHERE owner=? AND kind='owner-supplied-whatsapp-message' AND id='expired-owner-text-1'").get(OWNER), undefined, 'pending action does not retain expired ciphertext indefinitely');
  sqlite.prepare('DELETE FROM keys WHERE key=?').run(`wa-owner-source-cleanup:${OWNER}`);
  await saveOwnerSuppliedWhatsAppMessage(OWNER, { text: 'Another synthetic hiking invitation on 10 November 2026', promptMessageId: 92, updateId: 93 });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='owner-supplied-whatsapp-message' AND id LIKE 'expired-owner-text-%'").get(OWNER)?.count, 0, 'bounded cleanup progresses through expired rows regardless of action history size');
  assert.ok(sqlite.prepare("SELECT 1 FROM records WHERE owner=? AND kind='source' AND id='expired-owner-source-1'").get(OWNER), 'the active action source metadata remains retained after later sweeps');
});

test('active owner-supplied actions retain live evidence but cannot be approved after evidence expiry', async () => {
  env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER, actionConnectionRevision: '1' }), `settings:${OWNER}`);
  const evidence = await saveOwnerSuppliedWhatsAppMessage(OWNER, { text: 'Matt: Project review meeting on 9 November 2026, 12:30 pm to 12:45 pm. Join https://zoom.us/j/123456789', promptMessageId: 901, updateId: 902 });
  const source = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id=?").get(OWNER, evidence.evidenceSourceId) as { data: string };
  assert.ok(Number(JSON.parse(source.data).expiresAt) > Date.now(), 'owner source metadata carries the same live TTL as its encrypted text');
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('meeting-test', OWNER, 'conversation', JSON.stringify({ title: 'Synthetic meeting test' }), Date.now(), Date.now());
  const { actions } = await installRealActionsStore();
  const draft = await (actions.create as (owner: string, payload: unknown, context: unknown) => Promise<{ id: string; revision: number }>)(OWNER, {
    kind: 'calendar', calendarId: 'primary', title: 'Oron TEST Project review meeting', start: '2026-11-09T12:30:00+00:00', end: '2026-11-09T12:45:00+00:00', timeZone: 'Europe/London', description: 'Owner supplied, unverified test evidence.',
  }, { conversationId: 'meeting-test', sourceRevisions: [{ id: evidence.evidenceSourceId, revision: evidence.evidenceSourceRevision }], memoryRevisions: [], wikiRevisions: [] });

  await saveOwnerSuppliedWhatsAppMessage(OWNER, { text: 'Synthetic second invitation on 10 November 2026', promptMessageId: 903, updateId: 904 });
  assert.ok(sqlite.prepare("SELECT 1 FROM records WHERE owner=? AND kind='owner-supplied-whatsapp-message' AND id=?").get(OWNER, evidence.id), 'unexpired active evidence remains available');
  assert.equal((await (actions.get as (owner: string, id: string) => Promise<{ status: string }>)(OWNER, draft.id)).status, 'draft', 'live evidence keeps its pending action valid');

  sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiry',0) WHERE owner=? AND kind='owner-supplied-whatsapp-message' AND id=?").run(OWNER, evidence.id);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',0) WHERE owner=? AND kind='source' AND id=?").run(OWNER, evidence.evidenceSourceId);
  sqlite.prepare('DELETE FROM keys WHERE key=?').run(`wa-owner-source-cleanup:${OWNER}`);
  await saveOwnerSuppliedWhatsAppMessage(OWNER, { text: 'Synthetic third invitation on 11 November 2026', promptMessageId: 905, updateId: 906 });
  assert.equal(sqlite.prepare("SELECT 1 FROM records WHERE owner=? AND kind='owner-supplied-whatsapp-message' AND id=?").get(OWNER, evidence.id), undefined, 'expired encrypted source text is removed');
  const action = await (actions.get as (owner: string, id: string) => Promise<{ status: string }>)(OWNER, draft.id);
  assert.equal(action.status, 'cancelled', 'cleanup prevents a stale draft from later being approved or executed');
  await assert.rejects(() => (actions.approve as (owner: string, id: string, revision: number) => Promise<unknown>)(OWNER, draft.id, draft.revision), /already been attempted|cancelled|expired|action changed/i);
});

test('owner-supplied meeting uses SQLite source/action guards, duplicate and availability checks, and a labelled verified receipt', async () => {
  env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER, actionConnectionRevision: '1', googleRefreshToken: 'owner-google-token', googleAccessToken: 'synthetic-access-token', timeZone: 'Europe/London' }), `settings:${OWNER}`);
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('meeting-source-test', OWNER, 'conversation', JSON.stringify({ title: 'Synthetic meeting test' }), Date.now(), Date.now());
  const sourceText = 'Matt: Project review meeting on 9 November 2026, 12:30 pm to 12:45 pm. Join https://zoom.us/j/123456789';
  const retained = await saveOwnerSuppliedWhatsAppMessage(OWNER, { text: sourceText, senderName: 'Matt', promptMessageId: 921, updateId: 922 });
  const sourceQuery = 'Matt Project review meeting';
  const sourceRequest = 'Please add Matt’s Project review meeting to my calendar.';
  const event = { title: 'Project review meeting', start: '2026-11-09T12:30:00+00:00', end: '2026-11-09T12:45:00+00:00', timeZone: 'Europe/London', meetingUrl: 'https://zoom.us/j/123456789', titleEvidence: 'Project review meeting', dateEvidence: '9 November 2026', startEvidence: '12:30 pm', endEvidence: '12:45 pm' };
  const answers = [
    { type: 'predicate', name: 'owner_requested_calendar_draft', probability: 0.99 },
    { type: 'predicate', name: 'source_has_a_specific_meeting', probability: 0.99 },
  ];
  const counters = { decisions: 0, agents: 0, duplicates: 0, availability: 0 };
  const makeDeps = (actions: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({
    findMessages: (owner: string, query: string) => findRetainedWhatsAppMessages(owner, query),
    decisions: { createDecision: async () => { counters.decisions++; return { model: 'test', answers }; } },
    agents: { createAndRunSession: async () => { counters.agents++; return { session: { id: 'meeting-session' }, completion: { type: 'agent.session.turn.completed', text: JSON.stringify(event) } }; }, listItems: async () => ({ data: [] }) },
    getTimeZone: async () => 'Europe/London', getCalendars: async () => ['primary'],
    findCalendarDuplicate: async () => { counters.duplicates++; return { status: 'none', connectionGuard: { field: 'googleRefreshToken', value: 'owner-google-token' } }; },
    checkAvailability: async () => { counters.availability++; return { complete: true, busy: false, connectionGuard: { field: 'googleRefreshToken', value: 'owner-google-token' } }; },
    validateSource: async (owner: string, query: string, expected: { id: string; eventHash: string }) => (await findRetainedWhatsAppMessages(owner, query)).some(item => item.id === expected.id && item.provenance.eventHash === expected.eventHash && item.provenance.provider === 'owner_supplied'),
    identity: async () => ({ key: 'owner-supplied-meeting-test-identity', source: 'title-interval', calendars: ['primary'] }),
    actions, ...overrides,
  });
  const request = { ownerId: OWNER, conversationId: 'meeting-source-test', ownerRequest: sourceRequest, sourceQuery, executionId: 'meeting-owner-source-success' };
  const { actions, writes } = await installRealActionsStore();
  const result = await runWhatsAppMeetingBooking(request, makeDeps(actions) as never);
  assert.equal(result.status, 'draft_ready');
  if(result.status!=='draft_ready')assert.fail('Expected a reviewable action');
  assert.equal(writes(), 0, 'only an explicit approval can write');
  const inspect = actions.inspect as (owner:string,id:string,revision:number)=>Promise<{revision:number}>;
  const confirm = actions.confirmAndExecute as (owner:string,id:string,revision:number)=>Promise<unknown>;
  const reviewed=await inspect(OWNER,result.actionId,1);
  await confirm(OWNER,result.actionId,reviewed.revision);
  assert.equal(writes(), 1);
  const created = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='action'").get(OWNER) as { data: string };
  const action = JSON.parse(created.data);
  assert.equal(action.status, 'succeeded');
  assert.equal(action.receipt.verified, true);
  assert.match(action.payload.description, /owner-supplied message text; not verified against WhatsApp/i);
  assert.deepEqual(action.sourceRevisions, [{ id: retained.evidenceSourceId, revision: retained.evidenceSourceRevision }]);

  const duplicateDeps = makeDeps(actions, { findCalendarDuplicate: async () => { counters.duplicates++; return { status: 'match', event: { title: event.title, start: event.start, end: event.end, timeZone: event.timeZone } }; } });
  const duplicate = await runWhatsAppMeetingBooking({ ...request, executionId: 'meeting-owner-source-duplicate' }, duplicateDeps as never);
  assert.equal(duplicate.status, 'already_exists');
  assert.equal(counters.availability, 1, 'a confirmed duplicate skips availability and action creation');
  assert.equal(writes(), 1);

  const busyDeps = makeDeps(actions, { checkAvailability: async () => { counters.availability++; return { complete: true, busy: true, connectionGuard: { field: 'googleRefreshToken', value: 'owner-google-token' } }; } });
  const busy = await runWhatsAppMeetingBooking({ ...request, executionId: 'meeting-owner-source-busy' }, busyDeps as never);
  assert.equal(busy.status, 'needs_clarification');
  assert.equal(writes(), 1, 'busy owner calendars never create an action');

  const unauthorizedDeps = makeDeps(actions, { decisions: { createDecision: async () => ({ model: 'test', answers: [{ name: 'owner_requested_calendar_draft', type: 'predicate', probability: 0.1 }, { name: 'source_has_a_specific_meeting', type: 'predicate', probability: 0.99 }] }) } });
  const unauthorized = await runWhatsAppMeetingBooking({ ...request, ownerRequest: 'Find Matt’s meeting link only.', executionId: 'meeting-owner-source-no-consent' }, unauthorizedDeps as never);
  assert.equal(unauthorized.status, 'denied');
  assert.equal(writes(), 1, 'finding the link alone never creates a calendar action');

  // Prepare a separate action, then change the exact source hash without bumping the revision.
  // This specifically exercises the extra execution witness, beyond the ordinary revision check.
  const invalidationDeps=makeDeps(actions,{identity:async()=>({key:'next-identity',source:'title-interval',calendars:['primary']})});
  const invalidated = await runWhatsAppMeetingBooking({ ...request, executionId: 'meeting-owner-source-invalidated' }, invalidationDeps as never);
  assert.equal(invalidated.status,'draft_ready');
  if(invalidated.status!=='draft_ready')assert.fail('Expected a separate draft');
  const latest=await inspect(OWNER,invalidated.actionId,1);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.eventHash','changed') WHERE owner=? AND kind='source' AND id=?").run(OWNER,retained.evidenceSourceId);
  await assert.rejects(()=>confirm(OWNER,invalidated.actionId,latest.revision));
  assert.equal(writes(),1,'a source hash change between inspection and execution blocks the provider');
});

test('a retained hiking invitation checks the whole source-backed local day', async () => {
  env.OPENAI_API_KEY = 'test-key';
  env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  let checked: { start: number; end: number; timeZone: string } | null = null;
  (globalThis as Record<string, unknown>).__oronCalendarBusy = async (_owner: string, _calendars: string[], start: number, end: number, timeZone: string, options?: { onConnectionGuard?: (guard: { field: 'googleAccessToken'; value: string }) => void }) => {
    checked = { start, end, timeZone };
    options?.onConnectionGuard?.({ field: 'googleAccessToken', value: 'calendar-token' });
    return { status: 'complete', busy: [], calendars: ['primary'], start, end };
  };
  (globalThis as Record<string, unknown>).__oronDecision = async () => ({ model: 'gpt-6-luna', answers: [{ type: 'predicate', probability: 0.99 }] });
  (globalThis as Record<string, unknown>).__oronAgent = async (_body: unknown, options: { handleFunctionCall: (action: Record<string, unknown>) => Promise<unknown> }) => {
    const result = await options.handleFunctionCall({ name: 'classify_invitation_advisory', arguments: JSON.stringify({ invitation: 'confirmed', date: '2026-11-15', title: 'Hiking with Yan Jin', owner_question: 'Your calendars are clear all day. Would you like to go?' }) });
    assert.equal((result as { success: boolean }).success, true);
    return { session: { id: 'session-day-check' }, completion: { type: 'agent.session.turn.completed' } };
  };
  const accountId = '447700900001@s.whatsapp.net', chatId = '447700900002@s.whatsapp.net';
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ enabled: false, accounts: { whatsapp: { id: accountId, generation: GENERATION, connectedAt: Date.now() - 1000 } } }), `inbox-config:${OWNER}`);
  const event = { provider: 'whatsapp', accountId, chatId, senderId: chatId, messageId: 'hike-15', receivedAt: Date.now(), chatType: 'private', incoming: true, isBot: false, senderName: 'Yan Jin', text: 'Are you free to go hiking on 15 November 2026?' };
  const admitted = await admitWhatsAppAdvisory(OWNER, event, GENERATION);
  assert.ok(admitted?.shouldProcess);
  await processWhatsAppAdvisory(OWNER, admitted.id);
  assert.deepEqual(checked, { start: Date.parse('2026-11-15T00:00:00.000Z'), end: Date.parse('2026-11-16T00:00:00.000Z'), timeZone: 'Europe/London' });
  const saved = record(admitted.id);
  assert.equal(saved.eventDate, '2026-11-15');
  assert.equal(saved.calendar.availability, 'clear');
  assert.match(saved.message, /clear for the whole local day/i);
});

function offer(overrides: Record<string, unknown> = {}) {
  const id = 'wa-advisory-1', now = Date.now();
  const data = { eventHash: 'event-hash', accountGeneration: GENERATION, status: 'offered', notification: 'sent', challengeId: 'a'.repeat(32), telegramMessageId: 200, telegramChatId: CHAT, telegramUserId: USER, eventDate: '2026-11-15', timeZone: 'Europe/London', title: 'Hiking with Matt', encryptedEvent: 'opaque', expiry: now + 86_400_000, ...overrides };
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id, OWNER, 'whatsapp-advisory', JSON.stringify(data), now, now);
  return { id, ...data };
}
function callback(updateId: number, choice: 'yes' | 'no', user = USER, chat = CHAT) { return { update_id: updateId, callback_query: { id: `callback-${updateId}`, data: `wa:${'a'.repeat(32)}:${choice}`, from: { id: user }, message: { message_id: 200, chat: { id: chat, type: 'private' } } } }; }
function record(id = 'wa-advisory-1') { return JSON.parse(sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='whatsapp-advisory' AND id=?").get(OWNER, id)!.data as string); }

test('callback yes is bound to the paired owner and a duplicate update cannot prompt twice', async () => {
  offer();
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(10, 'yes', 'attacker')), true);
  assert.equal(record().status, 'offered');
  const valid = callback(11, 'yes');
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, valid), true);
  assert.equal(record().status, 'await_time');
  assert.equal(record().timePromptMessageId, 300);
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, valid), true);
  assert.equal(record().status, 'await_time');
  const duplicateClaims = Number(sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key LIKE ?').get(`wa-advisory-update:${OWNER}:11`)!.n);
  assert.equal(duplicateClaims, 1);
});

test('concurrent yes and no updates cause at most one state transition and one owner prompt', async () => {
  offer();
  await Promise.all([handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(20, 'yes')), handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(21, 'no'))]);
  assert.ok(['await_time', 'declined'].includes(record().status));
  assert.ok(['await_time', 'declined'].includes(record().status));
  const count = Number(sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key LIKE ?').get(`wa-advisory-update:${OWNER}:%`)!.n);
  assert.equal(count, 2);
  assert.equal(sent.filter(item => item.method === 'sendMessage').length, 1, 'only the winning yes or no transition may notify the owner');
  assert.ok(['await_time', 'declined'].includes(record().status));
});

test('callback for invalidated advisory cannot advance consent', async () => {
  offer({ status: 'superseded', notification: 'unknown', challengeId: 'a'.repeat(32) });
  await handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(30, 'yes'));
  assert.equal(record().status, 'superseded');
});

test('plain yes with another pending action is consumed as a context clarification', async () => {
  offer();
  (globalThis as Record<string, unknown>).__oronTestOwnerActions = { list: async () => [{ status: 'draft' }] };
  const update = { update_id: 31, message: { text: 'yes', from: { id: USER }, chat: { id: CHAT, type: 'private' } } };
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), true);
  assert.equal(record().status, 'offered');
  const outbound = sent.filter(item => item.method === 'sendMessage');
  assert.equal(outbound.length, 1);
  assert.match(String(outbound[0].payload.text), /both an invitation and another action/i);
});

test('exact-time reply from unpaired user or chat is not consumed', async () => {
  const row = offer({ status: 'await_time', notification: 'sent', challengeId: null, timePromptMessageId: 300 }) as Record<string, unknown>;
  const make = (user: string, chat: string) => ({ update_id: 40, message: { text: '10:00–12:00', from: { id: user }, chat: { id: chat, type: 'private' }, reply_to_message: { message_id: row.timePromptMessageId } } });
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, make('attacker', CHAT)), false);
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, make(USER, 'another-chat')), false);
  assert.equal(record().status, 'await_time');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key LIKE ?').get(`wa-advisory-update:${OWNER}:%`)!.n, 0);
});

test('an uncertain stale Telegram notification becomes terminal and is never resent', async () => {
  const row = offer({ notification: 'sending' });
  sqlite.prepare("UPDATE records SET updated_at=? WHERE owner=? AND kind='whatsapp-advisory' AND id=?").run(Date.now() - 61_000, OWNER, row.id);
  const result = await drainWhatsAppAdvisories(OWNER);
  assert.equal(result.processed, 0);
  assert.equal(record().status, 'unknown');
  assert.equal(record().notification, 'unknown');
  assert.equal(record().challengeId, null);
  assert.equal(sent.filter(item => item.method === 'sendMessage').length, 0);
});

test('one trigger checkpoints and chains Decisions, Agents, and private notification; short deadline recovers from next stage', async () => {
  env.OPENAI_API_KEY = 'test-key';
  env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ enabled: false, accounts: { whatsapp: { id: 'wa-account', generation: GENERATION, connectedAt: Date.now() - 1000 } } }), `inbox-config:${OWNER}`);
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER, timeZone: 'Europe/London' }), `settings:${OWNER}`);
  const { seal } = await import('../lib/oron/store.ts');
  const event = { provider: 'whatsapp', accountId: 'wa-account', chatId: 'sender-1', senderId: 'sender-1', messageId: 'message-1', receivedAt: Date.now(), chatType: 'private', incoming: true, isBot: false, senderName: 'Matt', text: 'Would you like to join the hiking group?' };
  const encryptedEvent = await seal(JSON.stringify(event), OWNER), id = 'wa-advisory-chain', now = Date.now();
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id, OWNER, 'whatsapp-advisory', JSON.stringify({ encryptedEvent, eventHash: 'chain-hash', accountGeneration: GENERATION, status: 'queued', stage: 'decision', expiry: now + 86_400_000 }), now, now);
  let decisionCalls = 0, agentCalls = 0;
  (globalThis as Record<string, unknown>).__oronDecision = async () => { decisionCalls++; return { model: 'gpt-6-luna', answers: [{ type: 'predicate', probability: 0.99 }] }; };
  (globalThis as Record<string, unknown>).__oronAgent = async (_body: unknown, options: { handleFunctionCall: (action: Record<string, unknown>) => Promise<unknown> }) => {
    agentCalls++;
    const result = await options.handleFunctionCall({ name: 'classify_invitation_advisory', arguments: JSON.stringify({ invitation: 'unclear', date: null, title: 'Hiking with Matt', owner_question: 'Please clarify the date.' }) });
    assert.equal((result as { success: boolean }).success, true);
    return { session: { id: 'session-1' }, completion: { type: 'agent.session.turn.completed' } };
  };
  const { processWhatsAppAdvisory } = await import('../lib/oron/inbox-advisory.ts');
  await processWhatsAppAdvisory(OWNER, id);
  let data = JSON.parse(sqlite.prepare('SELECT data FROM records WHERE id=?').get(id)!.data as string);
  assert.equal(decisionCalls, 1);
  assert.equal(agentCalls, 1);
  assert.equal(data.status, 'needs_clarification', JSON.stringify(data));
  assert.equal(data.notification, 'sent');
  assert.equal(sent.filter(item => item.method === 'sendMessage').length, 1);

  const resumeId = 'wa-advisory-resume', resumeEncrypted = await seal(JSON.stringify({ ...event, messageId: 'message-2' }), OWNER), resumeNow = Date.now();
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(resumeId, OWNER, 'whatsapp-advisory', JSON.stringify({ encryptedEvent: resumeEncrypted, eventHash: 'resume-hash', accountGeneration: GENERATION, status: 'queued', stage: 'decision', expiry: resumeNow + 86_400_000 }), resumeNow, resumeNow);
  await processWhatsAppAdvisory(OWNER, resumeId, { deadlineAt: Date.now() + 10 });
  data = JSON.parse(sqlite.prepare('SELECT data FROM records WHERE id=?').get(resumeId)!.data as string);
  assert.equal(data.status, 'queued');
  assert.equal(data.stage, 'calendar');
  await drainWhatsAppAdvisories(OWNER);
  data = JSON.parse(sqlite.prepare('SELECT data FROM records WHERE id=?').get(resumeId)!.data as string);
  assert.equal(data.status, 'needs_clarification');
  assert.equal(data.notification, 'sent');
});

async function installRealActionsStore() {
  const { actionsStore } = await import('../lib/oron/actions-store.ts');
  let providerWrites = 0;
  const target = { id: 'owner@example.test', title: 'owner@example.test', url: 'https://calendar.google.com/', type: 'account' as const };
  const actions = actionsStore(env.DB as D1Database, {
    connection: async () => ({ fingerprint: 'calendar-owner-fingerprint', guards: [{ path: '$.actionConnectionRevision', value: '1' }], target }),
    execute: async (_owner, payload, externalId) => { providerWrites++; return { provider: 'calendar', externalId, url: 'https://calendar.google.com/calendar/u/0/r/eventedit/' + externalId, verified: true, detail: 'Calendar event verified.' }; },
    reconcile: async () => null,
    recheckAvailability: async () => ({ status: 'free' as const }),
    recheckDuplicate: async () => ({ status: 'clear' as const }),
    executionGuard: async (owner, action) => action.whatsAppMeeting ? whatsAppMeetingExecutionGuard(owner, action) : undefined,
  });
  (globalThis as Record<string, unknown>).__oronTestOwnerActions = actions;
  return { actions, writes: () => providerWrites };
}

async function readyForTimeReply() {
  const row = offer({ status: 'offered', notification: 'sent', challengeId: 'a'.repeat(32), sourceRecordId: 'wa-evidence-one', sourceRevision: 1, eventHash: 'event-hash', eventDate: '2026-11-15', timeZone: 'Europe/London', title: 'Hiking with Matt' });
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('wa-evidence-one', OWNER, 'source', JSON.stringify({ provider: 'whatsapp-advisory', internalOnly: true, status: 'ready', accessStatus: 'available', revision: 1, expiresAt: Date.now() + 86_400_000, accountId: 'wa-account', accountGeneration: GENERATION, chatId: 'sender-1', messageId: 'message-1', eventHash: 'event-hash' }), Date.now(), Date.now());
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER, googleAccessToken: 'calendar-token', actionConnectionRevision: '1' }), `settings:${OWNER}`);
  await handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(70, 'yes'));
  assert.equal(record().status, 'await_time');
  assert.equal(record().timePromptMessageId, 300);
  return row;
}

async function readyForOwnerSuppliedHike(): Promise<Record<string, unknown> & { id: string }> {
  env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  await createOwnerSuppliedHikingAdvisory(OWNER, {
    text: 'Yan Jin’s family is going for a hike on Monday 9 November 2026. Would you like to come?',
    senderName: 'Yan Jin', promptMessageId: 400, updateId: 401,
  });
  const row = sqlite.prepare("SELECT id,data FROM records WHERE owner=? AND kind='whatsapp-advisory' AND json_extract(data,'$.sourceProvider')='owner_supplied'").get(OWNER) as { id: string; data: string };
  return { id: row.id, ...JSON.parse(row.data) as Record<string, unknown> };
}

function ownerSourceCallback(record: Record<string, unknown>, updateId: number, choice: 'yes' | 'no') {
  return { update_id: updateId, callback_query: { id: `owner-source-${updateId}`, data: `wa:${String(record.challengeId)}:${choice}`, from: { id: USER }, message: { message_id: record.telegramMessageId, chat: { id: CHAT, type: 'private' } } } };
}

test('owner-supplied hike asks privately after an exact-date whole-day read and No creates no action', async () => {
  let checked: { start: number; end: number; timeZone: string } | null = null;
  (globalThis as Record<string, unknown>).__oronCalendarBusy = async (_owner: string, _calendars: string[], start: number, end: number, timeZone: string) => {
    checked = { start, end, timeZone };
    return { status: 'complete', busy: [], calendars: ['primary'], start, end };
  };
  const advisory = await readyForOwnerSuppliedHike();
  assert.deepEqual(checked, { start: Date.parse('2026-11-09T00:00:00.000Z'), end: Date.parse('2026-11-10T00:00:00.000Z'), timeZone: 'Europe/London' });
  assert.equal(advisory.status, 'offered');
  assert.equal(advisory.eventDate, '2026-11-09');
  assert.equal(advisory.sourceProvider, 'owner_supplied');
  assert.equal('accountGeneration' in advisory, false);
  assert.equal('accountId' in advisory, false);
  assert.match(String(sent.find(item => item.method === 'sendMessage')?.payload.text), /owner-supplied hiking invitation.*not verified against WhatsApp.*clear for the whole local day.*Would you like to go/i);
  assert.equal(sent.find(item => item.method === 'sendMessage')?.payload.chat_id, CHAT);
  await handleWhatsAppAdvisoryTelegramUpdate(OWNER, ownerSourceCallback(advisory, 402, 'no'));
  const declined = JSON.parse(sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='whatsapp-advisory' AND id=?").get(OWNER, advisory.id)!.data as string);
  assert.equal(declined.status, 'declined');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='action'").get(OWNER)?.count, 0);
  assert.match(String(sent.at(-1)?.payload.text), /won’t add this invitation to your calendar/i);
});

test('owner-supplied hiking text without one explicit full-year date fails closed', async () => {
  (globalThis as Record<string, unknown>).__oronCalendarBusy = async () => { assert.fail('yearless text must not trigger a guessed-date availability check'); };
  const result = await createOwnerSuppliedHikingAdvisory(OWNER, {
    text: 'Yan Jin’s family is going for a hike on Sunday 15 November. Would you like to come?',
    senderName: 'Yan Jin', promptMessageId: 405, updateId: 406,
  });
  assert.match(result.message, /one full date/i);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='whatsapp-advisory'").get(OWNER)?.count, 0);
  assert.match(String(sent.at(-1)?.payload.text), /one full date/i);
});

test('owner-supplied hike Yes asks for exact time and sends one signed review with a provenance label', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-06T12:00:00Z')});
  await readyForOwnerSuppliedHike();
  const advisory = sqlite.prepare("SELECT id,data FROM records WHERE owner=? AND kind='whatsapp-advisory' AND json_extract(data,'$.sourceProvider')='owner_supplied'").get(OWNER) as { id: string; data: string };
  const initial = JSON.parse(advisory.data) as Record<string, unknown>;
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER, timeZone: 'Europe/London', googleAccessToken: 'calendar-token', actionConnectionRevision: '1' }), `settings:${OWNER}`);
  const { writes } = await installRealActionsStore();
  await handleWhatsAppAdvisoryTelegramUpdate(OWNER, ownerSourceCallback(initial, 410, 'yes'));
  const awaiting = JSON.parse(sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='whatsapp-advisory' AND id=?").get(OWNER, advisory.id)!.data as string);
  assert.equal(awaiting.status, 'await_time');
  assert.equal(awaiting.timePromptMessageId, 300);
  assert.match(String(sent.at(-1)?.payload.text), /exact start and end time.*Monday,? 9 November 2026/i);

  const reply = { update_id: 411, message: { text: '12:00–12:15', from: { id: USER }, chat: { id: CHAT, type: 'private' }, reply_to_message: { message_id: 300 } } };
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, reply), true);
  const drafted = JSON.parse(sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='whatsapp-advisory' AND id=?").get(OWNER, advisory.id)!.data as string);
  assert.equal(drafted.status, 'drafted');
  assert.equal(drafted.sourceProvider, 'owner_supplied');
  assert.equal(writes(), 0);
  const action = JSON.parse(sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='action'").get(OWNER)!.data as string);
  assert.equal(action.status, 'draft');
  assert.match(String(action.payload.description), /owner.*not verified against WhatsApp/i);
  assert.deepEqual(action.sourceRevisions, [{ id: drafted.sourceRecordId, revision: drafted.sourceRevision }]);
  assert.equal(action.whatsAppMeeting.kind, 'owner_supplied');
  const review = sent.filter(item => item.method === 'sendMessage').at(-1);
  assert.match(String(review?.payload.text), /unverified against WhatsApp/i);
  assert.match(String(review?.payload.text), /12:15\s*pm/i);
  assert.equal(sent.filter(item => item.method === 'editMessageReplyMarkup').length, 1);
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, reply), false);
  assert.equal(writes(), 0, 'duplicate time replies cannot write to Calendar');
  assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='action'").get(OWNER)?.count), 1);
});

test('yes and an exact time prepare a single review bound to retained WhatsApp evidence', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-06T12:00:00Z')});
  await readyForTimeReply();
  const { writes } = await installRealActionsStore();
  const update = { update_id: 71, message: { text: '10:00–12:00', from: { id: USER }, chat: { id: CHAT, type: 'private' }, reply_to_message: { message_id: 300 } } };
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), true);
  assert.equal(record().status, 'drafted');
  assert.equal(writes(), 0);
  const actionRows = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='action'").all(OWNER) as Array<{ data: string }>;
  assert.equal(actionRows.length, 1);
  assert.equal(JSON.parse(actionRows[0].data).status, 'draft');
  assert.equal(JSON.parse(actionRows[0].data).whatsAppMeeting.kind, 'whatsapp');
  assert.deepEqual(JSON.parse(actionRows[0].data).sourceRevisions, [{ id: 'wa-evidence-one', revision: 1 }]);
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), false);
  assert.equal(writes(), 0, 'duplicate time delivery cannot create a Calendar event');
  assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='action'").get(OWNER)?.count), 1);
});

test('forgetting a retained WhatsApp source after review blocks the Calendar write', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-06T12:00:00Z')});
  await readyForTimeReply();
  const { actions, writes } = await installRealActionsStore();
  const update = { update_id: 72, message: { text: '10:00–12:00', from: { id: USER }, chat: { id: CHAT, type: 'private' }, reply_to_message: { message_id: 300 } } };
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), true);
  assert.equal(record().status, 'drafted');
  const { invalidateWhatsAppAdvisories } = await import('../lib/oron/inbox-advisory.ts');
  await invalidateWhatsAppAdvisories(OWNER, { accountId: 'wa-account', generation: GENERATION, chatId: 'sender-1', messageId: 'message-1' });
  const source = JSON.parse(sqlite.prepare("SELECT data FROM records WHERE id='wa-evidence-one'").get()!.data as string);
  assert.equal(source.accessStatus, 'revoked');
  assert.equal(source.revision, 2);
  const action = await actions.get(OWNER, record().actionId);
  await assert.rejects(() => actions.confirmAndExecute(OWNER, action.id, action.revision));
  assert.equal(writes(), 0);
});

test('a changed account generation cannot approve a prepared invitation', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-06T12:00:00Z')});
  await readyForTimeReply();
  const { actions, writes } = await installRealActionsStore();
  const update = { update_id: 73, message: { text: '10:00–12:00', from: { id: USER }, chat: { id: CHAT, type: 'private' }, reply_to_message: { message_id: 300 } } };
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), true);
  assert.equal(record().status, 'drafted');
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ enabled: false, accounts: { whatsapp: { id: 'wa-account', generation: 'replacement-generation', connectedAt: Date.now() } } }), `inbox-config:${OWNER}`);
  const action = await actions.get(OWNER, record().actionId);
  await assert.rejects(() => actions.confirmAndExecute(OWNER, action.id, action.revision));
  assert.equal(writes(), 0);
});

for (const replays of [1, 3]) test('Retained WhatsApp exact-time replies await signed review across ' + replays + ' duplicate deliveries', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-06T12:00:00Z')});
  await readyForTimeReply();
  const {writes} = await installRealActionsStore();
  const update = {update_id:273, message:{text:'10:00–12:00',from:{id:USER},chat:{id:CHAT,type:'private'},reply_to_message:{message_id:300}}};
  await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update);
  assert.equal(writes(),0,'an exact time does not replace signed approval');
  for(let n=0;n<replays;n++) await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update);
  const actions=sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='action'").all(OWNER);
  assert.equal(actions.length,1);
  const draft=JSON.parse(String(actions[0].data));
  assert.equal(draft.status,'draft');
  assert.deepEqual(draft.sourceRevisions,[{id:'wa-evidence-one',revision:1}]);
  assert.equal(writes(),0);
});
