import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {activeCalendarSibling, verifiedCalendarRemoval} from '../lib/oron/calendar-reservations.ts';

test('Calendar identity lookup preserves active copies across migration, changes and malformed records', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const dir = new URL('../drizzle/', import.meta.url);
  const migration = '0018_calendar_identity.sql';
  for (const file of readdirSync(dir).filter(file => file.endsWith('.sql') && file < migration).sort())
    db.exec(readFileSync(new URL(file, dir), 'utf8'));
  const add = db.prepare("INSERT INTO records VALUES (?,?,'action',?,1,?)");
  const states = ['approved','cancelled','draft','succeeded','executing','unknown','failed'];
  for (let i = 0; i < 512; i++) {
    add.run('row-' + i, i % 5 ? 'owner' : 'other', JSON.stringify({
      eventIdentity: {key: i % 9 ? 'event-' + i % 17 : null}, status: states[i % states.length],
      payload: {kind:'calendar', calendarId:'primary'},
    }), 512 - i);
  }
  add.run('invalid', 'broken', '{bad', 0);
  add.run('noncanonical', 'owner', "{eventIdentity:{key:'event-3'},status:'approved'}", 999);
  const old = `SELECT id FROM records sibling WHERE owner=? AND kind='action' AND id<>?
    AND json_extract(data,'$.eventIdentity.key')=?
    AND json_extract(data,'$.status') IN ('draft','approved','executing','succeeded')
    AND NOT ${verifiedCalendarRemoval('sibling')}`;
  const current = `SELECT id FROM records sibling WHERE ${activeCalendarSibling('sibling')}`;
  function compare() {
    const prior = db.prepare(old), next = db.prepare(current);
    const first = db.prepare(current + ' ORDER BY sibling.updated_at,sibling.rowid LIMIT 1');
    for (const owner of ['owner','other','empty']) for (let i = 0; i < 22; i++) {
      const key = i === 21 ? '' : 'event-' + i;
      const except = 'row-' + i;
      assert.deepEqual(first.get(owner, except, key, key), prior.get(owner, except, key));
      assert.deepEqual(next.all(owner, except, key, key).map(r => r.id).sort(),
        prior.all(owner, except, key).map(r => r.id).sort());
    }
    assert.throws(() => next.get('broken','','event-1','event-1'), /malformed JSON/i);
    assert.throws(() => prior.get('broken','','event-1'), /malformed JSON/i);
  }
  compare();
  db.exec(readFileSync(new URL(migration, dir), 'utf8'));
  compare();
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + current).all('owner','','event-1','event-1');
  assert.ok(plan.some(row => /SEARCH sibling USING INDEX records_calendar_identity .*<expr>=/.test(String(row.detail))));
  db.exec("UPDATE records SET data=json_set(data,'$.eventIdentity.key','event-2') WHERE id='row-1'");
  db.exec("DELETE FROM records WHERE id='row-2'");
  compare();
});

test('the first Calendar sibling uses both identity seeks and stops before later malformed rows', async t => {
  const {actionsStore} = await import('../lib/oron/actions-store.ts');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const dir = new URL('../drizzle/', import.meta.url);
  for (const file of readdirSync(dir).filter(file => file.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(file, dir), 'utf8'));
  const plans: string[] = [];
  let selected: unknown;
  const prepare = (query: string) => ({
    bind: (...bindings: string[]) => ({
      first: async () => {
        if (query.includes('sibling')) plans.push(...db.prepare('EXPLAIN QUERY PLAN ' + query)
          .all(...bindings).map(row => String(row.detail)));
        const row = db.prepare(query).get(...bindings);
        if (query.includes('sibling')) selected = row?.id;
        return row ?? null;
      },
    }),
  });
  const store = actionsStore({prepare} as unknown as D1Database, {
    connection: async () => {throw new Error('unexpected connection');},
    execute: async () => {throw new Error('unexpected send');},
    reconcile: async () => null,
  });
  assert.equal(await store.findActiveCalendarSibling('owner','event'), null);
  const seeks = plans.filter(detail => detail.includes('records_calendar_identity') && detail.includes('<expr>='));
  const add = db.prepare("INSERT INTO records VALUES (?,?,'action',?,1,?)");
  const matching = JSON.stringify({eventIdentity:{key:'event'},status:'approved',payload:{kind:'calendar'}});
  const legacy = "{eventIdentity:{key:'event'},status:'draft',payload:{kind:'calendar'}}";
  async function expectFirst(id: string, data: string) {
    const result = store.findActiveCalendarSibling('owner','event');
    // SQLite can read JSON5. The store still rejects it during ordinary JSON hydration.
    if (data === legacy) await assert.rejects(result, SyntaxError);
    else assert.equal((await result)?.id, id);
    assert.equal(selected, id);
  }
  for (const first of [matching,legacy]) for (const gap of [0,1]) {
    db.exec('DELETE FROM records');
    add.run('foreign','other','{broken',0);
    add.run('unrelated','owner',matching.replace('event"', 'different"'),0);
    add.run('first','owner',first,1);
    add.run('second','owner',first===legacy?matching:legacy,1+gap);
    add.run('invalid','owner','{broken',1+gap);
    await expectFirst('first', first);
    db.exec("DELETE FROM records WHERE id='first'");
    await expectFirst('second', first===legacy?matching:legacy);
    db.exec("DELETE FROM records WHERE id='second'");
    await assert.rejects(store.findActiveCalendarSibling('owner','event'),/malformed JSON/i);
  }
  db.exec('DELETE FROM records');
  const incomplete = JSON.stringify({eventIdentity:{key:'event'},status:'succeeded',payload:{kind:'calendar',calendarId:'primary'}});
  add.run('unverified','owner',incomplete,1);
  add.run('invalid','owner','{broken',2);
  await expectFirst('unverified',incomplete);
  assert.equal(seeks.length, 2, plans.join('\n'));
  assert.ok(!plans.some(detail => detail.includes('TEMP B-TREE')));
});

