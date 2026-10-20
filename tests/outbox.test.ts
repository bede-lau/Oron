import test from 'node:test';
import assert from 'node:assert/strict';
import { contentHidden, discardMode, discardUnbound, indexedDbOutbox, loadOutbox, recoveryDecision, restoredStatus, unboundDiscardView, UNSAVED_DISCARD_NOTICE, OutboxLimitError, OUTBOX_LIMIT, OUTBOX_MAX_AGE_MS, type OutboxRecord } from '../app/oron-outbox.ts';
import { arrivalDecision, cancelRemoteTurn, deliveredResultDecision, fetchPrivacyRevision, isSendable, nextDispatchable, retryStillEligible, submitNativeTurn } from '../app/oron-turn-client.ts';

/**
 * Minimal IndexedDB model with the semantics the adapter relies on: readwrite
 * transactions on a store are serialized (as across browser tabs), requests
 * resolve asynchronously, a transaction commits only after its last request and
 * an abort discards every write in it.
 */
function fakeIndexedDb(options: { failAdds?: number; failRemoves?: number; failPuts?: number } = {}) {
  const committed = new Map<string, OutboxRecord>();
  let tail: Promise<void> = Promise.resolve();
  let created = false;
  const database = {
    objectStoreNames: { contains: () => created },
    createObjectStore: () => { created = true; },
    transaction(_store: string, mode: IDBTransactionMode) {
      let release!: () => void;
      const done = new Promise<void>(resolve => { release = resolve; });
      const ready = mode === 'readwrite' ? tail : Promise.resolve();
      if (mode === 'readwrite') tail = ready.then(() => done);
      // A readwrite transaction sees the store only once the previous one committed.
      let view = new Map<string, OutboxRecord>();
      void ready.then(() => { view = new Map(committed); });
      let pending = 0, finished = false;
      const tx: Record<string, unknown> & { oncomplete?: () => void; onabort?: () => void; onerror?: () => void; error: unknown } = { error: null };
      const finish = (ok: boolean) => {
        if (finished) return; finished = true;
        if (ok && mode === 'readwrite') { committed.clear(); for (const [key, value] of view) committed.set(key, value); }
        release();
        setTimeout(() => ok ? tx.oncomplete?.() : tx.onabort?.(), 0);
      };
      const settle = () => setTimeout(() => { if (!pending && !finished) finish(true); }, 0);
      const request = (work: () => unknown) => {
        const req: Record<string, unknown> & { onsuccess?: () => void; onerror?: () => void } = {};
        pending++;
        void ready.then(() => setTimeout(() => {
          pending--;
          if (finished) return;
          try { req.result = work(); req.onsuccess?.(); }
          catch (error) { req.error = error; tx.error = error; req.onerror?.(); finish(false); return; }
          settle();
        }, 0));
        return req as unknown as IDBRequest;
      };
      tx.abort = () => finish(false);
      tx.objectStore = () => ({
        getAll: () => request(() => [...view.values()]),
        get: (key: string) => request(() => view.get(key)),
        add: (value: OutboxRecord) => request(() => {
          if (options.failAdds && options.failAdds-- > 0) throw new Error('QuotaExceededError');
          if (view.has(value.localId)) throw new Error('ConstraintError');
          view.set(value.localId, value); return value.localId;
        }),
        put: (value: OutboxRecord) => request(() => { if (options.failPuts && options.failPuts-- > 0) throw new Error('QuotaExceededError'); view.set(value.localId, value); return value.localId; }),
        delete: (key: string) => request(() => { if (options.failRemoves && options.failRemoves-- > 0) throw new Error('UnknownError'); view.delete(key); }),
      });
      settle();
      return tx as unknown as IDBTransaction;
    },
  };
  const factory = {
    open() {
      const req: Record<string, unknown> & { onsuccess?: () => void; onupgradeneeded?: () => void } = { result: database };
      setTimeout(() => { if (!created) req.onupgradeneeded?.(); req.onsuccess?.(); }, 0);
      return req;
    },
  } as unknown as IDBFactory;
  return { factory, committed };
}

const record = (localId: string, scope: string, createdAt: number, extra: Partial<OutboxRecord> = {}): OutboxRecord => ({
  scope, localId, requestId: `00000000-0000-4000-8000-${localId.padStart(12, '0')}`, conversationId: 'chat', text: `message ${localId}`, files: [], web: false, draftKey: 'chat', createdAt, privacyRevision: 3, ...extra,
});

