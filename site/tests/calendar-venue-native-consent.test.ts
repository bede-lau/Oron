import test from 'node:test';
import assert from 'node:assert/strict';
import {ask,ownerActions,venueFixture,bookingArgs,venueWebResult} from './calendar-venue-harness.ts';
import {findOfflineNativePlaceNames} from '../lib/oron/place-data/native-index.ts';
import {hasOfflinePlaceName} from '../lib/oron/place-data/index.ts';
import type {ActionRecord} from '../lib/oron/action-types.ts';
const {actionHash,normalizeAction}=await import('../lib/oron/actions-store.ts');

type TestContext={after:(fn:()=>void)=>void};
const areas=[
 {label:'Han Chinese',name:'上海',languages:['zh']},
 {label:'Cyrillic Russian',name:'Москва',languages:['ru']},
 {label:'Arabic Agadir',name:'أكادير',languages:['ar']},
 {label:'Indic Devanagari Surat',name:'सूरत',languages:['hi']},
 {label:'Japanese short-name Tokyo',name:'東京',languages:['ja']},
 {label:'Traditional and Yue Chinese Hong Kong',name:'香港',languages:['zh','yue']},
 {label:'Korean Seoul',name:'서울',languages:['ko']},
 {label:'Arabic Cairo',name:'القاهرة',languages:['ar']},
 {label:'Hindi and Marathi Mumbai',name:'मुंबई',languages:['hi','mr']},
];
const canaries=['PRIVATE-TITLE-CANARY-771','SECRET-DETAIL-CANARY-882','sk-proj-FAKE-LOCAL-CANARY-991','42 Market Road, Bristol','+1 212 555 0199','HISTORY-CANARY-663','2036-10-29','11:00'];

async function pendingAcmeBranch(context:TestContext,options:{title?:string;description?:string;history?:string}={}){
 const fixture=venueFixture(context);await fixture.connect();
 const seeded=await fixture.seedDraft();
 const action=await ownerActions().edit('owner',seeded.id,seeded.revision,{
  ...seeded.payload,
  title:options.title??canaries[0],
  start:'2036-10-29T11:00:00.000Z',end:'2036-10-29T12:00:00.000Z',
  description:options.description??canaries.slice(1,6).join('; '),
 });
 fixture.insert('private-history','message',{conversationId:'venue-conversation',role:'user',content:options.history??`Discuss ${canaries[5]} and ${canaries[2]} privately`},Date.now()-120_000);
 fixture.enqueue('prepare_calendar_booking',{...bookingArgs('Acme office'),contextMode:'continue_event'});
 fixture.selections.push({status:'needs_branch',name:null,address:null,url:null,question:'Which city or branch?' });
 const first=await ask('owner','Find Acme office and append its address to location',false,undefined,'venue-conversation');
 assert.equal(first.completion.status,'needs_input');
 const state=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(state.status,'needs_branch');assert.equal(state.query,'Acme office');assert.equal(state.actionId,action.id);assert.equal(state.revision,action.revision);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
 return {fixture,action};
}

const webSearches=(fixture:ReturnType<typeof venueFixture>)=>fixture.models.filter(body=>body.tools?.some((tool:{type:string})=>tool.type==='web_search'));
const selectors=(fixture:ReturnType<typeof venueFixture>)=>fixture.models.filter(body=>body.text?.format?.name==='calendar_venue_resolution');
function assertPrivateCanariesAbsent(fixture:ReturnType<typeof venueFixture>){
 for(const body of [...webSearches(fixture),...selectors(fixture)])for(const canary of canaries)assert.equal(String(body.input).includes(canary),false,`public venue payload leaked ${canary}`);
}

async function askBareAreaForConsent(fixture:ReturnType<typeof venueFixture>,action:ActionRecord,area:string){
 const beforeSearches=webSearches(fixture).length;
 fixture.enqueue('reply_directly',{reply:`Do you mean ${area} as a public location? I’ll search for Acme office ${area}. Reply yes to allow that search`});
 const reply=await ask('owner',area,false,undefined,'venue-conversation');
 assert.equal(reply.completion.status,'needs_input');
 const state=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(state.status,'needs_public_lookup_confirmation');
 assert.equal(state.actionId,action.id);assert.equal(state.revision,action.revision);
 assert.equal(state.query,`Acme office ${area}`);assert.equal(state.baseQuery,'Acme office');assert.equal(state.areaName,area);assert.equal(state.validatedPublicQuery,true);
 assert.match(state.payloadHash,/^[a-f\d]{64}$/i);
 assert.equal(state.payloadHash,await actionHash(normalizeAction(action.payload)),'the explicit lookup consent binds to the exact unchanged draft payload');
 assert.equal(webSearches(fixture).length,beforeSearches,'a recognized bare place must not reach public search before distinct consent');
 assert.deepEqual(await ownerActions().get('owner',action.id),action,'asking for consent leaves the draft untouched');
 return state;
}

