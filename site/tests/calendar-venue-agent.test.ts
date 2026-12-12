import test from 'node:test';
import assert from 'node:assert/strict';
import type {Data} from '../lib/oron/store.ts';
import {ask,ownerActions,venueFixture,bookingArgs,candidate,venueWebResult,seal} from './calendar-venue-harness.ts';
const {canEditVenue,publicVenueQuery,safeVenueUrl,readLocationLookup,locationLookupRequested,locationLookupFromTurns}=await import('../lib/oron/calendar-venue.ts');
const {eventFieldsFromArgs,emptyEventState,mergeEventState,readPendingEvent}=await import('../lib/oron/calendar-event-state.ts');
async function confirmVenue(fixture:ReturnType<typeof venueFixture>,conversationId='venue-conversation',choice='yes'){
 fixture.enqueue('reply_directly',{reply:'Confirmed'});
 return ask('owner',choice,false,undefined,conversationId);
}
async function withGoogleProfile<T>(run:()=>Promise<T>,email='owner@example.test'):Promise<T>{
 const original=globalThis.fetch;
 globalThis.fetch=async(input,init)=>new URL(String(input)).hostname==='gmail.googleapis.com'?Response.json({emailAddress:email}):original(input,init);
 try{return await run();}
 finally{globalThis.fetch=original;}
}
async function inspectVenueAction(actionId:string,revision:number){return withGoogleProfile(()=>ownerActions().inspect('owner',actionId,revision));}

test('typed router venue keywords stay separate from unverified event location',()=>{
 const fields=eventFieldsFromArgs({...bookingArgs(),location:'Unverified guess'});
 assert.equal(fields.location,undefined);
 assert.equal(fields.venueSearchQuery,'strand campus KCL');
 const state=mergeEventState(emptyEventState('Europe/London'),fields);
 assert.equal(readPendingEvent(state)?.venueSearchQuery,'strand campus KCL');
});

test('exact stale-agenda, description, correction and Google sequence revises only its unapproved draft',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const turns=[
  {message:'Description have the location at strand campus KCL',tool:'prepare_calendar_booking',args:{...bookingArgs(),contextMode:'continue_event'},unavailable:true},
  {message:'No I meant find the location for strand campus for the calendar then add it to location',tool:'prepare_calendar_booking',args:{...bookingArgs(),contextMode:'continue_event'},unavailable:true},
  {message:'Go on google and find it',tool:'search_public_web',args:{query:'strand campus KCL'},unavailable:false},
 ];
 for(const turn of turns){
  fixture.enqueue(turn.tool,turn.args);
  if(turn.unavailable)fixture.webResults.push({error:503});
  const answer=await ask('owner',turn.message,false,undefined,'venue-conversation');
  assert.doesNotMatch(JSON.stringify(answer.reply),/STALE|October 27|Oct 27/);
  assert.deepEqual(answer.actionIds,[action.id]);
  assert.equal(answer.route.web,true);
  const state=fixture.assistant()!.actionIntent.pendingLocationLookup;
  assert.equal(state.actionId,action.id);assert.equal(state.revision,action.revision);
  assert.equal(state.query,'strand campus KCL');
 }
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 await confirmVenue(fixture);
 const current=await ownerActions().get('owner',action.id);
 assert.deepEqual(current.payload,{...action.payload,location:`${candidate.name}, ${candidate.address}`});
 assert.equal(current.status,'draft');assert.equal(current.revision,action.revision+1);
 const web=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search'));
 assert.equal(web.length,3,'explicit Google uses the actual existing public research pipeline with UI web off');
 for(const request of web){assert.match(String(request.input),/strand campus KCL/);assert.doesNotMatch(String(request.input),/Synthetic|appointment|2026|October|Barbara|10am/);}
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

for(const kind of ['calendar','calendar-update'] as const)test(`find-and-append works for an existing ${kind} draft with exact revision fencing`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft(kind);
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const answer=await ask('owner','Find the address for strand campus KCL and add it to the location',false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 assert.equal((await confirmVenue(fixture)).completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.deepEqual(updated.payload,{...action.payload,location:`${candidate.name}, ${candidate.address}`});
 assert.equal(updated.revision,action.revision+1);assert.equal(updated.status,'draft');
 assert.equal(canEditVenue({...updated,status:'approved'},'venue-conversation'),false);
 assert.equal(canEditVenue(updated,'venue-conversation',{...fixture.assistant()!.actionIntent.pendingLocationLookup,revision:action.revision}),false);
});

test('new sparse-keyword booking composes booking and public research without inheriting an old draft',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const old=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),title:'Separate synthetic meeting'});
 const answer=await ask('owner','Add another event for 10am tomorrow called "Separate synthetic meeting" at strand campus KCL for 1 hour',false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');assert.notEqual(answer.actionIds[0],old.id);
 const pending=await ownerActions().get('owner',answer.actionIds[0]);assert.equal(pending.payload.kind,'calendar');if(pending.payload.kind==='calendar')assert.equal(pending.payload.location,'');
 await confirmVenue(fixture);
 const current=await ownerActions().get('owner',answer.actionIds[0]);
 assert.equal(current.payload.kind,'calendar');
 if(current.payload.kind==='calendar'){assert.equal(current.payload.title,'Separate synthetic meeting');assert.equal(current.payload.description,'');assert.equal(current.payload.location,`${candidate.name}, ${candidate.address}`);}
 assert.deepEqual((await ownerActions().get('owner',old.id)).payload,old.payload);
});

test('a search-selected combined booking is routed back to the production booking tool',async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 fixture.enqueue('search_public_web',{query:'strand campus KCL'});fixture.enqueue('prepare_calendar_booking',bookingArgs());
 const answer=await ask('owner','Add an event for 10am tomorrow called "Synthetic appointment" at strand campus KCL for 1 hour');
 assert.equal(answer.completion.status,'needs_input');assert.equal(answer.actionIds.length,1);
 const confirmation=await confirmVenue(fixture,answer.conversation.id);
 assert.equal(confirmation.completion.status,'approval_required');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{name:string})=>tool.name==='prepare_calendar_booking')).length,2);
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{name:string})=>tool.name==='continue_calendar_venue_review')).length,1);
});

test('a sparse venue query survives missing booking details when the next human turn and router omit the venue',async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),title:null,date:null,startTime:null,durationMinutes:null});
 const initial=await ask('owner','Create a calendar event at strand campus KCL');
 assert.equal(initial.completion.status,'needs_input');assert.equal(fixture.assistant()!.booking.venueSearchQuery,'strand campus KCL');
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),contextMode:'continue_event'});
 const completed=await ask('owner','Call it "Synthetic appointment" tomorrow at 10am for 1 hour',false,undefined,initial.conversation.id);
 assert.equal(completed.completion.status,'needs_input');
 assert.equal((await confirmVenue(fixture,initial.conversation.id)).completion.status,'approval_required');
 const action=await ownerActions().get('owner',completed.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');
 if(action.payload.kind==='calendar')assert.equal(action.payload.location,`${candidate.name}, ${candidate.address}`);
 const web=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search'));
 assert.equal(web.length,1);assert.doesNotMatch(String(web[0].input),/Synthetic|appointment|10am/);
});

test('ambiguity retains public query and draft identity through a branch answer',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office'),contextMode:'continue_event'});
 fixture.selections.push({status:'needs_branch',name:null,address:null,url:null,question:'Which branch?'});
 const first=await ask('owner','Find Acme office and append the address to location',false,undefined,'venue-conversation');
 assert.equal(first.completion.status,'needs_input');assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.status,'needs_branch');
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('London Strand'),contextMode:'new_event'});
 const acme={name:'Acme office London Strand',address:'Strand, London',url:'https://acme.example/strand'};
 fixture.webResults.push(venueWebResult(acme));fixture.selections.push({status:'found',...acme,question:null});
 const second=await ask('owner','in London Strand',false,undefined,'venue-conversation');
 assert.equal(second.completion.status,'needs_input');assert.equal(second.actionIds[0],action.id);
 await confirmVenue(fixture);
 assert.match(fixture.assistant()!.actionIntent.pendingLocationLookup.query,/Acme office London Strand/);
});

