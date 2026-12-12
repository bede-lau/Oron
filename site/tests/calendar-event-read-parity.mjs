// Manual parity check. Run from site with the repository's native test loader.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const pin='867185f107e2305d111464ad859d67facd735e48';
const root=new URL('../',import.meta.url);
const adapterPaths=['agenda','evidence','events-read','existing'].map(name=>'lib/oron/calendar-'+name+'.ts');
const installed=new Set();
const mode=process.argv[2];
if(mode==='--pinned'){
 const sources=new Map(adapterPaths.map(path=>[fileURLToPath(new URL(path,root)),
  execFileSync('git',['show',pin+':site/'+path],{cwd:root,encoding:'utf8'})]));
 registerHooks({load(url,context,next){
  if(!url.startsWith('file:'))return next(url,context);
  const path=fileURLToPath(url),source=sources.get(path);
  if(source===undefined)return next(url,context);
  installed.add(path);
  return {format:'module',shortCircuit:true,source:ts.transpileModule(source,{
   compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022},
  }).outputText};
 }});
}
if(mode==='--pinned'||mode==='--candidate'){
 const {env}=await import('cloudflare:workers');
 const {seal}=await import('../lib/oron/store.ts');
 const {findExistingInvite,runCalendarEvidencePreflight,recheckCalendarDuplicate}=await import('../lib/oron/calendar-evidence.ts');
 const {findExistingCalendarEvent,calendarEventConnectionGuard}=await import('../lib/oron/calendar-existing.ts');
 const {readCalendarAgenda}=await import('../lib/oron/calendar-agenda.ts');
 const {readCalendarBusy}=await import('../lib/oron/calendar-availability.ts');

 const clock=Date.parse('2026-10-20T12:00:00Z');
 Date.now=()=>clock;
 globalThis.fetch=async()=>{throw new Error('Unexpected live provider request');};
 const owner='synthetic-owner',date='2026-10-25',timeZone='Europe/London';
 const start='2026-10-25T12:00:00Z',end='2026-10-25T13:00:00Z',range=[Date.parse(start),Date.parse(end)];
 env.TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64');
 const encrypted=await seal('synthetic-provider-token',owner);
 const connection={googleAccessToken:encrypted,googleRefreshToken:'synthetic-refresh-fence',googleExpires:clock+3_600_000,googleConnectionId:'fixture-account'};
 const event={id:'synthetic-meeting',summary:'Calendar fixture Meetup',status:'confirmed',start:{dateTime:start},end:{dateTime:end},
  htmlLink:'https://www.google.com/calendar/event?eid=fixture',description:'fixture description',location:'Lab 2',iCalUID:'fixture-uid',etag:'fixture-revision',updated:start};
 const target={calendarIds:['primary'],date,timeZone,title:event.summary,start:range[0],end:range[1],uid:event.iCalUID,location:'Lab 2'};
 const payload={kind:'calendar',calendarId:'primary',title:event.summary,start,end,timeZone,location:'Lab 2'};
 const regular={
  'empty page':()=>Response.json({items:[]}),
  'eligible timed event':()=>Response.json({items:[event]}),
  'mixed cancellation and declines':()=>Response.json({items:[{...event,status:'cancelled'},{...event,id:'declined',attendees:[{self:true,responseStatus:'declined'}]}]}),
  'all-day row':()=>Response.json({items:[{...event,start:{date},end:{date:'2026-10-26'}}]}),
  'event links are projected safely':()=>Response.json({items:[{...event,htmlLink:'https://calendar.google.com:444/calendar/event'}]}),
  'missing event list':()=>Response.json({items:null}),
  'malformed JSON':()=>new Response('{invalid'),
  'not a JSON object':()=>Response.json([]),
  'absent body':()=>new Response(null),
  'small-limit body overrun':()=>Response.json({items:[event],padding:'x'.repeat(256_001)}),
  'large-limit body overrun':()=>Response.json({items:[event],padding:'x'.repeat(512_001)}),
  'bounded cursor exhausts budget':(url)=>Response.json({items:[],nextPageToken:'p'+(Number(url.searchParams.get('pageToken')?.slice(1)||'0')+1)}),
  'two pages complete':url=>url.searchParams.has('pageToken')?Response.json({items:[event]}):Response.json({items:[],nextPageToken:'p2'}),
  'malformed false continuation':()=>Response.json({items:[event],nextPageToken:false}),
  'oversized continuation':()=>Response.json({items:[event],nextPageToken:'x'.repeat(2_001)}),
  'network failure':()=>{throw new Error('fixture network failure');},
  ...Object.fromEntries([302,401,403,404,500].map(status=>['HTTP '+status,()=>new Response('fixture',{status})])),
 };
 const outcomes={};
 async function observe(reader,label,handler,config={}){
  const trace=[];
  let reads=0;
  env.DB={prepare(sql){
   assert.equal(sql,'SELECT value FROM keys WHERE key=?');
   return {bind(key){return {first:async()=>{
    assert.equal(key,'settings:'+owner);
    trace.push(['settings',++reads]);
    if(config.disconnected)return null;
    if(config.malformedSettings)return {value:'{not json'};
    return {value:JSON.stringify({...connection,...(config.noRefreshGuard?{googleRefreshToken:null}:{}),
     ...(config.rotateAt===reads?{googleConnectionId:'rotated-fixture-account'}:{})})};
   }};}};
  }};
  const timeout=AbortSignal.timeout;
  AbortSignal.timeout=ms=>{trace.push(['timeout',ms]);return timeout(ms);};
  const guard=({field,value})=>({field,value:value===encrypted?'sealed-access-fence':value});
  const fetcher=async(input,init)=>{
   const url=new URL(String(input));
   assert.equal(url.origin,'https://www.googleapis.com');
   assert.equal(init.method??'GET','GET');
   trace.push(['request',url.href,[...new Headers(init.headers)],init.redirect,init.signal?.aborted]);
   return handler(url);
  };
  const options={fetcher,onConnectionGuard:value=>trace.push(['guard',guard(value)]),
   ...(config.liveSettings?{}:{token:async()=>{trace.push(['token']);if(config.tokenError)throw new Error(config.tokenError);return 'synthetic-provider-token';}})};
  const calendars=config.calendars??['primary'];
  let outcome;
  try{
   if(reader==='invite')outcome=await findExistingInvite(owner,{...target,calendarIds:calendars,...config.target},options);
   if(reader==='agenda')outcome=await readCalendarAgenda(owner,calendars,date,timeZone,options);
   if(reader==='busy')outcome=await readCalendarBusy(owner,calendars,range[0],range[1],timeZone,{...options,includeTitles:config.includeTitles});
   if(reader==='exact'){
    outcome=await findExistingCalendarEvent(owner,payload,options);
    const weak=outcome&&calendarEventConnectionGuard(outcome);
    if(weak)trace.push(['guard on exact match',guard(weak)]);
   }
   if(reader==='preflight')outcome=await runCalendarEvidencePreflight({owner,event:{name:event.summary,terms:['fixture','meetup'],quoted:true},
    anchorDate:date,timeZone,calendarIds:calendars,now:clock,user:{title:event.summary,location:'Lab 2',slot:{start:range[0],end:range[1]}},
    options:{calendar:options,gmail:{...options,now:()=>clock,createClient:()=>({listGmailWithCalendarParts:async(query,limit)=>{trace.push(['gmail',query,limit]);return [];}})}}});
   if(reader==='recheck')outcome=await recheckCalendarDuplicate(owner,payload,{calendars,uid:event.iCalUID,separateFrom:[]},options);
  }catch(error){outcome={error:error.name,message:error.message};}
  finally{AbortSignal.timeout=timeout;}
  outcomes[reader+' / '+label]={outcome,trace};
 }
 for(const reader of ['invite','agenda','busy','exact']){
  for(const [label,handler] of Object.entries(regular))await observe(reader,label,handler);
  for(const [label,config] of Object.entries({
   'stored account and guard timing':{liveSettings:true},
   'stored connection changed after token':{liveSettings:true,rotateAt:3},
   'stored connection changed after read':{liveSettings:true,rotateAt:4},
   'stored account uses access guard':{liveSettings:true,noRefreshGuard:true},
   'stored connection missing':{liveSettings:true,disconnected:true},
   'stored settings malformed':{liveSettings:true,malformedSettings:true},
   'injected token needs reconnect':{tokenError:'Token expired'},
   'injected token temporarily unavailable':{tokenError:'Fixture outage'},
  }))await observe(reader,label,regular['eligible timed event'],config);
 }
 for(const reader of ['invite','agenda','busy']){
  await observe(reader,'selected calendars dedup and order',regular['empty page'],{calendars:['secondary','primary','primary','','bad\n']});
  await observe(reader,'different connected calendar caps',regular['empty page'],{calendars:Array.from({length:7},(_,i)=>'calendar-'+i)});
  await observe(reader,'no valid calendars',regular['empty page'],{calendars:['','bad\n']});
 }
 await observe('invite','UID conflict uses similarity',regular['eligible timed event'],{target:{explicitTitle:true,title:'Other meetup'}});
 await observe('invite','window extends to the exact requested end',regular['empty page'],{target:{end:Date.parse('2026-10-26T03:00:00Z')}});
 await observe('busy','explicit title projection',regular['eligible timed event'],{includeTitles:true});
 for(const reader of ['preflight','recheck'])for(const label of ['empty page','eligible timed event','HTTP 404','bounded cursor exhausts budget'])await observe(reader,label,regular[label]);

 if(mode==='--pinned')assert.deepEqual([...installed].sort(),adapterPaths.map(path=>fileURLToPath(new URL(path,root))).sort());
 process.stdout.write(JSON.stringify(outcomes));
}else{
 test('Calendar evidence, agenda, availability and exact-match reads preserve the pinned transport and results',()=>{
  const probe=mode=>JSON.parse(execFileSync(process.execPath,[
   '--disable-warning=ExperimentalWarning','--experimental-loader','./tests/node-loader.mjs',fileURLToPath(import.meta.url),mode,
  ],{cwd:root,encoding:'utf8',env:Object.fromEntries(Object.entries(process.env).filter(([key])=>key!=='OPENAI_API_KEY'))}));
  const baseline=probe('--pinned'),candidate=probe('--candidate');
  assert.equal(baseline['invite / eligible timed event'].outcome.status,'match');
  assert.equal(baseline['agenda / eligible timed event'].outcome.status,'complete');
  assert.equal(baseline['exact / eligible timed event'].outcome.id,'synthetic-meeting');
  assert.equal(baseline['invite / HTTP 404'].outcome.reason,'Google Calendar returned an error');
  for(const name of Object.keys(baseline))assert.deepEqual(candidate[name],baseline[name],name);
  assert.deepEqual(Object.keys(candidate),Object.keys(baseline));
  console.log(Object.keys(baseline).length+' exact Calendar result, request and guard traces');
 });
}
