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

test('a calendar task breaks inheritance from an older Gmail digest', () => {
  const recentTurns = [
    {role: 'user' as const, content: 'Give me a digest of my recent Gmail.', sourceIds: ['mailbox']},
    {role: 'assistant' as const, content: 'Here is the digest.', sourceIds: ['mailbox']},
    {role: 'user' as const, content: 'From my Notion page Python Notes, where should I run the server?'},
    {role: 'assistant' as const, content: 'Run it from the project directory.'},
    {role: 'user' as const, content: 'From my Drive file Project Notes, what is the title?'},
    {role: 'assistant' as const, content: 'The title is Project Notes.'},
    {role: 'user' as const, content: 'Add this event with the link in the description to my calendar: https://www.eventbrite.co.uk/mytickets/123/?sig=synthetic'},
    {role: 'assistant' as const, content: 'What date and time should I use for the calendar event?'},
  ];

  for (const latestUserMessage of ['Can you not check it?', 'Have you added it?']) {
    const plan = resolveTaskPlan({latestUserMessage, recentTurns});
    assert.equal(plan.inheritedContext, false, latestUserMessage);
    assert.equal(plan.sourceStrategy.mode, 'none', latestUserMessage);
    assert.deepEqual(plan.sourceStrategy.providers, [], latestUserMessage);
    assert.deepEqual(plan.sourceStrategy.messageAnchorIds, [], latestUserMessage);
  }
});

test('a chain of referential turns still inherits its originating Gmail task', () => {
  const recentTurns = [
    {role: 'user' as const, content: 'Read my email about the hackathon.', sourceIds: ['mailbox']},
    {role: 'assistant' as const, content: 'The email mentions an AI model.', sourceIds: ['mailbox']},
    {role: 'user' as const, content: 'What model does it recommend?'},
    {role: 'assistant' as const, content: 'It recommends model X.'},
    {role: 'user' as const, content: 'Which one should I use?'},
  ];
  const plan = resolveTaskPlan({latestUserMessage: 'Which one?', recentTurns});

  assert.equal(plan.inheritedContext, true);
  assert.equal(plan.sourceStrategy.mode, 'requery');
  assert.deepEqual(plan.sourceStrategy.providers, ['gmail']);
  assert.deepEqual(plan.sourceStrategy.sourceAnchorIds, ['mailbox']);
});


test('zero and nonfinite history budgets remain bounded',()=>{const turns=Array.from({length:30},()=>({role:'user' as const,content:'Find my hackathon email.'}));assert.equal(resolveTaskPlan({latestUserMessage:'Which model?',recentTurns:turns,maxRecentTurns:0}).inheritedContext,false);const r=resolveTaskPlan({latestUserMessage:'Which model?',recentTurns:turns,maxRecentTurns:NaN});assert.equal(r.budgets.maxRecentTurns,10);});

test('default window holds ten eligible messages, not ten pairs, and keeps the twelve-message cap',()=>{
 const filler=(n:number)=>Array.from({length:n},(_,i)=>({role:(i%2?'assistant':'user') as 'user'|'assistant',content:i%2?'Noted.':'Which one?'}));
 const mailbox={role:'user' as const,content:'Read my email about the hackathon.',sourceIds:['mailbox']};
 // Exactly ten messages back: the mailbox turn is the oldest of the ten and is inherited.
 const inside=resolveTaskPlan({latestUserMessage:'Which one?',recentTurns:[mailbox,...filler(9)]});
 assert.equal(inside.budgets.maxRecentTurns,10);assert.equal(inside.inheritedContext,true);assert.deepEqual(inside.sourceStrategy.sourceAnchorIds,['mailbox']);
 // Eleven messages back: outside the default window, so nothing is inherited.
 const outside=resolveTaskPlan({latestUserMessage:'Which one?',recentTurns:[mailbox,...filler(10)]});
 assert.equal(outside.inheritedContext,false);assert.deepEqual(outside.sourceStrategy.sourceAnchorIds,[]);
 // An explicit override still applies and is capped at twelve.
 assert.equal(resolveTaskPlan({latestUserMessage:'Which one?',recentTurns:[mailbox,...filler(10)],maxRecentTurns:11}).inheritedContext,true);
 assert.equal(resolveTaskPlan({latestUserMessage:'Which one?',recentTurns:[mailbox,...filler(12)],maxRecentTurns:40}).budgets.maxRecentTurns,12);
 assert.equal(resolveTaskPlan({latestUserMessage:'Which one?',recentTurns:[mailbox,...filler(12)],maxRecentTurns:40}).inheritedContext,false);
 assert.equal(resolveTaskPlan({latestUserMessage:'Which one?',recentTurns:[mailbox,...filler(8)],maxRecentTurns:8}).inheritedContext,false);
 // A source switch inside the window still drops the inherited mailbox anchors.
 assert.deepEqual(resolveTaskPlan({latestUserMessage:'Instead use my other event email.',recentTurns:[mailbox,...filler(9)]}).sourceStrategy.sourceAnchorIds,[]);
});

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

