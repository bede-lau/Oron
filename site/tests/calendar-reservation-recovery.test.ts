import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { ActionError, actionsStore, type ActionConnection } from '../lib/oron/actions-store.ts';
import type { ActionProviderReceipt, ActionRecord, CalendarAction } from '../lib/oron/action-types.ts';
import { reserveCalendarIdentity } from '../lib/oron/calendar-reservations.ts';

const owner = 'owner';
// Preserve the actual historical bytes even if current user-facing copy changes.
const legacyHeldReason = 'Another approved copy of this event was already being added to your calendar, so this one was not sent. Check that event before trying again.';
const connection: ActionConnection = {
  fingerprint: 'fixture-connection',
  accountId: 'calendar@example.test',
  target: { type: 'account', id: 'calendar@example.test', title: 'Fixture Calendar', url: 'https://calendar.google.com/' },
  guards: [],
};
const calendar: CalendarAction = {
  kind: 'calendar', calendarId: 'primary', title: 'Fixture event',
  start: '2026-12-03T09:00:00Z', end: '2026-12-03T10:00:00Z',
  timeZone: 'UTC', description: '', location: '',
};
const receipt: ActionProviderReceipt = {
  provider: 'calendar', externalId: 'fixture-event', url: 'https://calendar.google.com/calendar/event?eid=fixture-event',
  verified: true, detail: 'Fixture event verified.',
};

type Binding = string | number | null;
type Reservation = Parameters<typeof reserveCalendarIdentity>[2];
function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
  let beforeClaim: (() => Promise<void>) | undefined;
  let beforeHeldRead: (() => Promise<void>) | undefined;
  let beforeRecovery: (() => Promise<void>) | undefined;
  let beforeReplacement: (() => Promise<void>) | undefined;
  const prepare = (sql: string, values: Binding[] = []) => ({
    bind: (...bound: Binding[]) => prepare(sql, bound),
    first: async () => {
      if (beforeHeldRead && sql.includes('AS previous') && sql.includes('calendar-reservation')) {
        const hook = beforeHeldRead;
        beforeHeldRead = undefined;
        await hook();
      }
      if (beforeRecovery && sql.includes('DO UPDATE SET data=excluded.data') && sql.includes('calendar-reservation')) {
        const hook = beforeRecovery;
        beforeRecovery = undefined;
        await hook();
      }
      return sqlite.prepare(sql).get(...values) ?? null;
    },
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => {
      if (beforeClaim && sql.includes('$.approval.expiresAt') && typeof values[0] === 'string' && JSON.parse(values[0]).status === 'executing') {
        const hook = beforeClaim;
        beforeClaim = undefined;
        await hook();
      }
      if (beforeReplacement && sql.includes("kind='calendar-reservation'") && sql.includes('SELECT 1 FROM records booked WHERE booked.id=?')) {
        const hook = beforeReplacement;
        beforeReplacement = undefined;
        await hook();
      }
      return { success: true, meta: { changes: sqlite.prepare(sql).run(...values).changes } };
    },
  });
  const database = { prepare } as unknown as D1Database;
  let busy = false;
  const sent: string[] = [];
  const store = actionsStore(database, {
    connection: async () => connection,
    recheckAvailability: async () => busy ? {status:'busy', detail:'synthetic clash'} : {status:'free'},
    execute: async (_owner, _payload, executionId) => {
      sent.push(executionId);
      return receipt;
    },
    reconcile: async () => null,
  });
  async function review() {
    const draft = await store.create(owner, calendar);
    const inspected = await store.inspect(owner, draft.id, draft.revision);
    return store.approve(owner, draft.id, inspected.revision);
  }
  function reservation(): Reservation {
    const row = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='calendar-reservation'").get(owner);
    assert.ok(row);
    return JSON.parse(String(row.data));
  }
  return {
    database, sqlite, store, sent, review, reservation,
    setBusy: (value: boolean) => { busy = value; },
    interceptNextClaim: (hook: () => Promise<void>) => { beforeClaim = hook; },
    interceptNextHeldRead: (hook: () => Promise<void>) => { beforeHeldRead = hook; },
    interceptNextRecovery: (hook: () => Promise<void>) => { beforeRecovery = hook; },
    interceptNextReplacement: (hook: () => Promise<void>) => { beforeReplacement = hook; },
  };
}