test('the owner bound is atomic across tabs: concurrent acceptance never stores more than the limit and every stored entry is recovered', async () => {
  const { factory, committed } = fakeIndexedDb();
  const tabA = indexedDbOutbox(factory), tabB = indexedDbOutbox(factory);
  const now = Date.now();
  const attempts = Array.from({ length: OUTBOX_LIMIT * 2 }, (_, index) => (index % 2 ? tabB : tabA).add(record(String(index + 1), 'owner', now + index), OUTBOX_LIMIT));
  const results = await Promise.allSettled(attempts);
  const accepted = results.filter(result => result.status === 'fulfilled').length;
  assert.equal(accepted, OUTBOX_LIMIT);
  assert.ok(results.filter(result => result.status === 'rejected').every(result => (result as PromiseRejectedResult).reason instanceof OutboxLimitError), 'refusals are reported, not silently dropped');
  assert.equal(committed.size, OUTBOX_LIMIT);
  const recovered = await loadOutbox(tabA, 'owner', now + 100);
  assert.equal(recovered.length, OUTBOX_LIMIT, 'nothing stored is hidden by recovery');
  assert.deepEqual(recovered.map(item => item.localId), [...committed.values()].sort((a, b) => a.createdAt - b.createdAt).map(item => item.localId));
});

test('a storage failure rejects acceptance and leaves nothing stored; another account’s limit is separate', async () => {
  const { factory, committed } = fakeIndexedDb({ failAdds: 1 });
  const storage = indexedDbOutbox(factory);
  await assert.rejects(storage.add(record('1', 'owner', 1), OUTBOX_LIMIT), /Quota/);
  assert.equal(committed.size, 0);
  for (let index = 0; index < OUTBOX_LIMIT; index++) await storage.add(record(`a${index}`, 'owner', index + 2), OUTBOX_LIMIT);
  await storage.add(record('other', 'other-owner', 50), OUTBOX_LIMIT);
  await assert.rejects(storage.add(record('extra', 'owner', 60), OUTBOX_LIMIT), OutboxLimitError);
});

test('identity updates are all-or-nothing and refuse records removed in another tab', async () => {
  const { factory, committed } = fakeIndexedDb();
  const storage = indexedDbOutbox(factory);
  await storage.add(record('1', 'owner', 1, { conversationId: null }), OUTBOX_LIMIT);
  await storage.add(record('2', 'owner', 2, { conversationId: null }), OUTBOX_LIMIT);
  await storage.update([record('1', 'owner', 1, { conversationId: 'new-chat' }), record('2', 'owner', 2, { conversationId: 'new-chat' })]);
  assert.deepEqual([...committed.values()].map(item => item.conversationId), ['new-chat', 'new-chat']);
  await storage.remove(['2']);
  await assert.rejects(storage.update([record('1', 'owner', 1, { conversationId: 'other' }), record('2', 'owner', 2, { conversationId: 'other' })]), /removed in another tab/);
  assert.equal(committed.get('1')?.conversationId, 'new-chat', 'a failed burst binding leaves no partial write');
});

test('recovery hides other accounts, prunes only its own expired copies, keeps files and keys unchanged, and never truncates', async () => {
  const { factory } = fakeIndexedDb();
  const storage = indexedDbOutbox(factory);
  const now = Date.now();
  const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
  await storage.add(record('2', 'owner', now - 1000), OUTBOX_LIMIT);
  await storage.add(record('1', 'owner', now - 2000, { files: [{ id: 'f1', name: 'notes.txt', mimeType: 'text/plain', size: file.size, blob: file }], sourceIds: ['source-1'] }), OUTBOX_LIMIT);
  await storage.add(record('3', 'someone-else', now - 500), OUTBOX_LIMIT);
  await storage.add(record('4', 'owner', now - OUTBOX_MAX_AGE_MS - 1), OUTBOX_LIMIT);
  const loaded = await loadOutbox(storage, 'owner', now);
  assert.deepEqual(loaded.map(item => item.localId), ['1', '2']);
  assert.equal(loaded[0].files[0].blob, file, 'the original File is kept, so the request fingerprint is unchanged');
  assert.deepEqual(loaded[0].sourceIds, ['source-1']);
  assert.deepEqual((await storage.all()).map(item => item.localId).sort(), ['1', '2', '3'], 'another account’s record is hidden, not deleted');
});

