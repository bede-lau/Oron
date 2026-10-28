import test from 'node:test';
import assert from 'node:assert/strict';
import {ask,ownerActions,venueFixture,bookingArgs,venueWebResult} from './calendar-venue-harness.ts';

type TestContext={after:(fn:()=>void)=>void};
async function pendingPier39Candidate(context:TestContext){
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const candidate={name:'Pier 39',address:'The Embarcadero, San Francisco, CA 94133',url:'https://pier39.com/'};
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Pier 39'),contextMode:'continue_event'});
 fixture.webResults.push(venueWebResult(candidate));fixture.selections.push({status:'found',...candidate,question:null});
 const lookup=await ask('owner','Find Pier 39 and append its address to location',false,undefined,'venue-conversation');
 assert.equal(lookup.completion.status,'needs_input');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.mode,'confirm');
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 return {fixture,action,candidate};
}

test('natural venue confirmation preserves the 11am London slot and applies the verified Pier 39 location',async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 const seeded=await fixture.seedDraft();
 const action=await ownerActions().edit('owner',seeded.id,seeded.revision,{
  ...seeded.payload,
  start:'2026-10-29T11:00:00.000Z',
  end:'2026-10-29T12:00:00.000Z',
 });
 const candidate={name:'Pier 39',address:'The Embarcadero, San Francisco, CA 94133',url:'https://pier39.com/'};

 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Pier 39'),contextMode:'continue_event'});
 fixture.webResults.push(venueWebResult(candidate));
 fixture.selections.push({status:'found',...candidate,question:null});
 const lookup=await ask('owner','Find Pier 39 and append its address to location',false,undefined,'venue-conversation');
 assert.equal(lookup.completion.status,'needs_input');
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload,'venue research must leave the draft unchanged until confirmation');
 const pending=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(pending.mode,'confirm');
 assert.equal(pending.actionId,action.id);

 fixture.enqueue('reply_directly',{reply:'Added Pier 39 to the draft'});
 const confirmed=await ask('owner','Yes, that is the right venue.',false,undefined,'venue-conversation');
 assert.equal(confirmed.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.status,'draft');
 assert.equal(updated.revision,action.revision+1);
 assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind!=='calendar')throw new Error('Expected a calendar draft');
 assert.equal(updated.payload.start,'2026-10-29T11:00:00.000Z','11am Europe/London on 29 October 2026 is 11am UTC');
 assert.equal(updated.payload.end,'2026-10-29T12:00:00.000Z');
 assert.equal(updated.payload.timeZone,'Europe/London');
 assert.equal(updated.payload.location,`${candidate.name}, ${candidate.address}`);
 assert.equal(fixture.requests.some(request=>request.url.includes('www.googleapis.com')&&request.method!=='GET'),false,'confirmation must not write to Google Calendar');
});

for(const phrase of ['No, that is not the right venue','yes but not that one'])test(`venue response “${phrase}” does not apply the pending candidate`,async context=>{
 const {fixture,action}=await pendingPier39Candidate(context);
 fixture.enqueue('reply_directly',{reply:'Which venue should I use instead?'});
 const response=await ask('owner',phrase,false,undefined,'venue-conversation');
 const unchanged=await ownerActions().get('owner',action.id);
 assert.notEqual(response.completion.status,'approval_required');
 assert.equal(unchanged.status,'draft');
 assert.equal(unchanged.revision,action.revision);
 assert.deepEqual(unchanged.payload,action.payload,'a rejection or qualified answer must not apply the candidate');
 assert.equal(fixture.requests.some(request=>request.url.includes('www.googleapis.com')&&request.method!=='GET'),false);
});

test('“yes please” confirms the pending venue candidate',async context=>{
 const {fixture,action,candidate}=await pendingPier39Candidate(context);
 fixture.enqueue('reply_directly',{reply:'Added Pier 39 to the draft'});
 const response=await ask('owner','yes please',false,undefined,'venue-conversation');
 assert.equal(response.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.status,'draft');assert.equal(updated.revision,action.revision+1);
 assert.deepEqual(updated.payload,{...action.payload,location:`${candidate.name}, ${candidate.address}`});
 assert.equal(fixture.requests.some(request=>request.url.includes('www.googleapis.com')&&request.method!=='GET'),false);
});