async function inspectVenueAction(actionId:string,revision:number){
 const original=globalThis.fetch;
 globalThis.fetch=async(input,init)=>new URL(String(input)).hostname==='gmail.googleapis.com'?Response.json({emailAddress:'owner@example.test'}):original(input,init);
 try{return await ownerActions().inspect('owner',actionId,revision);}
 finally{globalThis.fetch=original;}
}

test('local native short names require the declared language, two letters and one feature mapping',()=>{
 const tokyo=findOfflineNativePlaceNames('東京').filter(match=>match.name==='東京'&&match.language==='ja');
 assert.equal(tokyo.length,1,'the Japanese local Tokyo short alias is retained');
 assert.equal(tokyo[0]!.shortName,true);assert.deepEqual(tokyo[0]!.geonameIds,['1850147']);
 const collision=findOfflineNativePlaceNames('新城').filter(match=>match.language==='ja'&&match.shortName);
 assert.equal(collision.length,0,'the same short spelling on multiple eligible features is excluded');
});

for(const area of areas)test(`${area.label} exact native place requires pre-search consent and preserves its Unicode query`,async context=>{
 const matches=findOfflineNativePlaceNames(area.name);
 assert.ok(matches.some(match=>area.languages.includes(match.language)&&match.name===area.name),`${area.name} must be a genuine source-data alias in ${area.languages.join(' or ')}`);
 const {fixture,action}=await pendingAcmeBranch(context);
 const pending=await askBareAreaForConsent(fixture,action,area.name);
 const place={name:`Acme office ${area.name}`,address:`1 Example Road, ${area.name}`,url:`https://acme.example/native/${area.languages[0]}`};
 fixture.webResults.push(venueWebResult(place));fixture.selections.push({status:'found',...place,question:null});
 fixture.enqueue('reply_directly',{reply:'Searching the public venue now'});
 const searched=await ask('owner','yes',false,undefined,'venue-conversation');
 assert.equal(searched.completion.status,'needs_input');
 const search=webSearches(fixture).at(-1);assert.ok(search);
 assert.ok(String(search.input).includes(area.name),`public query must preserve ${area.name} exactly`);
 const candidateState=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(candidateState.status,'pending');assert.equal(candidateState.query,pending.query);
 assert.equal(candidateState.actionId,action.id);assert.equal(candidateState.revision,action.revision);assert.equal(candidateState.payloadHash,pending.payloadHash);
 assert.ok(candidateState.candidate,'search consent alone must not confirm a candidate');
 assert.deepEqual(await ownerActions().get('owner',action.id),action,'verified location stays outside the draft until separate venue confirmation');
 assertPrivateCanariesAbsent(fixture);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

test('search consent is consumed, then a separate yes confirms one cited venue into the same draft only',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context,{title:'Paris Smith planning',description:`${canaries[1]}; Alex Paris; ${canaries[2]}; ${canaries[3]}; ${canaries[4]}`,
  history:`Private meeting about Paris and ${canaries[5]}`});
 assert.equal(hasOfflinePlaceName('Paris'),true,'Paris is a real offline place name and a common person-name collision');
 const searchesBeforeConsent=webSearches(fixture).length;
 const consent=await askBareAreaForConsent(fixture,action,'上海');
 const place={name:'Acme office 上海',address:'1 Example Road, 上海',url:'https://acme.example/shanghai'};
 fixture.webResults.push(venueWebResult(place));fixture.selections.push({status:'found',...place,question:null});
 fixture.enqueue('reply_directly',{reply:'I found Acme office 上海. Is that the right one?'});
 const searched=await ask('owner','yes please',false,undefined,'venue-conversation');
 assert.equal(searched.completion.status,'needs_input');assert.equal(webSearches(fixture).length,searchesBeforeConsent+1);
 const search=webSearches(fixture).at(-1)!;
 assert.ok(String(search.input).includes('Acme office 上海'));
 for(const canary of canaries)assert.equal(String(search.input).includes(canary),false,`the exact public query must omit private field ${canary}`);
 const candidateState=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(candidateState.status,'pending');assert.equal(candidateState.query,consent.query);assert.equal(candidateState.actionId,action.id);assert.equal(candidateState.revision,action.revision);assert.equal(candidateState.payloadHash,consent.payloadHash);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);

 fixture.enqueue('reply_directly',{reply:'Added the verified location to the same draft'});
 const confirmed=await ask('owner','yes',false,undefined,'venue-conversation');
 assert.equal(confirmed.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.id,action.id);assert.equal(updated.revision,action.revision+1);assert.equal(updated.status,'draft');assert.equal(updated.payload.kind,'calendar');
 if(updated.payload.kind==='calendar'){
  assert.equal(updated.payload.title,'Paris Smith planning');
  assert.equal(updated.payload.description,action.payload.kind==='calendar'?action.payload.description:'');
  assert.equal(updated.payload.start,'2036-10-29T11:00:00.000Z');assert.equal(updated.payload.end,'2036-10-29T12:00:00.000Z');
  assert.equal(updated.payload.location,`${place.name}, ${place.address}`);
 }
 assert.equal(webSearches(fixture).length,searchesBeforeConsent+1,'candidate confirmation reuses the cited result and never replays the search-consent call');
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false,'approval remains a separate Calendar action');
});