test('a fresh Gmail factual negation never becomes a source exclusion',()=>{
 const question='From my Gmail, use the email with subject "Real-Time Video Agents Hack (Oct 17) - Location & Details", sent on 16 October 2026. Which types of ID are not accepted? Under 35 words with the exact email source.';
 const plan=resolveTaskPlan({latestUserMessage:question});
 assert.deepEqual(plan.corrections,[]);assert.ok(plan.topic.includes('accepted'));assert.equal(plan.inheritedContext,false);
 for(const text of ['From my Gmail, which tickets are not valid?','From my Gmail, what items are not allowed?','From my Gmail, which documents are not required?','Not accepted, the list mentions passports.','Not vaccinated, the attendee cannot enter.','Not vaccinated, the attendee cannot enter the event.'])assert.deepEqual(resolveTaskPlan({latestUserMessage:text}).corrections,[],text);
});

test('explicit source corrections still exclude only the rejected label',()=>{
 for(const text of ['Not robotics, the NVIDIA one.','Not robotics, use the NVIDIA email.']){
  const plan=resolveTaskPlan({latestUserMessage:text,recentTurns:[{role:'user',content:'Read my robotics event email.',sourceIds:['mailbox']}]});
  assert.deepEqual(plan.corrections,['robotics']);assert.ok(!plan.topic.includes('robotics'));assert.equal(plan.sourceStrategy.mode,'requery');
 }
 const quoted=resolveTaskPlan({latestUserMessage:'From my Gmail, find the email with subject "Not robotics, the NVIDIA one". What does it say?'});
 assert.deepEqual(quoted.corrections,[]);
});

test('a negative factual follow-up retains the exact previously cited message',()=>{
 const turns=[{role:'user' as const,content:'Read my event email.',sourceIds:['mailbox']},{role:'assistant' as const,content:JSON.stringify({summary:'Event details.',sources:[{url:'https://mail.google.com/mail/u/0/#all/event-17'}]}),sourceIds:['mailbox']}];
 const plan=resolveTaskPlan({latestUserMessage:'In that email, which types of ID are not accepted?',recentTurns:turns});
 assert.deepEqual(plan.corrections,[]);assert.deepEqual(plan.sourceStrategy.messageAnchorIds,['event-17']);
});

test('a negative factual clause containing a source noun is not a replacement instruction',()=>{
 for(const message of ['From my Gmail. Not vaccinated, the attendee missed the event. What policy applies?','From my Gmail. Not vaccinated, the attendee cannot enter. Which policy applies?'])assert.deepEqual(resolveTaskPlan({latestUserMessage:message}).corrections,[]);
});

test('an explicit Notion or Drive request never inherits a prior Gmail task',()=>{
 const turns=[{role:'user' as const,content:'Find my event in Gmail.',sourceIds:['mailbox']},{role:'assistant' as const,content:JSON.stringify({summary:'Event details.',sources:[{url:'https://mail.google.com/mail/u/0/#all/event-17'}]}),sourceIds:['mailbox']}];
 const prompt='From my Notion page Python Notes, in which directory should I run the command that starts the development server? Under 30 words with the exact page source.';
 for(const question of [prompt,'From my Drive file Project Notes, what is the title of that project?','From my Notion page Python Notes, what email address is listed?']){
  const plan=resolveTaskPlan({latestUserMessage:question,recentTurns:turns});
  assert.equal(plan.inheritedContext,false,question);assert.equal(plan.sourceStrategy.mode,'none',question);assert.deepEqual(plan.sourceStrategy.providers,[],question);assert.deepEqual(plan.sourceStrategy.messageAnchorIds,[],question);
 }
 const both=resolveTaskPlan({latestUserMessage:'From my Notion page Project Notes, compare the deadline with my Gmail.',recentTurns:turns});
 assert.equal(both.inheritedContext,false);assert.equal(both.sourceStrategy.mode,'requery');
});