for(const restriction of ['strict','selected'] as const)test(`${restriction} web scope blocks lookup even after an explicit Google request`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const answer=await ask('owner','Go on google and find the strand campus KCL location',false,restriction==='selected'?[]:undefined,'venue-conversation',restriction==='strict'?{allowAutoWeb:false}:{});
 assert.equal(fixture.models.some(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')),false);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
  assert.doesNotMatch(JSON.stringify(answer.reply),/Added the verified/);
  assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.actionId,action.id);
});

test('explicit venue confirmation stays unchanged until yes, and repeats do not create revisions',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const first=await ask('owner','Find strand campus KCL and confirm the venue with me first',false,undefined,'venue-conversation');
 assert.equal(first.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 assert.ok(fixture.assistant()!.actionIntent.pendingLocationLookup.candidate);
 fixture.enqueue('reply_directly',{reply:'ok'});
 await ask('owner','yes, that’s right',false,undefined,'venue-conversation');
 assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision+1);
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 await ask('owner','Find strand campus KCL again and append the location',false,undefined,'venue-conversation');
 assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision+1);
});

test('status preserves a pending lookup, unrelated social text does not run it, and stale revisions stay unchanged',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});fixture.webResults.push({error:503});
 await ask('owner','Find strand campus KCL and append location',false,undefined,'venue-conversation');
 const count=fixture.models.length;
 fixture.enqueue('check_action_status',{request:'What is the status?'});
 await ask('owner','What is the status?',false,undefined,'venue-conversation');
 assert.equal(fixture.models.length,count+1);assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.actionId,action.id);
 await ownerActions().edit('owner',action.id,action.revision,{...action.payload,location:'Manual owner edit'});
 fixture.enqueue('search_public_web',{query:'strand campus KCL'});
 const stale=await ask('owner','Go on google and find it',false,undefined,'venue-conversation');
 assert.match(stale.reply.summary,/draft changed/);assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision+1);
 fixture.enqueue('reply_directly',{reply:'anytime'});
 await ask('owner','thanks',false,undefined,'venue-conversation');
 assert.equal(fixture.assistant()!.actionIntent,undefined);
});

test('no match and conflicting evidence preserve the event and typed lookup',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 for(const status of ['no_match','needs_area','needs_branch']){
  fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office'),contextMode:'continue_event'});
  fixture.selections.push({status,name:null,address:null,url:null,question:null});
  const answer=await ask('owner','Find Acme office and append the address to location',false,undefined,'venue-conversation');
  assert.equal(answer.completion.status,'needs_input');assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.status,status);
  assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 }
});

test('a city answer after no-match resumes venue lookup instead of reopening calendar details',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('British Consulate'),contextMode:'continue_event'});
 fixture.selections.push({status:'no_match',name:null,address:null,url:null,question:null});
 await ask('owner','Find British Consulate and add its address to location',false,undefined,'venue-conversation');
 const noMatch=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(noMatch.status,'no_match');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 assert.equal(locationLookupRequested('Cape Town',noMatch,undefined),true);
 assert.equal(locationLookupRequested('What is the status?',noMatch,undefined),false);
 assert.equal(locationLookupRequested('Add another event tomorrow',noMatch,undefined),false);
 assert.equal(locationLookupRequested('cancel',noMatch,undefined),false);
 assert.equal(locationLookupRequested('yes',noMatch,undefined),true,'existing retry wording remains routed through lookup handling');
 assert.equal(publicVenueQuery('yes','yes',action.payload.kind==='calendar'?action.payload.title:'','British Consulate','',true,'Create a calendar draft'),null,'retry wording cannot become a public query');
 const venue={name:'British Consulate Cape Town',address:'Cape Town, South Africa',url:'https://www.gov.za/consular/cape-town'};
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Cape Town'),contextMode:'continue_event'});
 fixture.webResults.push(venueWebResult(venue));fixture.selections.push({status:'found',...venue,question:null});
 const second=await ask('owner','in Cape Town',false,undefined,'venue-conversation');
 assert.equal(second.completion.status,'needs_input');assert.deepEqual(second.actionIds,[action.id]);
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.query,'British Consulate Cape Town');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.mode,'confirm');
 assert.match(second.reply.summary,/Is that the right one/);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload,'research must not change the draft before confirmation');
 const research=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).at(-1);
 assert.ok(research);assert.match(String(research.input),/British Consulate Cape Town/);
 assert.doesNotMatch(String(research.input),/Oron venue test|2026-11-05|11am|noon/);
 await confirmVenue(fixture);
 const updated=await ownerActions().get('owner',action.id);
 assert.deepEqual(updated.payload,{...action.payload,location:`${venue.name}, ${venue.address}`});
 assert.equal(updated.status,'draft');assert.equal(updated.revision,action.revision+1);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

test('unsupported addresses and hostile source URLs cannot revise the draft',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 for(const selected of [{...candidate,address:'Invented address'}, {...candidate,url:'https://127.0.0.1/admin'}, {...candidate,url:'https://other.example/unsupported'}]){
  fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});fixture.selections.push({status:'found',...selected,question:null});
  const answer=await ask('owner','Find strand campus KCL and append its address',false,undefined,'venue-conversation');
  assert.equal(answer.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 }
});

test('literal citation binding tolerates typographic apostrophes without combining different cited facts',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const official={...candidate,name:'Strand Campus, King’s College London'};
 fixture.webResults.push(venueWebResult(official));
 fixture.selections.push({status:'found',...official,name:"Strand Campus, King's College London",question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const answer=await ask('owner','Find strand campus KCL and append its address',false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision);
 await confirmVenue(fixture);
 const before=await ownerActions().get('owner',action.id);
 fixture.webResults.push(venueWebResult({name:'King’s contact office',address:official.address,url:'https://www.kcl.ac.uk/contactus'}));
 fixture.selections.push({status:'found',name:official.name,address:official.address,url:'https://www.kcl.ac.uk/contactus',question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const mixed=await ask('owner','Find strand campus KCL and append its address',false,undefined,'venue-conversation');
 assert.equal(mixed.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,before.payload);
});

test('public query privacy rejects titles, dates, whole turns and hostile URLs without a postcode heuristic',()=>{
 assert.equal(publicVenueQuery('strand campus KCL','Find strand campus KCL','Synthetic appointment'),'strand campus KCL');
 for(const query of ['Synthetic appointment strand campus','KCL 2026-10-29','KCL 10am','https://127.0.0.1','calendar description KCL','secret password'])assert.equal(publicVenueQuery(query,query,'Synthetic appointment'),null);
 assert.equal(publicVenueQuery('KCL Jo','Find KCL Jo','Jo <> Al'),null);
 assert.equal(publicVenueQuery('KCL Alex','Find KCL Alex','Synthetic appointment','','Confidential note for Alex'),null);
 assert.equal(publicVenueQuery('KCL\nStrand','KCL Strand','Synthetic appointment'),null);
 for(const url of ['https://localhost/','https://169.254.169.254/','https://[::1]/','https://user:pass@public.example/','https://public.example/login?token=secret','http://public.example/'])assert.equal(safeVenueUrl(url),null);
 assert.ok(safeVenueUrl(candidate.url));
 assert.equal(readLocationLookup({v:1,actionId:'synthetic',revision:1,query:'KCL',mode:'append',status:'pending',updatedAt:Date.now()-13*3600000}),null);
 assert.equal(locationLookupRequested('What is the weather?',null,undefined),false);
});

for(const venue of [
 {name:'Studio 54',address:'254 West 54th Street, New York, NY 10019',url:'https://studio54.com/visit'},
 {name:'Pier 39',address:'The Embarcadero, San Francisco, CA',url:'https://pier39.com/directions'},
])test(`router-omitted venue query searches numeric venue ${venue.name} but waits for confirmation`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),title:'Synthetic venue appointment'});
 fixture.webResults.push(venueWebResult(venue));fixture.selections.push({status:'found',...venue,question:null});
 const prompt=`Add a calendar event tomorrow at 10am called "Synthetic venue appointment" at ${venue.name}`;
 const found=await ask('owner',prompt);
 assert.equal(found.completion.status,'needs_input');assert.equal(found.actionIds.length,1);
 const action=await ownerActions().get('owner',found.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');if(action.payload.kind==='calendar')assert.equal(action.payload.location,'');
 const pending=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(pending.mode,'confirm');assert.equal(pending.status,'pending');assert.equal(pending.candidate.name,venue.name);
 assert.ok(fixture.models.some(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')));
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 const confirmed=await confirmVenue(fixture,found.conversation.id);
 assert.equal(confirmed.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.payload.kind,'calendar');if(updated.payload.kind==='calendar')assert.equal(updated.payload.location,`${venue.name}, ${venue.address}`);
 assert.equal(updated.revision,action.revision+1);assert.equal(updated.status,'draft');
});

for(const location of ['42 Market Road, Bristol','home'])test(`router-omitted venue query preserves literal private location ${location}`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),title:'Synthetic private venue appointment',location});
 const ownerLocation=location==='42 Market Road, Bristol'?`location at "${location}"`:`at ${location}`;
 const answer=await ask('owner',`Add a calendar event tomorrow at 10am called "Synthetic private venue appointment", ${ownerLocation}`);
 assert.equal(answer.completion.status,'approval_required');assert.equal(answer.actionIds.length,1);
 const action=await ownerActions().get('owner',answer.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');if(action.payload.kind==='calendar')assert.equal(action.payload.location,location);
 assert.equal(fixture.models.some(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')),false);
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup,undefined);
});

