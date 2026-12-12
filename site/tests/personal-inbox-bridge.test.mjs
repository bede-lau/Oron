import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, stat, writeFile, symlink } from 'node:fs/promises';
import { LocalSpool, bindInstallationAccount, boundedTimestamp, eventKind, loadInstallationState, normalizeIncoming, normalizeJid, serviceRequest, settlePendingReceipts, shouldAcceptUpsert, validateDelivery, validatePrivateJid, validateSiteOrigin } from '../scripts/personal-inbox-bridge/core.mjs';
import { BridgeRuntime } from '../scripts/personal-inbox-bridge/runtime.mjs';
import { ensurePrivateDirectory, receiveOnlyRequested } from '../scripts/personal-inbox-bridge/bridge.mjs';

const accountId = '447700900001@s.whatsapp.net';
const privateJid = '447700900002@s.whatsapp.net';
const msg = (message, key = {}) => ({ key: { remoteJid: privateJid, id: 'm-1', ...key }, message, messageTimestamp: 123 });

test('normalizes text, extended text, captions, and bounded validated images', () => {
  assert.equal(normalizeIncoming(msg({ conversation: 'hello' }), { accountId }).text, 'hello');
  assert.equal(normalizeIncoming(msg({ extendedTextMessage: { text: 'reply' } }), { accountId }).text, 'reply');
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]);
  const caption = normalizeIncoming(msg({ imageMessage: { caption: 'look' } }), { accountId, image: { mimeType: 'image/jpeg', data: jpeg } });
  assert.equal(caption.text, 'look');
  assert.equal(caption.image.mimeType, 'image/jpeg');
  assert.deepEqual(Buffer.from(caption.image.data, 'base64'), jpeg);
  assert.equal(normalizeIncoming(msg({ imageMessage: {} }), { accountId, image: { mimeType: 'image/jpeg', data: Buffer.from('not jpeg') } }).image, undefined);
  assert.equal(normalizeIncoming(msg({ imageMessage: {} }), { accountId, image: { mimeType: 'image/svg+xml', data: Buffer.from('<svg/>') } }).image, undefined);
  assert.equal(normalizeIncoming(msg({ imageMessage: {} }), { accountId, image: { mimeType: 'image/jpeg', data: Buffer.alloc(4 * 1024 * 1024 + 1) } }).image, undefined);
  const withSender = normalizeIncoming({ ...msg({ conversation: 'hi' }), pushName: 'A'.repeat(120) }, { accountId: '447700900001:3@s.whatsapp.net', receivedAt: boundedTimestamp(123, 10_000_000) });
  assert.equal(withSender.accountId, accountId);
  assert.equal(withSender.senderName.length, 100);
  assert.equal(withSender.receivedAt, 123_000);
  assert.equal(boundedTimestamp(Number.MAX_VALUE, 10_000_000), 10_000_000);
  assert.equal(normalizeJid('447700900001:7@s.whatsapp.net'), accountId);
  assert.equal(normalizeIncoming(msg({ conversation: 'x'.repeat(12_000) }), { accountId }).text.length, 12_000);
  assert.throws(() => normalizeIncoming(msg({ conversation: 'x'.repeat(12_001) }), { accountId }), /exceeds 12000/);
});

test('filters history, groups, status, broadcasts, newsletters, outgoing and unsupported messages', () => {
  assert.equal(shouldAcceptUpsert('append', msg({ conversation: 'old' })), false);
  assert.equal(shouldAcceptUpsert('notify', msg({ conversation: 'group' }, { remoteJid: '123@g.us' })), false);
  assert.equal(shouldAcceptUpsert('notify', msg({ conversation: 'status' }, { remoteJid: 'status@broadcast' })), false);
  assert.equal(shouldAcceptUpsert('notify', msg({ conversation: 'broadcast' }, { remoteJid: '123@broadcast' })), false);
  assert.equal(shouldAcceptUpsert('notify', msg({ conversation: 'channel' }, { remoteJid: '123@newsletter' })), false);
  assert.equal(shouldAcceptUpsert('notify', msg({ conversation: 'self' }, { fromMe: true })), false);
  assert.equal(normalizeIncoming(msg({ stickerMessage: {} }), { accountId }), null);
  assert.equal(normalizeIncoming(msg({ conversation: 'missing id' }, { id: undefined }), { accountId }), null);
  assert.equal(shouldAcceptUpsert('notify', msg({ conversation: 'lid peer' }, { remoteJid: 'abc123@lid' })), true);
  assert.equal(shouldAcceptUpsert('notify', msg({ conversation: 'device peer' }, { remoteJid: 'abc123:4@s.whatsapp.net' })), true);
});

