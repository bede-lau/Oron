import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
import type {Data} from '../lib/oron/store';

export const environment:Data={OPENAI_API_KEY:'venue-regression-key',TOKEN_ENCRYPTION_KEY:btoa('v'.repeat(32)),SITE_ORIGIN:'https://oron.example'};
(globalThis as unknown as Data).__oronVenueEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-venue:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-venue:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!/\.[a-z0-9]+$/i.test(specifier)&&!context.parentURL?.includes('/node_modules/'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-venue:env')return {format:'module',source:'export const env=globalThis.__oronVenueEnv;',shortCircuit:true};
  if(url==='oron-venue:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 },
});
export const {ask}=await import('../lib/oron/agent.ts');
export const {seal}=await import('../lib/oron/store.ts');
export const {ownerActions}=await import('../lib/oron/actions.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Context={after:(fn:()=>void)=>void};
export const candidate={name:'Strand Campus',address:'Strand, London, WC2R 2LS',url:'https://www.kcl.ac.uk/visit/strand-campus'};
export function venueWebResult(venue:typeof candidate){
 const content=`${venue.name}: ${venue.address}. Official visit page. [source]`;
 return {output:[{type:'web_search_call',action:{sources:[{url:venue.url}]}},{type:'message',content:[{type:'output_text',text:content,annotations:[{type:'url_citation',url:venue.url,title:venue.name,start_index:content.indexOf('[source]'),end_index:content.length}]}]}]};
}
export const bookingArgs=(query:unknown='strand campus KCL')=>({request:'Schedule a calendar event',contextMode:'new_event',title:'Synthetic appointment',date:'2026-10-29',startTime:'10:00',endTime:null,durationMinutes:60,location:null,description:null,colour:null,venueSearchQuery:query});
export function venueFixture(context:Context,provider?:typeof fetch,publicProvider?:typeof fetch){
 const sqlite=new DatabaseSync(':memory:');context.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 const original=globalThis.fetch;context.after(()=>{globalThis.fetch=original;});
 const requests:{url:string;method:string;body:Data|null}[]=[],decisions:{name:string;arguments:Data}[]=[],selections:Data[]=[],webResults:Data[]=[];
 const boundDecisions:{name:string;arguments:Data}[]=[];
 const models:Data[]=[];
 const publicPages=new Map<string,(input:RequestInfo|URL,init?:RequestInit)=>Response|Promise<Response>>();
 const publicRequests:{url:string;init:RequestInit|undefined}[]=[];
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input)),method=init?.method||'GET',body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  requests.push({url:url.href,method,body});
  if(url.hostname==='www.googleapis.com'){
   assert.equal(method,'GET','all provider writes are blocked in this fixture');
   return Response.json({items:[],timeZone:'Europe/London',accessRole:'owner'});
  }
  if(url.hostname!=='api.openai.com'){
   assert.equal(method,'GET','public page fixtures are read-only');
   assert.equal(url.protocol,'https:');assert.equal(init?.credentials,'omit');assert.equal(init?.referrerPolicy,'no-referrer');assert.equal(init?.redirect,'manual');
   const headers=new Headers(init?.headers);assert.equal(headers.has('authorization'),false);assert.equal(headers.has('cookie'),false);assert.equal(headers.has('referer'),false);
   const page=publicPages.get(url.href)||publicProvider;assert.ok(page,'only explicit page fixtures or the bounded live public-page broker may be read');
   publicRequests.push({url:url.href,init});return page(input,init);
  }
  models.push(body!);
  if(provider)return provider(input,init);
  if(body?.tools?.some((tool:Data)=>tool.type==='web_search')){
   const result=webResults.shift();
   if(result?.error)return new Response('{}',{status:Number(result.error)});
   if(result)return Response.json(result);
   return Response.json(venueWebResult(candidate));
  }
  if(body?.text?.format?.name==='calendar_venue_resolution'){
   const sources=JSON.parse(body.input).sources as {context:string;name?:string;address?:string}[];
   const addressClaims=sources.flatMap((source,sourceIndex)=>{
    if(source.name&&source.address)return [{sourceIndex,name:source.name,address:source.address}];
    const match=source.context.match(/^(.+?): (.+?)\. Official visit page\./)||source.context.match(/^(.+?)\. Address: (.+?)\. \[source\]/)||source.context.match(/^(.+?)\. Address: (.+?)\.$/);
    return match?[{sourceIndex,name:match[1],address:match[2]}]:[];
   });
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({addressClaims,...(selections.shift()||{status:'found',...candidate,question:null})})}]}]});
  }
  const offered=(body?.tools||[]) as {name?:string}[];
  const bounded=offered.find(tool=>tool.name==='continue_calendar_venue_review'||tool.name==='read_separate_public_question');
  let decision=decisions.shift();
  if(bounded?.name){
   assert.deepEqual(offered.map(tool=>tool.name).sort(),[bounded.name,'clarify_request'].sort());
   const input=JSON.parse(body!.input);
   assert.deepEqual(Object.keys(input).sort(),['attachments','message','recentTurns']);
   assert.deepEqual(input.attachments,[]);
   assert.deepEqual(input.recentTurns,[]);
   if(bounded.name==='continue_calendar_venue_review')assert.equal(input.message,'The owner asked to continue or replied to the active Calendar venue review.');
   // Previous venue fixtures queued the general router answer. A bounded venue
   // turn uses its own tool, while new tests can script an actual bounded failure.
   decision=boundDecisions.shift()??{name:bounded.name,arguments:{}};
  }
  assert.ok(decision,'each production router call needs a fixture decision');
  if(decision.name==='router_http_error')return new Response('{}',{status:Number(decision.arguments.status)});
  return Response.json({output:[{type:'function_call',name:decision.name,arguments:JSON.stringify(decision.arguments)}],usage:{input_tokens:10,output_tokens:10}});
 };
 const insert=(id:string,kind:string,data:Data,at=Date.now()-60000)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify({...data,createdAt:at,updatedAt:at}),at,at);
 const connect=async()=>{sqlite.prepare('INSERT INTO keys VALUES(?,?,1)').run('settings:owner',JSON.stringify({timeZone:'Europe/London',googleAccessToken:await seal('synthetic-calendar-token','owner'),googleExpires:Date.now()+3600000,googleScopes:['https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events'],googleConnectionId:'venue-fixture-connection'}));};
 const enqueue=(name:string,args:Data)=>decisions.push({name,arguments:args});
 const assistant=()=>{const row=sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.role')='assistant' ORDER BY created_at DESC,id DESC LIMIT 1").get();return row?JSON.parse(String(row.data)) as Data:null;};
 const seedDraft=async(kind:'calendar'|'calendar-update'='calendar')=>{
  insert('venue-conversation','conversation',{title:'Synthetic venue test',messageCount:4});
  const request='Add an event for 10am tomorrow called "Synthetic appointment" at strand campus KCL';
  const payload=kind==='calendar'?{kind,calendarId:'primary',title:'Synthetic appointment',start:'2026-10-29T10:00:00.000Z',end:'2026-10-29T11:00:00.000Z',timeZone:'Europe/London',location:'',description:'Keep exact notes',colorId:'9'}:{kind,calendarId:'primary',eventId:'synthetic-existing-event',title:'Synthetic appointment',start:'2026-10-29T10:00:00.000Z',end:'2026-10-29T11:00:00.000Z',timeZone:'Europe/London',location:'',previous:{start:'2026-10-29T10:00:00.000Z',end:'2026-10-29T11:00:00.000Z',location:'',etag:'"synthetic-etag"',updated:'2026-10-28T00:00:00Z'}};
  if(payload.kind==='calendar-update')payload.previous.location='Previous synthetic venue';
  const action=await ownerActions().create('owner',payload,{conversationId:'venue-conversation',sourceRevisions:[],memoryRevisions:[],wikiRevisions:[],idempotencyKey:'synthetic-seed-'+kind});
  const base=Date.now()-60000;
  insert('old-user','message',{conversationId:'venue-conversation',role:'user',content:'Show my agenda for October 27, 2026'},base);
  insert('old-assistant','message',{conversationId:'venue-conversation',role:'assistant',content:{summary:'STALE OCTOBER 27 AGENDA'},calendarAgenda:{date:'2026-10-27',timeZone:'Europe/London',label:'Oct 27'}},base+1);
  insert('current-user','message',{conversationId:'venue-conversation',role:'user',content:request},base+2);
  insert('current-assistant','message',{conversationId:'venue-conversation',role:'assistant',content:{summary:'Draft ready'},completion:{status:'approval_required'},actionIntent:{request,status:'drafted',actionId:action.id},actionIds:[action.id]},base+3);
  return action;
 };
 const enqueueBound=(name:string,args:Data={})=>boundDecisions.push({name,arguments:args});
 return {sqlite,requests,decisions,selections,webResults,models,publicPages,publicRequests,insert,connect,enqueue,enqueueBound,assistant,seedDraft};
}