test('an interrupted Calendar claim can be replaced after the original approval is cancelled', async t => {
  const f = fixture(t);
  const original = await f.review();
  f.interceptNextClaim(async () => { throw new Error('fixture database interruption'); });
  await assert.rejects(f.store.execute(owner, original.id, original.revision), /fixture database interruption/);
  const abandoned = f.reservation();
  assert.equal(abandoned.actionId, original.id);
  assert.equal((await f.store.get(owner, original.id)).executionId, undefined);
  assert.equal((await f.store.cancel(owner, original.id)).status, 'cancelled');
  assert.equal(f.sent.length, 0);

  const replacement = await f.review();
  const executed = await f.store.execute(owner, replacement.id, replacement.revision);
  assert.equal(executed.status, 'succeeded');
  assert.equal(executed.executionId, abandoned.executionId);
  assert.deepEqual(executed.receipt, receipt);
  assert.equal(f.reservation().actionId, replacement.id);
  assert.deepEqual(f.sent, [executed.executionId]);
});

test('a stale Calendar worker cannot send or remove the replacement reservation', async t => {
  const f = fixture(t);
  const original = await f.review();
  let reachedClaim!: () => void;
  let resumeClaim!: () => void;
  const paused = new Promise<void>(resolve => { reachedClaim = resolve; });
  const resume = new Promise<void>(resolve => { resumeClaim = resolve; });
  f.interceptNextClaim(async () => {
    reachedClaim();
    await resume;
  });
  const stale = f.store.execute(owner, original.id, original.revision).catch((error: unknown) => error);
  try {
    await paused;
    assert.equal(f.reservation().actionId, original.id);
    await f.store.cancel(owner, original.id);
    const replacement = await f.review();
    const competing = await Promise.allSettled([
      f.store.execute(owner, replacement.id, replacement.revision),
      f.store.execute(owner, replacement.id, replacement.revision),
    ]);
    const winner = competing.find(result => result.status === 'fulfilled');
    assert.ok(winner && winner.status === 'fulfilled' && winner.value.status === 'succeeded');
    assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
    resumeClaim();
    assert.ok(await stale instanceof ActionError);
    assert.equal(f.reservation().actionId, replacement.id);
    assert.equal((await f.store.get(owner, original.id)).status, 'cancelled');
    assert.deepEqual(f.sent, [winner.value.executionId]);
  } finally {
    resumeClaim();
    await stale;
  }
});

for (const phase of ['before reading the conflicting hold', 'after reading the conflicting hold'] as const) {
  test(`a replacement can claim when the stale worker releases its hold ${phase}`, async t => {
    const f = fixture(t);
    const original = await f.review();
    let reachedClaim!: () => void;
    let resumeClaim!: () => void;
    const paused = new Promise<void>(resolve => { reachedClaim = resolve; });
    const resume = new Promise<void>(resolve => { resumeClaim = resolve; });
    f.interceptNextClaim(async () => {
      reachedClaim();
      await resume;
    });
    const stale = f.store.execute(owner, original.id, original.revision).catch((error: unknown) => error);
    try {
      await paused;
      await f.store.cancel(owner, original.id);
      const replacement = await f.review();
      let released = false;
      const beforeReplacement = phase === 'before reading the conflicting hold'
        ? f.interceptNextHeldRead : f.interceptNextRecovery;
      beforeReplacement(async () => {
        resumeClaim();
        assert.ok(await stale instanceof ActionError);
        assert.equal(f.sqlite.prepare("SELECT id FROM records WHERE kind='calendar-reservation'").get(), undefined);
        released = true;
      });
      const executed = await f.store.execute(owner, replacement.id, replacement.revision);
      assert.equal(released, true);
      assert.equal(executed.status, 'succeeded');
      assert.equal(f.reservation().actionId, replacement.id);
      assert.deepEqual(f.sent, [executed.executionId]);
    } finally {
      resumeClaim();
      await stale;
    }
  });
}