test('unquoted numeric street address is preserved exactly and is never searched',async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),title:'Synthetic private venue appointment',location:'42 Market Road, Bristol'});
 const answer=await ask('owner','Add a calendar event tomorrow at 10am called "Synthetic private venue appointment", location at 42 Market Road, Bristol');
 assert.equal(answer.completion.status,'approval_required');assert.equal(answer.actionIds.length,1);
 const action=await ownerActions().get('owner',answer.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');if(action.payload.kind==='calendar')assert.equal(action.payload.location,'42 Market Road, Bristol');
 assert.equal(fixture.models.some(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')),false);
});

test('a title-only Studio 54 mention cannot become the booking location',async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),title:'Studio 54',location:'Studio 54'});
 const answer=await ask('owner','Add a calendar event tomorrow at 10am called "Studio 54"');
 assert.equal(answer.completion.status,'approval_required');assert.equal(answer.actionIds.length,1);
 const action=await ownerActions().get('owner',answer.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');if(action.payload.kind==='calendar')assert.equal(action.payload.title,'Studio 54');
 if(action.payload.kind==='calendar')assert.equal(action.payload.location,'');
 assert.equal(fixture.models.some(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')),false);
});

test('an explicitly negated address cannot become the booking location',async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),title:'Synthetic private venue appointment',location:'42 Market Road, Bristol'});
 const answer=await ask('owner','Add a calendar event tomorrow at 10am called "Synthetic private venue appointment", but don’t use 42 Market Road, Bristol as the location');
 assert.equal(answer.completion.status,'approval_required');assert.equal(answer.actionIds.length,1);
 const action=await ownerActions().get('owner',answer.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');if(action.payload.kind==='calendar')assert.equal(action.payload.location,'');
 assert.equal(fixture.models.some(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')),false);
});

for(const negative of ['not at 42 Market Road, Bristol','anywhere except 42 Market Road, Bristol'])test(`a location described as ${negative} cannot be restored from the router`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),title:'Synthetic private venue appointment',location:'42 Market Road, Bristol'});
 const answer=await ask('owner',`Add a calendar event tomorrow at 10am called "Synthetic private venue appointment", but ${negative}`);
 assert.equal(answer.completion.status,'approval_required');assert.equal(answer.actionIds.length,1);
 const action=await ownerActions().get('owner',answer.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');if(action.payload.kind==='calendar')assert.equal(action.payload.location,'');
 assert.equal(fixture.models.some(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')),false);
});

test('legacy description and Google detours recover only the exact saved draft, never across a new booking or unrelated topic',()=>{
 const history=[{id:'synthetic-draft-turn',role:'assistant',actionIntent:{request:'Add an event at a public campus',status:'drafted',actionId:'synthetic-exact-draft'}},{role:'user',content:'Description have the location at the public campus'},{role:'assistant',content:{summary:'Open the draft'}},{role:'user',content:'No I meant find the location and add it to location'},{role:'assistant',content:{summary:'I need a source'}}];
 assert.equal(locationLookupFromTurns(history,'Go on google and find it')?.actionId,'synthetic-exact-draft');
 for(const content of ['What is the weather?','Add another event tomorrow called "Different private title" at another location'])assert.equal(locationLookupFromTurns([...history,{role:'user',content},{role:'assistant',content:{summary:'Another answer'}}],'Go on google and find it'),null);
});

test('public queries authorize only a public venue span, not participants or private project clauses',()=>{
 assert.equal(publicVenueQuery('Alex','Find Alex','Weekly sync'),null);
 assert.equal(publicVenueQuery('Alex','Find Alex','Weekly sync','Public campus'),null);
 for(const [human,unsafe] of [
  ['Find Strand Campus KCL for Jordan Lee','Strand Campus KCL Jordan Lee'],
  ['Find the KCL campus location with Alex','KCL campus Alex'],
  ['Find Acme office for project Nightjar','Acme office Nightjar'],
 ])assert.equal(publicVenueQuery(unsafe,human,'Weekly sync'),human.startsWith('Find Acme')?'Acme office':human.includes('KCL campus')?'KCL campus':'Strand Campus KCL');
 assert.equal(publicVenueQuery('Strand Campus KCL','Find Strand Campus KCL for Jordan Lee','Weekly sync','','Discuss Strand Campus'),'Strand Campus KCL');
 assert.equal(publicVenueQuery('Acme office London SW1A 1AA','Find the location for Acme office London SW1A 1AA with Jordan','Weekly sync'),null);
});

for(const tool of ['reply_directly','answer_with_context','prepare_calendar_booking'])test(`venue selection refuses an unoffered ${tool} call before public research`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const request='Find the location for Strand Campus KCL and append it to location';
 fixture.enqueueBound(tool);
 await assert.rejects(ask('owner',request,false,undefined,'venue-conversation'),/could not choose one tool/i);
 assert.equal(fixture.models.length,1);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
 const answer=await ask('owner',request,false,undefined,'venue-conversation');
 assert.equal(answer.actionIds[0],action.id);assert.equal(answer.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);await confirmVenue(fixture);
 assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision+1);
 assert.equal(fixture.models.filter(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')).length,1);
});

for(const suffix of ['for Jordan Lee','with Alex','for project Nightjar'])test(`untrusted router cannot leak a new private clause: ${suffix}`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(`Strand Campus KCL ${suffix.replace(/^(?:for|with) /,'')}`),contextMode:'continue_event'});
 const answer=await ask('owner',`Find Strand Campus KCL ${suffix} and append the location`,false,undefined,'venue-conversation');
 const research=fixture.models.filter(body=>body.tools?.some((item:{type:string})=>item.type==='web_search'));
 assert.equal(research.length,1);assert.match(String(research[0].input),/^Find public venue location candidates for these venue\/area keywords: strand campus KCL\n/);assert.doesNotMatch(String(research[0].input),/Jordan Lee|Alex|Nightjar/);assert.equal(answer.completion.status,'needs_input');await confirmVenue(fixture);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,{...action.payload,location:`${candidate.name}, ${candidate.address}`});
});

