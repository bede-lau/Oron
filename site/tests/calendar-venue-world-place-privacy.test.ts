import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ask,ownerActions,venueFixture,bookingArgs,venueWebResult} from './calendar-venue-harness.ts';

const {publicVenueSpan,publicVenueQuery}=await import('../lib/oron/calendar-venue.ts');
const privateTitle='Private Strategy Session';
const privateDetails='Alex Paris, Paris Smith, SECRET-771, phone +1 212 555 0199, 42 Market Road, Bristol; meeting at 11:00 on 2036-10-29';

test('offline GeoNames exact city names and ASCII spellings cover distinct world regions',()=>{
 const cities=['Manchester','Kuala Lumpur','São Paulo','Sao Paulo','Oxford','Cambridge','Birmingham','Yokohama','Edinburgh','Ürümqi','UEruemqi'];
 for(const city of cities){
  assert.equal(publicVenueSpan(city,'Acme office',true),city,`${city} is an exact GeoNames name or asciiname`);
  assert.equal(publicVenueQuery(city,city,privateTitle,'Acme office',privateDetails,true),`Acme office ${city}`);
 }
 for(const notAPlace of ['Greater Manchester','Greater Manchester branch','Paris Smith','Alex Paris','Secret Paris','Kuala Lumpur private','Unknownville Heights','Unknownville Heights branch','42 Market Road, Bristol','phone 1234567890']){
  assert.equal(publicVenueSpan(notAPlace,'Acme office',true),null,`${notAPlace} is not an exact place-name span`);
 }
 assert.equal(publicVenueSpan('aLiCe sPrInGs','Acme office',true),'aLiCe sPrInGs','the primary city name matches case-insensitively');
 assert.equal(publicVenueQuery('aLiCe sPrInGs','aLiCe sPrInGs',privateTitle,'Acme office',privateDetails,true),'Acme office aLiCe sPrInGs');
});

type BranchOptions={title?:string;details?:string;request?:string};
async function pendingBranch(context:{after:(fn:()=>void)=>void},options:BranchOptions={}){
 const fixture=venueFixture(context);await fixture.connect();
 const seeded=await fixture.seedDraft();
 const action=await ownerActions().edit('owner',seeded.id,seeded.revision,{
  ...seeded.payload,title:options.title??privateTitle,
  start:'2036-10-29T11:00:00.000Z',end:'2036-10-29T12:00:00.000Z',
  description:options.details??privateDetails,
 });
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office'),contextMode:'continue_event'});
 fixture.selections.push({status:'needs_branch',name:null,address:null,url:null,question:'Which city or branch?' });
 const first=await ask('owner',options.request??'Find Acme office and append its address to location',false,undefined,'venue-conversation');
 assert.equal(first.completion.status,'needs_input');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.status,'needs_branch');
 return {fixture,action};
}

test('GeoNames membership documentation explains that a match does not identify the phrase referent',()=>{
 const readme=readFileSync(new URL('../lib/oron/place-data/README.md',import.meta.url),'utf8');
 assert.match(readme,/does not prove that a phrase refers to a place/i);
 assert.match(readme,/establish that a name is not a person/i);
});

