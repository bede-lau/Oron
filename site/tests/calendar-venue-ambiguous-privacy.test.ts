import test from 'node:test';
import assert from 'node:assert/strict';
import {ask,ownerActions,venueFixture,bookingArgs,venueWebResult} from './calendar-venue-harness.ts';

const privateCanaries=['Private Strategy Session','NIGHTJAR-PRIVATE-771','Jordan Lee'];
type TestContext={after:(fn:()=>void)=>void};

async function pendingAcmeBranch(context:TestContext,privateCollision='',includeCollisionInTitle=true,initialRequest='Find Acme office and append its address to location'){
 const fixture=venueFixture(context);await fixture.connect();
 const seeded=await fixture.seedDraft();
 const action=await ownerActions().edit('owner',seeded.id,seeded.revision,{
  ...seeded.payload,
  title:privateCollision&&includeCollisionInTitle?`${privateCollision} Confidential Review`:privateCanaries[0]!,
  start:'2026-10-29T11:00:00.000Z',
  end:'2026-10-29T12:00:00.000Z',
  description:privateCollision?`${privateCanaries[1]} attendees: ${privateCanaries[2]}, note ${privateCollision}, repeated reference ${privateCollision}`:`${privateCanaries[1]} attendees: ${privateCanaries[2]}`,
 });
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office'),contextMode:'continue_event'});
 fixture.selections.push({status:'needs_branch',name:null,address:null,url:null,question:'Which city or branch?' });
 const first=await ask('owner',initialRequest,false,undefined,'venue-conversation');
 assert.equal(first.completion.status,'needs_input');
 const pending=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(pending.status,'needs_branch');assert.equal(pending.actionId,action.id);assert.equal(pending.revision,action.revision);
 assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 return {fixture,action};
}

function venueCandidatesResult(items:Array<{name:string;address:string;url:string}>){
 const messages=items.map(venue=>{
  const content=`${venue.name}: ${venue.address}. Official visit page. [source]`;
  return {type:'message',content:[{type:'output_text',text:content,annotations:[{type:'url_citation',url:venue.url,title:venue.name,start_index:content.indexOf('[source]'),end_index:content.length}]}]};
 });
 return {output:[{type:'web_search_call',action:{sources:items.map(venue=>({url:venue.url}))}},...messages]};
}

for(const city of ['Hong Kong','Kuala Lumpur'])test(`active branch clarification searches only Acme office + ${city}, then confirms the exact address`,async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const venue={name:`Acme office ${city}`,address:`88 Harbour Road, ${city}`,url:`https://acme.example/${city.toLowerCase().replace(/ /g,'-')}`};
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(`Acme office ${city}`),contextMode:'continue_event'});
 fixture.webResults.push(venueWebResult(venue));fixture.selections.push({status:'found',...venue,question:null});
 const found=await ask('owner',`in ${city}`,false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');assert.deepEqual(found.actionIds,[action.id]);
 const web=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search'));
 assert.equal(web.length,2,'the only new public search is the venue plus clarified city');
 const latestSearch=String(web.at(-1)?.input);
 assert.match(latestSearch,new RegExp(`Acme office ${city}`));
 for(const canary of privateCanaries)assert.equal(latestSearch.includes(canary),false,`public query leaked ${canary}`);
 const selector=fixture.models.find(body=>body.text?.format?.name==='calendar_venue_resolution');
 assert.ok(selector);const selectionInput=String(selector.input);
 for(const canary of privateCanaries)assert.equal(selectionInput.includes(canary),false,`venue selector input leaked ${canary}`);
 const before=await ownerActions().get('owner',action.id);
 assert.equal(before.id,action.id);assert.equal(before.revision,action.revision);assert.equal(before.status,'draft');assert.deepEqual(before.payload,action.payload);
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.mode,'confirm');

 fixture.enqueue('reply_directly',{reply:`Added ${venue.name} to the draft`});
 const confirmed=await ask('owner','yes please',false,undefined,'venue-conversation');
 assert.equal(confirmed.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.id,action.id);assert.equal(updated.revision,action.revision+1);assert.equal(updated.status,'draft');
 assert.equal(updated.payload.kind,'calendar');if(updated.payload.kind!=='calendar')throw new Error('Expected calendar draft');
 assert.equal(updated.payload.start,'2026-10-29T11:00:00.000Z');assert.equal(updated.payload.end,'2026-10-29T12:00:00.000Z');
 assert.equal(updated.payload.title,privateCanaries[0]);assert.equal(updated.payload.description,`${privateCanaries[1]} attendees: ${privateCanaries[2]}`);
 assert.equal(updated.payload.location,`${venue.name}, ${venue.address}`);
 assert.equal(fixture.requests.some(request=>request.url.includes('www.googleapis.com')&&request.method!=='GET'),false,'venue confirmation must not write to Google Calendar');
});