for(const detour of ['pausedEvent','calendarTask'])test(`typed ${detour} read skips exactly its paired question`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();const at=Date.now()-20000;
 const state={v:1,actionId:action.id,revision:action.revision,query:'Strand Campus KCL',mode:'append',status:'pending',updatedAt:Date.now()};
 fixture.insert('lookup-anchor','message',{conversationId:'venue-conversation',role:'assistant',actionIntent:{request:'Find Strand Campus KCL and append location',status:'needs_input',actionId:action.id,pendingLocationLookup:state}},at);
 fixture.insert('agenda-detour-user','message',{conversationId:'venue-conversation',role:'user',content:'What is on my agenda tomorrow?'},at+1);
 fixture.insert('agenda-detour-assistant','message',{conversationId:'venue-conversation',role:'assistant',content:{summary:'Synthetic agenda'},[detour]:detour==='pausedEvent'?{v:1,eventTurnId:'lookup-anchor'}:{v:1,pausedIntent:true},calendarAgenda:{date:'2026-10-29'}},at+2);
 fixture.enqueue('reply_directly',{reply:'No location available'});
 const answer=await ask('owner','Go on google and find it',false,undefined,'venue-conversation');
 assert.equal(answer.actionIds[0],action.id);assert.equal(answer.completion.status,'needs_input');await confirmVenue(fixture);
 assert.doesNotMatch(String(fixture.models.find(body=>body.tools?.some((item:{type:string})=>item.type==='web_search'))?.input),/agenda|2026-10-29/);
});

test('actual unpatched legacy refusals and wrong agenda reply recover the current normal draft',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();const at=Date.now()-20000;
 const history=[
  ['user','Description have the location at strand campus KCL'],['assistant','Open the edit draft, I cannot update it here'],
  ['user','No I meant find the location for strand campus for the calendar then add it to location'],['assistant','I need the official page to verify that'],
  ['user','Go on google and find it'],['assistant','I cannot retrieve your October 27 agenda'],
 ];
 history.forEach(([role,content],index)=>fixture.insert(`legacy-${index}`,'message',{conversationId:'venue-conversation',role,content:role==='assistant'?{summary:content}:content,...(index===5?{calendarAgenda:{date:'2026-10-27'}}:{})},at+index));
 fixture.enqueue('answer_with_context',{request:'Find the venue'});
 const answer=await ask('owner','Go on google and find it',false,undefined,'venue-conversation');
 assert.equal(answer.actionIds[0],action.id);assert.equal(answer.completion.status,'needs_input');await confirmVenue(fixture);
 assert.doesNotMatch(String(fixture.models.find(body=>body.tools?.some((item:{type:string})=>item.type==='web_search'))?.input),/agenda|October|Synthetic appointment/);
});

for(const status of ['approved','cancelled'])test(`ask cannot research or revise a ${status} action`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.sqlite.prepare("UPDATE records SET data=json_set(data,'$.status',?) WHERE id=?").run(status,action.id);
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const answer=await ask('owner','Find Strand Campus KCL and append the location',false,undefined,'venue-conversation');
 assert.match(answer.reply.summary,/draft changed/);assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision);
 assert.equal(fixture.models.some(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')),false);
});

test('competing cited addresses cannot be silently selected as one exact venue',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const first=venueWebResult(candidate),second=venueWebResult({...candidate,address:'Strand, Westminster, London',url:'https://www.kcl.ac.uk/visit/alternative'});
 fixture.webResults.push({output:[...first.output,...second.output]});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const answer=await ask('owner','Find Strand Campus KCL and append the location',false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
});

for(const failure of [false,true])test(`production receipts persist actual research stages and unknown costs, failure=${failure}`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();await fixture.seedDraft();
 if(failure)fixture.webResults.push({error:503});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const answer=await ask('owner','Find Strand Campus KCL and append the location',false,undefined,'venue-conversation');
 const saved=fixture.assistant()!,accounting=saved.venueResearch.accounting;
 assert.ok(accounting);assert.equal(accounting.costStatus,'unknown');assert.equal(accounting.costUsd,null);
 assert.ok(accounting.stages.some((stage:{stage:string;model:string})=>stage.stage==='public_research'&&stage.model==='gpt-6-sol'));
 if(!failure)assert.ok(accounting.stages.some((stage:{stage:string;model:string})=>stage.stage==='venue_selection'&&stage.model==='gpt-6-luna'));
 assert.notEqual(answer.route.estimatedMaxCostUsd,0);assert.notEqual(saved.model,'deterministic');assert.equal(saved.web,true);
 const outcomes=fixture.sqlite.prepare("SELECT data FROM records WHERE kind='task-outcome'").all().map(row=>JSON.parse(String(row.data)));
 assert.ok(outcomes.some(outcome=>outcome.observableResult?.modelAccounting?.costStatus==='unknown'));
});

test('a wrong agenda router slot cannot hijack an explicit current-draft Google request',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();const at=Date.now()-20000;
 fixture.insert('pending-google','message',{conversationId:'venue-conversation',role:'assistant',actionIntent:{request:'Find Strand Campus KCL and append location',status:'needs_input',actionId:action.id,pendingLocationLookup:{v:1,actionId:action.id,revision:action.revision,query:'Strand Campus KCL',mode:'append',status:'pending',updatedAt:Date.now()}}},at);
 fixture.enqueueBound('read_calendar_agenda',{request:'Show my agenda for October 27, 2026',date:'2026-10-27'});
 const request='Go on google and find it';
 await assert.rejects(ask('owner',request,false,undefined,'venue-conversation'),/could not choose one tool/i);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
 const answer=await ask('owner',request,false,undefined,'venue-conversation');
 assert.equal(answer.actionIds[0],action.id);assert.equal(answer.completion.status,'needs_input');await confirmVenue(fixture);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')),false);
});

for(const restriction of ['strict','selected'])test(`${restriction} typed pending lookup preserves exact state and makes only a selector call`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const state={v:1,actionId:action.id,revision:action.revision,query:'Strand Campus KCL',mode:'append',status:'needs_branch',updatedAt:Date.now()};
 fixture.insert('blocked-lookup','message',{conversationId:'venue-conversation',role:'assistant',actionIntent:{request:'Find the venue',status:'needs_input',actionId:action.id,pendingLocationLookup:state}},Date.now()-20000);
 await ask('owner','Go on google and find it',false,restriction==='selected'?[]:undefined,'venue-conversation',restriction==='strict'?{allowAutoWeb:false}:{});
 assert.equal(fixture.requests.length,1);assert.deepEqual(fixture.assistant()!.actionIntent.pendingLocationLookup,state);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 const accounting=fixture.assistant()!.venueResearch.accounting;
 assert.equal(accounting.costStatus,'unknown');
 assert.equal(accounting.searchCount,0);
 assert.deepEqual(accounting.stages.map((stage:{stage:string})=>stage.stage),['intent_dispatch']);
});

test('the full web receipt exposes stage usage, searches, failures and unknown costs',async()=>{
 const {venueReceiptRows}=await import('../lib/oron/venue-receipt.ts');
 const rows=venueReceiptRows({query:'Public campus',usedWeb:true,accounting:{v:1,stages:[{stage:'public_research',model:'gpt-6-sol',status:'failed',usage:null,searchCount:null,costUsd:null,costStatus:'unknown',limitation:'Unavailable'}],usageStatus:'unavailable',costStatus:'unknown',costUsd:null,searchCount:null,limitation:'Unknown is not zero'}});
 assert.ok(rows.some(row=>row.label==='Cost'&&row.value==='Unknown, not zero'));
 assert.ok(rows.some(row=>row.label==='public_research: gpt-6-sol'&&/failed; input tokens: unknown; output tokens: unknown; web searches: unknown/.test(row.value)));
 assert.ok(rows.some(row=>row.label==='Public venue query'&&row.value==='Public campus'));
});

test('known provider usage and search counts reach both saved answer and production outcome',async context=>{
 const fixture=venueFixture(context);await fixture.connect();await fixture.seedDraft();
 fixture.webResults.push({...venueWebResult(candidate),model:'gpt-6-sol',usage:{input_tokens:100,output_tokens:50}});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 await ask('owner','Find Strand Campus KCL and append location',false,undefined,'venue-conversation');
 const saved=fixture.assistant()!;
 assert.deepEqual(saved.usage,{input_tokens:110,output_tokens:60});assert.equal(saved.modelAccounting.usageStatus,'partial');assert.equal(saved.modelAccounting.searchCount,1);
 const outcomes=fixture.sqlite.prepare("SELECT data FROM records WHERE kind='task-outcome'").all().map(row=>JSON.parse(String(row.data)));
 assert.ok(outcomes.some(outcome=>outcome.usage?.input_tokens===110&&outcome.observableResult.modelAccounting.searchCount===1));
});