for(const collision of [
 {label:'private event title',options:{title:'Alice Springs confidential review'}},
 {label:'case-varied private event title',options:{title:'ALICE SPRINGS confidential review'}},
 {label:'private event details',options:{details:`${privateDetails}; attendee Alice Springs`}},
 {label:'prior request context',options:{request:'Find Acme office for Alice Springs project and append its address to location'}},
])test(`known city Alice Springs colliding with ${collision.label} is not searched`,async context=>{
 const {fixture,action}=await pendingBranch(context,collision.options);
 assert.equal(publicVenueSpan('Alice Springs','Acme office',true),'Alice Springs','Alice Springs is in the offline city index');
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?' });
 const answer=await ask('owner','in Alice Springs',false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

test('known city Alice Springs remains eligible when absent from private context, then requires explicit confirmation',async context=>{
 const {fixture,action}=await pendingBranch(context);
 const place={name:'Acme office Alice Springs',address:'123 Example Street, Alice Springs, NT 0870',url:'https://acme.example/alice-springs'};
 fixture.webResults.push(venueWebResult(place));fixture.selections.push({status:'found',...place,question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office Alice Springs'),contextMode:'continue_event'});
 const found=await ask('owner','in Alice Springs',false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');assert.deepEqual(found.reply.sources.map(source=>source.url),[place.url]);
 const webSearches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search'));
 const selectors=fixture.models.filter(body=>body.text?.format?.name==='calendar_venue_resolution');
 assert.ok(webSearches.length>0);assert.ok(selectors.length>0);
 const research=[...webSearches,...selectors];
 for(const body of research){
  const payload=String(body.input);
  for(const privateValue of [privateTitle,'Alex Paris','Paris Smith','SECRET-771','2036-10-29','11:00','12:00'])assert.equal(payload.includes(privateValue),false,`research payload leaked ${privateValue}`);
 }
 assert.ok(research.some(body=>String(body.input).includes('Acme office Alice Springs')),'research uses the venue and clarified city');
 assert.deepEqual(await ownerActions().get('owner',action.id),action,'verified result stays pending until confirmation');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.mode,'confirm');
 fixture.enqueue('reply_directly',{reply:'Added the verified location to the draft'});
 const confirmed=await ask('owner','yes please',false,undefined,'venue-conversation');
 assert.equal(confirmed.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.revision,action.revision+1);assert.equal(updated.status,'draft');
 assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind==='calendar'){
  assert.equal(updated.payload.title,privateTitle);assert.equal(updated.payload.description,privateDetails);
  assert.equal(updated.payload.start,'2036-10-29T11:00:00.000Z');assert.equal(updated.payload.end,'2036-10-29T12:00:00.000Z');
  assert.equal(updated.payload.location,`${place.name}, ${place.address}`);
 }
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

test('a bare Cape Town answer after British Consulate no-match reuses the same draft and only searches public venue plus city',async context=>{
 context.mock.timers.enable({apis:['Date'],now:new Date('2026-10-29T12:00:00Z')});
 const fixture=venueFixture(context);await fixture.connect();
 const title='Oron venue test';
 const request='Create a calendar draft titled "Oron venue test" for 5 November 2026, 11am to noon Europe/London at British Consulate. Draft only. Do not approve it or create a Calendar event.';
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('British Consulate'),title,date:'2026-11-05',startTime:'11:00',endTime:'12:00',durationMinutes:60,location:null,description:null,contextMode:'new_event'});
 fixture.webResults.push({output:[
  {type:'web_search_call',action:{sources:[]}},
  {type:'message',content:[{type:'output_text',text:'No matching British Consulate venue was verified.'}]},
 ]});
 const first=await ask('owner',request);
 assert.equal(first.completion.status,'needs_input');assert.equal(first.actionIds.length,1);
 const actionId=first.actionIds[0]!;
 const before=await ownerActions().get('owner',actionId);
 assert.equal(before.status,'draft');assert.equal(before.payload.kind,'calendar');
 if(before.payload.kind!=='calendar')throw new Error('Expected the requested calendar draft');
 assert.equal(before.payload.title,title);
 assert.equal(before.payload.start,'2026-11-05T11:00:00.000Z');assert.equal(before.payload.end,'2026-11-05T12:00:00.000Z');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.status,'no_match');
 const searchesBefore=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;

 const place={name:'British Consulate Cape Town',address:'1 Example Street, Cape Town, 8001',url:'https://consulate.example/cape-town'};
 fixture.webResults.push(venueWebResult(place));fixture.selections.push({status:'found',...place,question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs(null),title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,contextMode:'continue_event'});
 const answer=await ask('owner','in Cape Town',false,undefined,first.conversation.id);
 assert.equal(answer.completion.status,'needs_input');assert.deepEqual(answer.actionIds,[actionId]);
 assert.equal(answer.reply.sources.some(source=>source.url===place.url),true);
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search'));
 assert.equal(searches.length,searchesBefore+1,'the bare city refinement performs one public venue lookup');
 const query='British Consulate Cape Town';
 assert.match(String(searches.at(-1)!.input),new RegExp(query));
 const selector=fixture.models.find(body=>body.text?.format?.name==='calendar_venue_resolution'&&String(body.input).includes(query));
 assert.ok(selector);assert.equal(JSON.parse(String(selector.input)).venueKeywords,query);
 for(const body of [searches.at(-1)!,selector])for(const privateField of [title,'2026-11-05','11:00','12:00','5 November 2026','Europe/London'])assert.equal(String(body.input).includes(privateField),false,`research leaked private draft field ${privateField}`);
 const afterLookup=await ownerActions().get('owner',actionId);
 assert.equal(afterLookup.id,before.id);assert.equal(afterLookup.revision,before.revision);assert.equal(afterLookup.status,'draft');
 assert.deepEqual(afterLookup.payload,before.payload,'lookup must leave the draft and times unchanged pending confirmation');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.mode,'confirm');
 assert.equal(fixture.requests.some(call=>call.url.includes('googleapis.com')&&call.method!=='GET'),false);

 fixture.enqueue('reply_directly',{reply:'Added the verified location to the same draft'});
 const confirmed=await ask('owner','yes please',false,undefined,first.conversation.id);
 assert.equal(confirmed.completion.status,'approval_required');assert.deepEqual(confirmed.actionIds,[actionId]);
 const updated=await ownerActions().get('owner',actionId);
 assert.equal(updated.revision,before.revision+1);assert.equal(updated.status,'draft');assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind==='calendar'){
  assert.equal(updated.payload.title,title);assert.equal(updated.payload.start,before.payload.start);assert.equal(updated.payload.end,before.payload.end);
  assert.equal(updated.payload.location,`${place.name}, ${place.address}`);
 }
 const searchesAfterConfirm=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'What date and time do you mean?' });
 await ask('owner','What is the weather?',false,undefined,first.conversation.id);
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searchesAfterConfirm,'unrelated control must not trigger another venue search');
 assert.deepEqual(await ownerActions().get('owner',actionId),updated,'unrelated control must leave the confirmed draft unchanged');
 assert.equal(fixture.requests.some(call=>call.url.includes('googleapis.com')&&call.method!=='GET'),false);
});