test('metadata-only Calendar inspection preserves the pending exact-query consent across its revision bump',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const consent=await askBareAreaForConsent(fixture,action,'上海');
 const beforeInspectSearches=webSearches(fixture).length;
 const inspected=await inspectVenueAction(action.id,action.revision);
 assert.equal(inspected.revision,action.revision+1,'first UI-like verification adds the exact target metadata and advances revision');
 assert.deepEqual(inspected.payload,action.payload,'metadata-only inspection preserves the payload hash');
 assert.equal(webSearches(fixture).length,beforeInspectSearches);
 const place={name:'Acme office 上海',address:'1 Example Road, 上海',url:'https://acme.example/inspect-shanghai'};
 fixture.webResults.push(venueWebResult(place));fixture.selections.push({status:'found',...place,question:null});
 fixture.enqueue('reply_directly',{reply:'Searching the verified public query now'});
 const originalFetch=globalThis.fetch;globalThis.fetch=async(input,init)=>new URL(String(input)).hostname==='gmail.googleapis.com'?Response.json({emailAddress:'owner@example.test'}):originalFetch(input,init);
 let searched;try{searched=await ask('owner','yes',false,undefined,'venue-conversation');}finally{globalThis.fetch=originalFetch;}
 assert.equal(searched.completion.status,'needs_input');
 const search=webSearches(fixture).at(-1);assert.ok(search);
 assert.ok(String(search.input).includes(consent.query),`actual search input=${String(search.input)}; saved consent query=${consent.query}`);
 const current=await ownerActions().get('owner',action.id);
 assert.equal(current.revision,inspected.revision);assert.deepEqual(current.payload,action.payload,'consent search does not edit the draft');
 const state=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(state.status,'pending');assert.equal(state.actionId,action.id);assert.equal(state.revision,inspected.revision);assert.equal(state.payloadHash,consent.payloadHash);
 assertPrivateCanariesAbsent(fixture);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

test('candidate lists follow the search-consent step and cannot be accepted by replaying yes',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 await askBareAreaForConsent(fixture,action,'上海');
 const candidates=[
  {name:'Acme office Shanghai North',address:'1 Example Road, 上海',url:'https://acme.example/shanghai-north'},
  {name:'Acme office Shanghai South',address:'2 Example Road, 上海',url:'https://acme.example/shanghai-south'},
 ];
 fixture.webResults.push({output:[
  {type:'web_search_call',action:{sources:candidates.map(item=>({url:item.url}))}},
  ...candidates.map(item=>{const content=`${item.name}: ${item.address}. Official visit page. [source]`;return {type:'message',content:[{type:'output_text',text:content,annotations:[{type:'url_citation',url:item.url,title:item.name,start_index:content.indexOf('[source]'),end_index:content.length}]}]};}),
 ]});
 fixture.selections.push({status:'candidates',name:null,address:null,url:null,candidates,question:null});
 fixture.enqueue('reply_directly',{reply:'I found two branches. Which one do you mean?'});
 await ask('owner','yes',false,undefined,'venue-conversation');
 const listed=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(listed.status,'pending');assert.equal(listed.candidates.length,2);assert.equal(listed.query,'Acme office 上海');
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
 const count=webSearches(fixture).length;
 fixture.enqueue('reply_directly',{reply:'Which branch do you mean?'});
 const replay=await ask('owner','yes',false,undefined,'venue-conversation');
 assert.equal(replay.completion.status,'needs_input');assert.equal(webSearches(fixture).length,count,'search consent is consumed; yes does not search again or select a branch');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.candidates.length,2);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
 fixture.enqueue('reply_directly',{reply:'Added the selected branch to the draft'});
 const selected=await ask('owner','the first one',false,undefined,'venue-conversation');
 assert.equal(selected.completion.status,'approval_required');
 const updated=await ownerActions().get('owner',action.id);
 assert.equal(updated.revision,action.revision+1);assert.equal(updated.status,'draft');
 assert.equal(updated.payload.kind,'calendar');if(updated.payload.kind==='calendar')assert.equal(updated.payload.location,`${candidates[0]!.name}, ${candidates[0]!.address}`);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

test('no-match consumes the search consent; a bare replay does not launch another search',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 await askBareAreaForConsent(fixture,action,'Москва');
 fixture.webResults.push({output:[{type:'web_search_call',action:{sources:[]}},{type:'message',content:[{type:'output_text',text:'No verified branch was found.'}]}]});
 fixture.selections.push({status:'no_match',name:null,address:null,url:null,question:null});
 fixture.enqueue('reply_directly',{reply:'I could not verify that branch'});
 await ask('owner','yes',false,undefined,'venue-conversation');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.status,'no_match');
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
 const count=webSearches(fixture).length;
 fixture.enqueue('reply_directly',{reply:'Do you mean Москва as a public location?'});
 await ask('owner','Москва',false,undefined,'venue-conversation');
 assert.equal(webSearches(fixture).length,count,'the same bare place requires fresh consent after no-match');
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.status,'needs_public_lookup_confirmation');
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