test('a real agenda read pauses a typed lookup and resumes it without ingesting the agenda',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.insert('typed-before-agenda','message',{conversationId:'venue-conversation',role:'assistant',actionIntent:{request:'Find Strand Campus KCL and append location',status:'needs_input',actionId:action.id,pendingLocationLookup:{v:1,actionId:action.id,revision:action.revision,query:'Strand Campus KCL',mode:'append',status:'pending',updatedAt:Date.now()}}},Date.now()-20000);
 fixture.enqueue('read_calendar_agenda',{request:'What is on my agenda tomorrow?'});
 const read=await ask('owner','What is on my agenda tomorrow?',false,undefined,'venue-conversation');
 assert.equal(read.route.reason,'calendar_agenda');assert.equal(fixture.assistant()!.pausedEvent.v,1);
 fixture.enqueue('reply_directly',{reply:'Not available'});
 const lookup=await ask('owner','Go on google and find it',false,undefined,'venue-conversation');
 assert.equal(lookup.actionIds[0],action.id);assert.equal(lookup.completion.status,'needs_input');await confirmVenue(fixture);
});

test('plain existing-draft lookup asks for confirmation and nonresearch replies keep their old accounting shape',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('reply_directly',{reply:'Not available'});
 const found=await ask('owner','Find the location for Strand Campus KCL',false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.mode,'confirm');
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 fixture.enqueue('reply_directly',{reply:'You are welcome'});
 await ask('owner','thanks',false,undefined,'venue-conversation');
 assert.equal(fixture.assistant()!.venueResearch,undefined);assert.equal(fixture.assistant()!.modelAccounting,undefined);
});

test('repeated venue lookup requests confirmation again without changing a known draft location',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 await ask('owner','Find Strand Campus KCL and append location',false,undefined,'venue-conversation');
 const before=await ownerActions().get('owner',action.id);
 fixture.enqueue('reply_directly',{reply:'Not available'});
 const retry=await ask('owner','Go on google and find it',false,undefined,'venue-conversation');
 assert.match(retry.reply.summary,/Is that the right one/);assert.doesNotMatch(retry.reply.summary,/Added the verified/i);
 assert.deepEqual(await ownerActions().get('owner',action.id),before);assert.ok(fixture.assistant()!.actionIntent.pendingLocationLookup.candidate);
});

for(const barrier of ['What is the weather?','Cancel that draft','Create a Notion page about the project'])test(`ask-level new-task barrier prevents location-context resurrection: ${barrier}`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.insert('barrier-user','message',{conversationId:'venue-conversation',role:'user',content:barrier},Date.now()-20000);
 fixture.insert('barrier-answer','message',{conversationId:'venue-conversation',role:'assistant',content:{summary:'Unrelated answer'}},Date.now()-19999);
 fixture.enqueue('reply_directly',{reply:'Which public venue should I check?'});
 const answer=await ask('owner','Go on google and find it',false,undefined,'venue-conversation');
 assert.equal(answer.actionIds.length,0);assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 assert.equal(fixture.models.some(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')),false);
});

test('public venue words shared with private draft details remain authorized by the explicit span',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 await ownerActions().edit('owner',action.id,action.revision,{...action.payload,description:'Discuss the Strand Campus plan'});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const answer=await ask('owner','Find the location for Strand Campus KCL and append it',false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');assert.ok(fixture.models.some(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')));await confirmVenue(fixture);
});

for(const human of ['Find location for Jordan Lee at Strand Campus KCL','Find Jordan Lee at Strand Campus KCL','Find Strand Campus KCL, Jordan Lee is joining','Find Strand Campus KCL. Jordan Lee is joining'])test(`participant prefix and punctuation clause cannot become public venue facts: ${human}`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const unsafe=human.includes(' at ')?'Jordan Lee at Strand Campus KCL':'Strand Campus KCL Jordan Lee';
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(unsafe),contextMode:'continue_event'});
 await ask('owner',human,false,undefined,'venue-conversation');
 const research=fixture.models.find(body=>body.tools?.some((item:{type:string})=>item.type==='web_search'));assert.ok(research);assert.match(String(research.input),/^Find public venue location candidates for these venue\/area keywords: strand campus KCL\n/);assert.doesNotMatch(String(research.input),/Jordan Lee/);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 assert.equal(publicVenueQuery(unsafe,human,'Weekly sync'),'Strand Campus KCL');
 assert.equal(publicVenueQuery('Strand Campus KCL',human,'Weekly sync'),'Strand Campus KCL');
});

test('pre-repair persisted word-bag queries are not treated as validated public spans',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.insert('old-unsafe-query','message',{conversationId:'venue-conversation',role:'assistant',actionIntent:{request:'Find location for Jordan Lee at Strand Campus KCL',status:'needs_input',actionId:action.id,pendingLocationLookup:{v:1,actionId:action.id,revision:action.revision,query:'Jordan Lee at Strand Campus KCL',mode:'append',status:'pending',updatedAt:Date.now()}}},Date.now()-20000);
 fixture.enqueue('reply_directly',{reply:'Not available'});
 await ask('owner','Go on google and find it',false,undefined,'venue-conversation');
 const research=fixture.models.find(body=>body.tools?.some((item:{type:string})=>item.type==='web_search'));assert.ok(research);assert.match(String(research.input),/^Find public venue location candidates for these venue\/area keywords: Strand Campus KCL\n/);assert.doesNotMatch(String(research.input),/Jordan Lee/);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
});

test('an ambiguous bare area answer never discloses a new person and retains the exact pending query',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const state={v:1,actionId:action.id,revision:action.revision,query:'Public office',mode:'append',status:'needs_branch',updatedAt:Date.now()};
 fixture.insert('public-area','message',{conversationId:'venue-conversation',role:'assistant',actionIntent:{request:'Find Public office and append location',status:'needs_input',actionId:action.id,pendingLocationLookup:state}},Date.now()-20000);
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Jordan Lee'),contextMode:'continue_event'});
 const answer=await ask('owner','Jordan Lee',false,undefined,'venue-conversation');
 assert.equal(fixture.models.some(body=>body.tools?.some((item:{type:string})=>item.type==='web_search')),false);
 assert.equal(answer.completion.status,'needs_input');assert.deepEqual(fixture.assistant()!.actionIntent.pendingLocationLookup,state);
});

for(const answer of ['in London','British Museum, London','British Museum in London'])test(`venue city refinement resumes from ${answer} without sharing private draft fields`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const privateTitle='Oron location smoke test for 24 November 2026 from 21:00 to 21:15 Europe/London at British Museum';
 const privateDescription='Private sync with Alice Chen';
 const edited=await ownerActions().edit('owner',action.id,action.revision,{...action.payload,title:privateTitle,description:privateDescription});
 const pending={v:1,actionId:action.id,revision:edited.revision,query:'British Museum',validatedPublicQuery:true,mode:'append',status:'no_match',updatedAt:Date.now()};
 const request='Find the address for British Museum and append it to location';
 fixture.insert('city-refinement-user','message',{conversationId:'venue-conversation',role:'user',content:request},Date.now()-2);
 fixture.insert('city-refinement-assistant','message',{conversationId:'venue-conversation',role:'assistant',content:{summary:'No matching public venue found'},completion:{status:'needs_input'},actionIntent:{request,status:'needs_input',actionId:action.id,pendingLocationLookup:pending},actionIds:[action.id]},Date.now()-1);
 const museum={name:'British Museum',address:'Great Russell Street, London, WC1B 3DG',url:'https://www.britishmuseum.org/visit'};
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('British Museum London'),contextMode:'continue_event'});
 fixture.webResults.push(venueWebResult(museum));fixture.selections.push({status:'found',...museum,question:null});
 const refined=await ask('owner',answer,false,undefined,'venue-conversation');
 assert.equal(refined.completion.status,'needs_input');
 assert.match(refined.reply.summary,/Is that the right one/);
 const publicSearch=fixture.models.filter(body=>body.tools?.some((item:Data)=>item.type==='web_search')).at(-1);
 assert.ok(publicSearch);assert.match(String(publicSearch.input),/British Museum London/);
 for(const privateField of [privateTitle,'Project Nightjar','Alice Chen','2026-10-29','10:00'])assert.equal(String(publicSearch.input).includes(privateField),false,`public search leaked ${privateField}`);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,edited.payload,'venue research must leave the exact draft unchanged until confirmation');
 await confirmVenue(fixture);
 const confirmed=await ownerActions().get('owner',action.id);
 assert.equal(confirmed.revision,edited.revision+1);assert.equal(confirmed.status,'draft');
 assert.deepEqual(confirmed.payload,{...edited.payload,location:`${museum.name}, ${museum.address}`});
});