test('Calendar reservation recovery requires an exact unattempted prior action', async t => {
  const scenarios: Array<{
    status: string; executionId?: string; previousOwner?: string; wrongIdentity?: boolean;
    heldFailure?: boolean; approval?: object; receipt?: object;
  }> = [
    { status: 'approved' },
    { status: 'executing', executionId: 'attempt' },
    { status: 'unknown', executionId: 'attempt' },
    { status: 'succeeded', executionId: 'attempt' },
    { status: 'failed', executionId: 'attempt' },
    { status: 'failed' },
    { status: 'failed', heldFailure: true, executionId: 'attempt' },
    { status: 'failed', heldFailure: true, approval: {id: 'still-approved'} },
    { status: 'failed', heldFailure: true, receipt },
    { status: 'failed', heldFailure: true, previousOwner: 'different-owner' },
    { status: 'failed', heldFailure: true, wrongIdentity: true },
    { status: 'cancelled', executionId: 'attempt' },
    { status: 'cancelled', previousOwner: 'different-owner' },
    { status: 'cancelled', wrongIdentity: true },
  ];
  for (const [index, scenario] of scenarios.entries()) {
    await t.test(`holder ${index + 1} (${scenario.status}) remains fenced`, async subtest => {
      const f = fixture(subtest);
      const input = {
        actionId: 'previous', identityKey: 'fixture-identity', source: 'payload', payloadHash: 'prior-hash',
        calendarId: 'primary', accountId: connection.accountId, connectionHash: connection.fingerprint, createdAt: 1,
      };
      assert.equal((await reserveCalendarIdentity(f.database, owner, input)).status, 'claimed');
      const action = {
        status: scenario.status, executionId: scenario.executionId, payload: calendar,
        error: scenario.heldFailure ? legacyHeldReason : undefined,
        approval: scenario.approval, receipt: scenario.receipt,
        eventIdentity: { key: scenario.wrongIdentity ? 'other-identity' : input.identityKey },
      };
      f.sqlite.prepare("INSERT INTO records VALUES (?, ?, 'action', ?, 1, 1)")
        .run(input.actionId, scenario.previousOwner ?? owner, JSON.stringify(action));
      const replacement = { ...input, actionId: 'replacement', payloadHash: 'next-hash' };
      assert.equal((await reserveCalendarIdentity(f.database, owner, replacement)).status, 'held');
      assert.equal(f.reservation().actionId, input.actionId);
    });
  }
});



function seedVerifiedRemoval(sqlite: DatabaseSync, booked: ActionRecord) {
  assert.ok(booked.executionStartedAt);
  sqlite.prepare("INSERT INTO records VALUES (?, ?, 'action', ?, ?, ?)").run(
    'verified-removal', owner, JSON.stringify({
      status: 'succeeded', payload: {kind: 'calendar-cancel', eventId: receipt.externalId},
      approval: {accountId: connection.accountId}, receipt,
      executionStartedAt: booked.executionStartedAt,
    }), booked.updatedAt, booked.updatedAt,
  );
}

for (const legacyHold of [false, true]) {
  test(`concurrent approvals reuse the same Calendar replacement after verified removal (${legacyHold ? 'legacy' : 'current'} hold)`, { timeout: 15_000 }, async t => {
    const f = fixture(t);
    const original = await f.review();
    const booked = await f.store.execute(owner, original.id, original.revision);
    assert.equal(booked.status, 'succeeded');
    assert.ok(booked.executionId);
    if (legacyHold) f.sqlite.prepare("UPDATE records SET data=json_remove(data,'$.executionId') WHERE kind='calendar-reservation'").run();
    seedVerifiedRemoval(f.sqlite, booked);
    const next = await f.review();

    const swapReached = Promise.withResolvers<void>();
    const resumeSwap = Promise.withResolvers<void>();
    f.interceptNextReplacement(async () => { swapReached.resolve(); await resumeSwap.promise; });
    const delayedSwap = f.store.execute(owner, next.id, next.revision);
    let firstSwap: Promise<unknown> | undefined;
    const resumeClaim = Promise.withResolvers<void>();
    try {
      await swapReached.promise;
      const claimReached = Promise.withResolvers<void>();
      f.interceptNextClaim(async () => { claimReached.resolve(); await resumeClaim.promise; });
      firstSwap = f.store.execute(owner, next.id, next.revision).catch((error: unknown) => error);
      await claimReached.promise;
      assert.equal(f.reservation().actionId, next.id);
      assert.equal((await f.store.get(owner, next.id)).status, 'approved');

      resumeSwap.resolve();
      const executed = await delayedSwap;
      assert.equal(executed.status, 'succeeded');
      assert.notEqual(executed.executionId, booked.executionId);
      assert.equal(f.reservation().executionId, executed.executionId);
      resumeClaim.resolve();
      assert.ok(await firstSwap instanceof ActionError);
      assert.deepEqual(f.sent, [booked.executionId, executed.executionId]);
      assert.deepEqual((await f.store.get(owner, original.id)).receipt, booked.receipt);
      assert.deepEqual(await f.store.get(owner, next.id), executed);
    } finally {
      resumeClaim.resolve();
      resumeSwap.resolve();
      await Promise.allSettled([delayedSwap, firstSwap]);
    }
  });
}


