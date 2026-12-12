import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

const env: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronFollowupTestEnv = env;
registerHooks({
  resolve(specifier, _context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-followup-test:env', shortCircuit: true };
    return next(specifier);
  },
  load(url, context, next) {
    if (url === 'oron-followup-test:env') return { format: 'module', source: 'export const env=globalThis.__oronFollowupTestEnv;', shortCircuit: true };
    return next(url, context);
  },
});

type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: <T>() => Promise<T | null>; all: <T>() => Promise<{ results: T[] }>; run: () => Promise<{ success: boolean; meta: { changes: number } }> };
const sqlite = new DatabaseSync(':memory:');
sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)');
const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
  bind: (...bound) => prepare(sql, bound),
  first: async <T>() => (sqlite.prepare(sql).get(...values) ?? null) as T | null,
  all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
  run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
});
env.DB = { prepare, batch: async (statements: Statement[]) => Promise.all(statements.map(statement => statement.run())) } as unknown as D1Database;
env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
const { claimWhatsAppMeetingFollowup, claimWhatsAppOwnerSourceFollowup, completeWhatsAppMeetingFollowup, completeWhatsAppOwnerSourceFollowup, saveWhatsAppMeetingFollowup, saveWhatsAppOwnerSourceFollowup } = await import('../lib/oron/whatsapp-meeting-booking.ts');
const OWNER = 'owner-one', OTHER_OWNER = 'owner-two', CHAT = '101', USER = '202';

beforeEach(() => {
  sqlite.exec('DELETE FROM records; DELETE FROM keys;');
  const now = Date.now();
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run(`settings:${OWNER}`, JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER }), now);
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run(`settings:${OTHER_OWNER}`, JSON.stringify({ telegramChatId: '303', telegramUserId: '404' }), now);
});

function ownerSourceInput(promptMessageId: number) {
  return { promptMessageId, chatId: CHAT, userId: USER, purpose: 'hiking' as const, ownerRequest: 'Find Yan Jin’s hiking message', executionId: `telegram:test:${promptMessageId}`, conversationId: 'conversation-1', sourceQuery: 'Find Yan Jin hiking invitation', senderName: 'Yan Jin' };
}
function update(promptMessageId: number, updateId: number, overrides: Record<string, unknown> = {}) {
  return { update_id: updateId, message: { text: 'Yan Jin’s family hike on Monday 9 November 2026', chat: { id: Number(CHAT), type: 'private' }, from: { id: Number(USER), is_bot: false }, reply_to_message: { message_id: promptMessageId }, ...overrides } };
}

test('real owner-source claim rejects wrong owner, chat, user, prompt, group, and forwarded identity spoof', async () => {
  await saveWhatsAppOwnerSourceFollowup(OWNER, ownerSourceInput(501));
  const good = update(501, 1);
  assert.equal(await claimWhatsAppOwnerSourceFollowup(OTHER_OWNER, good), null);
  assert.equal(await claimWhatsAppOwnerSourceFollowup(OWNER, update(501, 2, { chat: { id: 999, type: 'private' } })), null);
  assert.equal(await claimWhatsAppOwnerSourceFollowup(OWNER, update(501, 3, { from: { id: 999, is_bot: false } })), null);
  assert.equal(await claimWhatsAppOwnerSourceFollowup(OWNER, update(999, 4)), null);
  assert.equal(await claimWhatsAppOwnerSourceFollowup(OWNER, update(501, 5, { chat: { id: 101, type: 'group' } })), null);
  assert.equal(await claimWhatsAppOwnerSourceFollowup(OWNER, update(501, 6, { from: { id: 999, is_bot: false }, forward_origin: { type: 'user', sender_user: { id: 999 } } })), null, 'forward origin never replaces the linked Telegram sender identity');
  assert.equal(await claimWhatsAppOwnerSourceFollowup(OWNER, { update_id: 7, message: { text: 'forwarded text', chat: { id: 101, type: 'private' }, from: { id: 202, is_bot: false }, forward_origin: { type: 'user' } } }), null);
  const ownerForward = update(501, 8, { forward_origin: { type: 'user', sender_user: { id: 999 } } });
  const accepted = await claimWhatsAppOwnerSourceFollowup(OWNER, ownerForward);
  assert.equal(accepted?.text, 'Yan Jin’s family hike on Monday 9 November 2026');
  assert.equal(accepted?.purpose, 'hiking');
});

test('real source and meeting followup claims are one-shot under concurrent duplicates and clear ciphertext on completion', async () => {
  await saveWhatsAppOwnerSourceFollowup(OWNER, ownerSourceInput(601));
  const sameUpdate = update(601, 20);
  const claims = await Promise.all([claimWhatsAppOwnerSourceFollowup(OWNER, sameUpdate), claimWhatsAppOwnerSourceFollowup(OWNER, sameUpdate)]);
  assert.equal(claims.filter(Boolean).length, 1);
  const winner = claims.find(Boolean)!;
  await completeWhatsAppOwnerSourceFollowup(OWNER, winner);
  const sourceRow = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='whatsapp-owner-source-followup'").get(OWNER) as { data: string };
  assert.equal(JSON.parse(sourceRow.data).encryptedContext, null);
  assert.equal(JSON.parse(sourceRow.data).status, 'done');

  await saveWhatsAppMeetingFollowup(OWNER, { promptMessageId: 602, chatId: CHAT, userId: USER, ownerRequest: 'Book the owner-supplied meeting', sourceQuery: 'meeting link on 9 November 2026 at 12:30', executionId: 'meeting-602', conversationId: 'conversation-1', source: { id: 'owner-source-1', eventHash: 'hash-1', kind: 'owner_supplied' } });
  const meetingClaim = await claimWhatsAppMeetingFollowup(OWNER, update(602, 21, { text: '9 November 2026, 12:30–12:45' }));
  assert.equal(meetingClaim?.source.kind, 'owner_supplied');
  assert.equal(await claimWhatsAppMeetingFollowup(OWNER, update(602, 22, { forward_origin: { type: 'user' } })), null);
  await completeWhatsAppMeetingFollowup(OWNER, meetingClaim!);
  const meetingRow = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='whatsapp-meeting-followup'").get(OWNER) as { data: string };
  assert.equal(JSON.parse(meetingRow.data).encryptedContext, null);
});