for(const message of ['Search online for laptop reviews','Separately, search the web for the official NASA Artemis program overview.','What is the weather in Tokyo?'])test(`an unrelated public search does not resume a pending venue candidate: ${message}`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const privateTitle='Private planning Project Nightjar';
 const privateDescription='Alice Chen confidential appointment';
 const edited=await ownerActions().edit('owner',action.id,action.revision,{...action.payload,title:privateTitle,description:privateDescription});
 const options=[candidate,{name:'KCL Waterloo Campus',address:'London SE1 8WA',url:'https://www.kcl.ac.uk/visit/waterloo'}];
 const request='Find Strand Campus KCL and append its location';
 fixture.insert('candidate-user','message',{conversationId:'venue-conversation',role:'user',content:request},Date.now()-2);
 fixture.insert('candidate-assistant','message',{conversationId:'venue-conversation',role:'assistant',content:{summary:'Which location is right?'},completion:{status:'needs_input'},actionIntent:{request,status:'needs_input',actionId:action.id,pendingLocationLookup:{v:1,actionId:action.id,revision:edited.revision,query:'Strand Campus KCL',validatedPublicQuery:true,mode:'confirm',status:'pending',candidates:options,updatedAt:Date.now()}},actionIds:[action.id]},Date.now()-1);
 fixture.webResults.push(venueWebResult({name:'NASA Artemis',address:'Public program overview',url:'https://www.nasa.gov/humans-in-space/artemis/'}));
 const answer=await ask('owner',message,false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'evidence_ready');
 assert.match(answer.reply.summary,/NASA|laptop|public/i);
 const searches=fixture.models.filter(body=>body.tools?.some((item:Data)=>item.type==='web_search'));
 assert.equal(searches.length,1,'the current-message-only search runs once');
 assert.match(String(searches[0].input),message.startsWith('Separately')?/official NASA Artemis program overview/:message.includes('Tokyo')?/weather in Tokyo/:/laptop reviews/);
 for(const privateField of [privateTitle,'Project Nightjar','Alice Chen','2026-10-29','10:00',candidate.address,'Strand Campus KCL'])assert.equal(String(searches[0].input).includes(privateField),false,`independent public search leaked ${privateField}`);
 assert.equal(fixture.models.some(body=>body.text?.format?.name==='calendar_venue_resolution'),false,'independent search never enters venue selection');
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,edited.payload);

 fixture.enqueue('reply_directly',{reply:'Which location?' });
 const resumed=await ask('owner','first',false,undefined,'venue-conversation');
 assert.equal(resumed.completion.status,'approval_required');
 const selected=await ownerActions().get('owner',action.id);
 assert.equal(selected.revision,edited.revision+1);assert.equal(selected.status,'draft');
 assert.deepEqual(selected.payload,{...edited.payload,location:`${options[0].name}, ${options[0].address}`},'the pending candidate and exact draft survive the detour until an explicit branch choice');
});

test('a venue-address request stays in the pending venue choice instead of opening an unrelated search',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const options=[candidate,{name:'KCL Waterloo Campus',address:'London SE1 8WA',url:'https://www.kcl.ac.uk/visit/waterloo'}];
 const request='Find Strand Campus KCL and append its location';
 fixture.insert('address-venue-user','message',{conversationId:'venue-conversation',role:'user',content:request},Date.now()-2);
 fixture.insert('address-venue-assistant','message',{conversationId:'venue-conversation',role:'assistant',content:{summary:'Which location is right?'},completion:{status:'needs_input'},actionIntent:{request,status:'needs_input',actionId:action.id,pendingLocationLookup:{v:1,actionId:action.id,revision:action.revision,query:'Strand Campus KCL',validatedPublicQuery:true,mode:'confirm',status:'pending',candidates:options,updatedAt:Date.now()}},actionIds:[action.id]},Date.now()-1);
 await ask('owner','Search for the venue address',false,undefined,'venue-conversation');
 assert.match(fixture.assistant()!.content.summary,/Which one is right/);
 assert.equal(fixture.models.some(body=>body.tools?.some((item:Data)=>item.type==='web_search')),false);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 assert.deepEqual(fixture.assistant()!.actionIntent.pendingLocationLookup.candidates,options);
});

test('a pending venue choice does not intercept a model-selected Calendar agenda read',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const options=[candidate,{name:'KCL Waterloo Campus',address:'London SE1 8WA',url:'https://www.kcl.ac.uk/visit/waterloo'}];
 const request='Find Strand Campus KCL and append its location';
 fixture.insert('agenda-venue-user','message',{conversationId:'venue-conversation',role:'user',content:request},Date.now()-2);
 fixture.insert('agenda-venue-assistant','message',{conversationId:'venue-conversation',role:'assistant',content:{summary:'Which location is right?'},completion:{status:'needs_input'},actionIntent:{request,status:'needs_input',actionId:action.id,pendingLocationLookup:{v:1,actionId:action.id,revision:action.revision,query:'Strand Campus KCL',validatedPublicQuery:true,mode:'confirm',status:'pending',candidates:options,updatedAt:Date.now()}},actionIds:[action.id]},Date.now()-1);
 fixture.enqueue('read_calendar_agenda',{request:'What is on my agenda tomorrow?'});
 await ask('owner','What is on my agenda tomorrow?',false,undefined,'venue-conversation');
 assert.equal(fixture.models.some(body=>body.tools?.some((item:Data)=>item.type==='web_search')),false);
 assert.equal(fixture.models.some(body=>body.text?.format?.name==='calendar_venue_resolution'),false);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method==='GET'),true);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
});

for(const human of ['in London','London branch','in New York'])test(`explicit public area refinement works without classifying two-word names: ${human}`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const area=human==='in New York'?'New York':'London',venue={name:`Public office ${area}`,address:area,url:'https://public.example/office'};
 fixture.insert('explicit-area','message',{conversationId:'venue-conversation',role:'assistant',actionIntent:{request:'Find Public office and append location',status:'needs_input',actionId:action.id,pendingLocationLookup:{v:1,actionId:action.id,revision:action.revision,query:'Public office',mode:'append',status:'needs_branch',updatedAt:Date.now()}}},Date.now()-20000);
 fixture.enqueue('reply_directly',{reply:'Not available'});fixture.webResults.push(venueWebResult(venue));fixture.selections.push({status:'found',...venue,question:null});
 const answer=await ask('owner',human,false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');await confirmVenue(fixture);
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind==='calendar')assert.match(updated.payload.location||'',new RegExp(area));
});

test('expired or mismatched typed lookup state cannot fall back to an unfenced legacy anchor',()=>{
 const state={v:1,actionId:'draft',revision:1,query:'Public campus',mode:'append',status:'pending',updatedAt:Date.now()};
 for(const pending of [{...state,updatedAt:Date.now()-13*3600000},{...state,actionId:'other'}])assert.equal(locationLookupFromTurns([{role:'assistant',actionIntent:{request:'Find Public campus',actionId:'draft',status:'needs_input',pendingLocationLookup:pending}}],'Go on google and find it'),null);
});

