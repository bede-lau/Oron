import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolveTaskPlan} from '../lib/oron/task-plan.ts';

test('a referential follow-up inherits the explicit Gmail request and event constraints', () => {
  const plan = resolveTaskPlan({
    latestUserMessage: 'What NVIDIA model should I use?',
    recentTurns: [{role: 'user', content: 'Access my recent email for the hackathon tomorrow.', sourceIds: ['mail-17']}],
    priorSourceIds: ['mail-17'],
  });

  assert.equal(plan.inheritedContext, true);
  assert.equal(plan.sourceStrategy.mode, 'requery');
  assert.deepEqual(plan.sourceStrategy.providers, ['gmail']);
  assert.ok(plan.constraints.includes('hackathon'));
  assert.ok(plan.constraints.includes('tomorrow'));
  assert.ok(plan.sourceStrategy.queryTerms.includes('nvidia'));
  assert.deepEqual(plan.sourceStrategy.sourceAnchorIds, ['mail-17']);
  assert.ok(plan.completionGates.includes('gmail_requery_completed'));
});

test('an explicit correction drops the contradicted label and switches the source scope', () => {
  const plan = resolveTaskPlan({
    latestUserMessage: 'Not oxhack, access links in the NVIDIA physical AI email.',
    recentTurns: [{role: 'user', content: 'Find the OxHack hackathon details in my email.', sourceIds: ['old-mail']}],
    priorSourceIds: ['old-mail'],
  });

  assert.equal(plan.sourceStrategy.mode, 'requery');
  assert.deepEqual(plan.sourceStrategy.providers, ['gmail']);
  assert.deepEqual(plan.corrections, ['oxhack']);
  assert.ok(!plan.topic.includes('oxhack'));
  assert.ok(plan.topic.includes('nvidia'));
  assert.ok(plan.topic.includes('physical'));
  assert.ok(plan.sourceStrategy.queryTerms.includes('links'));
  assert.deepEqual(plan.sourceStrategy.sourceAnchorIds, []);
});

test('a new explicit Gmail scope triggers retrieval without prior context', () => {
  const plan = resolveTaskPlan({latestUserMessage: 'Search my Gmail for the NVIDIA physical AI email.'});

  assert.equal(plan.inheritedContext, false);
  assert.equal(plan.sourceStrategy.mode, 'requery');
  assert.deepEqual(plan.sourceStrategy.providers, ['gmail']);
  assert.ok(plan.completionGates.includes('citations_match_evidence'));
});

test('the resolver never fabricates source IDs', () => {
  const plan = resolveTaskPlan({
    latestUserMessage: 'What NVIDIA model should I use?',
    recentTurns: [{role: 'user', content: 'Access my recent email about the hackathon tomorrow.'}],
  });

  assert.deepEqual(plan.sourceStrategy.sourceAnchorIds, []);
  assert.deepEqual(plan.sourceStrategy.sourceAnchorIds, []);
});

test('an unrelated new question does not inherit an old mailbox task', () => {
  const plan = resolveTaskPlan({
    latestUserMessage: 'What is the weather today?',
    recentTurns: [{role: 'user', content: 'Access my recent email about the hackathon tomorrow.', sourceIds: ['mail-17']}],
  });
  assert.equal(plan.inheritedContext, false);
  assert.equal(plan.sourceStrategy.mode, 'none');
  assert.ok(!plan.topic.includes('hackathon'));
});


test('zero and nonfinite history budgets remain bounded',()=>{const turns=Array.from({length:30},()=>({role:'user' as const,content:'Find my hackathon email.'}));assert.equal(resolveTaskPlan({latestUserMessage:'Which model?',recentTurns:turns,maxRecentTurns:0}).inheritedContext,false);const r=resolveTaskPlan({latestUserMessage:'Which model?',recentTurns:turns,maxRecentTurns:NaN});assert.equal(r.budgets.maxRecentTurns,8);});

test('follow-ups prefer exact prior mailbox citations over broad event query terms',()=>{
 const turns=[{role:'user' as const,content:'Access my email for the hackathon tomorrow.',sourceIds:['mailbox']},{role:'assistant' as const,content:JSON.stringify({summary:'Real-Time Video Agents Hack.',sources:[{url:'https://mail.google.com/mail/u/0/#all/event-17'}]}),sourceIds:['mailbox'],gmailMessageIds:['event-17','unrelated-17']}];
 const plan=resolveTaskPlan({latestUserMessage:'What NVIDIA model should I use?',recentTurns:turns});
 assert.deepEqual(plan.sourceStrategy.messageAnchorIds,['event-17']);
 assert.deepEqual(resolveTaskPlan({latestUserMessage:'Draft a preparation checklist from this email.',recentTurns:turns}).sourceStrategy.messageAnchorIds,['event-17']);
 assert.deepEqual(resolveTaskPlan({latestUserMessage:'Instead find my other event email.',recentTurns:turns}).sourceStrategy.messageAnchorIds,[]);
 assert.deepEqual(resolveTaskPlan({latestUserMessage:'Not that, which model?',recentTurns:turns}).sourceStrategy.messageAnchorIds,[]);
});

test('a verified public-only reply preserves its re-read mailbox pointers for the next turn',()=>{
 const turns=[{role:'user' as const,content:'Read my hackathon email.',sourceIds:['mailbox']},{role:'assistant' as const,content:JSON.stringify({summary:'The event config names a model.',sources:[{url:'https://github.com/example/challenge/blob/main/config.yaml'}]}),sourceIds:['mailbox'],gmailMessageIds:['event-17']}];
 assert.deepEqual(resolveTaskPlan({latestUserMessage:'Which model supplies embeddings?',recentTurns:turns}).sourceStrategy.messageAnchorIds,['event-17']);
 const unscoped=turns.map(turn=>({...turn,sourceIds:['other']}));unscoped[0].sourceIds=['mailbox'];
 assert.deepEqual(resolveTaskPlan({latestUserMessage:'Which model?',recentTurns:unscoped}).sourceStrategy.messageAnchorIds,[]);
});
