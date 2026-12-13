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