test('account switches A → B → A never erase either account’s accepted messages or files', async () => {
  const { factory } = fakeIndexedDb();
  const now = Date.now();
  const fileA = new File(['a'], 'a.txt', { type: 'text/plain' }), fileB = new File(['b'], 'b.txt', { type: 'text/plain' });
  const tab = indexedDbOutbox(factory);
  await tab.add(record('A1', 'scope-a', now - 100, { files: [{ id: 'fa', name: 'a.txt', mimeType: 'text/plain', size: fileA.size, blob: fileA }] }), OUTBOX_LIMIT);
  assert.deepEqual((await loadOutbox(tab, 'scope-a', now)).map(item => item.localId), ['A1']);
  // Switch to B in the same tab: A is hidden, not deleted.
  await tab.add(record('B1', 'scope-b', now - 50, { files: [{ id: 'fb', name: 'b.txt', mimeType: 'text/plain', size: fileB.size, blob: fileB }] }), OUTBOX_LIMIT);
  assert.deepEqual((await loadOutbox(tab, 'scope-b', now)).map(item => item.localId), ['B1']);
  // Back to A: its message, key and file are intact.
  const [restored] = await loadOutbox(tab, 'scope-a', now);
  assert.equal(restored.localId, 'A1');
  assert.equal(restored.requestId, record('A1', 'scope-a', 0).requestId);
  assert.equal(restored.files[0].blob, fileA);
  // A separate connection (another tab) signed in as B still sees B’s message and file.
  const otherTab = indexedDbOutbox(factory);
  const [fromOtherTab] = await loadOutbox(otherTab, 'scope-b', now);
  assert.equal(fromOtherTab.localId, 'B1');
  assert.equal(fromOtherTab.files[0].blob, fileB);
  // Expiry is pruned per scope only.
  assert.deepEqual(await loadOutbox(otherTab, 'scope-a', now + OUTBOX_MAX_AGE_MS + 1), [], 'A’s own expired copy is pruned when A loads');
  assert.deepEqual((await otherTab.all()).map(item => item.localId), ['B1'], 'B’s record survived A’s pruning');
});

test('reconciliation applies a saved reply only if no forget happened after the server built it', () => {
  const bound = { conversationId: 'chat', privacyRevision: 3 };
  assert.equal(recoveryDecision(bound, { status: 'succeeded', privacyRevision: 3, id: 'a' }, 3).kind, 'apply', 'saved-before-response recovery');
  assert.equal(recoveryDecision(bound, { status: 'succeeded', privacyRevision: 3, id: 'a' }, 4).kind, 'unverified', 'a forget completed while the response was in flight');
  assert.equal(recoveryDecision(bound, { status: 'not_found', privacyRevision: 4 }, 4).kind, 'drop', 'unsent text written before a forget elsewhere is discarded');
  assert.equal(recoveryDecision(bound, { status: 'not_found', privacyRevision: 3 }, null).kind, 'unverified', 'offline: stays content-free');
  assert.equal(recoveryDecision(bound, null, 3).kind, 'unverified');
  assert.deepEqual(recoveryDecision(bound, { status: 'not_found', privacyRevision: 3 }, 3), { kind: 'resume', retry: false });
  assert.deepEqual(recoveryDecision(bound, { status: 'failed', privacyRevision: 3 }, 3), { kind: 'resume', retry: true }, 'a definite failure resumes as an explicit same-key retry');
  assert.equal(recoveryDecision(bound, { status: 'unknown', privacyRevision: 3 }, 3).kind, 'unconfirmed');
  assert.equal(recoveryDecision(bound, { status: 'unknown', privacyRevision: 4 }, 4).kind, 'drop');
  for (const status of ['cancelled', 'unavailable', 'conversation_missing'] as const) assert.equal(recoveryDecision(bound, { status, privacyRevision: 3 }, 3).kind, 'drop', status);
  assert.deepEqual(recoveryDecision({ conversationId: null, privacyRevision: 3 }, null, 3), { kind: 'resume', retry: false }, 'never bound means never sent');
});

function recordingFetch(response: Response | Error) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = (async (url: RequestInfo | URL, init?: RequestInit) => { calls.push({ url: String(url), init }); if (response instanceof Error) throw response; return response.clone(); }) as typeof fetch;
  return { impl, calls };
}

