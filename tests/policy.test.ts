import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAction,
  createApproval,
  hashDraft,
  normalizeDraft,
  routeTask,
  verifyDraftApproval,
  type DraftSchema
} from '../lib/oron/policy.ts';

const draft: DraftSchema = {
  title: 'Conference registration',
  url: 'https://example.com/register',
  fields: [
    { label: 'Full name', value: 'Ada Lovelace' },
    { label: 'Email', value: 'ada@example.com' }
  ]
};

test('routes direct work cheaply and sends complex/current requests to the right path', () => {
  assert.deepEqual(routeTask('What is 2 + 2?'), { tier: 'fast', reason: 'short_direct_task', web: false });
  assert.equal(routeTask('Summarize these notes').tier, 'standard');
  assert.equal(routeTask('Compare the options').tier, 'standard');
  assert.equal(routeTask('Research current passport renewal rules').web, true);
  assert.equal(routeTask('Scout laptops under £900').web, true);
  assert.equal(routeTask('Find the location on Google first').web, true);
  assert.equal(routeTask('Write a short note', { web: true }).web, true);
});

test('allows price scouting but rejects executing a purchase/payment', () => {
  assert.deepEqual(classifyAction('Scout current prices for these laptops'), { status: 'allow', reason: 'read_or_draft' });
  assert.equal(classifyAction('Compare the cost of these plans').status, 'allow');
  assert.equal(classifyAction('Should I buy this laptop?').status, 'allow');
  assert.deepEqual(classifyAction('Buy this laptop now'), { status: 'reject', reason: 'purchase_or_payment_execution' });
  assert.equal(classifyAction('Could you purchase it for me?').status, 'reject');
  assert.equal(classifyAction('Check out and pay for this order').status, 'reject');
  assert.equal(classifyAction('Fill in this form and submit it').status, 'reject');
});

test('requires trusted explicit authorization for owner memory changes', () => {
  assert.equal(classifyAction('Remember that I prefer short answers').status, 'requires_explicit_authorization');
  assert.equal(classifyAction('Remember that I prefer short answers', { ownerMemoryWriteAuthorized: true }).status, 'allow');
});

test('validates draft limits and rejects sensitive fields and unsafe destinations', () => {
  assert.deepEqual(normalizeDraft(draft), draft);
  assert.throws(() => normalizeDraft({ ...draft, fields: [{ label: 'Card number', value: '4111111111111111' }] }));
  assert.throws(() => normalizeDraft({ ...draft, fields: [{ label: 'CVV', value: '123' }] }));
  assert.throws(() => normalizeDraft({ ...draft, fields: [{ label: 'Payment method', value: 'Visa' }] }));
  assert.throws(() => normalizeDraft({ ...draft, url: 'http://example.com' }));
  assert.throws(() => normalizeDraft({ ...draft, url: 'https://user:pass@example.com' }));
  assert.throws(() => normalizeDraft({ ...draft, url: 'https://127.0.0.1/form' }));
  assert.throws(() => normalizeDraft({ ...draft, fields: Array(21).fill({ label: 'Name', value: 'Ada' }) }));
  assert.throws(() => normalizeDraft({ ...draft, fields: [{ label: 'Name', value: 'x'.repeat(2001) }] }));
  assert.throws(() => normalizeDraft('{'));
});

test('hash binds versioned canonical destination and exact ordered field content', async () => {
  const initial = await hashDraft(draft);
  assert.match(initial, /^[0-9a-f]{64}$/);
  assert.equal(await hashDraft({ ...draft, url: 'https://EXAMPLE.com:443/register' }), initial);
  assert.notEqual(await hashDraft({ ...draft, fields: [...draft.fields].reverse() }), initial);
  assert.notEqual(await hashDraft({ ...draft, fields: [{ ...draft.fields[0], value: 'Ada Byron' }, draft.fields[1]] }), initial);
  assert.notEqual(await hashDraft({ ...draft, url: 'https://example.com/other' }), initial);
});

test('approval expires after five minutes and only succeeds after external one-use consume', async () => {
  const hash = await hashDraft(draft);
  const approval = createApproval(hash, 'approval-1', 10_000);
  assert.equal(approval.expiresAt, 310_000);
  let consumed = false;
  const consumeOnce = async (id: string, expected: string, expiresAt: number) => {
    assert.equal(id, approval.id);
    assert.equal(expected, hash);
    assert.equal(expiresAt, approval.expiresAt);
    if (consumed) return false;
    consumed = true;
    return true;
  };
  assert.equal(await verifyDraftApproval(draft, approval, consumeOnce, 11_000), true);
  assert.equal(await verifyDraftApproval(draft, approval, consumeOnce, 12_000), false);
  assert.equal(await verifyDraftApproval({ ...draft, fields: [] }, approval, consumeOnce, 12_000), false);
  assert.equal(await verifyDraftApproval(draft, approval, consumeOnce, 310_000), false);
});