test('a city answer keeps an explicitly requested venue from the original synthetic draft request',async context=>{
 context.mock.timers.enable({apis:['Date'],now:new Date('2026-10-29T12:00:00Z')});
 const fixture=venueFixture(context);await fixture.connect();
 const title='ORON-TEST-v149-20261029-BRITISH-CONSULATE';
 const request='Create a calendar draft titled "ORON-TEST-v149-20261029-BRITISH-CONSULATE" for 3 November 2026, 11am to noon Europe/London at British Consulate. Draft only. Do not approve it or create a Calendar event.';
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('British Consulate'),title,date:'2026-11-03',startTime:'11:00',endTime:'12:00',durationMinutes:60,location:null,description:null,contextMode:'new_event'});
 const first=await ask('owner',request);
 assert.equal(first.completion.status,'needs_input');assert.equal(first.actionIds.length,1);
 const actionId=first.actionIds[0]!;
 const before=await ownerActions().get('owner',actionId);
 assert.equal(before.status,'draft');assert.equal(before.payload.kind,'calendar');
 const initialState=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(initialState.actionId,actionId);assert.equal(initialState.revision,before.revision);

 const venue={name:'British Consulate Hong Kong',address:'1 Supreme Court Road, Admiralty, Hong Kong',url:'https://consulate.example/hong-kong'};
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Hong Kong'),contextMode:'continue_event'});
 fixture.webResults.push(venueWebResult(venue));fixture.selections.push({status:'found',...venue,question:null});
 const answer=await ask('owner','in Hong Kong',false,undefined,first.conversation.id);
 assert.equal(answer.completion.status,'needs_input');assert.deepEqual(answer.actionIds,[actionId]);
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search'));
 assert.equal(searches.length,1,'the city clarification performs one public search');
 const query='British Consulate Hong Kong';
 assert.match(String(searches[0]!.input),new RegExp(query));
 for(const privateField of [title,'2026-11-03','11:00','12:00','3 November 2026'])assert.equal(String(searches[0]!.input).includes(privateField),false,`public search leaked private draft field ${privateField}`);
 const selector=fixture.models.find(body=>body.text?.format?.name==='calendar_venue_resolution');
 assert.ok(selector);assert.equal(JSON.parse(String(selector.input)).venueKeywords,query);
 for(const privateField of [title,'2026-11-03','11:00','12:00','3 November 2026'])assert.equal(String(selector.input).includes(privateField),false,`venue selector leaked private draft field ${privateField}`);
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.query,query);
 const after=await ownerActions().get('owner',actionId);
 assert.equal(after.id,before.id);assert.equal(after.revision,before.revision);assert.equal(after.status,'draft');assert.deepEqual(after.payload,before.payload);
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.mode,'confirm');
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false,'venue lookup must not write to Google Calendar');
});

for(const reply of ['Jordan Lee','in Jordan Lee','Jordan Lee branch','New Jordan Lee','NIGHTJAR-PRIVATE-771','sk-proj-ABCDEF1234567890xyz','42 Market Road, Bristol','What is the weather?','cancel'])test(`branch clarification rejects private, credential, address or unrelated reply “${reply}”`,async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 const answer=await ask('owner',reply,false,undefined,'venue-conversation');
 assert.notEqual(answer.completion.status,'approval_required');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches,`${reply} must not trigger public research`);
 const after=await ownerActions().get('owner',action.id);
 assert.equal(after.revision,action.revision);assert.equal(after.status,'draft');assert.deepEqual(after.payload,action.payload);
});