test('an unstructured proxy failure keeps the stable key and never claims the request failed', async () => {
  for (const status of [500, 502, 504]) {
    const { impl, calls } = recordingFetch(new Response('<html>gateway</html>', { status }));
    await assert.rejects(submitNativeTurn({ requestId: 'K', text: 'hello', web: false, files: [], privacyRevision: 7 }, 'chat', impl), (error: Error & { code?: string }) => error.code === 'attempt_unclassified');
    const body = JSON.parse(String(calls[0].init?.body));
    assert.equal(body.requestId, 'K');
    assert.equal(body.privacyRevision, 7);
  }
  const structured = recordingFetch(Response.json({ error: 'changed', status: 'privacy_changed' }, { status: 409 }));
  await assert.rejects(submitNativeTurn({ requestId: 'K', text: 'hello', web: false, files: [], privacyRevision: 7, retry: true }, 'chat', structured.impl), (error: Error & { code?: string }) => error.code === 'privacy_changed');
  assert.equal(JSON.parse(String(structured.calls[0].init?.body)).retry, true, 'an explicit retry is marked on the same key');
  await assert.rejects(submitNativeTurn({ requestId: 'K', text: 'x', web: false, files: [], privacyRevision: 7 }, 'chat', recordingFetch(new TypeError('offline')).impl), (error: Error & { code?: string }) => error.code === 'connection_interrupted');
  const queued = recordingFetch(Response.json({ status: 'queued' }, { status: 202 }));
  await assert.rejects(submitNativeTurn({ requestId: 'K', text: 'x', web: false, files: [], privacyRevision: 7 }, 'chat', queued.impl), (error: Error & { code?: string }) => error.code === 'attempt_queued');
});

test('a discard is confirmed only by an authoritative 2xx cancellation answer', async () => {
  assert.deepEqual(await cancelRemoteTurn('K', 'chat', recordingFetch(new Response('fail', { status: 500 })).impl), { ok: false });
  assert.deepEqual(await cancelRemoteTurn('K', 'chat', recordingFetch(new TypeError('offline')).impl), { ok: false });
  assert.deepEqual(await cancelRemoteTurn('K', 'chat', recordingFetch(new Response('not json', { status: 200 })).impl), { ok: false });
  const ok = recordingFetch(Response.json({ status: 'cancelled' }));
  assert.deepEqual(await cancelRemoteTurn('K', 'chat', ok.impl), { ok: true, status: 'cancelled' });
  assert.equal(ok.calls[0].init?.method, 'DELETE');
  assert.equal(await fetchPrivacyRevision(recordingFetch(new Response('x', { status: 503 })).impl), null);
  assert.equal(await fetchPrivacyRevision(recordingFetch(Response.json({ privacyRevision: 9 })).impl), 9);
});

test('Discard wins over a Retry whose revision response is still pending, even when the discard is unconfirmed', () => {
  // Retry claims the failed message, then waits for the privacy revision response.
  let item: { status: string; discarded?: boolean; retryToken?: string; text: string } = { status: 'failed', text: 'original' };
  const token = 'retry-1';
  assert.ok(!item.retryToken && item.status === 'failed');
  item = { ...item, retryToken: token };
  assert.equal(retryStillEligible(item, token), true);
  // Discard: synchronous flag first, then a transient journal failure and a failed DELETE
  // leave the original text visible in a blocked, cancelling state.
  item = { ...item, discarded: true, retryToken: undefined };
  item = { ...item, status: 'cancelling' };
  // The held Retry response now arrives; its later storage write would succeed.
  assert.equal(retryStillEligible(item, token), false, 'the Retry stops after its await');
  assert.equal(isSendable(item), false, 'the message can never become sendable again');
  assert.equal(retryStillEligible({ ...item, status: 'failed' }, token), false, 'even a stale failed status cannot revive a discarded message');
  assert.equal(retryStillEligible({ status: 'failed', retryToken: 'retry-2' }, token), false, 'a superseded Retry attempt stops too');
  assert.equal(isSendable({ status: 'waiting' }), true);
});