test('recognizes edits and deletes as draft invalidations', () => {
  assert.equal(eventKind(msg({ protocolMessage: { type: 0 } })), 'invalidate');
  assert.equal(eventKind(msg({ protocolMessage: { type: 14 } })), 'invalidate');
  assert.equal(eventKind(msg({ editedMessage: { message: { conversation: 'edited' } } })), 'invalidate');
  assert.equal(eventKind(msg({ conversation: 'plain' })), null);
});

test('spool is private, atomic, and recovers WAL receipts as unknown without resending', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-bridge-'));
  const spool = new LocalSpool(root);
  try {
    await spool.init();
    assert.equal((await stat(root)).mode & 0o777, 0o700);
    const receipt = { id: 'delivery_1', token: 'opaque', status: 'inflight' };
    await spool.write('receipt-delivery_1.json', receipt);
    let sends = 0;
    const acked = [];
    const ack = async (r) => { acked.push(r.status); if (acked.length === 1) throw new Error('offline'); };
    await assert.rejects(settlePendingReceipts(spool, ack), /offline/);
    assert.equal(sends, 0);
    assert.equal((await spool.read('receipt-delivery_1.json')).status, 'unknown');
    await settlePendingReceipts(spool, async (r) => { acked.push(r.status); });
    assert.deepEqual(acked, ['unknown', 'unknown']);
    assert.equal(sends, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('spool lock excludes concurrent processes, recovers a dead owner, and rejects symlinks', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-lock-'));
  const parentLink = path.join(root, '..', `${path.basename(root)}-link`);
  const one = new LocalSpool(root);
  const two = new LocalSpool(root);
  try {
    await one.acquireLock();
    await assert.rejects(two.acquireLock(), /Another bridge process owns this spool/);
    await one.releaseLock();
    await writeFile(path.join(root, '.lock'), '99999999\n', { mode: 0o600 });
    await two.acquireLock();
    await two.releaseLock();
    await symlink(path.join(root, 'missing'), path.join(root, 'unsafe'));
    await assert.rejects(two.write('unsafe', {}), /symlink|EEXIST/);
    await symlink(root, parentLink);
    await assert.rejects(ensurePrivateDirectory(path.join(parentLink, 'nested')), /real directories/);
  } finally { await one.releaseLock(); await two.releaseLock(); await rm(root, { recursive: true, force: true }); await rm(parentLink, { force: true }); }
});

test('installation session id persists and account binding rejects rebinding or missing metadata beside queued data', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-install-'));
  const spool = new LocalSpool(path.join(root, 'spool'));
  try {
    await spool.acquireLock();
    const first = await loadInstallationState(root);
    const sessionId = first.sessionId;
    await bindInstallationAccount(root, first, '447700900001:3@s.whatsapp.net');
    const second = await loadInstallationState(root);
    assert.equal(second.sessionId, sessionId);
    assert.equal(second.accountId, accountId);
    await assert.rejects(bindInstallationAccount(root, second, '447700900009@s.whatsapp.net'), /another WhatsApp account/);
  } finally { await spool.releaseLock(); await rm(root, { recursive: true, force: true }); }
  const stale = await mkdtemp(path.join(os.tmpdir(), 'wa-no-session-'));
  try {
    const oldQueue = new LocalSpool(stale);
    await oldQueue.init();
    await oldQueue.putEvent({ accountId, messageId: 'old' });
    await assert.rejects(loadInstallationState(stale), /state is missing/);
  } finally { await rm(stale, { recursive: true, force: true }); }
});

test('bridge event handler ignores append history, processes notify batches and durably queues invalidation before delivery', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-runtime-'));
  const spool = new LocalSpool(root);
  const calls = [];
  try {
    await spool.init();
    const runtime = new BridgeRuntime({ spool, request: async (endpoint, body) => { calls.push([endpoint, body]); if (endpoint === 'outbox') return { delivery: null }; }, sendMessage: async () => assert.fail('no delivery expected') });
    runtime.setIdentity('447700900001:5@s.whatsapp.net', ['ownlid:2@lid']);
    runtime.generation = 7;
    const fromMe = msg({ conversation: 'mine' }, { fromMe: true });
    const incoming = { ...msg({ conversation: 'hello' }), pushName: 'Sender', messageTimestamp: 123 };
    await runtime.onUpsert('append', [incoming, fromMe]);
    assert.deepEqual(calls, []);
    await runtime.onUpsert('notify', [incoming, fromMe, msg({ conversation: 'self alias' }, { remoteJid: 'ownlid@lid' })]);
    assert.deepEqual(calls.map((c) => c[0]), ['events', 'invalidate', 'outbox']);
    assert.equal(calls[0][1].accountId, accountId);
    assert.equal(calls[0][1].senderName, 'Sender');
    assert.equal(calls[0][1].generation, 7);
    assert.equal(calls[1][1].chatId, privateJid);
    assert.equal(calls[1][1].accountId, accountId);
    assert.throws(() => validateDelivery({ provider: 'whatsapp', accountId, chatId: 'ownlid@lid', id: 'self', token: 'token', text: 'no' }, accountId, ['ownlid:4@lid']), /invalid or non-private/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('failed invalidation forwarding remains durable and is retried before the next outbox poll', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-invalidate-'));
  const spool = new LocalSpool(root);
  const calls = []; let now = 1_000;
  let failed = false;
  try {
    await spool.init();
    const runtime = new BridgeRuntime({ spool, now: () => now, request: async (endpoint, body) => {
      calls.push([endpoint, body]);
      if (endpoint === 'invalidate' && !failed) { failed = true; throw new Error('temporarily unavailable'); }
      if (endpoint === 'outbox') return { delivery: null };
      return {};
    }, sendMessage: async () => assert.fail('no delivery expected') });
    runtime.setIdentity(accountId);
    runtime.generation = 7;
    await assert.rejects(runtime.onUpsert('notify', [msg({ protocolMessage: { type: 0 } })]), /temporarily unavailable/);
    assert.equal((await spool.list('queue-')).length, 1);
    await assert.rejects(runtime.pump(), /cooling down/);
    assert.deepEqual(calls.map(([endpoint]) => endpoint), ['invalidate']);
    now += 5_000;
    await runtime.pump();
    assert.deepEqual(calls.map(([endpoint]) => endpoint), ['invalidate', 'invalidate', 'outbox']);
    assert.equal((await spool.list('queue-')).length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('connect stores and propagates the server generation with its persistent local session id', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-generation-'));
  const spool = new LocalSpool(root);
  const calls = [];
  try {
    await spool.init();
    const runtime = new BridgeRuntime({ sessionId: 'installation-session-uuid', spool, request: async (endpoint, body) => {
      calls.push([endpoint, body]);
      if (endpoint === 'connect') return { account: { id: 'server-account-123', generation: 42 } };
      if (endpoint === 'outbox') return { delivery: null };
      return {};
    }, sendMessage: async () => assert.fail('no delivery expected') });
    runtime.setIdentity(accountId);
    await runtime.connected();
    assert.deepEqual(calls[0], ['connect', { provider: 'whatsapp', accountId, sessionId: 'installation-session-uuid' }]);
    assert.equal(runtime.generation, 42);
    await runtime.onUpsert('notify', [msg({ conversation: 'hello' })]);
    assert.equal(calls.find(([endpoint]) => endpoint === 'events')[1].generation, 42);
    assert.equal(calls.find(([endpoint]) => endpoint === 'outbox')[1].generation, 42);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('connect conflict does not establish a generation or poll the outbox', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-session-conflict-'));
  const spool = new LocalSpool(root);
  const calls = [];
  let sends = 0;
  try {
    await spool.init();
    const runtime = new BridgeRuntime({ sessionId: 'existing-session', spool, request: async (endpoint, body) => { calls.push([endpoint, body]); const error = new Error('session conflict'); error.status = 409; throw error; }, sendMessage: async () => { sends++; } });
    runtime.setIdentity(accountId);
    await assert.rejects(runtime.connected(), /session conflict/);
    assert.deepEqual(calls.map(([endpoint]) => endpoint), ['connect']);
    assert.equal(calls[0][1].sessionId, 'existing-session');
    assert.equal(runtime.generation, null);
    await assert.rejects(runtime.pump(), /generation/);
    assert.equal(calls.length, 1);
    assert.equal(sends, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('oversized text is quarantined without truncation and following valid event progresses', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-text-cap-'));
  const spool = new LocalSpool(root);
  const events = [];
  const outbox = [];
  try {
    await spool.init();
    const runtime = new BridgeRuntime({ spool, request: async (endpoint, body) => { if (endpoint === 'events') events.push(body); if (endpoint === 'outbox') outbox.push(body); return endpoint === 'outbox' ? { delivery: null } : {}; }, sendMessage: async () => assert.fail('no delivery expected') });
    runtime.setIdentity(accountId); runtime.generation = 5;
    const huge = msg({ conversation: 'x'.repeat(12_001) }, { id: 'oversize' });
    const valid = msg({ conversation: 'valid' }, { id: 'valid' });
    await runtime.onUpsert('notify', [huge, valid]);
    assert.deepEqual(events.map((event) => [event.messageId, event.text]), [['valid', 'valid']]);
    assert.equal(outbox.length, 1);
    const quarantined = await spool.list('quarantine-');
    assert.equal((await spool.read(quarantined[0])).reason, 'text_too_large');
    assert.equal((await spool.read(quarantined[0])).observedChars, 12_001);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('permanent event 4xx is quarantined and later FIFO events continue; transient 5xx blocks outbox', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-event-errors-'));
  const spool = new LocalSpool(root);
  const calls = [];
  try {
    await spool.init();
    const runtime = new BridgeRuntime({ spool, request: async (endpoint, body) => {
      calls.push([endpoint, body]);
      if (endpoint === 'events' && body.messageId === 'bad') { const error = new Error('bad request'); error.status = 400; throw error; }
      if (endpoint === 'outbox') return { delivery: null };
      return {};
    }, sendMessage: async () => assert.fail('no delivery expected') });
    runtime.setIdentity(accountId); runtime.generation = 11;
    await runtime.onUpsert('notify', [msg({ conversation: 'bad' }, { id: 'bad' }), msg({ conversation: 'good' }, { id: 'good' })]);
    assert.deepEqual(calls.map(([endpoint, body]) => [endpoint, body.messageId]), [['events', 'bad'], ['events', 'good'], ['outbox', undefined]]);
    assert.equal((await spool.list('quarantine-')).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }

  const retryRoot = await mkdtemp(path.join(os.tmpdir(), 'wa-event-retry-'));
  const retrySpool = new LocalSpool(retryRoot);
  const retryCalls = [];
  try {
    await retrySpool.init();
    const runtime = new BridgeRuntime({ spool: retrySpool, request: async (endpoint) => { retryCalls.push(endpoint); if (endpoint === 'events') { const error = new Error('server down'); error.status = 503; throw error; } return { delivery: null }; }, sendMessage: async () => assert.fail('transient event failure must block sends') });
    runtime.setIdentity(accountId); runtime.generation = 11;
    await assert.rejects(runtime.onUpsert('notify', [msg({ conversation: 'retry' })]));
    assert.deepEqual(retryCalls, ['events']);
    assert.equal((await retrySpool.list('queue-')).length, 1);
  } finally { await rm(retryRoot, { recursive: true, force: true }); }
});

test('frequent incoming upserts stay durably queued while repeated outbox 500s back off independently from successful event posts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-outbox-backoff-'));
  const spool = new LocalSpool(root); const calls = []; let now = 1_000; let outboxFailures = 0;
  try {
    await spool.init();
    const runtime = new BridgeRuntime({ spool, now: () => now, request: async (endpoint, body) => {
      calls.push([endpoint, body.messageId]);
      if (endpoint === 'outbox' && outboxFailures < 2) { outboxFailures++; const error = new Error('private server detail'); error.status = 500; throw error; }
      return endpoint === 'outbox' ? { delivery: null } : {};
    }, sendMessage: async () => assert.fail('no outbound delivery expected') });
    runtime.setIdentity(accountId); runtime.generation = 13;

    await assert.rejects(runtime.onUpsert('notify', [msg({ conversation: 'first' }, { id: 'one' })]));
    await assert.rejects(runtime.onUpsert('notify', [msg({ conversation: 'second' }, { id: 'two' })]));
    assert.equal(calls.filter(([endpoint]) => endpoint === 'outbox').length, 1, 'incoming upserts cannot retry outbox during its five second cooldown');
    assert.equal((await spool.list('queue-')).length, 0, 'incoming events are still durably forwarded');

    now += 5_000;
    await assert.rejects(runtime.onUpsert('notify', [msg({ conversation: 'third' }, { id: 'three' })]));
    await assert.rejects(runtime.onUpsert('notify', [msg({ conversation: 'fourth' }, { id: 'four' })]));
    assert.equal(calls.filter(([endpoint]) => endpoint === 'outbox').length, 2, 'successful event posts do not reset the outbox failure backoff');

    now += 10_000;
    await runtime.onUpsert('notify', [msg({ conversation: 'fifth' }, { id: 'five' })]);
    assert.equal(calls.filter(([endpoint]) => endpoint === 'outbox').length, 3, 'outbox resumes after cooldown');
    assert.equal(calls.filter(([endpoint]) => endpoint === 'events').length, 5);
    assert.equal((await spool.list('queue-')).length, 0);
    assert.equal(JSON.stringify(calls).includes('private server detail'), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('stale generation 403 keeps old queue state and blocks outbox delivery', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-stale-generation-'));
  const spool = new LocalSpool(root);
  const calls = [];
  let sends = 0;
  try {
    await spool.init();
    await spool.putEvent({ provider: 'whatsapp', accountId, chatId: privateJid, senderId: privateJid, messageId: 'old-event', receivedAt: 123000, chatType: 'private', incoming: true, isBot: false, text: 'old session', generation: 41 });
    const runtime = new BridgeRuntime({ sessionId: 'same-local-session', spool, request: async (endpoint, body) => {
      calls.push([endpoint, body]);
      if (endpoint === 'connect') return { account: { id: 'account', generation: 42 } };
      if (endpoint === 'events') { const error = new Error('stale generation'); error.status = 403; throw error; }
      return { delivery: null };
    }, sendMessage: async () => { sends++; } });
    runtime.setIdentity(accountId);
    await assert.rejects(runtime.connected(), /stale generation/);
    assert.equal(calls[0][1].sessionId, 'same-local-session');
    assert.deepEqual(calls.map(([endpoint]) => endpoint), ['connect', 'events']);
    assert.equal(calls[1][1].generation, 41);
    assert.equal((await spool.list('queue-')).length, 1);
    assert.equal(sends, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a permanent invalidation 4xx is fail closed and prevents outbox polling', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-invalidate-4xx-'));
  const spool = new LocalSpool(root);
  const calls = [];
  try {
    await spool.init();
    await spool.putInvalidation({ provider: 'whatsapp', accountId, generation: 9, chatId: privateJid, messageId: 'deleted' });
    const runtime = new BridgeRuntime({ spool, request: async (endpoint) => { calls.push(endpoint); if (endpoint === 'invalidate') { const error = new Error('invalid invalidation'); error.status = 400; throw error; } return { delivery: null }; }, sendMessage: async () => assert.fail('invalidations must be applied before send') });
    runtime.setIdentity(accountId); runtime.generation = 9;
    await assert.rejects(runtime.pump(), /invalid invalidation/);
    assert.deepEqual(calls, ['invalidate']);
    assert.equal((await spool.list('queue-')).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('old-generation acknowledgement 403 remains pinned to its receipt and stops delivery', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-old-ack-'));
  const spool = new LocalSpool(root);
  const calls = [];
  let sends = 0;
  try {
    await spool.init();
    await spool.write('receipt-old.json', { id: 'old', token: 'token', status: 'sent', providerMessageId: 'provider-id', accountId, generation: 3 });
    const runtime = new BridgeRuntime({ spool, request: async (endpoint, body) => { calls.push([endpoint, body]); if (endpoint === 'ack') { const error = new Error('stale generation'); error.status = 403; throw error; } return { delivery: null }; }, sendMessage: async () => { sends++; } });
    runtime.setIdentity(accountId); runtime.generation = 4;
    await assert.rejects(runtime.pump(), /stale generation/);
    assert.deepEqual(calls.map(([endpoint]) => endpoint), ['ack']);
    assert.equal(calls[0][1].generation, 3);
    assert.equal((await spool.read('receipt-old.json')).generation, 3);
    assert.equal(sends, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('bridge serializes overlapping pumps and retries a confirmed sent ACK without resending', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-ack-'));
  const spool = new LocalSpool(root);
  const calls = [];
  let sends = 0;
  let ackCount = 0;
  let outboxCount = 0;
  try {
    await spool.init();
    const delivery = { provider: 'whatsapp', accountId, chatId: privateJid, id: 'delivery-ok', token: 'opaque', text: 'hello' };
    const runtime = new BridgeRuntime({
      spool,
      request: async (endpoint, body) => {
        calls.push([endpoint, body]);
        if (endpoint === 'outbox') return outboxCount++ === 0 ? { delivery } : { delivery: null };
        if (endpoint === 'ack' && ++ackCount === 1) throw new Error('temporary ack failure');
        return {};
      },
      sendMessage: async () => { sends++; await new Promise((resolve) => setTimeout(resolve, 10)); return { key: { id: 'provider-123' } }; },
    });
    runtime.setIdentity(accountId);
    runtime.generation = 7;
    await assert.rejects(runtime.pump(), /temporary ack failure/);
    const receipt = await spool.read('receipt-delivery-ok.json');
    assert.equal(receipt.status, 'sent');
    assert.equal(receipt.providerMessageId, 'provider-123');
    await Promise.all([runtime.pump(), runtime.pump()]);
    assert.equal(sends, 1);
    assert.deepEqual(calls.filter(([kind]) => kind === 'ack').map(([, body]) => [body.status, body.providerMessageId]), [['sent', 'provider-123'], ['sent', 'provider-123']]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('bridge restart acknowledges an inflight WAL receipt as unknown and never invokes WhatsApp send', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-crash-'));
  const spool = new LocalSpool(root);
  const acks = [];
  let sends = 0;
  try {
    await spool.init();
    await spool.write('receipt-crash-safe.json', { id: 'crash-safe', token: 'opaque', status: 'inflight', accountId, generation: 7 });
    const runtime = new BridgeRuntime({ spool, request: async (endpoint, body) => { if (endpoint === 'ack') acks.push(body); return {}; }, sendMessage: async () => { sends++; } });
    runtime.setIdentity(accountId);
    runtime.generation = 7;
    await runtime.pump();
    assert.equal(sends, 0);
    assert.equal(acks[0].status, 'unknown');
    assert.equal(acks[0].generation, 7);
    assert.equal((await spool.list('receipt-')).length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('receive-only mode forwards incoming messages and settles old ACKs without claiming or sending outbox work', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-receive-only-'));
  const spool = new LocalSpool(root);
  const calls = [];
  let sends = 0;
  try {
    await spool.init();
    await spool.write('receipt-known.json', { id: 'known', token: 'opaque-known', status: 'sent', providerMessageId: 'provider-known', accountId, generation: 6 });
    await spool.write('receipt-uncertain.json', { id: 'uncertain', token: 'opaque-uncertain', status: 'inflight', accountId, generation: 6 });
    const runtime = new BridgeRuntime({
      spool, receiveOnly: true,
      request: async (endpoint, body) => { calls.push([endpoint, body]); return endpoint === 'outbox' ? { delivery: { provider: 'whatsapp', accountId, chatId: privateJid, id: 'never-claim', token: 'opaque', text: 'must not send' } } : {}; },
      sendMessage: async () => { sends++; return { key: { id: 'unexpected' } }; },
    });
    runtime.setIdentity(accountId); runtime.generation = 7;
    await runtime.onUpsert('notify', [msg({ conversation: 'received safely' }, { id: 'incoming-receive-only' })]);
    await runtime.pump();
    assert.deepEqual(calls.map(([endpoint]) => endpoint), ['events', 'ack', 'ack']);
    assert.deepEqual(calls.filter(([endpoint]) => endpoint === 'ack').map(([, body]) => [body.id, body.status, body.generation]), [
      ['known', 'sent', 6], ['uncertain', 'unknown', 6],
    ]);
    assert.equal((await spool.list('queue-')).length, 0);
    assert.equal((await spool.list('receipt-')).length, 0);
    assert.equal(sends, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('receive-only environment switch requires the exact opt-in value', () => {
  assert.equal(receiveOnlyRequested({}), false);
  assert.equal(receiveOnlyRequested({ ORON_WA_RECEIVE_ONLY: '0' }), false);
  assert.equal(receiveOnlyRequested({ ORON_WA_RECEIVE_ONLY: 'true' }), false);
  assert.equal(receiveOnlyRequested({ ORON_WA_RECEIVE_ONLY: '1' }), true);
});

test('service requests use fixed HTTPS origin, bearer auth and reject redirects', async () => {
  assert.equal(validateSiteOrigin('https://oron.chatgpt.site'), 'https://oron.chatgpt.site');
  for (const bad of ['http://oron.chatgpt.site', 'https://evil.test', 'https://user@oron.chatgpt.site', 'https://oron.chatgpt.site/path']) assert.throws(() => validateSiteOrigin(bad));
  let args;
  await serviceRequest({ origin: 'https://oron.chatgpt.site', token: 'secret', endpoint: 'connect', body: { provider: 'whatsapp' }, fetchImpl: async (...a) => { args = a; return { ok: true, json: async () => ({ ok: true }) }; } });
  assert.match(args[0], /^https:\/\/oron\.chatgpt\.site\/api\/service\/inbox\/connect$/);
  assert.equal(args[1].redirect, 'error');
  assert.equal(args[1].headers['OAI-Sites-Authorization'], 'Bearer secret');
  assert.ok(args[1].signal instanceof AbortSignal);
  await assert.rejects(serviceRequest({ origin: 'https://oron.chatgpt.site', token: 'secret', endpoint: 'outbox', body: {}, fetchImpl: async () => { throw new TypeError('redirect blocked'); } }), /redirect blocked/);
});

test('service request passes a 45-second abort signal and propagates its timeout without waiting', async () => {
  const controller = new AbortController();
  const timeoutError = new DOMException('request deadline expired', 'TimeoutError');
  let timeoutMs; let receivedSignal;
  const pending = serviceRequest({
    origin: 'https://oron.chatgpt.site', token: 'secret', endpoint: 'events', body: {},
    timeoutSignal: milliseconds => { timeoutMs = milliseconds; return controller.signal; },
    fetchImpl: async (_url, options) => {
      receivedSignal = options.signal;
      return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
    },
  });
  assert.equal(timeoutMs, 45_000);
  assert.equal(receivedSignal, controller.signal);
  controller.abort(timeoutError);
  await assert.rejects(pending, error => error === timeoutError);
});

test('a timed-out service request leaves the durable event queued for retry and never sends', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wa-service-timeout-'));
  const spool = new LocalSpool(root); const calls = []; let eventAttempts = 0; let sends = 0;
  const timeoutError = new DOMException('request deadline expired', 'TimeoutError'); let now = 1_000;
  try {
    await spool.init();
    const runtime = new BridgeRuntime({
      spool, now: () => now,
      request: async (endpoint, body) => {
        calls.push(endpoint);
        if (endpoint === 'events') {
          const attempt = ++eventAttempts;
          let controller;
          return serviceRequest({
            origin: 'https://oron.chatgpt.site', token: 'secret', endpoint, body,
            timeoutSignal: () => { controller = new AbortController(); return controller.signal; },
            fetchImpl: async (_url, options) => {
              if (attempt === 1) { controller.abort(timeoutError); throw options.signal.reason; }
              return { ok: true, status: 200, json: async () => ({ accepted: true }) };
            },
          });
        }
        if (endpoint === 'outbox') return { delivery: null };
        return {};
      },
      sendMessage: async () => { sends++; },
    });
    runtime.setIdentity(accountId); runtime.generation = 7;
    await assert.rejects(runtime.onUpsert('notify', [msg({ conversation: 'retry after timeout' })]), error => error === timeoutError);
    assert.equal((await spool.list('queue-')).length, 1);
    assert.deepEqual(calls, ['events']);
    assert.equal(sends, 0);
    await assert.rejects(runtime.pump(), /cooling down/);
    assert.deepEqual(calls, ['events']);
    now += 5_000;
    await runtime.pump();
    assert.equal((await spool.list('queue-')).length, 0);
    assert.deepEqual(calls, ['events', 'events', 'outbox']);
    assert.equal(sends, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('delivery identity and target validation rejects non-private, mismatched and self targets', () => {
  assert.equal(validatePrivateJid(privateJid), true);
  const d = { provider: 'whatsapp', accountId, chatId: privateJid, id: 'delivery-1', token: 'token', text: 'hello' };
  assert.equal(validateDelivery(d, accountId), d);
  assert.throws(() => validateDelivery({ ...d, chatId: '123@g.us' }, accountId), /invalid or non-private/);
  assert.throws(() => validateDelivery({ ...d, chatId: accountId }, accountId), /invalid or non-private/);
  assert.throws(() => validateDelivery({ ...d, accountId: 'other@s.whatsapp.net' }, accountId), /invalid or non-private/);
  assert.throws(() => validateDelivery({ ...d, id: '../x' }, accountId), /invalid or non-private/);
});

for (const endpoint of ['events', 'invalidate', 'outbox']) test('Site bridge deadlines propagate for ' + endpoint, async () => {
  const controller = new AbortController();
  const reason = new DOMException('fixture request deadline expired', 'TimeoutError');
  let duration, calls = 0, registration;
  const entered = new Promise(resolve => { registration = resolve; });
  const pending = serviceRequest({
    origin: 'https://oron.chatgpt.site', token: 'synthetic', endpoint, body: {},
    timeoutSignal: milliseconds => { duration = milliseconds; return controller.signal; },
    fetchImpl: async (url, options) => {
      calls++;
      assert.ok(url.endsWith('/' + endpoint));
      registration(options.signal);
      assert.ok(options.signal instanceof AbortSignal, 'the service request must carry a deadline');
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), {once:true}));
    },
  });
  const rejected = assert.rejects(pending, error => error === reason);
  try {
    assert.equal(await entered, controller.signal, 'all service operations use the supplied deadline');
    assert.equal(duration, 45_000);
  } finally {
    controller.abort(reason);
    await rejected.catch(() => {});
  }
  await rejected;
  assert.equal(calls, 1);
});