test('a fresh review can reclaim the exact unattempted failure produced by the older Calendar replacement race', async t => {
  const f = fixture(t);
  const original = await f.review();
  const booked = await f.store.execute(owner, original.id, original.revision);
  seedVerifiedRemoval(f.sqlite, booked);
  const stranded = await f.review();
  f.interceptNextClaim(async () => { throw new Error('fixture pauses after reservation transfer'); });
  await assert.rejects(f.store.execute(owner, stranded.id, stranded.revision), /after reservation transfer/);
  const exposed = f.reservation();
  assert.equal(exposed.actionId, stranded.id);
  // The losing worker used to write these exact fields before the action could
  // claim. Replaying the persisted result protects upgrades with old rows.
  f.sqlite.prepare(`UPDATE records SET data=json_set(json_remove(data,'$.approval'),'$.status','failed','$.error',?) WHERE owner=? AND id=?`)
    .run(legacyHeldReason, owner, stranded.id);
  const stopped = await f.store.get(owner, stranded.id);
  assert.equal(stopped.status, 'failed');
  assert.equal(stopped.executionId, undefined);

  const retry = await f.review();
  const result = await f.store.execute(owner, retry.id, retry.revision);
  assert.equal(result.status, 'succeeded');
  assert.equal(f.reservation().actionId, retry.id);
  assert.notEqual(result.executionId, exposed.executionId);
  assert.deepEqual(f.sent, [booked.executionId, result.executionId]);
  assert.deepEqual(await f.store.get(owner, stranded.id), stopped);
});

for (const history of [false, true]) {
  for (const change of ['move', 'location', 'busy', 'reapprove'] as const) {
    test(`interrupted Calendar review recovers after ${change}, prior removal=${history}`, async t => {
      const f = fixture(t);
      if (history) {
        const first = await f.review();
        seedVerifiedRemoval(f.sqlite, await f.store.execute(owner, first.id, first.revision));
      }
      const approve = async (draft: ActionRecord) => {
        const inspected = await f.store.inspect(owner, draft.id, draft.revision);
        return f.store.approve(owner, draft.id, inspected.revision);
      };
      const start = Date.parse(calendar.start), end = Date.parse(calendar.end);
      const a = await approve(await f.store.create(owner, calendar, {
        availabilityCheck: {start, end, calendars: ['primary'], checkedAt: start - 1},
      }));
      const execute = (action: ActionRecord) => f.store.execute(owner, action.id, action.revision);
      const sentBefore = f.sent.length;
      if (change === 'reapprove') {
        f.interceptNextClaim(async () => {
          const next = await f.store.approve(owner, a.id, a.revision);
          f.interceptNextClaim(async () => { throw new Error('second worker stopped'); });
          await assert.rejects(execute(next), /second worker stopped/);
        });
        await assert.rejects(execute(a), ActionError);
        assert.equal(f.reservation().actionId, a.id);
        assert.equal((await execute(await f.store.get(owner, a.id))).status, 'succeeded');
      } else {
        f.interceptNextClaim(async () => { throw new Error('interrupted before send'); });
        await assert.rejects(execute(a), /interrupted before send/);
        if (change === 'busy') {
          f.setBusy(true);
          assert.equal((await execute(a)).status, 'failed');
          f.setBusy(false);
          assert.equal(f.sent.length, sentBefore);
        } else {
          const payload = change === 'move' ? {...calendar, title: 'Different event'} : {...calendar, location: 'Room 2'};
          const edited = await f.store.edit(owner, a.id, a.revision, payload);
          const result = await execute(await approve(edited));
          assert.equal(result.status, 'succeeded');
          assert.deepEqual(result.payload, edited.payload);
        }
        if (change !== 'location') {
          const retry = await f.review();
          assert.equal((await execute(retry)).status, 'succeeded');
        }
      }
      assert.equal(f.sent.length, sentBefore + (change === 'move' ? 2 : 1));
      assert.equal(new Set(f.sent).size, f.sent.length);
    });
  }
}