test('a failed venue selection neither searches nor changes the draft, and the owner can retry',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 fixture.enqueueBound('router_http_error',{status:503});fixture.enqueueBound('router_http_error',{status:503});
 const request='Find location for Strand Campus KCL and append it';
 await assert.rejects(ask('owner',request,false,undefined,'venue-conversation'),/could not choose a tool/i);
 assert.equal(fixture.requests.length,2);
 assert.equal(fixture.models.some(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')),false);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
 const answer=await ask('owner',request,false,undefined,'venue-conversation');
 const accounting=fixture.assistant()!.modelAccounting;
 assert.equal(answer.completion.status,'needs_input');assert.equal(answer.actionIds[0],action.id);
 await confirmVenue(fixture);
 assert.equal(accounting.stages[0].stage,'intent_dispatch');assert.equal(accounting.stages[0].status,'completed');
 assert.ok(accounting.stages.some((stage:{stage:string})=>stage.stage==='public_research'));
});

function venueCandidatesResult(items:typeof candidate[]){
 const results=items.map(venueWebResult);
 return {output:[
  {type:'web_search_call',action:{sources:results.flatMap(result=>(result.output[0] as {action:{sources:{url:string}[]}}).action.sources)}},
  {type:'message',content:results.flatMap(result=>(result.output[1] as {content:unknown[]}).content)},
 ]};
}

test('single venue is shown first and only applied after explicit yes',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft('calendar-update');
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const found=await ask('owner','Find the location for Strand Campus KCL and append it',false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 assert.match(found.reply.summary,/Is that the right one/);assert.deepEqual(found.reply.sources.map(source=>source.url),[candidate.url]);
 const inspected=await inspectVenueAction(action.id,action.revision);
 assert.equal(inspected.revision,action.revision+1);assert.equal(inspected.status,'draft');assert.deepEqual(inspected.payload,action.payload);
 fixture.enqueue('reply_directly',{reply:'Got it'});
 const confirmed=await withGoogleProfile(()=>ask('owner','yes please',false,undefined,'venue-conversation'));
 assert.equal(confirmed.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.revision,action.revision+2);assert.equal(updated.status,'draft');
 assert.deepEqual(updated.payload,{...action.payload,location:`${candidate.name}, ${candidate.address}`});
 if(updated.payload.kind==='calendar-update')assert.deepEqual(updated.payload.previous,action.payload.kind==='calendar-update'?action.payload.previous:undefined);
 fixture.enqueue('reply_directly',{reply:'Address confirmed'});
 await ask('owner','use that address',false,undefined,'venue-conversation');
 assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision+2);
});

test('lookup-time payload digest allows pre-edited draft inspection but preserves owner fields',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft('calendar');
 const beforeLookup=await ownerActions().edit('owner',action.id,action.revision,{...action.payload,description:'Owner edit before venue lookup'});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Pier 39, San Francisco'),contextMode:'continue_event'});
 const pier={name:'Pier 39',address:'The Embarcadero, San Francisco, CA',url:'https://pier39.com/directions'};
 fixture.webResults.push(venueWebResult(pier));fixture.selections.push({status:'found',...pier,question:null});
 const found=await ask('owner','Find the address for Pier 39, San Francisco and add it to location',false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');assert.equal(found.actionIds[0],action.id);
 assert.equal((await ownerActions().get('owner',action.id)).revision,beforeLookup.revision);
 const pending=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(pending.revision,beforeLookup.revision);assert.match(pending.payloadHash,/^[a-f0-9]{64}$/);
 const inspected=await inspectVenueAction(action.id,beforeLookup.revision);
 assert.equal(inspected.revision,beforeLookup.revision+1);assert.deepEqual(inspected.payload,beforeLookup.payload);
 fixture.enqueue('reply_directly',{reply:'Confirmed'});
 const confirmed=await withGoogleProfile(()=>ask('owner','Yes please',false,undefined,'venue-conversation'));
 assert.equal(confirmed.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.revision,beforeLookup.revision+2);assert.equal(updated.status,'draft');
 assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind==='calendar'){assert.equal(updated.payload.description,'Owner edit before venue lookup');assert.equal(updated.payload.location,`${pier.name}, ${pier.address}`);}
});

test('a Google account rotation after draft inspection blocks venue confirmation',async context=>{
 const fixture=venueFixture(context);await fixture.connect();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Pier 39, San Francisco'),title:'Synthetic account rotation test'});
 const pier={name:'Pier 39',address:'The Embarcadero, San Francisco, CA',url:'https://pier39.com/directions'};
 fixture.webResults.push(venueWebResult(pier));fixture.selections.push({status:'found',...pier,question:null});
 const found=await ask('owner','Create a calendar event tomorrow at 10am called "Synthetic account rotation test" at Pier 39, San Francisco');
 assert.equal(found.completion.status,'needs_input');const action=await ownerActions().get('owner',found.actionIds[0]);
 assert.ok((action as typeof action&{lookupIdentity?:{field:string}}).lookupIdentity);
 const inspected=await inspectVenueAction(action.id,action.revision);assert.equal(inspected.revision,action.revision+1);
 const rotated=await seal('rotated-calendar-token','owner');
 const settingsRow=fixture.sqlite.prepare("SELECT value FROM keys WHERE key='settings:owner'").get() as {value:string};
 const settings=JSON.parse(settingsRow.value) as {googleAccessToken:string;googleConnectionId:string};
 settings.googleAccessToken=rotated;settings.googleConnectionId='rotated-calendar-connection';
 fixture.sqlite.prepare("UPDATE keys SET value=? WHERE key='settings:owner'").run(JSON.stringify(settings));
 fixture.enqueue('reply_directly',{reply:'That draft changed'});
 const confirmed=await withGoogleProfile(()=>ask('owner','Yes please',false,undefined,found.conversation.id),'rotated@example.test');
 assert.equal(confirmed.completion.status,'needs_input');assert.match(confirmed.reply.summary,/draft changed/i);
 const unchanged=await ownerActions().get('owner',action.id);
 assert.equal(unchanged.revision,action.revision+1);assert.equal(unchanged.payload.kind,'calendar');
 if(unchanged.payload.kind==='calendar')assert.equal(unchanged.payload.location,'');
});

test('editing and reverting a draft cannot pass the one-inspection revision fence',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft('calendar');
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Pier 39, San Francisco'),contextMode:'continue_event'});
 const pier={name:'Pier 39',address:'The Embarcadero, San Francisco, CA',url:'https://pier39.com/directions'};
 fixture.webResults.push(venueWebResult(pier));fixture.selections.push({status:'found',...pier,question:null});
 const found=await ask('owner','Find the address for Pier 39, San Francisco and add it to location',false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');
 const edited=await ownerActions().edit('owner',action.id,action.revision,{...action.payload,location:'Temporary owner edit'});
 const reverted=await ownerActions().edit('owner',action.id,edited.revision,action.payload);
 const inspected=await inspectVenueAction(action.id,reverted.revision);
 assert.equal(inspected.revision,action.revision+3);assert.deepEqual(inspected.payload,action.payload);
 fixture.enqueue('reply_directly',{reply:'That draft changed'});
 const confirmed=await withGoogleProfile(()=>ask('owner','Yes please',false,undefined,'venue-conversation'));
 assert.equal(confirmed.completion.status,'needs_input');assert.match(confirmed.reply.summary,/draft changed/i);
 const unchanged=await ownerActions().get('owner',action.id);
 assert.equal(unchanged.revision,action.revision+3);assert.equal(unchanged.payload.kind,'calendar');
 if(unchanged.payload.kind==='calendar')assert.equal(unchanged.payload.location,'');
});