test('private-name collision in event context cannot be used as a public area answer',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 await ask('owner','Jordan Lee',false,undefined,'venue-conversation');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

test('a public city matching known private event context is not searched as an area answer',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context,'Kuala Lumpur');
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 await ask('owner','Kuala Lumpur',false,undefined,'venue-conversation');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

test('a locally plausible area matching private title and description is not searched',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context,'London Jane');
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 await ask('owner','London Jane',false,undefined,'venue-conversation');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

for(const item of [
 {reply:'in Alex Paris',privateName:'Alex Paris'},
 {reply:'Paris Smith branch',privateName:'Paris Smith'},
 {reply:'Jordan London',privateName:'Jordan London'},
 {reply:'San Alex',privateName:'San Alex'},
])test(`area-shaped person-name collision “${item.reply}” is rejected from repeated private description context`,async context=>{
 const {fixture,action}=await pendingAcmeBranch(context,item.privateName,false);
 const saved=await ownerActions().get('owner',action.id);
 assert.equal(saved.payload.kind,'calendar');if(saved.payload.kind!=='calendar')throw new Error('Expected calendar draft');
 assert.equal(saved.payload.title,privateCanaries[0],'collision fixture must not place the tested phrase in the title');
 assert.ok(saved.payload.description.includes(item.privateName));assert.ok(saved.payload.description.indexOf(item.privateName)!==saved.payload.description.lastIndexOf(item.privateName),'private context repeats the name in the description');
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 await ask('owner',item.reply,false,undefined,'venue-conversation');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches,'private person-name/city overlap must not reach public research');
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

for(const item of [
 {reply:'in London Strand',query:'Acme office London Strand',name:'Acme office London Strand',address:'48 Strand, London, WC2N 5HX'},
])test(`active branch area ${item.reply} passes only the venue-plus-area public query gate`,async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const venue={name:item.name,address:item.address,url:`https://acme.example/${item.name.toLowerCase().replace(/ /g,'-')}`};
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(item.query),contextMode:'continue_event'});
 fixture.webResults.push(venueWebResult(venue));fixture.selections.push({status:'found',...venue,question:null});
 const answer=await ask('owner',item.reply,false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');assert.deepEqual(answer.actionIds,[action.id]);
 const search=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).at(-1);
 assert.ok(search);assert.match(String(search.input),new RegExp(item.query));
 for(const canary of privateCanaries)assert.equal(String(search.input).includes(canary),false,`public query leaked ${canary}`);
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.revision,action.revision);assert.equal(updated.status,'draft');assert.deepEqual(updated.payload,action.payload);
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.mode,'confirm');
});

test('Greater Manchester without exact local public-place evidence stays a clarification, with no search or draft edit',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 const answer=await ask('owner','Greater Manchester',false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches);
 const after=await ownerActions().get('owner',action.id);
 assert.equal(after.revision,action.revision);assert.equal(after.status,'draft');assert.deepEqual(after.payload,action.payload);
});

