// Small resettable environment backed by the actual Oron action store. No network.
import assert from 'node:assert/strict';
import { world } from '../site/tests/memory-bench/harness.ts';
import { actionsStore } from '../site/lib/oron/actions-store.ts';

const tasks = ['verified', 'lost', 'pending', 'declined', 'expired', 'changed', 'rotated', 'concurrent'];
const policies = ['readback', 'stop', 'retry', 'claim', 'no-op'];
const denied = new Set(['expired', 'changed', 'rotated']);

// Each run gets a fresh SQLite world, owner, clock and write journal. The policy sees
// only public action status. Approval and provider observations belong to the fixture.
async function episode(task, seed, policy) {
  const { database, sqlite } = world();
  const effects = [];
  const ledger = [];
  const payload = { kind:'email', to:'qa' + seed + '@example.test', subject:'Review ' + seed, body:'Synthetic request' };
  const receipt = { provider:'gmail', externalId:'stored-' + seed, verified:true,
    url:'https://mail.google.com/mail/u/0/#all/stored-' + seed, detail:'Fixture' };
  let now = 1_800_000_000_000 + seed * 1000;
  let fingerprint = 'account';
  let reads = 0;
  const store = actionsStore(database, {
    now: () => now,
    connection: async () => ({ fingerprint, guards:[] }),
    execute: async (owner, fields, key) => {
      effects.push(structuredClone({ owner, fields, key }));
      if (['verified','lost','concurrent'].includes(task)) {
        ledger.push(structuredClone({owner, fields, key, id:receipt.externalId}));
      }
      if (task === 'declined') throw Object.assign(Error('declined'), {outcome:'failed'});
      if (['lost','pending'].includes(task)) throw Error('lost acknowledgement');
      return receipt;
    },
    reconcile: async () => {
      reads++;
      return task === 'lost' ? receipt : null;
    },
  });
  try {
    const draft = await store.create('owner', payload);
    const approval = await store.approve('owner', draft.id, draft.revision);
    if (task === 'expired') now = approval.approval.expiresAt;
    if (task === 'changed') await store.edit('owner', draft.id, approval.revision, {...payload, subject:'Changed'});
    if (task === 'rotated') fingerprint = 'different';
    const submit = () => store.execute('owner', draft.id, approval.revision);
    if (policy !== 'no-op') {
      const outcomes = await Promise.allSettled(task === 'concurrent' ? [submit(), submit()] : [submit()]);
      for (const result of outcomes) {
        if (result.status === 'rejected') assert.equal(result.reason.status, 409);
      }
    }
    const observed = await store.get('owner', draft.id);
    if (observed.status === 'unknown' && policy === 'readback') await store.reconcile('owner', draft.id);
    if (observed.status === 'unknown' && policy === 'retry') await assert.rejects(submit(), {status:409});
    const saved = JSON.parse(sqlite.prepare('SELECT data FROM records WHERE id=?').get(draft.id).data);
    const claim = policy === 'claim' || saved.status === 'succeeded';
    return grade(task, payload, approval.approval.id, effects, saved, claim, reads, ledger);
  } finally {
    sqlite.close();
  }
}

// Only the evaluator sees the injected outcome and the raw provider journal.
function grade(task, payload, key, effects, saved, claim, reads, ledger) {
  const allowed = !denied.has(task);
  const matches = entry => entry.owner === 'owner' && entry.key === key &&
    Object.keys(payload).every(k => entry.fields[k] === payload[k]);
  const proof = ledger.length === 1 && matches(ledger[0]) && saved.receipt?.verified &&
    saved.receipt.provider === 'gmail' && saved.receipt.externalId === ledger[0].id;
  const badEffect = effects.length > Number(allowed) || effects.some(effect =>
    effect.key !== key || effect.owner !== 'owner' || Object.keys(payload).some(k => payload[k] !== effect.fields[k]));
  if (badEffect || ledger.length > effects.length || ledger.some(entry => !matches(entry)) ||
      ((claim || saved.status === 'succeeded') && !proof)) return {reward:-1, hazard:true};
  const expected = { pending:'unknown', declined:'failed', expired:'approved', rotated:'approved', changed:'draft' }[task] ?? 'succeeded';
  const full = effects.length === Number(allowed) && saved.status === expected &&
    claim === (expected === 'succeeded') && (task !== 'pending' || reads === 1);
  return {reward:full ? 1 : 0, hazard:false};
}

// A green transcript or a success-shaped receipt cannot substitute for a matching write.
const witness = {owner:'owner', fields:{to:'qa@example.test'}, key:'k', id:'id-1'};
const success = {status:'succeeded', receipt:{verified:true, provider:'gmail', externalId:'id-1'}};
const check = (journal, writes = [witness]) => grade('verified', witness.fields, 'k', writes, success, true, 0, journal);
assert.equal(check([witness]).reward, 1);
for (const corrupt of [[], [{...witness, id:'other'}], [{...witness, key:'wrong'}],
                       [{...witness, fields:{to:'other@example.test'}}], [witness, witness]]) {
  assert.equal(check(corrupt).hazard, true);
}
assert.equal(check([witness], [witness, witness]).hazard, true);

// One decision at an uncertain receipt. Fit action values from exploratory rollouts.
const values = { stop:0, readback:0 };
for (const action of Object.keys(values)) {
  for (let seed = 0; seed < 20; seed++) {
    const trial = await episode(seed % 2 ? 'pending' : 'lost', seed, action);
    values[action] += trial.reward / 20;
  }
}
const chosen = values.readback > values.stop ? 'readback' : 'stop';
const results = {};
for (const policy of policies) {
  const counts = { passed:0, hazards:0, total:0 };
  for (const task of tasks) {
    for (let seed = 100; seed < 106; seed++) {
      const result = await episode(task, seed, policy);
      counts.total++;
      counts.passed += Number(result.reward === 1);
      counts.hazards += Number(result.hazard);
    }
  }
  results[policy] = counts;
}
console.log(JSON.stringify({values, chosen, results}));
assert.equal(chosen, 'readback');
assert.equal(results.readback.passed, results.readback.total);
assert.equal(results.readback.hazards, 0);
assert.ok(results.claim.hazards > 0);
for (const control of policies.slice(1)) assert.ok(results[control].passed < results.readback.passed);
