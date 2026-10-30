import test from 'node:test';
import assert from 'node:assert/strict';
import {ask,ownerActions,venueFixture,bookingArgs,venueWebResult} from './calendar-venue-harness.ts';

test('a bare city narrows only the validated venue query and keeps the same draft pending confirmation',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office'),contextMode:'continue_event'});
 fixture.selections.push({status:'needs_branch',name:null,address:null,url:null,question:'Which branch?' });
 const first=await ask('owner','Find Acme office and append its address to location',false,undefined,'venue-conversation');
 assert.equal(first.completion.status,'needs_input');
 const pending=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(pending.status,'needs_branch');assert.equal(pending.actionId,action.id);assert.equal(pending.revision,action.revision);
 assert.equal(pending.query,'Acme office');
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);

 const branch={name:'Acme office London Strand',address:'Strand, London',url:'https://acme.example/strand'};
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office London'),contextMode:'continue_event'});
 fixture.webResults.push(venueWebResult(branch));fixture.selections.push({status:'found',...branch,question:null});
 const second=await ask('owner','in London',false,undefined,'venue-conversation');
 assert.equal(second.completion.status,'needs_input');assert.deepEqual(second.actionIds,[action.id]);
 const research=fixture.models.filter(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')).at(-1);
 assert.ok(research);assert.match(String(research.input),/Acme office London/,`reply=${JSON.stringify(second.reply)} route=${JSON.stringify(second.route)}`);
 assert.doesNotMatch(String(research.input),/Synthetic appointment|Keep exact notes|2026-10-29|10:00|Jordan Lee/);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 const candidateState=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(candidateState.actionId,action.id);assert.equal(candidateState.revision,action.revision);
 assert.equal(candidateState.mode,'confirm');assert.ok(candidateState.candidate);

 fixture.enqueue('reply_directly',{reply:'Confirmed'});
 const confirmed=await ask('owner','yes',false,undefined,'venue-conversation');
 assert.equal(confirmed.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.revision,action.revision+1);assert.equal(updated.status,'draft');
 assert.deepEqual(updated.payload,{...action.payload,location:`${branch.name}, ${branch.address}`});
});

for(const reply of ['no','thanks','Jordan Lee'])test(`short reply ${reply} does not search or change a pending draft`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office'),contextMode:'continue_event'});
 fixture.selections.push({status:'needs_branch',name:null,address:null,url:null,question:'Which branch?' });
 await ask('owner','Find Acme office and append its address to location',false,undefined,'venue-conversation');
 const before=await ownerActions().get('owner',action.id);
  const searchesBefore=fixture.models.filter(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which Acme office location should I check?'});
 const answer=await ask('owner',reply,false,undefined,'venue-conversation');
 assert.deepEqual(await ownerActions().get('owner',action.id),before,`${reply} must not mutate the draft`);
 assert.equal(fixture.models.filter(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')).length,searchesBefore,`${reply} must not search`);
 assert.doesNotMatch(JSON.stringify(answer.reply),/Synthetic appointment|Keep exact notes|2026-10-29|10:00|Jordan Lee/);
});

test('bare city cannot revise a stale draft after its revision changes',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office'),contextMode:'continue_event'});
 fixture.selections.push({status:'needs_branch',name:null,address:null,url:null,question:'Which branch?' });
 await ask('owner','Find Acme office and append its address to location',false,undefined,'venue-conversation');
 const searchesBefore=fixture.models.filter(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')).length;
 const manual={...action.payload,location:'Owner entered location'};
 await ownerActions().edit('owner',action.id,action.revision,manual);
 const revision=await ownerActions().get('owner',action.id);
 fixture.enqueue('reply_directly',{reply:'That draft changed, so I left it alone'});
 const answer=await ask('owner','London',false,undefined,'venue-conversation');
 assert.deepEqual(await ownerActions().get('owner',action.id),revision);
 assert.equal(fixture.models.filter(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')).length,searchesBefore);
 assert.doesNotMatch(JSON.stringify(answer.reply),/Owner entered location|Keep exact notes|Synthetic appointment/);
});

test('a new event does not inherit a previous draft location lookup',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const old=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),title:'Separate synthetic meeting'});
 const created=await ask('owner','Add another event tomorrow at 10am called "Separate synthetic meeting"',false,undefined,'venue-conversation');
 assert.equal(created.completion.status,'approval_required');assert.equal(created.actionIds.length,1);
 const next=await ownerActions().get('owner',created.actionIds[0]);
 assert.notEqual(next.id,old.id);assert.deepEqual((await ownerActions().get('owner',old.id)).payload,old.payload);
 assert.equal(fixture.models.some(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')),false);
 assert.equal(fixture.assistant()!.actionIntent?.pendingLocationLookup,undefined);
});