test('repeated private area words in the original request cannot be reused as a city clarification',async context=>{
 const request='Find Acme office for London project, with London team, and append its address to location';
 const {fixture,action}=await pendingAcmeBranch(context,'',true,request);
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 await ask('owner','London',false,undefined,'venue-conversation');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

test('a private phrase clipped from the original lookup stays blocked after one public area clarification',async context=>{
 const request='Find Acme office for Paris Park and append its address to location';
 const {fixture,action}=await pendingAcmeBranch(context,'',true,request);
 const firstSearches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 const hongKong={name:'Acme office Hong Kong',address:'88 Harbour Road, Hong Kong',url:'https://acme.example/hong-kong'};
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office Hong Kong'),contextMode:'continue_event'});
 fixture.webResults.push(venueWebResult(hongKong));
 fixture.selections.push({status:'needs_branch',name:null,address:null,url:null,question:'Which Acme office branch in Hong Kong?' });
 const narrowed=await ask('owner','in Hong Kong',false,undefined,'venue-conversation');
 assert.equal(narrowed.completion.status,'needs_input');assert.deepEqual(narrowed.actionIds,[action.id]);
 const afterNarrowing=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(afterNarrowing.status,'needs_branch');assert.equal(afterNarrowing.actionId,action.id);assert.equal(afterNarrowing.revision,action.revision);
 assert.equal(afterNarrowing.query,'Acme office Hong Kong');assert.equal(afterNarrowing.validatedPublicQuery,true,'the first area reply must reach the joined public-query areaAnswer path');
 const narrowedDraft=await ownerActions().get('owner',action.id);
 assert.equal(narrowedDraft.revision,action.revision);assert.equal(narrowedDraft.status,'draft');assert.deepEqual(narrowedDraft.payload,action.payload);
 const searchesAfterNarrowing=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 assert.equal(searchesAfterNarrowing,firstSearches+1,'Hong Kong should narrow the existing public venue query once');

 const privatePhraseCandidate={name:'Acme office Paris Park',address:'1 Park Lane, Paris',url:'https://acme.example/paris-park'};
 fixture.webResults.push(venueWebResult(privatePhraseCandidate));
 fixture.selections.push({status:'found',...privatePhraseCandidate,question:null});
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 await ask('owner','in Paris Park',false,undefined,'venue-conversation');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searchesAfterNarrowing,'a phrase from the original private lookup must not launch a third search');
 const afterPrivateReply=await ownerActions().get('owner',action.id);
 assert.equal(afterPrivateReply.revision,action.revision);assert.equal(afterPrivateReply.status,'draft');assert.deepEqual(afterPrivateReply.payload,action.payload);
});

test('stale revision, unrelated action and multiple candidate choices fail closed',async context=>{
 {
  const {fixture,action}=await pendingAcmeBranch(context);
  const manual=await ownerActions().edit('owner',action.id,action.revision,{...action.payload,location:'Owner-entered location'});
  const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
  fixture.enqueue('reply_directly',{reply:'That draft changed, so I left it alone'});
  await ask('owner','in Hong Kong',false,undefined,'venue-conversation');
  assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches);
  assert.deepEqual(await ownerActions().get('owner',action.id),manual);
 }
 {
  const {fixture,action}=await pendingAcmeBranch(context);
  const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
  fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),title:'Different synthetic meeting'});
  const created=await ask('owner','Add another event tomorrow at 10am called "Different synthetic meeting"',false,undefined,'venue-conversation');
  assert.equal(created.completion.status,'approval_required');assert.notEqual(created.actionIds[0],action.id);
  assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches);
  assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
 }
 {
  const {fixture,action}=await pendingAcmeBranch(context);
  const options=[
   {name:'Acme office Hong Kong Central',address:'88 Harbour Road, Hong Kong',url:'https://acme.example/hk-central'},
   {name:'Acme office Hong Kong Kowloon',address:'12 Nathan Road, Kowloon, Hong Kong',url:'https://acme.example/hk-kowloon'},
  ];
  fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office Hong Kong'),contextMode:'continue_event'});
  fixture.webResults.push(venueCandidatesResult(options));
  fixture.selections.push({status:'candidates',name:null,address:null,url:null,candidates:options,question:null,addressClaims:options.map((venue,sourceIndex)=>({sourceIndex,name:venue.name,address:venue.address}))});
  const answer=await ask('owner','in Hong Kong',false,undefined,'venue-conversation');
  assert.equal(answer.completion.status,'needs_input');assert.deepEqual((await ownerActions().get('owner',action.id)).payload,action.payload);
  const state=fixture.assistant()!.actionIntent.pendingLocationLookup;
  assert.equal(state.candidates.length,2,'multiple locations must remain a choice');
  assert.equal(fixture.requests.some(request=>request.url.includes('www.googleapis.com')&&request.method!=='GET'),false);
 }
});