test('bounded venue choices are displayed, bare yes and invalid choices do not edit, and a natural branch choice applies once',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft('calendar');
 const options=[
  {name:'Strand Campus London',address:'Strand, London, WC2R 2LS',url:'https://www.kcl.ac.uk/visit/strand-campus'},
  {name:'Strand Campus Norway',address:'Oslo, Norway',url:'https://www.kcl.ac.uk/visit/norway'},
 ];
 fixture.webResults.push(venueCandidatesResult(options));fixture.selections.push({status:'candidates',name:null,address:null,url:null,candidates:options,question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 const found=await ask('owner','Find the location for Strand Campus KCL and append it',false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 assert.deepEqual(found.reply.sections[0].items,options.map((item,index)=>`${index+1}. ${item.name}, ${item.address}`));
 assert.deepEqual(found.reply.sources.map(source=>source.url),options.map(item=>item.url));
 for(const answer of ['yes','no','third one','Nor']){
  fixture.enqueue('reply_directly',{reply:'Which one?'});
  await ask('owner',answer,false,undefined,'venue-conversation');
  assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
  assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.candidates.length,2);
 }
 fixture.enqueue('reply_directly',{reply:'Using the London one'});
 const selected=await ask('owner','London branch',false,undefined,'venue-conversation');
 assert.equal(selected.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.revision,action.revision+1);assert.equal(updated.status,'draft');
 assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind==='calendar'){
  assert.equal(updated.payload.title,action.payload.kind==='calendar'?action.payload.title:'');
  assert.equal(updated.payload.description,action.payload.kind==='calendar'?action.payload.description:'');
  assert.equal(updated.payload.location,`${options[0].name}, ${options[0].address}`);
 }
 fixture.enqueue('reply_directly',{reply:'Done'});
 await ask('owner','London branch',false,undefined,'venue-conversation');
 assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision+1);
});

test('multi-branch selection survives automatic draft inspection and edits that same draft once',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft('calendar');
 const options=[
  {name:'Pier 39 East Entrance',address:'The Embarcadero, San Francisco, CA',url:'https://pier39.com/directions/east'},
  {name:'Pier 39 West Entrance',address:'Beach Street, San Francisco, CA',url:'https://pier39.com/directions/west'},
 ];
 fixture.webResults.push(venueCandidatesResult(options));fixture.selections.push({status:'candidates',name:null,address:null,url:null,candidates:options,question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Pier 39, San Francisco'),contextMode:'continue_event'});
 const found=await ask('owner','Find the location for Pier 39, San Francisco and append it',false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');assert.equal(found.actionIds[0],action.id);
 assert.deepEqual(found.reply.sections[0].items,options.map((item,index)=>`${index+1}. ${item.name}, ${item.address}`));
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 const inspected=await inspectVenueAction(action.id,action.revision);
 assert.equal(inspected.revision,action.revision+1);assert.equal(inspected.status,'draft');assert.deepEqual(inspected.payload,action.payload);
 fixture.enqueue('reply_directly',{reply:'Using the first branch'});
 const first=await withGoogleProfile(()=>ask('owner','first one',false,undefined,'venue-conversation'));
 assert.equal(first.completion.status,'approval_required');assert.equal(first.actionIds[0],action.id);
 const afterFirst=await ownerActions().get('owner',action.id);
 assert.equal(afterFirst.revision,action.revision+2);assert.equal(afterFirst.status,'draft');assert.equal(afterFirst.payload.kind,'calendar');
 if(afterFirst.payload.kind==='calendar')assert.equal(afterFirst.payload.location,`${options[0].name}, ${options[0].address}`);
 const inspectedAgain=await inspectVenueAction(action.id,afterFirst.revision);
 assert.equal(inspectedAgain.revision,afterFirst.revision+1);assert.deepEqual(inspectedAgain.payload,afterFirst.payload);
 fixture.enqueue('reply_directly',{reply:'Using the second branch'});
 const second=await withGoogleProfile(()=>ask('owner','second one',false,undefined,'venue-conversation'));
 assert.equal(second.completion.status,'approval_required');assert.equal(second.actionIds[0],action.id);
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.revision,action.revision+4);assert.equal(updated.status,'draft');assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind==='calendar'){
  assert.equal(updated.payload.title,action.payload.kind==='calendar'?action.payload.title:'');
  assert.equal(updated.payload.description,action.payload.kind==='calendar'?action.payload.description:'');
  assert.equal(updated.payload.location,`${options[1].name}, ${options[1].address}`);
 }
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

test('stale candidate choices and unrelated private event details cannot change the draft',async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const options=[
  {name:'Strand Campus London',address:'Strand, London, WC2R 2LS',url:'https://www.kcl.ac.uk/visit/strand-campus'},
  {name:'Strand Campus Manchester',address:'Oxford Road, Manchester, M13 9PL',url:'https://www.kcl.ac.uk/visit/manchester'},
 ];
 fixture.webResults.push(venueCandidatesResult(options));fixture.selections.push({status:'candidates',name:null,address:null,url:null,candidates:options,question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),contextMode:'continue_event'});
 await ask('owner','Find the location for Strand Campus KCL and append it',false,undefined,'venue-conversation');
 const research=fixture.models.find(body=>body.tools?.some((item:{type:string})=>item.type==='web_search'));
 assert.ok(research);assert.doesNotMatch(String(research.input),/Synthetic appointment|Keep exact notes|Jordan Lee|10am|2026-10-29/);
 await ownerActions().edit('owner',action.id,action.revision,{...action.payload,location:'Manual edit'});
 const inspected=await inspectVenueAction(action.id,action.revision+1);
 assert.equal(inspected.revision,action.revision+2);assert.equal(inspected.status,'draft');
 fixture.enqueue('reply_directly',{reply:'That draft changed'});
 const stale=await ask('owner','second one',false,undefined,'venue-conversation');
 assert.match(stale.reply.summary,/draft changed/i);
 const current=await ownerActions().get('owner',action.id);assert.equal(current.payload.kind,'calendar');
 if(current.payload.kind==='calendar')assert.equal(current.payload.location,'Manual edit');
 assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision+2);
});

for(const choice of ['the one in Paris','at Rue de Rivoli, Paris'])test(`natural candidate clue selects only its matching city/address: ${choice}`,async context=>{
 const fixture=venueFixture(context);await fixture.connect();const action=await fixture.seedDraft();
 const options=[
  {name:'Acme Paris Office',address:'12 Rue de Rivoli, Paris, 75001',url:'https://acme.example/offices/paris'},
  {name:'Acme Lyon Office',address:'1 Rue de Lyon, Lyon, 69001',url:'https://acme.example/offices/lyon'},
 ];
 fixture.webResults.push(venueCandidatesResult(options));fixture.selections.push({status:'candidates',name:null,address:null,url:null,candidates:options,question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office'),contextMode:'continue_event'});
 const found=await ask('owner','Find Acme office and append the location',false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 fixture.enqueue('reply_directly',{reply:'Which location?'});
 const selected=await ask('owner',choice,false,undefined,'venue-conversation');
 assert.equal(selected.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);assert.equal(updated.revision,action.revision+1);
 assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind==='calendar')assert.equal(updated.payload.location,`${options[0].name}, ${options[0].address}`);
});

test('an incomplete Calendar request retains the exact sparse venue through completion',async t=>{
 const fixture=venueFixture(t);await fixture.connect();
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(),title:null,date:null,startTime:null,durationMinutes:null});
 const initial=await ask('owner','Create a calendar event at strand campus KCL');
 assert.equal(initial.completion.status,'needs_input');
 assert.equal(fixture.assistant()?.booking?.venueSearchQuery,'strand campus KCL','the public venue is anchored before missing event details are supplied');
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),contextMode:'continue_event'});
 let completed=await ask('owner','Call it "Synthetic appointment" tomorrow at 10am for 1 hour',false,undefined,initial.conversation.id);
 if(completed.completion.status==='needs_input'){
  fixture.enqueue('reply_directly',{reply:'Confirmed'});
  completed=await ask('owner','yes',false,undefined,initial.conversation.id);
 }
 assert.equal(completed.completion.status,'approval_required');
 const action=await ownerActions().get('owner',completed.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');
 assert.equal(action.payload.location,`${candidate.name}, ${candidate.address}`);
 const research=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search'));
 assert.equal(research.length,1);
 assert.doesNotMatch(String(research[0].input),/Synthetic|appointment|10am/);
});
