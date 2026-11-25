import assert from 'node:assert/strict';
import test from 'node:test';
import {accountabilityGoalInput,accountabilitySetupFromTurn,isAccountabilitySetupIntent} from '../lib/oron/accountability-conversation.ts';

test('captures the explicit task wording from an unfinished commitment and asks for the next step',()=>{
 const text='I have an unfinished commitment to draft an email to my tutor by next Friday.';
 assert.equal(isAccountabilitySetupIntent(text),true);
 const result=accountabilitySetupFromTurn(text,null,{timeZone:'Europe/London'});
 assert.equal(result?.kind,'reply');
 assert.equal(result?.draft?.goal,'draft an email to my tutor by next Friday');
 assert.match(result?.summary??'',/does not schedule a one-off deadline or reminder/);
 assert.equal(result?.draft?.nextStep,null);
 assert.equal(result?.draft?.cadence,null);
 assert.equal(result?.draft?.waitingFor,'nextStep');
});

test('preserves exact title punctuation and supplied next-step wording',()=>{
 const text='Please track my unfinished commitment: Review the Ph.D. chapter. The next step is reread the Ph.D. notes.';
 const result=accountabilitySetupFromTurn(text,null,{timeZone:'Europe/London'});
 assert.equal(result?.draft?.goal,'Review the Ph.D. chapter');
 assert.equal(result?.draft?.nextStep,'reread the Ph.D. notes');
 assert.equal(result?.draft?.cadence,null);
 assert.equal(result?.draft?.waitingFor,'cadence');
});

test('does not mistake a book title for a deadline but flags clear action deadlines',()=>{
 const title=accountabilitySetupFromTurn('Track my study goal: Read Tomorrow and Tomorrow and Tomorrow.',null,{timeZone:'Europe/London'});
 assert.equal(title?.draft?.goal,'Read Tomorrow and Tomorrow and Tomorrow');
 assert.equal(title?.draft?.oneOffDueDateMentioned,false);
 assert.doesNotMatch(title?.summary??'',/one-off deadline or reminder/);

 const relative=accountabilitySetupFromTurn('Help me finish my dissertation tomorrow.',null,{timeZone:'Europe/London'});
 assert.equal(relative?.draft?.oneOffDueDateMentioned,true);
 assert.match(relative?.summary??'',/one-off deadline or reminder/);

 const explicit=accountabilitySetupFromTurn('Track my study goal: Submit my essay by tomorrow.',null,{timeZone:'Europe/London'});
 assert.equal(explicit?.draft?.oneOffDueDateMentioned,true);
 assert.match(explicit?.summary??'',/one-off deadline or reminder/);
});

test('asks for a title when the commitment itself is underspecified',()=>{
 const text='I have an unfinished commitment I should finish someday.';
 assert.equal(isAccountabilitySetupIntent(text),true);
 const result=accountabilitySetupFromTurn(text,null,{timeZone:'Europe/London'});
 assert.equal(result?.draft?.goal,null);
 assert.equal(result?.draft?.waitingFor,'goal');
 assert.match(result?.summary??'',/What exact study goal or unfinished commitment/);
});

test('a due date added to a later next-step reply is retained and disclosed without mistaking weekly cadence for a deadline',()=>{
 const initial=accountabilitySetupFromTurn('Track my study goal: Review the thesis.',null,{timeZone:'Europe/London'});
 const next=accountabilitySetupFromTurn('Email my supervisor by next week',{accountabilitySetup:initial?.draft??null});
 assert.equal(next?.draft?.nextStep,'Email my supervisor by next week');
 assert.equal(next?.draft?.oneOffDueDateMentioned,true);
 assert.match(next?.summary??'',/does not schedule a one-off deadline or reminder/);

 const cadence=accountabilitySetupFromTurn('weekly on Friday at 16:30',{accountabilitySetup:next?.draft??null});
 assert.equal(cadence?.draft?.oneOffDueDateMentioned,true);
 assert.equal(cadence?.draft?.cadence?.type,'weekly');
 assert.equal(cadence?.draft?.cadence?.weekday,5);
});