async function pendingBritishConsulateCandidates(context:{after:(fn:()=>void)=>void}){
 const fixture=venueFixture(context);await fixture.connect();
 const title='Private Consulate Planning';
 const request='Create a calendar draft titled "Private Consulate Planning" for 5 November 2026, 11am to noon Europe/London at British Consulate. Draft only. Do not approve it or create a Calendar event.';
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('British Consulate'),title,date:'2026-11-05',startTime:'11:00',endTime:'12:00',durationMinutes:60,location:null,description:'Private appointment details',contextMode:'new_event'});
 const initialCandidates=[
  {name:'British Consulate Los Angeles',address:'123 Example Street, Los Angeles, CA 90001',url:'https://consulate.example/los-angeles'},
  {name:'British Consulate San Francisco',address:'456 Example Street, San Francisco, CA 94102',url:'https://consulate.example/san-francisco'},
 ];
 fixture.webResults.push({output:[
  {type:'web_search_call',action:{sources:initialCandidates.map(item=>({url:item.url}))}},
  ...initialCandidates.map(item=>{const content=`${item.name}: ${item.address}. Official visit page. [source]`;return {type:'message',content:[{type:'output_text',text:content,annotations:[{type:'url_citation',url:item.url,title:item.name,start_index:content.indexOf('[source]'),end_index:content.length}]}]};}),
 ]});
 fixture.selections.push({status:'candidates',name:null,address:null,url:null,candidates:initialCandidates,question:null});
 const first=await ask('owner',request);
 assert.equal(first.completion.status,'needs_input');assert.equal(first.actionIds.length,1);
 const actionId=first.actionIds[0]!;const before=await ownerActions().get('owner',actionId);
 assert.equal(before.status,'draft');assert.equal(before.payload.kind,'calendar');
 assert.deepEqual(first.reply.sections[0].items,initialCandidates.map((item,index)=>`${index+1}. ${item.name}, ${item.address}`));
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.candidates.length,2);
 return {fixture,first,actionId,before,title,initialCandidates};
}

