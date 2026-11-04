import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error('Network access is disabled in provider-free inbox tests.'); }) as typeof fetch;
after(() => { globalThis.fetch = originalFetch; });

const testEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronInboxTestEnv = testEnv;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-inbox-test:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-inbox-test:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-inbox-test:env') return { format: 'module', source: 'export const env=globalThis.__oronInboxTestEnv;', shortCircuit: true };
    if (url === 'oron-inbox-test:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});

const { inboxStore } = await import('../lib/oron/inbox.ts');
import type { GeneratedInboxDraft, InboxDraft, InboxEvent, InboxHistoryEntry } from '../lib/oron/inbox-types.ts';

type Statement = {
  bind: (...values: SQLInputValue[]) => Statement;
  first: <T>() => Promise<T | null>;
  all: <T>() => Promise<{ results: T[] }>;
  run: () => Promise<{ success: boolean; meta: { changes: number } }>;
};

type FixtureOptions = {
  now?: number;
  generate?: (owner: string, event: InboxEvent, history: InboxHistoryEntry[]) => Promise<GeneratedInboxDraft>;
  notify?: (owner: string, draft: unknown) => Promise<{ chatId: string; userId: string; messageId: number; nonce: string; expiresAt: number }>;
  verify?: (owner: string, draft: InboxDraft) => Promise<boolean>;
  saveImage?: (owner: string, key: string, image: NonNullable<InboxEvent['image']>) => Promise<void>;
  loadImage?: (owner: string, key: string) => Promise<string>;
  deleteImage?: (owner: string, key: string) => Promise<void>;
  afterDeliverySnapshot?: () => void;
};

function fixture(t: { after: (fn: () => void) => void }, options: FixtureOptions = {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE INDEX records_owner_kind ON records(owner,kind,updated_at);
    CREATE INDEX records_inbox_delivery ON records(owner,json_extract(data,'$.event.provider'),json_extract(data,'$.event.accountId'),created_at) WHERE kind='inbox-draft' AND json_extract(data,'$.status') IN ('approved','sending');
    CREATE INDEX records_inbox_expiry ON records(owner,created_at) WHERE kind='inbox-draft' AND (json_extract(data,'$.event.text')<>'' OR json_extract(data,'$.text')<>'');`);
  const statements: string[] = [];
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async <T>() => { statements.push(sql); return (sqlite.prepare(sql).get(...values) ?? null) as T | null; },
    all: async <T>() => {
      statements.push(sql);
      const results = sqlite.prepare(sql).all(...values) as T[];
      if (sql.includes("json_extract(data,'$.status') IN ('approved','sending')")) options.afterDeliverySnapshot?.();
      return { results };
    },
    run: async () => { statements.push(sql); return { success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }; },
  });
  const database = {
    prepare,
    batch: async (statements: Statement[]) => {
      sqlite.exec('BEGIN');
      try {
        const result = [];
        for (const statement of statements) result.push(await statement.run());
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as D1Database;
  testEnv.DB = database;
  let clock = options.now ?? 1_000;
  const generated: Array<{ owner: string; event: InboxEvent; history: InboxHistoryEntry[] }> = [];
  const notified: Array<{ owner: string; draft: unknown }> = [];
  const defaultGenerate = async (_owner: string, event: InboxEvent, history: InboxHistoryEntry[]): Promise<GeneratedInboxDraft> => {
    void history;
    return {
      text: `Reply to ${event.text}`,
      needsInput: null,
      citations: [],
      evidence: [],
      connectionGuards: [],
      expiresAt: clock + 60_000,
    };
  };
  const defaultNotify = async (owner: string, draft: unknown) => {
    notified.push({ owner, draft });
    return { chatId: 'review-chat', userId: 'review-user', messageId: 100 + notified.length, nonce: `nonce-${notified.length}`, expiresAt: clock + 60_000 };
  };
  const store = inboxStore(database, {
    now: () => clock,
    generate: async (owner, event, history) => {
      generated.push({ owner, event, history });
      return options.generate ? options.generate(owner, event, history) : defaultGenerate(owner, event, history);
    },
    notify: options.notify ?? defaultNotify,
    loadImage: options.loadImage ?? (async (_owner, key) => `data:image/png;base64,${key}`),
    saveImage: options.saveImage ?? (async () => {}),
    ...(options.deleteImage ? { deleteImage: options.deleteImage } : {}),
    ...(options.verify ? { verify: options.verify } : {}),
  });
  const insert = (id: string, kind: string, data: unknown, owner = 'owner', timestamp = clock) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, owner, kind, JSON.stringify(data), timestamp, timestamp);
  const read = (id: string, owner = 'owner') => {
    const row = sqlite.prepare('SELECT data FROM records WHERE owner=? AND id=?').get(owner, id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) as Record<string, unknown> : null;
  };
  const update = (id: string, value: unknown, owner = 'owner') => sqlite.prepare('UPDATE records SET data=?,updated_at=? WHERE owner=? AND id=?').run(JSON.stringify(value), clock, owner, id);
  const advance = (by: number) => { clock += by; return clock; };
  const currentTime = () => clock;
  return { sqlite, database, store, insert, read, update, advance, currentTime, generated, notified, statements };
}

function event(overrides: Partial<InboxEvent> = {}): InboxEvent {
  return {
    provider: 'telegram', accountId: 'acct-1', chatId: '1234567', senderId: '1234567', messageId: 'message-1',
    receivedAt: 900, chatType: 'private', incoming: true, isBot: false, text: 'Hello', senderName: 'Ada', ...overrides,
  };
}

test('maintenance handles long opaque owner IDs and literal wildcard characters under D1 pattern limits',async t=>{
 const f=fixture(t);const owner='owner_'+ 'x'.repeat(80)+'_%';
 f.sqlite.function('like',{varargs:true},(pattern)=>{assert.ok(new TextEncoder().encode(String(pattern)).length<=50,'D1 LIKE patterns are limited to 50 bytes');return 0;});
 const prefix=`inbox-review:${owner}:`;
 for(const [key,value] of [[prefix+'expired',JSON.stringify({expiresAt:0})],[`inbox-edit:${owner}:expired`,JSON.stringify({expiresAt:0})],[prefix+'future',JSON.stringify({expiresAt:999999})],[prefix+'legacy','not json'],[`inbox-review:${owner}other:expired`,JSON.stringify({expiresAt:0})]])f.sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run(key,value);
 await f.store.maintain(owner);
 const keys=(f.sqlite.prepare('SELECT key FROM keys ORDER BY key').all() as {key:string}[]).map(row=>row.key);
 assert.deepEqual(keys.sort(),[prefix+'future',prefix+'legacy',`inbox-review:${owner}other:expired`].sort());
});

async function enable(f: ReturnType<typeof fixture>, provider: InboxEvent['provider'] = 'telegram', accountId = 'acct-1') {
  await f.store.connect('owner', provider, accountId);
  await f.store.configure('owner', true);
}

test('outbox and inbox retention queries use bounded partial indexes', async t => {
  const f = fixture(t);
  await f.store.claimDelivery('owner', 'whatsapp', 'wa-account');
  await f.store.maintain('owner');
  const outbox = f.statements.find(sql => sql.includes("json_extract(data,'$.event.provider')=?") && sql.includes("json_extract(data,'$.status') IN ('approved','sending')"));
  const retention = f.statements.find(sql => sql.startsWith('UPDATE records SET data=json_remove') && sql.includes("json_extract(data,'$.event.text')<>''"));
  assert.ok(outbox, 'the real claim path issued its provider-bound query');
  assert.ok(retention, 'the real maintenance path issued its retention query');
  const outboxPlan = (f.sqlite.prepare(`EXPLAIN QUERY PLAN ${outbox}`).all('owner', 'whatsapp', 'wa-account') as { detail: string }[]).map(row => row.detail).join('\n');
  const retentionPlan = (f.sqlite.prepare(`EXPLAIN QUERY PLAN ${retention}`).all(1, 'owner', 0) as { detail: string }[]).map(row => row.detail).join('\n');
  assert.match(outboxPlan, /records_inbox_delivery/);
  assert.doesNotMatch(outboxPlan, /TEMP B-TREE FOR ORDER BY/);
  assert.match(retentionPlan, /records_inbox_expiry/);
});

test('inbox admission is private, inbound, non-bot, recent, account-bound, and disabled by default', async t => {
  const f = fixture(t);
  assert.deepEqual(await f.store.config('owner'), { enabled: false, accounts: {} });
  assert.equal(await f.store.ingest('owner', event()), null);
  await enable(f);
  const invalidTelegram = [
    ...['group', 'supergroup', 'channel', 'unknown'].map(chatType => event({ chatType: chatType as never })),
    ...[false, 0, 'yes'].map(incoming => event({ incoming: incoming as never })),
    ...[true, 1, 'false'].map(isBot => event({ isBot: isBot as never })),
    ...['0', '012345', '-1', '-100123', '@ada', '123 456', '1'.repeat(21), ''].map(chatId => event({ chatId })),
    event({ senderId: 'acct-1' }),
    event({ chatId: '1234568', senderId: '1234567' }),
    event({ receivedAt: -100_000_000 }),
  ];
  assert.equal(invalidTelegram.length, 21);
  for (const bad of invalidTelegram) assert.equal(await f.store.ingest('owner', bad), null);

  await enable(f, 'whatsapp', '447700900001@s.whatsapp.net');
  for (const chatId of ['123456789-123456@g.us', 'status@broadcast', '447700900001@s.whatsapp.net', 'bad@s.whatsapp.net']) {
    const bad = event({ provider: 'whatsapp', accountId: '447700900001@s.whatsapp.net', chatId, senderId: chatId });
    assert.equal(await f.store.ingest('owner', bad), null);
  }
  await assert.rejects(f.store.ingest('owner', event({ messageId: 'bad/id' })), /message ID/i);
  await assert.rejects(f.store.ingest('owner', event({ text: 'x'.repeat(12_001) })), /message text/i);
  assert.equal(f.generated.length, 0);
});

test('WhatsApp JIDs require a private contact distinct from the connected account', async t => {
  const f = fixture(t); await enable(f, 'whatsapp', '447700900001@s.whatsapp.net');
  const base = event({ provider: 'whatsapp', accountId: '447700900001@s.whatsapp.net', chatId: '447700900002@s.whatsapp.net', senderId: '447700900002@s.whatsapp.net' });
  assert.equal((await f.store.ingest('owner', base))?.status, 'queued');
  assert.equal(await f.store.ingest('owner', { ...base, chatId: '123456789-123456@g.us', senderId: '447700900002@s.whatsapp.net' }), null);
  assert.equal(await f.store.ingest('owner', { ...base, chatId: base.accountId, senderId: base.accountId }), null);
});

test('message ID is idempotent only for identical content and owner/provider/account/chat scope', async t => {
  const f = fixture(t); await enable(f);
  const first = await f.store.ingest('owner', event());
  const duplicate = await f.store.ingest('owner', event());
  assert.equal(duplicate?.id, first?.id);
  await assert.rejects(f.store.ingest('owner', event({ text: 'Changed content' })), /different content/i);
  await enable(f, 'telegram', 'acct-2');
  const otherAccount = await f.store.ingest('owner', event({ accountId: 'acct-2' }));
  assert.notEqual(otherAccount?.id, first?.id);
  await enable(f, 'whatsapp', '447700900001@s.whatsapp.net');
  const otherProvider = await f.store.ingest('owner', event({ provider: 'whatsapp', accountId: '447700900001@s.whatsapp.net', chatId: '447700900002@s.whatsapp.net', senderId: '447700900002@s.whatsapp.net' }));
  assert.notEqual(otherProvider?.id, first?.id);
  assert.equal(await f.store.get('other-owner', first!.id).catch(() => null), null);
  assert.equal((await f.store.list('other-owner')).length, 0);
});

test('one active draft is generated per concurrent lease and notification is sent once', async t => {
  let release!: () => void; let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const began = new Promise<void>(resolve => { started = resolve; });
  let calls = 0;
  const f = fixture(t, { generate: async (_owner, message) => { calls++; started(); await gate; return { text: `Reply: ${message.text}`, needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: 60_000 }; } });
  await enable(f); const queued = await f.store.ingest('owner', event());
  const first = f.store.process('owner', queued!.id); await began;
  const concurrent = await f.store.process('owner', queued!.id);
  assert.equal(concurrent.status, 'generating');
  assert.equal(calls, 1);
  release(); const ready = await first;
  assert.equal(ready.status, 'draft'); assert.equal(ready.text, 'Reply: Hello');
  assert.equal(f.notified.length, 1); assert.equal(ready.notification, 'sent');
  await f.store.process('owner', queued!.id);
  assert.equal(calls, 1); assert.equal(f.notified.length, 1);
});

test('uncertain Telegram review notification is recorded once and is not blindly repeated', async t => {
  let attempts = 0;
  const f = fixture(t, { notify: async () => { attempts++; throw new Error('Telegram may have accepted the message'); } });
  await enable(f); const queued = await f.store.ingest('owner', event());
  const draft = await f.store.process('owner', queued!.id);
  assert.equal(draft.status, 'draft'); assert.equal(draft.notification, 'unknown');
  assert.equal(attempts, 1);
  await f.store.drain('owner');
  assert.equal(attempts, 1);
});

test('expired generation lease may be reclaimed, but a late stale result cannot overwrite the winner', async t => {
  let finishFirst!: (value: GeneratedInboxDraft) => void; let secondStarted!: () => void;
  let calls = 0;
  const firstGate = new Promise<GeneratedInboxDraft>(resolve => { finishFirst = resolve; });
  const secondGate = new Promise<void>(resolve => { secondStarted = resolve; });
  const f = fixture(t, { generate: async () => { calls++; if (calls === 1) return firstGate; secondStarted(); return { text: 'Fresh generation', needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: f.currentTime() + 60_000 }; } });
  await enable(f); const queued = await f.store.ingest('owner', event());
  const stale = f.store.process('owner', queued!.id);
  while (calls === 0) await new Promise(resolve => setImmediate(resolve));
  f.advance(121_000); const current = f.store.process('owner', queued!.id); await secondGate;
  const winningDraft = await current;
  finishFirst({ text: 'Stale generation', needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: f.currentTime() + 60_000 });
  assert.equal((await stale).text, 'Fresh generation');
  assert.equal(winningDraft.text, 'Fresh generation'); assert.equal(calls, 2);
});

test('only sent history from the same private chat reaches generation and stored images are rehydrated', async t => {
  const histories: InboxHistoryEntry[][] = [];
  const images: string[] = [];
  const f = fixture(t, {
    generate: async (_owner, message, history) => {
      histories.push(history);
      if (message.image) images.push(message.image.data);
      return { text: 'Safe draft', needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: 60_000 };
    },
  });
  await enable(f);
  const first = await f.store.ingest('owner', event());
  const firstDraft = await f.store.process('owner', first!.id);
  const approved = await f.store.approve('owner', firstDraft.id, firstDraft.revision);
  const claim = await f.store.claimDelivery('owner', 'telegram', 'acct-1');
  await f.store.acknowledge('owner', { id: claim!.id, token: claim!.token, status: 'sent', providerMessageId: 'outgoing-1' });
  const second = await f.store.ingest('owner', event({ messageId: 'message-2', receivedAt: 950, image: { mimeType: 'image/png', data: 'iVBORw0KGgo=', name: 'photo.png' } }));
  const persisted = await f.store.get('owner', second!.id);
  assert.equal(persisted.event.image?.data, '', 'raw image bytes do not live in the draft record');
  assert.equal(persisted.imageKey, `${second!.id}/${persisted.eventHash}`);
  await f.store.process('owner', second!.id);
  assert.deepEqual(histories[1], [{ role: 'contact', text: 'Hello' }, { role: 'owner', text: 'Safe draft' }]);
  assert.deepEqual(images, [`data:image/png;base64,${persisted.imageKey}`]);
  assert.equal(approved.status, 'approved');
});

test('generation history is limited to the six most recent sent exchanges', async t => {
  const histories: InboxHistoryEntry[][] = [];
  const f = fixture(t, { generate: async (_owner, message, history) => {
    histories.push(history);
    return { text: `Reply ${message.messageId}`, needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: 60_000 };
  } });
  await enable(f);
  for (let index = 1; index <= 7; index++) {
    const draft = await f.store.ingest('owner', event({ messageId: `message-${index}`, receivedAt: 900 + index, text: `Contact ${index}` }));
    const ready = await f.store.process('owner', draft!.id);
    await f.store.approve('owner', ready.id, ready.revision);
    const claim = await f.store.claimDelivery('owner', 'telegram', 'acct-1');
    await f.store.acknowledge('owner', { id: claim!.id, token: claim!.token, status: 'sent', providerMessageId: `outgoing-${index}` });
    f.advance(1);
  }
  const next = await f.store.ingest('owner', event({ messageId: 'message-8', receivedAt: 908, text: 'Contact 8' }));
  await f.store.process('owner', next!.id);
  assert.equal(histories.at(-1)!.length, 12);
  assert.equal(histories.at(-1)![0].text, 'Contact 2', 'the oldest retained exchange is message 2, not message 1');
  assert.equal(histories.at(-1)![1].text, 'Reply message-2');
  assert.equal(histories.at(-1)!.at(-2)!.text, 'Contact 7');
  assert.equal(histories.at(-1)!.at(-1)!.text, 'Reply message-7');
});

test('editing increments revision, clears review, and rejects stale or forged Telegram approval', async t => {
  const f = fixture(t); await enable(f); const draft = await f.store.ingest('owner', event());
  const ready = await f.store.process('owner', draft!.id);
  const binding = { chatId: ready.review!.chatId, userId: ready.review!.userId, messageId: ready.review!.messageId, nonce: ready.review!.nonce };
  const edited = await f.store.edit('owner', ready.id, ready.revision, 'Edited reply');
  assert.equal(edited.revision, ready.revision + 1); assert.equal(edited.text, 'Edited reply');
  await assert.rejects(f.store.approve('owner', edited.id, ready.revision, binding), /changed/i);
  await assert.rejects(f.store.approve('owner', edited.id, edited.revision, binding), /review is no longer valid/i);
  const currentBinding = { chatId: edited.review!.chatId, userId: edited.review!.userId, messageId: edited.review!.messageId, nonce: edited.review!.nonce };
  await assert.rejects(f.store.approve('owner', edited.id, edited.revision, { ...currentBinding, userId: 'attacker' }), /review is no longer valid/i);
  const approved = await f.store.approve('owner', edited.id, edited.revision, currentBinding);
  assert.equal(approved.status, 'approved');
});

test('reject and mismatched delivery scopes cannot claim a send; exact approval yields one claim and repeatable receipt', async t => {
  const f = fixture(t); await enable(f); const queued = await f.store.ingest('owner', event());
  const draft = await f.store.process('owner', queued!.id);
  assert.equal(await f.store.claimDelivery('other-owner', 'telegram', 'acct-1'), null);
  const rejected = await f.store.reject('owner', draft.id, draft.revision);
  assert.equal(rejected.status, 'rejected'); assert.equal(await f.store.claimDelivery('owner', 'telegram', 'acct-1'), null);

  const second = await f.store.ingest('owner', event({ messageId: 'message-2', chatId: '1234568', senderId: '1234568' }));
  const ready = await f.store.process('owner', second!.id); await f.store.approve('owner', ready.id, ready.revision);
  assert.equal(await f.store.claimDelivery('owner', 'whatsapp', 'acct-1'), null);
  assert.equal(await f.store.claimDelivery('owner', 'telegram', 'wrong-account'), null);
  const claim = await f.store.claimDelivery('owner', 'telegram', 'acct-1');
  assert.ok(claim); assert.equal(claim.text, ready.text); assert.equal(claim.chatId, '1234568');
  const restarted = inboxStore(f.database, { now: f.currentTime, generate: async () => { throw new Error('generation must not run during delivery recovery'); } });
  assert.equal(await restarted.claimDelivery('owner', 'telegram', 'acct-1'), null);
  const ack = { id: claim.id, token: claim.token, status: 'sent' as const, providerMessageId: 'telegram-out-1' };
  assert.equal((await f.store.acknowledge('owner', ack)).status, 'sent');
  assert.equal((await f.store.acknowledge('owner', ack)).status, 'sent');
  await assert.rejects(f.store.acknowledge('other-owner', ack), /not found/i);
  await assert.rejects(f.store.acknowledge('owner', { ...ack, token: 'forged' }), /receipt does not match/i);
});

test('uncertain and interrupted sends become terminal and are never replayed', async t => {
  const f = fixture(t); await enable(f); const queued = await f.store.ingest('owner', event());
  const ready = await f.store.process('owner', queued!.id); const approved = await f.store.approve('owner', ready.id, ready.revision);
  const claim = await f.store.claimDelivery('owner', 'telegram', 'acct-1'); assert.ok(claim);
  await assert.rejects(f.store.regenerate('owner', ready.id, ready.revision), /cannot be regenerated/i);
  const uncertain = await f.store.acknowledge('owner', { id: claim.id, token: claim.token, status: 'unknown' });
  assert.equal(uncertain.status, 'unknown'); assert.equal(await f.store.claimDelivery('owner', 'telegram', 'acct-1'), null);
  await assert.rejects(f.store.regenerate('owner', ready.id, ready.revision), /cannot be regenerated/i);
  assert.equal((await f.store.acknowledge('owner', { id: claim.id, token: claim.token, status: 'unknown' })).status, 'unknown');
  assert.equal((await f.store.acknowledge('owner', { id: claim.id, token: claim.token, status: 'sent', providerMessageId: 'late-confirmation' })).status, 'sent');
  assert.equal(await f.store.claimDelivery('owner', 'telegram', 'acct-1'), null);
  assert.equal(approved.status, 'approved');

  const next = await f.store.ingest('owner', event({ messageId: 'message-2' }));
  const nextDraft = await f.store.process('owner', next!.id); await f.store.approve('owner', nextDraft.id, nextDraft.revision);
  const interrupted = await f.store.claimDelivery('owner', 'telegram', 'acct-1'); assert.ok(interrupted);
  f.advance(121_000);
  const restarted = inboxStore(f.database, { now: f.currentTime, generate: async () => { throw new Error('generation must not run during delivery recovery'); } });
  assert.equal(await restarted.claimDelivery('owner', 'telegram', 'acct-1'), null);
  assert.equal((await restarted.get('owner', interrupted.id)).status, 'unknown');
});

test('calendar verification is repeated at delivery claim and changed availability produces no delivery', async t => {
  let currentFingerprint = 'calendar-open'; let verifications = 0;
  const f = fixture(t, {
    generate: async () => ({ text: 'I can make that time.', needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: 60_000, calendarCheck: { timeMin: '2026-10-20T12:00:00Z', timeMax: '2026-10-20T12:30:00Z', calendarIds: ['primary'], fingerprint: 'calendar-open' } }),
    verify: async (_owner, draft) => { verifications++; return draft.calendarCheck?.fingerprint === currentFingerprint; },
  });
  await enable(f); const queued = await f.store.ingest('owner', event());
  const ready = await f.store.process('owner', queued!.id);
  const approved = await f.store.approve('owner', ready.id, ready.revision);
  assert.equal(approved.status, 'approved'); assert.equal(verifications, 1);
  currentFingerprint = 'calendar-now-busy';
  assert.equal(await f.store.claimDelivery('owner', 'telegram', 'acct-1'), null);
  const blocked = await f.store.get('owner', ready.id);
  assert.equal(blocked.status, 'superseded'); assert.equal(blocked.delivery, undefined);
  assert.equal(verifications, 2, 'the same live calendar check runs again immediately before a delivery claim');
});

test('an evidence change during live verification still loses the guarded approval compare-and-swap', async t => {
  const source = { content: 'Original source', status: 'ready', accessStatus: 'available', revision: 1 };
  const raw = JSON.stringify(source), hash = await (await import('../lib/oron/inbox.ts')).inboxHash(raw);
  const f = fixture(t, {
    generate: async () => ({ text: 'Grounded response', needsInput: null, citations: [{ title: 'Source', url: 'https://example.test/source' }], evidence: [{ kind: 'source', id: 'source', updatedAt: 1_000, hash }], connectionGuards: [], expiresAt: 60_000 }),
    verify: async () => { f.update('source', { ...source, content: 'Changed but updated_at is unchanged' }); return true; },
  });
  await enable(f); f.insert('source', 'source', source);
  const queued = await f.store.ingest('owner', event()); const ready = await f.store.process('owner', queued!.id);
  await assert.rejects(f.store.approve('owner', ready.id, ready.revision), /evidence changed/i);
  assert.equal((await f.store.get('owner', ready.id)).status, 'draft');
});

test('owner-authored history with revoked provenance is omitted while the contact bubble remains usable', async t => {
  const source = { content: 'Private source', status: 'ready', accessStatus: 'available', revision: 1 };
  const raw = JSON.stringify(source), hash = await (await import('../lib/oron/inbox.ts')).inboxHash(raw);
  const histories: InboxHistoryEntry[][] = [];
  const f = fixture(t, { generate: async (_owner, message, history) => {
    histories.push(history);
    return { text: `Owner answer to ${message.text}`, needsInput: null, citations: [{ title: 'Private source', url: 'https://example.test/private' }], evidence: message.messageId === 'message-1' ? [{ kind: 'source', id: 'history-source', updatedAt: 1_000, hash }] : [], connectionGuards: [], expiresAt: f.currentTime() + 60_000 };
  } });
  await enable(f); f.insert('history-source', 'source', source);
  const first = await f.store.ingest('owner', event({ text: 'First contact', messageId: 'message-1' }));
  const firstDraft = await f.store.process('owner', first!.id);
  await f.store.approve('owner', firstDraft.id, firstDraft.revision);
  const claim = await f.store.claimDelivery('owner', 'telegram', 'acct-1');
  await assert.rejects(f.store.regenerate('owner', firstDraft.id, firstDraft.revision), /cannot be regenerated/i);
  await f.store.acknowledge('owner', { id: claim!.id, token: claim!.token, status: 'sent', providerMessageId: 'sent-1' });
  f.update('history-source', { ...source, accessStatus: 'revoked' });
  f.advance(1);
  const second = await f.store.ingest('owner', event({ text: 'Second contact', messageId: 'message-2', receivedAt: 950 }));
  f.advance(1);
  const third = await f.store.ingest('owner', event({ text: 'Third contact', messageId: 'message-3', receivedAt: 960 }));
  assert.equal((await f.store.get('owner', second!.id)).status, 'superseded');
  await f.store.process('owner', third!.id);
  assert.deepEqual(histories[0], []);
  assert.deepEqual(histories[1], [{ role: 'contact', text: 'First contact' }, { role: 'contact', text: 'Second contact' }]);
});

test('expired drafts can be regenerated once, but a newer inbound message closes the old regeneration path', async t => {
  let generations = 0;
  const f = fixture(t, { generate: async (_owner, message) => {
    generations++;
    return { text: `Generation ${generations}: ${message.text}`, needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: f.currentTime() + 1_000 };
  } });
  await enable(f); const first = await f.store.ingest('owner', event());
  const oldDraft = await f.store.process('owner', first!.id);
  f.advance(10 * 60_000 + 1);
  const refreshed = await f.store.regenerate('owner', oldDraft.id, oldDraft.revision);
  assert.equal(refreshed.status, 'draft'); assert.equal(refreshed.revision, oldDraft.revision + 1);
  assert.equal(refreshed.text, 'Generation 2: Hello'); assert.equal(generations, 2);
  await f.store.ingest('owner', event({ messageId: 'newer-message', receivedAt: 950 }));
  assert.equal((await f.store.get('owner', refreshed.id)).status, 'superseded');
  await assert.rejects(f.store.regenerate('owner', refreshed.id, refreshed.revision), /newer message/i);
  assert.equal(generations, 2);
});

test('an explicit owner edit is the only content path that bypasses stale live verification', async t => {
  let verifyCalls = 0;
  const f = fixture(t, { verify: async () => { verifyCalls++; return false; } });
  await enable(f); const queued = await f.store.ingest('owner', event());
  const draft = await f.store.process('owner', queued!.id);
  await assert.rejects(f.store.approve('owner', draft.id, draft.revision), /live context changed/i);
  const current = await f.store.get('owner', draft.id);
  const edited = await f.store.edit('owner', current.id, current.revision, 'The owner supplied this exact replacement.');
  const approved = await f.store.approve('owner', edited.id, edited.revision);
  assert.equal(approved.ownerEdited, true); assert.equal(approved.status, 'approved');
  assert.equal(verifyCalls, 1, 'owner-written replacement skips generated-content verification');
});

test('new inbound messages and outgoing/edit invalidations supersede pending drafts for the same chat', async t => {
  const f = fixture(t); await enable(f);
  const first = await f.store.ingest('owner', event());
  const second = await f.store.ingest('owner', event({ messageId: 'message-2', receivedAt: 950 }));
  assert.equal((await f.store.get('owner', first!.id)).status, 'superseded');
  const otherChat = await f.store.ingest('owner', event({ chatId: '1234568', senderId: '1234568', messageId: 'message-3' }));
  await f.store.invalidate('owner', { provider: 'telegram', accountId: 'acct-1', chatId: '1234568', messageId: 'outgoing-1' });
  assert.equal((await f.store.get('owner', otherChat!.id)).status, 'superseded');
  assert.equal((await f.store.get('owner', second!.id)).status, 'queued');
});

test('source revision, source revoke, and privacy revision changes fence generated drafts', async t => {
  const source = { status: 'ready', accessStatus: 'available', revision: 1 };
  const raw = JSON.stringify(source), hash = await (await import('../lib/oron/inbox.ts')).inboxHash(raw);
  let releaseSource!: () => void; let sourceStarted!: () => void;
  const sourceGate = new Promise<void>(resolve => { releaseSource = resolve; });
  const sourceBegan = new Promise<void>(resolve => { sourceStarted = resolve; });
  const guarded = fixture(t, { generate: async () => { sourceStarted(); await sourceGate; return { text: 'Private answer', needsInput: null, citations: [], evidence: [{ kind: 'source', id: 'source-2', updatedAt: 1_000, hash }], connectionGuards: [], expiresAt: 61_000 }; } });
  await enable(guarded); guarded.insert('source-2', 'source', source);
  const pending = await guarded.store.ingest('owner', event());
  const writing = guarded.store.process('owner', pending!.id); await sourceBegan;
  guarded.advance(1); guarded.update('source-2', { ...source, revision: 2, accessStatus: 'revoked' });
  releaseSource();
  await assert.rejects(writing, /evidence changed|source context changed/i);
  assert.notEqual((await guarded.store.get('owner', pending!.id)).status, 'draft');

  const memoryData = { content: 'Private memory', revision: 1 };
  const memoryRaw = JSON.stringify(memoryData), memoryHash = await (await import('../lib/oron/inbox.ts')).inboxHash(memoryRaw);
  let releaseMemory!: () => void; let memoryStarted!: () => void;
  const memoryGate = new Promise<void>(resolve => { releaseMemory = resolve; });
  const memoryBegan = new Promise<void>(resolve => { memoryStarted = resolve; });
  const memory = fixture(t, { generate: async () => { memoryStarted(); await memoryGate; return { text: 'Private answer', needsInput: null, citations: [], evidence: [{ kind: 'memory', id: 'memory-1', updatedAt: 1_000, hash: memoryHash }], connectionGuards: [], expiresAt: 61_000 }; } });
  await enable(memory); memory.insert('memory-1', 'memory', memoryData);
  const privateDraft = await memory.store.ingest('owner', event());
  const privateWrite = memory.store.process('owner', privateDraft!.id); await memoryBegan;
  const originalUpdatedAt = Number((memory.sqlite.prepare("SELECT updated_at FROM records WHERE id='memory-1'").get() as { updated_at: number }).updated_at);
  memory.update('memory-1', { content: 'Changed private memory', revision: 2 });
  assert.equal(Number((memory.sqlite.prepare("SELECT updated_at FROM records WHERE id='memory-1'").get() as { updated_at: number }).updated_at), originalUpdatedAt, 'the raw record changes while updated_at stays identical');
  releaseMemory();
  await assert.rejects(privateWrite, /evidence changed/i);
  assert.notEqual((await memory.store.get('owner', privateDraft!.id)).status, 'draft');

  let releaseForget!: () => void; let forgetStarted!: () => void;
  const forgetGate = new Promise<void>(resolve => { releaseForget = resolve; });
  const forgetBegan = new Promise<void>(resolve => { forgetStarted = resolve; });
  const forgotten = fixture(t, { generate: async () => { forgetStarted(); await forgetGate; return { text: 'Private answer', needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: 61_000 }; } });
  await enable(forgotten); const fresh = await forgotten.store.ingest('owner', event());
  const waiting = forgotten.store.process('owner', fresh!.id); await forgetBegan;
  forgotten.insert('privacy-revision:owner', 'privacy-revision', { revision: 1 });
  releaseForget();
  await assert.rejects(waiting, /private context changed/i);
  assert.notEqual((await forgotten.store.get('owner', fresh!.id)).status, 'draft');
});

test('source eligibility accepts ready or stale captures and blocks missing, expired, removed, or revoked evidence', async t => {
  const cases: Array<{ label: string; data: Record<string, unknown> | null; allowed: boolean }> = [
    { label: 'ready source', data: { status: 'ready', accessStatus: 'available' }, allowed: true },
    { label: 'stale source', data: { status: 'stale', accessStatus: 'available' }, allowed: true },
    { label: 'missing source', data: null, allowed: false },
    { label: 'unavailable status', data: { status: 'pending', accessStatus: 'available' }, allowed: false },
    { label: 'revoked status', data: { status: 'revoked', accessStatus: 'available' }, allowed: false },
    { label: 'revoked access', data: { status: 'ready', accessStatus: 'revoked' }, allowed: false },
    { label: 'denied access', data: { status: 'ready', accessStatus: 'denied' }, allowed: false },
    { label: 'disconnected access', data: { status: 'ready', accessStatus: 'disconnected' }, allowed: false },
    { label: 'forgotten access', data: { status: 'ready', accessStatus: 'forgotten' }, allowed: false },
    { label: 'expired source', data: { status: 'ready', accessStatus: 'available', expiresAt: 999 }, allowed: false },
  ];
  for (const scenario of cases) {
    const raw = JSON.stringify(scenario.data);
    const hash = await (await import('../lib/oron/inbox.ts')).inboxHash(raw);
    const f = fixture(t, { generate: async () => ({ text: 'Evidence-backed reply', needsInput: null, citations: [], evidence: [{ kind: 'source', id: 'source-case', updatedAt: 1_000, hash }], connectionGuards: [], expiresAt: 60_000 }) });
    await enable(f);
    if (scenario.data) f.insert('source-case', 'source', scenario.data);
    const queued = await f.store.ingest('owner', event());
    if (scenario.allowed) assert.equal((await f.store.process('owner', queued!.id)).status, 'draft', scenario.label);
    else {
      await assert.rejects(f.store.process('owner', queued!.id), /evidence changed|removed|source context changed/i, scenario.label);
      assert.equal((await f.store.get('owner', queued!.id)).status, 'queued', 'rejected evidence never becomes a draft');
    }
  }
});

test('account revocation and disablement supersede drafts and prevent late generation commits', async t => {
  let release!: (value: GeneratedInboxDraft) => void; let started!: () => void;
  const gate = new Promise<GeneratedInboxDraft>(resolve => { release = resolve; });
  const began = new Promise<void>(resolve => { started = resolve; });
  const f = fixture(t, { generate: async () => { started(); return gate; } }); await enable(f);
  const queued = await f.store.ingest('owner', event()); const pending = f.store.process('owner', queued!.id); await began;
  await f.store.disconnect('owner', 'telegram');
  release({ text: 'Should not save', needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: 61_000 });
  assert.equal((await pending).status, 'superseded');
  assert.equal((await f.store.get('owner', queued!.id)).status, 'superseded');
  await f.store.connect('owner', 'telegram', 'acct-1'); await f.store.configure('owner', false);
  assert.equal(await f.store.ingest('owner', event({ messageId: 'disabled' })), null);
});

const imageEvent = (overrides: Partial<InboxEvent> = {}) => event({ image: { mimeType: 'image/png', data: 'iVBORw0KGgo=', name: 'private.png' }, ...overrides });

test('terminal image drafts delete private bytes and retain a failed cleanup intent for maintenance retry', async t => {
  const blobs = new Map<string, string>(); let failures = 1; const deleted: string[] = [];
  const f = fixture(t, {
    saveImage: async (_owner, key, image) => { blobs.set(key, image.data); },
    deleteImage: async (_owner, key) => { deleted.push(key); if (failures-- > 0) throw new Error('bucket temporarily unavailable'); blobs.delete(key); },
  });
  await enable(f);
  const queued = await f.store.ingest('owner', imageEvent()); assert.ok(queued?.imageKey);
  assert.equal(blobs.has(queued!.imageKey!), true);
  const draft = await f.store.process('owner', queued!.id);
  await f.store.reject('owner', draft.id, draft.revision);
  assert.equal(blobs.has(queued!.imageKey!), true, 'a failed delete preserves the stored image until a retry succeeds');
  assert.equal((await f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='inbox-image-cleanup'").get() as { n: number }).n, 1);
  await f.store.maintain('owner');
  assert.equal(blobs.has(queued!.imageKey!), false);
  assert.deepEqual(deleted, [queued!.imageKey, queued!.imageKey]);
  assert.equal((await f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='inbox-image-cleanup'").get() as { n: number }).n, 0);
});

test('durable image cleanup survives Forget removing its draft record', async t => {
  const blobs = new Set<string>();
  const f = fixture(t, {
    saveImage: async (_owner, key) => { blobs.add(key); },
    deleteImage: async (_owner, key) => { blobs.delete(key); },
  });
  await enable(f); const queued = await f.store.ingest('owner', imageEvent());
  assert.ok(queued?.imageKey && blobs.has(queued.imageKey));
  // Forget cascades can remove the draft before the bounded cleanup tick runs.
  // The separately persisted cleanup intent must still identify the bucket key.
  f.sqlite.prepare("DELETE FROM records WHERE owner='owner' AND kind='inbox-draft' AND id=?").run(queued!.id);
  await f.store.maintain('owner');
  assert.equal(blobs.has(queued!.imageKey!), false);
  assert.equal((await f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='inbox-image-cleanup'").get() as { n: number }).n, 0);
});

test('image save race leaves an orphan cleanup intent and active images expire after 24 hours', async t => {
  const blobs = new Set<string>();
  const raced = fixture(t, {
    saveImage: async (_owner, key) => { blobs.add(key); await raced.store.configure('owner', false); },
    deleteImage: async (_owner, key) => { blobs.delete(key); },
  });
  await enable(raced);
  await assert.rejects(raced.store.ingest('owner', imageEvent()), /not found/i);
  assert.equal(blobs.size, 1, 'the interrupted ingest leaves cleanup work rather than losing the object key');
  await raced.store.maintain('owner');
  assert.equal(blobs.size, 0);
  assert.equal((await raced.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='inbox-image-cleanup'").get() as { n: number }).n, 0);

  const activeBlobs = new Set<string>();
  const active = fixture(t, {
    saveImage: async (_owner, key) => { activeBlobs.add(key); },
    deleteImage: async (_owner, key) => { activeBlobs.delete(key); },
  });
  await enable(active); const current = await active.store.ingest('owner', imageEvent());
  assert.ok(current?.imageKey && activeBlobs.has(current.imageKey));
  await active.store.maintain('owner'); assert.equal(activeBlobs.has(current!.imageKey!), true);
  active.advance(24 * 60 * 60 * 1000);
  await active.store.maintain('owner');
  assert.equal((await active.store.get('owner', current!.id)).status, 'queued');
  assert.equal(activeBlobs.has(current!.imageKey!), false, 'queued event data cannot keep a bucket object past its retention window');
});

test('seven-day maintenance redacts contact and reply content while preserving a non-replay tombstone', async t => {
  let generations = 0;
  const blobs = new Set<string>();
  const source = { status: 'ready', accessStatus: 'available', revision: 1 };
  const sourceHash = await (await import('../lib/oron/inbox.ts')).inboxHash(JSON.stringify(source));
  const f = fixture(t, {
    saveImage: async (_owner, key) => { blobs.add(key); },
    deleteImage: async (_owner, key) => { blobs.delete(key); },
    generate: async () => { generations++; return { text: 'Private generated reply', needsInput: null, citations: [{ title: 'Private citation', url: 'https://example.test/private' }], evidence: [{ kind: 'source', id: 'private-source', updatedAt: 1_000, hash: sourceHash }], connectionGuards: [], expiresAt: f.currentTime() + 60_000 }; },
  });
  f.insert('private-source', 'source', source);
  await enable(f); const queued = await f.store.ingest('owner', imageEvent({ text: 'Private contact caption' }));
  const draft = await f.store.process('owner', queued!.id);
  await f.store.approve('owner', draft.id, draft.revision);
  const claim = await f.store.claimDelivery('owner', 'telegram', 'acct-1'); assert.ok(claim);
  await f.store.acknowledge('owner', { id: claim!.id, token: claim!.token, status: 'sent', providerMessageId: 'out-1' });
  f.advance(7 * 24 * 60 * 60 * 1000 + 1); await f.store.maintain('owner');
  const retained = await f.store.get('owner', queued!.id);
  assert.equal(retained.id, queued!.id); assert.equal(retained.eventHash, queued!.eventHash);
  assert.equal(retained.status, 'sent'); assert.equal(retained.delivery?.providerMessageId, 'out-1');
  assert.equal(retained.event.text, ''); assert.equal(retained.text, '');
  assert.equal(retained.event.senderName, ''); assert.equal(retained.event.image, null);
  assert.deepEqual(retained.evidence, []); assert.deepEqual(retained.citations, []); assert.deepEqual(retained.connectionGuards, []);
  assert.equal(retained.imageKey, undefined); assert.equal(blobs.size, 0);
  assert.equal(await f.store.ingest('owner', imageEvent({ text: 'Private contact caption' })), null, 'a stale duplicate cannot recreate a redacted event or replay its send');
  assert.equal(await f.store.claimDelivery('owner', 'telegram', 'acct-1'), null); assert.equal(generations, 1);
});

test('revoked bridge sessions cannot reconnect and a live provider account cannot be rebound to another session', async t => {
  const f = fixture(t); const accountId = '447700900001@s.whatsapp.net';
  const sessionA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const sessionB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await f.store.connect('owner', 'whatsapp', accountId, sessionA);
  await assert.rejects(f.store.connect('owner', 'whatsapp', accountId, sessionB), /existing WhatsApp bridge/i);
  await f.store.connect('owner', 'whatsapp', accountId, sessionA,);
  await f.store.disconnect('owner', 'whatsapp');
  await assert.rejects(f.store.connect('owner', 'whatsapp', accountId, sessionA), /disconnected/i);
  await f.store.connect('owner', 'whatsapp', accountId, sessionB);
  assert.equal((await f.store.config('owner')).accounts.whatsapp?.sessionId, sessionB);
});

test('an approved snapshot racing with rejection cannot acquire a delivery token', async t => {
  let raced = false;
  const f = fixture(t, { afterDeliverySnapshot: () => {
    if (raced) return; raced = true;
    f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','rejected') WHERE id=(SELECT id FROM records WHERE kind='inbox-draft' AND json_extract(data,'$.status')='approved' LIMIT 1)").run();
  } });
  await enable(f); const queued = await f.store.ingest('owner', event());
  const draft = await f.store.process('owner', queued!.id); await f.store.approve('owner', draft.id, draft.revision);
  assert.equal(await f.store.claimDelivery('owner', 'telegram', 'acct-1'), null);
  assert.equal((await f.store.get('owner', draft.id)).status, 'rejected');
});

test('active generation behind more than one delivery page of terminal drafts remains drainable', async t => {
  let generations = 0;
  const f = fixture(t, { generate: async (_owner, message) => { generations++; return { text: `Reply to ${message.text}`, needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: f.currentTime() + 60_000 }; } });
  await enable(f); const seed = await f.store.ingest('owner', event({ messageId: 'seed' })); assert.ok(seed);
  for (let index = 0; index < 101; index++) f.insert(`terminal-${index}`, 'inbox-draft', { ...seed, id: `terminal-${index}`, event: { ...seed!.event, messageId: `terminal-${index}` }, status: 'rejected', createdAt: index, updatedAt: index });
  const pending = await f.store.ingest('owner', event({ messageId: 'queued-behind-terminal-history', receivedAt: 999 })); assert.ok(pending);
  await f.store.drain('owner');
  assert.equal((await f.store.get('owner', pending!.id)).status, 'draft');
  assert.equal(generations, 1, 'terminal records do not consume the bounded generation scan');
});


// ---- B2(3): provider-derived registered operation at approval and at the real delivery claim boundary ----
test('B2-3 WhatsApp and Telegram Business approvals run under their own registered operation; the delivery claim refuses a mismatched provider/account and an unregistered provider', async t => {
  const f = fixture(t);
  await enable(f, 'telegram', 'acct-1');
  await f.store.connect('owner', 'whatsapp', '447700900001@s.whatsapp.net');
  const tg = await f.store.ingest('owner', event());
  const tgDraft = await f.store.process('owner', tg!.id);
  await f.store.approve('owner', tgDraft.id, tgDraft.revision);
  const wa = await f.store.ingest('owner', event({ provider: 'whatsapp', accountId: '447700900001@s.whatsapp.net', chatId: '447700900002@s.whatsapp.net', senderId: '447700900002@s.whatsapp.net', messageId: 'wa-1' }));
  const waDraft = await f.store.process('owner', wa!.id);
  await f.store.approve('owner', waDraft.id, waDraft.revision);
  // Each provider claims only its own approved reply; cross-provider/cross-account claims yield nothing.
  assert.equal(await f.store.claimDelivery('owner', 'whatsapp', 'acct-1'), null, 'a WhatsApp claim cannot take a Telegram Business reply');
  assert.equal(await f.store.claimDelivery('owner', 'telegram', '447700900001@s.whatsapp.net'), null);
  await assert.rejects(f.store.claimDelivery('owner', 'sms' as never, 'acct-1'), /no registered delivery operation/);
  const tgClaim = await f.store.claimDelivery('owner', 'telegram', 'acct-1');
  assert.equal(tgClaim!.id, tgDraft.id); assert.equal(tgClaim!.provider, 'telegram');
  await f.store.acknowledge('owner', { id: tgClaim!.id, token: tgClaim!.token, status: 'sent', providerMessageId: 'tg-out-1' });
  assert.equal((await f.store.get('owner', tgDraft.id)).status, 'sent');
  const waClaim = await f.store.claimDelivery('owner', 'whatsapp', '447700900001@s.whatsapp.net');
  assert.equal(waClaim!.id, waDraft.id); assert.equal(waClaim!.provider, 'whatsapp');
  await f.store.acknowledge('owner', { id: waClaim!.id, token: waClaim!.token, status: 'unknown' });
  assert.equal((await f.store.get('owner', waDraft.id)).status, 'unknown', 'an uncertain receipt stays unknown; it is never blindly resent');
  assert.equal(await f.store.claimDelivery('owner', 'whatsapp', '447700900001@s.whatsapp.net'), null, 'no second claim after an unknown receipt');
  assert.equal(await f.store.claimDelivery('owner', 'telegram', 'acct-1'), null);
});