test('a due date added while correcting the review appears in the final review notice',()=>{
 const initial=accountabilitySetupFromTurn('Track my study goal: Review the thesis.',null,{timeZone:'Europe/London'});
 const next=accountabilitySetupFromTurn('Email my supervisor',{accountabilitySetup:initial?.draft??null});
 const cadence=accountabilitySetupFromTurn('weekly on Friday at 16:30',{accountabilitySetup:next?.draft??null});
 const zone=accountabilitySetupFromTurn('Europe/London',{accountabilitySetup:cadence?.draft??null});
 const review=accountabilitySetupFromTurn('gentle',{accountabilitySetup:zone?.draft??null});
 const corrected=accountabilitySetupFromTurn('Please set the goal title exactly to: Submit the thesis by next week',{accountabilitySetup:review?.draft??null});
 assert.equal(corrected?.draft?.goal,'Submit the thesis by next week');
 assert.equal(corrected?.draft?.oneOffDueDateMentioned,true);
 assert.match(corrected?.summary??'',/This setup schedules recurring check-ins only/);
});

test('a deadline does not become an automatic one-off schedule or skip review and confirmation',()=>{
 const initial=accountabilitySetupFromTurn('I have an unfinished commitment to submit my essay tomorrow.',null,{timeZone:'Europe/London'});
 assert.equal(initial?.draft?.goal,'submit my essay tomorrow');
 assert.equal(initial?.draft?.cadence,null);
 assert.equal(initial?.draft?.waitingFor,'nextStep');
 assert.match(initial?.summary??'',/does not schedule a one-off deadline or reminder/);

 const next=accountabilitySetupFromTurn('Check the essay requirements',{accountabilitySetup:initial?.draft??null});
 const cadence=accountabilitySetupFromTurn('weekly on Tuesday at 16:30',{accountabilitySetup:next?.draft??null});
 const zone=accountabilitySetupFromTurn('Europe/London',{accountabilitySetup:cadence?.draft??null});
 const review=accountabilitySetupFromTurn('gentle',{accountabilitySetup:zone?.draft??null});
 assert.equal(review?.draft?.waitingFor,'confirmation');
 assert.match(review?.summary??'',/Nothing has been saved or scheduled yet/);
 assert.match(review?.summary??'',/This setup schedules recurring check-ins only/);
 assert.equal(accountabilityGoalInput(review!.draft!).title,'submit my essay tomorrow');
 assert.equal(accountabilityGoalInput(review!.draft!).schedule?.type,'weekly');
 assert.equal(accountabilitySetupFromTurn('yes',{accountabilitySetup:review?.draft??null})?.kind,'reply');
 assert.equal(accountabilitySetupFromTurn('confirm goal',{accountabilitySetup:review?.draft??null})?.kind,'confirm');
});


test('free-form personal goals require an explicit check-in request, one clear recurring time and reviewable tone',()=>{
 const initial=accountabilitySetupFromTurn('Can you help me stay consistent with my workouts? Check in every day at 7pm. Be more direct.',null,{timeZone:'Europe/London'});
 assert.equal(initial?.draft?.goal,'my workouts');assert.equal(initial?.draft?.tone,'direct');assert.deepEqual(initial?.draft?.cadence,{type:'daily',time:'19:00'});
 const ready=accountabilitySetupFromTurn('Lay out my trainers',{accountabilitySetup:initial?.draft});
 assert.equal(ready?.draft?.waitingFor,'confirmation');
 const edited=accountabilitySetupFromTurn('Please be gentler',{accountabilitySetup:ready?.draft});
 assert.equal(edited?.draft?.tone,'gentle');assert.equal(edited?.kind,'reply');
 assert.equal(accountabilitySetupFromTurn('I want to get back into running.',null),null);
 assert.equal(accountabilitySetupFromTurn('Explain “can you help me stay consistent with my workouts”',null),null);
 const unclear=accountabilitySetupFromTurn('Hold me accountable for revision. Check in every Tuesday at 6pm or Thursday at 8pm.',null);
 assert.equal(unclear?.draft?.cadence,null);
});