test('expired source and meeting followups are terminal and their encrypted context is cleared', async () => {
  await saveWhatsAppOwnerSourceFollowup(OWNER, ownerSourceInput(701));
  await saveWhatsAppMeetingFollowup(OWNER, { promptMessageId: 702, chatId: CHAT, userId: USER, ownerRequest: 'Book meeting', sourceQuery: 'meeting', executionId: 'meeting-702', conversationId: 'conversation-1', source: { id: 'owner-source-2', eventHash: 'hash-2', kind: 'owner_supplied' } });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',0) WHERE owner=? AND kind IN ('whatsapp-owner-source-followup','whatsapp-meeting-followup')").run(OWNER);
  assert.equal(await claimWhatsAppOwnerSourceFollowup(OWNER, update(701, 30)), null);
  assert.equal(await claimWhatsAppMeetingFollowup(OWNER, update(702, 31)), null);
  const rows = sqlite.prepare("SELECT kind,data FROM records WHERE owner=? AND kind IN ('whatsapp-owner-source-followup','whatsapp-meeting-followup') ORDER BY kind").all(OWNER) as Array<{ kind: string; data: string }>;
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => JSON.parse(row.data).encryptedContext == null));
  assert.ok(rows.every(row => JSON.parse(row.data).status === 'expired'));
});

test('old claim rows keep separate purpose, exact retry lease and completion fences', async t => {
  const frozen = 1_797_000_000_000;
  let now = frozen;
  const originalNow = Date.now;
  Date.now = () => now;
  t.after(() => { Date.now = originalNow; });
  const { seal } = await import('../lib/oron/store.ts');
  const promptId = 731, updateId = 7101;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([OWNER, CHAT, promptId])));
  const digest = Buffer.from(bytes).toString('hex');
  const input = ownerSourceInput(promptId);
  const source = { id: 'old-source', eventHash: 'old-hash', kind: 'owner_supplied' as const };
  const meeting = { ...input, source };
  const specs = [
    { kind: 'whatsapp-meeting-followup', id: 'wa-meeting-followup-' + digest, saved: meeting, ttl: 24 * 60 * 60_000 },
    { kind: 'whatsapp-owner-source-followup', id: 'wa-owner-source-' + digest, saved: input, ttl: 10 * 60_000 },
  ];
  for (const { kind, id, saved, ttl } of specs) {
    const data = { chatId: CHAT, userId: USER, promptMessageId: promptId, expiresAt: now + ttl, status: 'pending',
      claimUpdateId: null, updatedAt: now, encryptedContext: await seal(JSON.stringify(saved), OWNER) };
    sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id, OWNER, kind, JSON.stringify(data), now, now);
  }
  const prompt = update(promptId, updateId, { text: '  Verified source  ' });
  const statuses = () => sqlite.prepare("SELECT kind,json_extract(data,'$.status') AS status,json_extract(data,'$.claimUpdateId') AS claimId,json_type(data,'$.encryptedContext') AS sealed FROM records ORDER BY kind").all();
  const claims = async () => [await claimWhatsAppMeetingFollowup(OWNER, prompt), await claimWhatsAppOwnerSourceFollowup(OWNER, prompt)] as const;
  const [meetingClaim, ownerClaim] = await claims();
  const expected = { ownerRequest: input.ownerRequest, sourceQuery: input.sourceQuery, executionId: input.executionId,
    conversationId: input.conversationId, claimUpdateId: updateId, chatId: CHAT, userId: USER };
  assert.deepEqual(meetingClaim, { id: specs[0].id, ...expected, source });
  assert.deepEqual(ownerClaim, { id: specs[1].id, ...expected, senderName: input.senderName, purpose: input.purpose, promptMessageId: promptId, text: 'Verified source' });
  now = frozen + 60_000;
  assert.deepEqual(await claims(), [null,null], 'exactly sixty seconds is still leased');
  now++;
  const different = update(promptId, updateId + 1);
  assert.equal(await claimWhatsAppMeetingFollowup(OWNER,different), null);
  assert.equal(await claimWhatsAppOwnerSourceFollowup(OWNER,different), null);
  assert.deepEqual(await claims(), [meetingClaim,ownerClaim], 'only the original delivery may recover its old lease');
  await completeWhatsAppMeetingFollowup(OWNER,{...meetingClaim!, id: specs[1].id});
  await completeWhatsAppOwnerSourceFollowup(OWNER,{...ownerClaim!, claimUpdateId: updateId + 1});
  assert.deepEqual(statuses().map(row=>[row.status,row.claimId,row.sealed]), [
    ['processing',updateId,'text'],['processing',updateId,'text'],
  ]);
  await completeWhatsAppMeetingFollowup(OWNER,meetingClaim!);
  await completeWhatsAppOwnerSourceFollowup(OWNER,ownerClaim!);
  assert.deepEqual(statuses().map(row=>[row.status,row.claimId,row.sealed]), [
    ['done',updateId,'null'],['done',updateId,'null'],
  ]);
  assert.deepEqual(await claims(), [null,null]);
});