for (const legacy of [false, true]) {
  test(`lost authority releases an unattempted ${legacy ? 'legacy' : 'current'} hold`, async t => {
    const f = fixture(t);
    const a = await f.review();
    f.interceptNextClaim(async () => { throw new Error('pre-deployment interruption'); });
    await assert.rejects(f.store.execute(owner, a.id, a.revision), /pre-deployment/);
    if (legacy) f.sqlite.exec("UPDATE records SET data=json_remove(data,'$.approvalRevision') WHERE kind='calendar-reservation'");
    await assert.rejects(f.store.execute(owner, a.id, a.revision, {
      sql: ' AND 0', bindings: [], expiresAt: Date.now() + 60_000,
    }), ActionError);
    assert.equal(f.sqlite.prepare("SELECT id FROM records WHERE kind='calendar-reservation'").get(), undefined);
    assert.deepEqual(f.sent, []);
    assert.equal((await f.store.execute(owner, a.id, a.revision)).status, 'succeeded');
    assert.equal(f.sent.length, 1);
  });
}

test('an observed cancellation cannot transfer the hold after its evidence changes', async t => {
  const f = fixture(t);
  const a = await f.review();
  f.interceptNextClaim(async () => { throw new Error('interrupt'); });
  await assert.rejects(f.store.execute(owner, a.id, a.revision), /interrupt/);
  await f.store.cancel(owner, a.id);
  const retry = await f.review();
  f.interceptNextRecovery(async () => {
    f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','unknown','$.executionId','other-attempt') WHERE id=?").run(a.id);
  });
  assert.equal((await f.store.execute(owner, retry.id, retry.revision)).status, 'failed');
  assert.equal(f.reservation().actionId, a.id);
  assert.deepEqual(f.sent, []);
});

test('a cancellation committed just before acquisition prevents reuse of the removed provider ID', async t => {
  const f = fixture(t);
  const original = await f.review();
  const booked = await f.store.execute(owner, original.id, original.revision);
  f.sqlite.exec("DELETE FROM records WHERE kind='calendar-reservation'");
  const input = {
    actionId: 'next', identityKey: booked.eventIdentity!.key, source: 'payload', payloadHash: 'new',
    calendarId: 'primary', accountId: connection.accountId, connectionHash: connection.fingerprint, createdAt: 1,
  };
  f.interceptNextRecovery(async () => seedVerifiedRemoval(f.sqlite, booked));
  const result = await reserveCalendarIdentity(f.database, owner, input);
  assert.deepEqual(result, {status:'claimed', executionId:booked.executionId + ':replacement:next'});
  assert.equal(f.sent.length, 1);
});

for (const [label, changes] of [
  ['text time', [['removal','$.executionStartedAt','yesterday']]],
  ['array time', [['removal','$.executionStartedAt',[]]]],
  ['object time', [['removal','$.executionStartedAt',{}]]],
  ['unsafe time', [['removal','$.executionStartedAt',Number.MAX_SAFE_INTEGER + 1]]],
  ['boolean start', [['booking','$.executionStartedAt',true]]],
  ['numeric removal flag', [['removal','$.receipt.verified',1]]],
  ['numeric booking flag', [['booking','$.receipt.verified',1]]],
  ['array account', [['booking','$.approval.accountId',[]],['removal','$.approval.accountId',[]]]],
  ['numeric provider ID', [['booking','$.receipt.externalId',42],['removal','$.receipt.externalId',42],['removal','$.payload.eventId',42]]],
] as const) {
  test(`invalid Calendar cancellation proof preserves duplicate protection: ${label}`, async t => {
    const f = fixture(t);
    const original = await f.review();
    const booked = await f.store.execute(owner, original.id, original.revision);
    seedVerifiedRemoval(f.sqlite, booked);
    const change = f.sqlite.prepare("UPDATE records SET data=json_set(data,?,json(?)) WHERE id=?");
    for (const [which,path,value] of changes) {
      assert.equal(change.run(path, JSON.stringify(value), which === 'booking' ? booked.id : 'verified-removal').changes, 1);
    }
    const hold = f.reservation();
    const key = booked.eventIdentity!.key;
    assert.equal((await f.store.findActiveCalendarSibling(owner, key))?.id, booked.id);
    await assert.rejects(f.store.create(owner,calendar), /booked copy of this event already exists/);
    assert.equal((await reserveCalendarIdentity(f.database, owner, {...hold, actionId:'replacement'})).status,'held');
    assert.deepEqual(f.reservation(),hold);
    assert.deepEqual(f.sent,[booked.executionId]);
  });
}