test('the drain never selects a message whose discard intent is still being written, so it cannot spin', async () => {
  type Item = { localId: string; status: string; discarded?: boolean };
  const items: Item[] = [{ localId: 'A', status: 'waiting' }, { localId: 'B', status: 'waiting' }];
  // Discard A: flagged synchronously, while its journal write is held open.
  let releaseWrite!: () => void;
  const write = new Promise<void>(resolve => { releaseWrite = resolve; });
  items[0] = { ...items[0], discarded: true };
  // Drain as the app does: select, "dispatch" (a non-sendable entry would return immediately), repeat.
  const dispatched: string[] = [];
  for (let step = 0; step < 10; step++) {
    const next = nextDispatchable(items);
    if (!next) break;
    dispatched.push(next.localId);
    next.status = 'sent';
  }
  assert.deepEqual(dispatched, ['B'], 'A is skipped once, not re-selected forever; B still proceeds');
  releaseWrite();
  await write;
  assert.equal(nextDispatchable([{ localId: 'X', status: 'failed' }, { localId: 'Y', status: 'waiting' }]), null, 'an undiscarded failure keeps later messages in order');
  assert.equal(nextDispatchable([{ localId: 'X', status: 'failed', discarded: true }, { localId: 'Y', status: 'waiting' }])?.localId, 'Y', 'a discarded failure no longer blocks');
  assert.equal(nextDispatchable([{ localId: 'Z', status: 'cancelling' }]), null);
});

test('discarding a never-sent restored message never reports success unless its stored copy is gone or content-free', async () => {
  const file = new File(['secret'], 'secret.txt', { type: 'text/plain' });
  const unbound = record('K', 'owner', 1, { conversationId: null, text: 'DISCARDED_TEXT', files: [{ id: 'f', name: 'secret.txt', mimeType: 'text/plain', size: file.size, blob: file }] });
  // Normal: the stored copy is deleted.
  const plain = fakeIndexedDb();
  await indexedDbOutbox(plain.factory).add(unbound, OUTBOX_LIMIT);
  assert.equal(await discardUnbound(indexedDbOutbox(plain.factory), unbound), 'removed');
  assert.equal(plain.committed.size, 0);
  // Removal rejected: a content-free, never-resumable intent replaces it.
  const removeFails = fakeIndexedDb({ failRemoves: 1 });
  await indexedDbOutbox(removeFails.factory).add(unbound, OUTBOX_LIMIT);
  assert.equal(await discardUnbound(indexedDbOutbox(removeFails.factory), unbound), 'intent');
  const [intent] = await loadOutbox(indexedDbOutbox(removeFails.factory), 'owner', 2);
  assert.equal(intent.text, '');
  assert.deepEqual(intent.files, []);
  assert.equal(restoredStatus(intent), 'cancelling', 'after reload it is a pending discard, never offered for Resume');
  // Both rejected: no false success, and the original stays (the app keeps it visible and blocked).
  const bothFail = fakeIndexedDb({ failRemoves: 1, failPuts: 1 });
  await indexedDbOutbox(bothFail.factory).add(unbound, OUTBOX_LIMIT);
  assert.equal(await discardUnbound(indexedDbOutbox(bothFail.factory), unbound), 'failed');
  assert.equal(bothFail.committed.get('K')?.text, 'DISCARDED_TEXT');
  // Storage recovers: the retried discard completes.
  assert.equal(await discardUnbound(indexedDbOutbox(bothFail.factory), unbound), 'removed');
  assert.equal(bothFail.committed.size, 0);
  assert.equal(restoredStatus({}), 'recovered');
});

test('a never-sent discard is hidden only after a persisted outcome survives a reload; total storage failure is reported honestly', async () => {
  const unbound = record('K', 'owner', 1, { conversationId: null, text: 'DISCARDED_TEXT' });
  // Deletion path, then a "reload" (fresh adapter on the same store): nothing comes back.
  const removed = fakeIndexedDb();
  await indexedDbOutbox(removed.factory).add(unbound, OUTBOX_LIMIT);
  const removedOutcome = await discardUnbound(indexedDbOutbox(removed.factory), unbound);
  assert.deepEqual(unboundDiscardView(removedOutcome), { hide: true });
  assert.deepEqual(await loadOutbox(indexedDbOutbox(removed.factory), 'owner', 2), []);
  // Intent path, then a reload: only a content-free pending discard comes back, never Resumable.
  const intent = fakeIndexedDb({ failRemoves: 1 });
  await indexedDbOutbox(intent.factory).add(unbound, OUTBOX_LIMIT);
  const intentOutcome = await discardUnbound(indexedDbOutbox(intent.factory), unbound);
  assert.deepEqual(unboundDiscardView(intentOutcome), { hide: true });
  const [restored] = await loadOutbox(indexedDbOutbox(intent.factory), 'owner', 2);
  assert.equal(restoredStatus(restored), 'cancelling');
  assert.doesNotMatch(JSON.stringify(restored), /DISCARDED_TEXT/);
  // Every write fails: the entry stays visible and blocked, and the notice makes no durability claim.
  const failed = unboundDiscardView('failed');
  assert.equal(failed.hide, false);
  assert.match(failed.error!, /not saved or confirmed/);
  assert.match(failed.error!, /may reappear/);
  assert.match(failed.error!, /Retry the discard/);
  assert.doesNotMatch(failed.error!, /\b(?:removed|deleted|discarded successfully)\b/i);
});

