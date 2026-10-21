import test from 'node:test';
import assert from 'node:assert/strict';
import {findActionContinuation,type ActionTurn} from '../lib/oron/action-continuation.ts';
import {completePendingCalendarEndTime} from '../lib/oron/action-preparation.ts';

test('a restaurant lookup preserves a pending new calendar event through its later end-time answer',()=>{
 const request='Schedule event "Bede <> Maxx" for 11pm today';
 const pending={calendarId:'primary',title:'Bede <> Maxx',start:'2026-10-21T22:00:00.000Z',timeZone:'Europe/London',description:'',location:''};
 const lookup='Yes but find the Yakiniku location on Google first, and confirm it is the restaurant I mean';
 const initial:ActionTurn[]=[
  {role:'user',content:request},
  {role:'assistant',content:{summary:'What time should it end?'},completion:{status:'needs_input'},actionIntent:{request,status:'needs_input',pendingCalendarAction:pending}},
 ];
 const research=findActionContinuation(initial,lookup);
 assert.equal(research?.kind,'research');
 assert.deepEqual(research?.pendingCalendarAction,pending);
 assert.equal(research?.actionId,undefined);

 const afterResearch:ActionTurn[]=[...initial,
  {role:'user',content:lookup},
  {role:'assistant',content:{summary:'I found one likely match. Is that the one?'},completion:{status:'needs_input'},actionIntent:{request,status:'needs_input',pendingCalendarAction:research!.pendingCalendarAction}},
 ];
 const endTime=findActionContinuation(afterResearch,'12am');
 assert.equal(endTime?.kind,'clarification');
 assert.deepEqual(endTime?.pendingCalendarAction,pending);
 const proposal=completePendingCalendarEndTime(endTime!.pendingCalendarAction!,'12am');
 assert.equal(proposal.clarification,null);
 assert.deepEqual(proposal.payload,{kind:'calendar',calendarId:'primary',title:'Bede <> Maxx',start:'2026-10-21T22:00:00.000Z',end:'2026-10-21T23:00:00.000Z',timeZone:'Europe/London',description:'',location:''});
});

test('a bare location search continues both incomplete and drafted calendar flows',()=>{
 const lookup='Find the Yakiniku location on Google first';
 const pending={calendarId:'primary',title:'Bede <> Maxx',start:'2026-10-21T22:00:00.000Z',timeZone:'Europe/London',description:'',location:''};
 const newEvent:ActionTurn[]=[
  {role:'user',content:'Schedule event "Bede <> Maxx" for 11pm today'},
  {role:'assistant',content:{summary:'What time should it end?'},completion:{status:'needs_input'},actionIntent:{request:'Schedule event "Bede <> Maxx" for 11pm today',status:'needs_input',pendingCalendarAction:pending}},
 ];
 const newEventResearch=findActionContinuation(newEvent,lookup);
 assert.equal(newEventResearch?.kind,'research');
 assert.deepEqual(newEventResearch?.pendingCalendarAction,pending);

 const updateRequest='Change my dinner time with Kassandra to 5:30pm and set the location to Yakiniku';
 const draftedUpdate:ActionTurn[]=[
  {role:'user',content:updateRequest},
  {role:'assistant',content:{summary:'Draft ready for review.'},completion:{status:'approval_required'},actionIntent:{request:updateRequest,status:'drafted',actionId:'calendar-draft-1'},actionIds:['calendar-draft-1']},
 ];
 const updateResearch=findActionContinuation(draftedUpdate,lookup);
 assert.equal(updateResearch?.kind,'research');
 assert.equal(updateResearch?.actionId,'calendar-draft-1');
});

test('a retry to search the web recovers the pending event after an unrelated assistant disambiguation',()=>{
 const request='Schedule event "Bede <> Maxx" for 11pm today';
 const pending={calendarId:'primary',title:'Bede <> Maxx',start:'2026-10-21T22:00:00.000Z',timeZone:'Europe/London',description:'',location:''};
 const turns:ActionTurn[]=[
  {role:'user',content:request},
  {role:'assistant',content:{summary:'What time should it end?'},completion:{status:'needs_input'},actionIntent:{request,status:'needs_input',pendingCalendarAction:pending}},
  {role:'user',content:'Find the Yakiniku location on Google first'},
  {role:'assistant',content:{summary:'I found a few matching Notion pages.'},completion:{status:'needs_input'}},
 ];
 const research=findActionContinuation(turns,'Go on the web and find it');
 assert.equal(research?.kind,'research');
 assert.deepEqual(research?.pendingCalendarAction,pending);
});