for(const reply of ['Unknownville Heights','Jordan Lee','Alex Paris','42 Market Road, Bristol','sk-proj-FAKE-LOCAL-CANARY-991'])test(`unrecognized, person-like, address or credential reply ${reply} never searches`,async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const searches=webSearches(fixture).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 const answer=await ask('owner',reply,false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');assert.equal(webSearches(fixture).length,searches);
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.status,'needs_branch');
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

test('decline clears the consent-only query and a later yes cannot authorize its stale replay',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const searchesBefore=webSearches(fixture).length;
 await askBareAreaForConsent(fixture,action,'上海');
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 await ask('owner','no thanks',false,undefined,'venue-conversation');
 const declined=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(declined.status,'needs_area');assert.equal(declined.query,'Acme office');assert.equal(declined.baseQuery,undefined);assert.equal(declined.areaName,undefined);
 assert.equal(webSearches(fixture).length,searchesBefore);assert.deepEqual(await ownerActions().get('owner',action.id),action);
 fixture.enqueue('reply_directly',{reply:'What public city or branch should I check?'});
 await ask('owner','yes',false,undefined,'venue-conversation');
 assert.equal(webSearches(fixture).length,searchesBefore,'declined consent cannot be replayed on a later turn');
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

test('generic public-search routing cannot bypass a pending exact-query consent',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const consent=await askBareAreaForConsent(fixture,action,'上海');
 const searchesBefore=webSearches(fixture).length;
 fixture.enqueue('search_public_web',{query:'Acme office 上海'});
 const reply=await ask('owner','Could you look it up?',false,undefined,'venue-conversation');
 assert.equal(reply.completion.status,'needs_input');
 assert.equal(webSearches(fixture).length,searchesBefore,'generic search routing must not search before explicit consent');
 const current=await ownerActions().get('owner',action.id);
 assert.deepEqual(current,action,'generic search routing must leave the draft unchanged');
 const pending=fixture.assistant()!.actionIntent.pendingLocationLookup;
 assert.equal(pending.status,'needs_public_lookup_confirmation');assert.equal(pending.query,consent.query);
 assert.equal(pending.payloadHash,consent.payloadHash);assert.equal(pending.revision,consent.revision);
 assertPrivateCanariesAbsent(fixture);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
});

test('unrelated detours do not consume or invoke a pending consent',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const consent=await askBareAreaForConsent(fixture,action,'Москва');
 const searchesBefore=webSearches(fixture).length;
 fixture.enqueue('reply_directly',{reply:'What is the weather?'});
 const detour=await ask('owner','What is the weather?',false,undefined,'venue-conversation');
 assert.ok(detour.completion.status);assert.equal(webSearches(fixture).length,searchesBefore);
 const savedTurns=fixture.sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.role')='assistant' ORDER BY created_at DESC,id DESC").all() as {data:string}[];
 const pendingTurn=savedTurns.map(row=>JSON.parse(row.data) as {actionIntent?:{pendingLocationLookup?:Record<string,unknown>}}).find(turn=>turn.actionIntent?.pendingLocationLookup?.status==='needs_public_lookup_confirmation');
 const stillPending=pendingTurn?.actionIntent?.pendingLocationLookup;assert.ok(stillPending);
 assert.equal(stillPending.status,'needs_public_lookup_confirmation');assert.equal(stillPending.query,consent.query);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

test('a stale draft cannot be searched after the consent was bound to its older revision and hash',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 const consent=await askBareAreaForConsent(fixture,action,'上海');
 const searchesBefore=webSearches(fixture).length;
 const manuallyEdited=await ownerActions().edit('owner',action.id,action.revision,{...action.payload,location:'Owner-entered location'});
 assert.equal(manuallyEdited.revision,action.revision+1);
 fixture.enqueue('reply_directly',{reply:'That draft changed, so I left it alone'});
 await ask('owner','yes',false,undefined,'venue-conversation');
 assert.equal(webSearches(fixture).length,searchesBefore,'stale action/revision/hash must fail before another public search');
 assert.deepEqual(await ownerActions().get('owner',action.id),manuallyEdited);
 assert.match(consent.payloadHash,/^[a-f\d]{64}$/i);
});

test('consent in another conversation cannot authorize the original venue lookup',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 await askBareAreaForConsent(fixture,action,'上海');
 const searchesBefore=webSearches(fixture).length;
 fixture.insert('other-conversation','conversation',{title:'Unrelated synthetic conversation',messageCount:0});
 fixture.enqueue('reply_directly',{reply:'What are you asking me to confirm?'});
 await ask('owner','yes',false,undefined,'other-conversation');
 assert.equal(webSearches(fixture).length,searchesBefore,'consent cannot cross conversation boundaries');
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

for(const reply of ['in Tokyo, Jordan Lee','Tokyo Jordan Lee branch','Tokyo, Jordan Lee'])test(`mixed private person/place phrase ${reply} is rejected before search`,async context=>{
 const {fixture,action}=await pendingAcmeBranch(context,{title:'Jordan Lee Tokyo strategy',description:'Private briefing for Jordan Lee in Tokyo'});
 const searches=webSearches(fixture).length;
 fixture.enqueue('reply_directly',{reply:'Which city or branch should I check?'});
 const answer=await ask('owner',reply,false,undefined,'venue-conversation');
 assert.equal(answer.completion.status,'needs_input');assert.equal(webSearches(fixture).length,searches);
 assert.equal(fixture.assistant()!.actionIntent.pendingLocationLookup.status,'needs_branch');
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});

test('Alice Springs and Victoria homonyms ask for search consent before public lookup',async context=>{
 assert.equal(hasOfflinePlaceName('Alice Springs'),true);assert.equal(hasOfflinePlaceName('Victoria'),true);
 for(const area of ['Alice Springs','Victoria']){
  const {fixture,action}=await pendingAcmeBranch(context);
  const searchesBefore=webSearches(fixture).length;
  await askBareAreaForConsent(fixture,action,area);
  assert.equal(webSearches(fixture).length,searchesBefore);
 }
});

test('cancel while pre-search consent is pending stops without searching or changing Calendar',async context=>{
 const {fixture,action}=await pendingAcmeBranch(context);
 await askBareAreaForConsent(fixture,action,'Москва');
 const searches=webSearches(fixture).length;
 fixture.enqueue('reply_directly',{reply:'Cancelled the venue lookup'});
 await ask('owner','cancel',false,undefined,'venue-conversation');
 assert.equal(webSearches(fixture).length,searches);
 assert.equal(fixture.requests.some(request=>request.url.includes('googleapis.com')&&request.method!=='GET'),false);
 assert.deepEqual(await ownerActions().get('owner',action.id),action);
});