test('restored content stays hidden whenever it is unverified, including during a slow or failed discard', () => {
  const restored = { status: 'recovered', unverified: true, text: 'UNCHECKED_SECRET' };
  assert.equal(contentHidden(restored), true);
  // Discard switches the status synchronously; the unchecked content must stay hidden.
  const discarding = { ...restored, status: 'cancelling' };
  assert.equal(contentHidden(discarding), true);
  const failedDiscard = { ...discarding, error: unboundDiscardView('failed').error };
  assert.equal(contentHidden(failedDiscard), true);
  assert.doesNotMatch(failedDiscard.error!, /UNCHECKED_SECRET/, 'the error is content-free');
  assert.equal(contentHidden({ status: 'recovered', unverified: false }), false, 'disclosed only after the server check');
  assert.equal(contentHidden({ status: 'failed' }), false);
});

test('an ordinary success held in transit is shown only if the canonical receipt still stands after it arrives', () => {
  const saved = { status: 'succeeded' as const, id: 'answer-1', privacyRevision: 4 };
  assert.equal(deliveredResultDecision('answer-1', saved, 4), 'apply', 'an unaffected reply is shown with its same identity');
  assert.equal(deliveredResultDecision('answer-1', { status: 'unavailable', privacyRevision: 5 }, 5), 'drop', 'forgotten in another session while held: never shown');
  assert.equal(deliveredResultDecision('answer-1', { status: 'conversation_missing', privacyRevision: 5 }, 5), 'drop');
  assert.equal(deliveredResultDecision('answer-1', saved, 5), 'unverified', 'a forget after the receipt was built keeps it hidden until re-checked');
  assert.equal(deliveredResultDecision('answer-1', null, 4), 'unverified', 'offline: hidden, same key kept');
  assert.equal(deliveredResultDecision('answer-1', saved, null), 'unverified');
  assert.equal(deliveredResultDecision('answer-1', { ...saved, id: 'other' }, 4), 'unverified');
});

test('a success is applied directly only while its bound receipt revision is still current', () => {
  assert.equal(arrivalDecision(3, 3), 'apply');
  assert.equal(arrivalDecision(3, 4), 'reconcile', 'a forget in another session since the receipt was built');
  assert.equal(arrivalDecision(undefined, 3), 'reconcile', 'no bound revision: reconcile, never trust');
  assert.equal(arrivalDecision(3, null), 'reconcile', 'revision unreadable after arrival');
});

test('a binding that never reached the journal is discarded as unbound; only a durable binding uses the server cancel path', async () => {
  assert.equal(discardMode({ durableConversationId: null }), 'unbound');
  assert.equal(discardMode({ durableConversationId: 'chat-1' }), 'bound');
  // Composed failure: persistIdentity failed (disk conversationId null), the cancel-intent
  // write fails, the removal fails too. The outcome is `failed`: the UI must stay blocked
  // and must not hide the message, whatever a server DELETE would have said.
  const db = fakeIndexedDb({ failPuts: 1, failRemoves: 1 });
  const storage = indexedDbOutbox(db.factory);
  const record: OutboxRecord = { scope: 'owner', localId: 'l1', requestId: 'r1', conversationId: null, text: 'canary', files: [], web: false, draftKey: 'landing', createdAt: Date.now(), privacyRevision: 0 };
  await storage.add(record, OUTBOX_LIMIT);
  const first = await discardUnbound(storage, { ...record, text: '', cancelRequested: true });
  assert.equal(first, 'failed');
  assert.deepEqual(unboundDiscardView(first), { hide: false, error: UNSAVED_DISCARD_NOTICE });
  assert.equal((await loadOutbox(storage, 'owner'))[0]?.text, 'canary', 'the original stays on disk and visible until a persisted outcome');
  // Retry discard: the removal now persists, so nothing resumable survives a reload.
  const second = await discardUnbound(storage, { ...record, text: '', cancelRequested: true });
  assert.equal(second, 'removed');
  assert.deepEqual(await loadOutbox(storage, 'owner'), []);
});