test('a new Cape Town city after two British Consulate candidates searches the exact refined public query',async context=>{
 context.mock.timers.enable({apis:['Date'],now:new Date('2026-10-29T12:00:00Z')});
 const {fixture,first,actionId,before,title,initialCandidates}=await pendingBritishConsulateCandidates(context);
 const place={name:'British Consulate Cape Town',address:'1 Example Street, Cape Town, 8001',url:'https://consulate.example/cape-town'};
 fixture.webResults.push(venueWebResult(place));fixture.selections.push({status:'found',...place,question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('British Consulate Cape Town'),title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,contextMode:'continue_event'});
 const answer=await ask('owner','in Cape Town',false,undefined,first.conversation.id);
 assert.equal(answer.completion.status,'needs_input');assert.deepEqual(answer.actionIds,[actionId]);
 assert.deepEqual(answer.reply.sources.map(source=>source.url),[place.url]);
 const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search'));
 assert.equal(searches.length,2,'the distinct city clarification must perform a fresh public lookup');
 assert.match(String(searches.at(-1)!.input),/British Consulate Cape Town/);
 const selector=fixture.models.find(body=>body.text?.format?.name==='calendar_venue_resolution'&&String(body.input).includes('British Consulate Cape Town'));
 assert.ok(selector);assert.equal(JSON.parse(String(selector.input)).venueKeywords,'British Consulate Cape Town');
 for(const body of fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')||body.text?.format?.name==='calendar_venue_resolution')){
  const payload=String(body.input);
  for(const privateValue of [title,'Private appointment details','2026-11-05','11:00','12:00','5 November 2026','Europe/London'])assert.equal(payload.includes(privateValue),false,`research payload leaked ${privateValue}`);
 }
 const updated=await ownerActions().get('owner',actionId);
 assert.equal(updated.revision,before.revision);assert.deepEqual(updated.payload,before.payload,'lookup does not change the draft before confirmation');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.mode,'confirm');
 assert.equal((fixture.assistant()!.actionIntent.pendingLocationLookup.candidates||[]).some((item:{name:string})=>initialCandidates.some(initial=>initial.name===item.name)),false,'stale Los Angeles and San Francisco choices are replaced');
 assert.equal(fixture.requests.some(call=>call.url.includes('googleapis.com')&&call.method!=='GET'),false);
 fixture.enqueue('reply_directly',{reply:'Added the verified location to the same draft'});
 const confirmed=await ask('owner','yes please',false,undefined,first.conversation.id);
 assert.equal(confirmed.completion.status,'approval_required');assert.deepEqual(confirmed.actionIds,[actionId]);
 const final=await ownerActions().get('owner',actionId);
 assert.equal(final.revision,before.revision+1);assert.equal(final.status,'draft');assert.equal(final.payload.kind,'calendar');
 if(final.payload.kind==='calendar'&&before.payload.kind==='calendar'){
  assert.equal(final.payload.title,title);assert.equal(final.payload.description,before.payload.description);
  assert.equal(final.payload.start,before.payload.start);assert.equal(final.payload.end,before.payload.end);
  assert.equal(final.payload.location,`${place.name}, ${place.address}`);
 }
 assert.equal(fixture.requests.some(call=>call.url.includes('googleapis.com')&&call.method!=='GET'),false);
});

for(const reply of ['Alice Springs confidential review','Unknownville Heights','no'])test(`non-city-choice reply ${reply} does not guess between British Consulate candidates`,async context=>{
 context.mock.timers.enable({apis:['Date'],now:new Date('2026-10-29T12:00:00Z')});
 const {fixture,first,actionId,before,initialCandidates}=await pendingBritishConsulateCandidates(context);
 const searchesBefore=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Which British Consulate should I use?' });
 const answer=await ask('owner',reply,false,undefined,first.conversation.id);
 assert.equal(answer.completion.status,'needs_input');assert.deepEqual(answer.actionIds,[actionId]);
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searchesBefore);
 assert.deepEqual(await ownerActions().get('owner',actionId),before);
 assert.deepEqual(fixture.assistant()!.actionIntent.pendingLocationLookup.candidates.map((item:{name:string})=>item.name),initialCandidates.map(item=>item.name));
 assert.equal(fixture.requests.some(call=>call.url.includes('googleapis.com')&&call.method!=='GET'),false);
});