test('D1 reads unattempted Calendar copies without inspecting unrelated removal records', async t => {
  const {Miniflare} = await import('miniflare');
  const {actionsStore} = await import('../lib/oron/actions-store.ts');
  const worker = new Miniflare({modules:true, script:'export default {fetch(){throw Error("no outbound")}}', d1Databases:['DB']});
  t.after(() => worker.dispose());
  const db = await worker.getD1Database('DB');
  const dir = new URL('../drizzle/', import.meta.url);
  for (const file of readdirSync(dir).filter(file => file.endsWith('.sql')).sort()) {
    const sql = readFileSync(new URL(file, dir), 'utf8').split('--> statement-breakpoint');
    await db.batch(sql.map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  }
  const store = actionsStore(db as unknown as D1Database, {
    connection: async () => {throw new Error('unexpected connection');},
    execute: async () => {throw new Error('unexpected send');},
    reconcile: async () => null,
  });
  const add = db.prepare("INSERT INTO records VALUES (?,'owner','action',?,1,?)");
  const action = {eventIdentity:{key:'event'}, payload:{kind:'calendar',calendarId:'primary'}};
  const find = () => store.findActiveCalendarSibling('owner','event');
  await db.batch([add.bind('active',JSON.stringify({...action,status:'draft'}),1),add.bind('invalid','{bad',2)]);
  for (const status of ['draft','approved','executing']) {
    await db.prepare("UPDATE records SET data=? WHERE id='active'").bind(JSON.stringify({...action,status})).run();
    assert.equal((await find())?.status,status);
  }
  await db.prepare("DELETE FROM records WHERE id='invalid'").run();
  const approval = {accountId:'calendar@example.test'};
  const receipt = {provider:'calendar', verified:true, externalId:'verified'};
  const booked = {...action,status:'succeeded',approval,receipt,executionStartedAt:3};
  await db.prepare("UPDATE records SET data=? WHERE id='active'").bind(JSON.stringify(booked)).run();
  assert.equal((await find())?.id,'active');
  for (const [eventId,started,verified,account] of [
    ['different',4,true,approval.accountId],['verified',2,true,approval.accountId],
    ['verified',4,false,approval.accountId],['verified',4,true,'wrong'],['verified',4,true,approval.accountId],
  ] as const) {
    const removal = {payload:{kind:'calendar-cancel',eventId},status:'succeeded',executionStartedAt:started,
      receipt:{...receipt,verified},approval:{accountId:account}};
    await add.bind('removal',JSON.stringify(removal),5).run();
    const removed = eventId===receipt.externalId && started>=3 && verified && account===approval.accountId;
    assert.equal((await find())?.id,removed?undefined:'active');
    await db.prepare("DELETE FROM records WHERE id='removal'").run();
  }

  // Legacy bookings without a start use updated_at. An invalid start cannot
  // fall back to that timestamp, and no removal can omit its start.
  for (const original of [undefined, null, true, 3, '3'] as const) {
    await db.prepare("UPDATE records SET data=?,updated_at=3 WHERE id='active'")
      .bind(JSON.stringify({...booked,executionStartedAt:original})).run();
    for (const started of [undefined, null, false, 2, 3, 4, '4', [], {}, Number.MAX_SAFE_INTEGER+1]) {
      const removal = {payload:{kind:'calendar-cancel',eventId:receipt.externalId},status:'succeeded',
        executionStartedAt:started,receipt,approval};
      await add.bind('removal',JSON.stringify(removal),5).run();
      const valid = (original === undefined || original === 3) && (started === 3 || started === 4);
      assert.equal((await find())?.id,valid?undefined:'active',JSON.stringify({original,started}));
      await db.prepare("DELETE FROM records WHERE id='removal'").run();
    }
  }
});