test('cancel while two British Consulate candidates are pending makes no Calendar write or venue search',async context=>{
 context.mock.timers.enable({apis:['Date'],now:new Date('2026-10-29T12:00:00Z')});
 const {fixture,first,actionId,before}=await pendingBritishConsulateCandidates(context);
 const searchesBefore=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
 fixture.enqueue('reply_directly',{reply:'Cancelled the pending venue lookup'});
 await ask('owner','cancel',false,undefined,first.conversation.id);
 assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searchesBefore);
 assert.deepEqual(await ownerActions().get('owner',actionId),before);
 assert.equal(fixture.requests.some(call=>call.url.includes('googleapis.com')&&call.method!=='GET'),false);
});

for(const collision of ['Alex Paris','Paris Smith','Kuala Lumpur private','Unknownville Heights','42 Market Road, Bristol','phone 1234567890','SECRET-771 Paris']){
 test(`ambiguous or private area reply ${collision} causes no new search or draft mutation`,async context=>{
  const {fixture,action}=await pendingBranch(context);
  const searches=fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length;
  fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
  const answer=await ask('owner',collision,false,undefined,'venue-conversation');
  assert.equal(answer.completion.status,'needs_input');
  assert.equal(fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')).length,searches);
  assert.deepEqual(await ownerActions().get('owner',action.id),action);
  assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
 });
}

test('exact offline city clarification keeps private draft fields out of research and requires a candidate choice',async context=>{
 const {fixture,action}=await pendingBranch(context);
 const options=[
  {name:'Acme office São Paulo Centro',address:'Avenida Sample, 100, São Paulo, SP 01000-000',url:'https://acme.example/saopaulo-centro'},
  {name:'Acme office São Paulo Paulista',address:'Avenida Example, 200, São Paulo, SP 01310-000',url:'https://acme.example/saopaulo-paulista'},
 ];
 const webResult={output:[
  {type:'web_search_call',action:{sources:options.map(item=>({url:item.url}))}},
  ...options.map(item=>{const content=`${item.name}: ${item.address}. Official visit page. [source]`;return {type:'message',content:[{type:'output_text',text:content,annotations:[{type:'url_citation',url:item.url,title:item.name,start_index:content.indexOf('[source]'),end_index:content.length}]}]};}),
 ]};
 fixture.webResults.push(webResult);
 fixture.selections.push({status:'candidates',name:null,address:null,url:null,candidates:options,question:null});
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office São Paulo'),contextMode:'continue_event'});
 const found=await ask('owner','in São Paulo',false,undefined,'venue-conversation');
 assert.equal(found.completion.status,'needs_input');
 assert.deepEqual(found.reply.sections[0].items,options.map((item,index)=>`${index+1}. ${item.name}, ${item.address}`));
 assert.deepEqual(found.reply.sources.map(source=>source.url),options.map(item=>item.url));
 for(const body of fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search')||body.text?.format?.name==='calendar_venue_resolution')){
  const payload=String(body.input);
  for(const privateValue of [privateTitle,'Alex Paris','Paris Smith','SECRET-771','212 555 0199','42 Market Road','2036-10-29','11:00','12:00'])assert.equal(payload.includes(privateValue),false,`research payload leaked ${privateValue}`);
 }
 const unchanged=await ownerActions().get('owner',action.id);
 assert.equal(unchanged.revision,action.revision);assert.equal(unchanged.status,'draft');assert.deepEqual(unchanged.payload,action.payload);
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.candidates.length,2);
 fixture.enqueue('reply_directly',{reply:'Which office should I use?' });
 await ask('owner','yes',false,undefined,'venue-conversation');
 assert.deepEqual(await ownerActions().get('owner',action.id),action,'a nonexplicit phrase must not edit the draft');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.candidates.length,2);
 fixture.enqueue('reply_directly',{reply:'Using the selected office' });
 const selected=await ask('owner','the São Paulo Centro one',false,undefined,'venue-conversation');
 assert.equal(selected.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.id,action.id);assert.equal(updated.revision,action.revision+1);assert.equal(updated.status,'draft');
 assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind==='calendar'){
  assert.equal(updated.payload.title,privateTitle);assert.equal(updated.payload.description,privateDetails);
  assert.equal(updated.payload.start,'2036-10-29T11:00:00.000Z');assert.equal(updated.payload.end,'2036-10-29T12:00:00.000Z');
  assert.equal(updated.payload.location,`${options[0].name}, ${options[0].address}`);
 }
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});
