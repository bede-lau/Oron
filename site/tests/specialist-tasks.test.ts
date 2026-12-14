import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token',SERVICE_TICKS_ENABLED:'true'};(globalThis as unknown as Data).__oronSpTaskEnv=environment;(globalThis as unknown as Data).__oronHealthUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-sptask:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-sptask:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-sptask:env')return {format:'module',source:'export const env=globalThis.__oronSpTaskEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-sptask:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronHealthUser;',shortCircuit:true};return next(url,context);}});


type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void},beforeWrite?:(values:SQLInputValue[])=>void){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT, attempts INTEGER DEFAULT 0, payload TEXT, created_at INTEGER, updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>{if(sql.startsWith("UPDATE records SET data=?"))beforeWrite?.(values);return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{const results=[];for(const stmt of statements)results.push(await stmt.run());return results;}};
 const insert=(id:string,kind:string,data:unknown,at=1)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),at,at);
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=(async()=>{throw new Error('no network in this fixture');}) as typeof fetch;
 return {sqlite,insert};
}

const {runJoinedTask,cancelTask,getTask,getChild,listTasks,planSlices,ANALYST_PROFILES,TASK_LIMITS,validateAnalystProfile}=await import('../lib/oron/specialist-tasks.ts');
type Adapters=import('../lib/oron/specialist-tasks.ts').SpecialistAdapters;
const {invalidateSource}=await import('../lib/oron/sources.ts');
const {consumeEvents}=await import('../lib/oron/event-consumer.ts');
const {GET:ROUTE_GET,POST:ROUTE_POST}=await import('../app/api/[...path]/route.ts');

const T0=Date.parse('2026-03-02T09:00:30Z');
const wait=(ms:number)=>new Promise(r=>setTimeout(r,ms));
function adapters(overrides:Partial<Adapters>={},log:string[]=[]):Adapters{
 return {
  public:async(query)=>{log.push('public:'+query);return [{title:'Public page',url:'https://example.org/a',snippet:'public snippet'},{title:'Insecure',url:'http://example.org/b',snippet:'dropped'}];},
  sources:async(_owner,sourceIds,query)=>{log.push('sources:'+sourceIds.join(',')+':'+query);return sourceIds.map(id=>({id:`doc-${id}`,sourceId:id,title:`Doc ${id}`,url:`https://site/sources/${id}`,snippet:`content of ${id}`})).concat([{id:'doc-leak',sourceId:'src-other',title:'Leak',url:'https://site/sources/src-other',snippet:'must be filtered'}]);},
  calendar:async(_owner,slice)=>{log.push('calendar:'+slice.date+':'+(slice.endDate||''));return [{id:'ev1',title:'Standup',when:`${slice.date} 09:00`,url:'https://calendar/ev1'}];},
  ...overrides,
 };
}
const seedSources=(insert:ReturnType<typeof fixture>['insert'])=>{for(const id of ['src-a','src-b','src-other'])insert(id,'source',{provider:'drive',title:`Source ${id}`,status:'ready',accessStatus:'available',revision:1});};

test('profiles are read-only with bounded budgets and every slice is validated before any read',async t=>{
 const {insert}=fixture(t);seedSources(insert);
 for(const profile of Object.values(ANALYST_PROFILES)){assert.equal(validateAnalystProfile(profile).id,profile.id);assert.ok(profile.budgetMs<=TASK_LIMITS.maxChildMs);}
 assert.throws(()=>validateAnalystProfile({...ANALYST_PROFILES['document-analyst'],operation:'telegram.send' as never}),/read|approval|Unknown|operation/i);
 await assert.rejects(planSlices('owner','Compare the plan',[{profileId:'document-analyst',sourceIds:['src-missing']}],'Europe/London'),/not available/);
 await assert.rejects(planSlices('owner','Compare the plan',[{profileId:'document-analyst',sourceIds:[]}],'Europe/London'),/Select 1 to/);
 await assert.rejects(planSlices('owner','Agenda',[{profileId:'calendar-analyst',date:'2026-03-02',endDate:'2026-03-20'}],'Europe/London'),/1 to 7 days/);
 await assert.rejects(planSlices('owner','Agenda',[{profileId:'calendar-analyst',date:'tomorrow'}],'Europe/London'),/YYYY-MM-DD/);
 await assert.rejects(planSlices('owner','x',[{profileId:'nope'}],'Europe/London'),/Unknown specialist/);
 await assert.rejects(planSlices('owner','x',[{profileId:'calendar-analyst',date:'2026-03-02'},{profileId:'calendar-analyst',date:'2026-03-03'}],'Europe/London'),/allows 1 specialist/);
 const planned=await planSlices('owner','Compare the plan with my week',[{profileId:'document-analyst',sourceIds:['src-a','src-a']},{profileId:'calendar-analyst',date:'2026-03-02',endDate:'2026-03-04'}],'Europe/London');
 assert.deepEqual(planned.map(p=>p.slice),[{kind:'selected_sources',sourceIds:['src-a'],query:'Compare the plan with my week'},{kind:'calendar_agenda',date:'2026-03-02',endDate:'2026-03-04',timeZone:'Europe/London'}]);
});

test('a joined task runs independent specialists on isolated slices and the parent synthesises evidence only',async t=>{
 const {insert,sqlite}=fixture(t);seedSources(insert);
 const log:string[]=[];
 const task=await runJoinedTask('owner',{requestText:'Compare the plan with my week',specialists:[{profileId:'document-analyst',sourceIds:['src-a']},{profileId:'document-analyst',sourceIds:['src-b']},{profileId:'calendar-analyst',date:'2026-03-02'},{profileId:'public-researcher',query:'Compare the plan'}]},{adapters:adapters({},log),watchMs:50});
 assert.equal(task.status,'complete');assert.equal(task.evidenceOnly,true);assert.equal(task.approval,false);
 assert.ok(log.includes('sources:src-a:Compare the plan with my week'));assert.ok(log.includes('sources:src-b:Compare the plan with my week'));
 assert.ok(!log.some(l=>l.includes('src-a,src-b')),'each document child saw only its own sources');
 const children=await Promise.all(task.childIds.map(id=>getChild('owner',id)));
 const docA=children.find(c=>c!.slice.kind==='selected_sources'&&c!.slice.sourceIds[0]==='src-a')!;
 assert.deepEqual(docA.evidence.map(e=>e.reference),['https://site/sources/src-a'],'evidence from outside the slice is discarded');
 const refs=task.synthesis!.evidence.map(e=>e.reference);
 assert.ok(refs.includes('https://site/sources/src-a')&&refs.includes('https://site/sources/src-b')&&refs.includes('https://calendar/ev1')&&refs.includes('https://example.org/a'));
 assert.ok(!refs.includes('https://site/sources/src-other')&&!refs.includes('http://example.org/b'));
 assert.match(task.synthesis!.summary,/Document analyst found 1 item, Document analyst found 1 item, Calendar analyst found 1 item, Public researcher found 1 item/);
 assert.ok(task.synthesis!.limitations.some(l=>/cannot approve, send or change/.test(l)));
 assert.ok(!JSON.stringify(task).includes('\u2014'));
 assert.equal((await listTasks('owner')).length,1);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='event' AND id LIKE 'event:owner:specialist.completed:%'").get()!.n,1);
 const otherTask=await getTask('other',task.id);assert.equal(otherTask,null,'tasks are owner scoped');
});

test('cancellation aborts active reads and discards late results',{timeout:8_000},async t=>{
 const {insert}=fixture(t);seedSources(insert);
 let aborted=false;
 const started=Promise.withResolvers<void>();
 const slow:Partial<Adapters>={sources:async(_o,ids,_q,signal)=>new Promise(resolve=>{
  signal.addEventListener('abort',()=>{
   aborted=true;
   resolve(ids.map(id=>({id,sourceId:id,title:'late',url:'https://late',snippet:'late'})));
  },{once:true});
  started.resolve();
 })};
 const running=runJoinedTask('owner',{requestText:'Slow read',specialists:[{profileId:'document-analyst',sourceIds:['src-a']}]},{adapters:adapters(slow),watchMs:50});
 await started.promise;
 const tasks=await listTasks('owner');assert.equal(tasks.length,1);assert.equal(tasks[0].status,'running');
 const cancelled=await cancelTask('owner',tasks[0].id);
 assert.equal(cancelled.status,'cancelled');
 const finished=await running;
 assert.equal(finished.status,'cancelled');assert.ok(aborted,'the provider call was aborted');
 const child=await getChild('owner',finished.childIds[0]);
 assert.equal(child!.status,'cancelled');assert.deepEqual(child!.evidence,[]);
 assert.equal(finished.synthesis!.evidence.length,0);
});

test('revoking a sliced source mid-read aborts that child only, and the consumer cancels queued children of that slice',async t=>{
 const {insert,sqlite}=fixture(t);seedSources(insert);
 const slow:Partial<Adapters>={sources:async(_o,ids,_q,signal)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve(ids.map(id=>({id,sourceId:id,title:'doc',url:`https://site/${id}`,snippet:'x'}))),900);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('aborted'));});})};
 const running=runJoinedTask('owner',{requestText:'Read both',specialists:[{profileId:'document-analyst',sourceIds:['src-a']},{profileId:'document-analyst',sourceIds:['src-b']}]},{adapters:adapters(slow),watchMs:50});
 await wait(150);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked','$.status','revoked') WHERE id='src-a'").run();
 const finished=await running;
 assert.equal(finished.status,'partial');
 const children=await Promise.all(finished.childIds.map(id=>getChild('owner',id)));
 const a=children.find(c=>c!.slice.kind==='selected_sources'&&c!.slice.sourceIds[0]==='src-a')!;const b=children.find(c=>c!.slice.kind==='selected_sources'&&c!.slice.sourceIds[0]==='src-b')!;
 assert.equal(a.status,'cancelled');assert.equal(b.status,'done');
 assert.ok(finished.synthesis!.limitations.some(l=>/partial/.test(l)));
 assert.deepEqual(finished.synthesis!.evidence.map(e=>e.reference),['https://site/src-b']);
 insert('sptask-x:0:document-analyst','specialist-child',{taskId:'sptask-x',profileId:'document-analyst',status:'queued',slice:{kind:'selected_sources',sourceIds:['src-b'],query:'q'},evidence:[],budget:{budgetMs:1000,deadlineAt:T0},privacyRevision:0});
 await invalidateSource('owner','src-b');
 const consumed=await consumeEvents('owner',{now:T0});
 assert.ok(consumed.handled>=1);
 assert.equal((await getChild('owner','sptask-x:0:document-analyst'))!.status,'cancelled');
});

test('privacy revision changes, failures and budgets fence children without granting anything',async t=>{
 const {insert,sqlite}=fixture(t);seedSources(insert);
 const failing:Partial<Adapters>={calendar:async()=>{throw new Error('Calendar is not connected. token=sk-secretvalue1234567890');},public:async(_q,signal)=>new Promise((_r,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted'))))};
 const task=await runJoinedTask('owner',{requestText:'Plan the week',budgetMs:1200,specialists:[{profileId:'calendar-analyst',date:'2026-03-02'},{profileId:'document-analyst',sourceIds:['src-a']},{profileId:'public-researcher',query:'plan the week'}]},{adapters:adapters(failing),watchMs:50});
 assert.equal(task.status,'partial');
 const statuses=Object.fromEntries((await Promise.all(task.childIds.map(id=>getChild('owner',id)))).map(c=>[c!.profileId,c!.status]));
 assert.deepEqual(statuses,{'calendar-analyst':'failed','document-analyst':'done','public-researcher':'expired'});
 assert.ok(task.budget.totalMs===1200);
 assert.ok(!JSON.stringify(task).includes('sk-secretvalue')&&!JSON.stringify(await Promise.all(task.childIds.map(id=>getChild('owner',id)))).includes('sk-secretvalue'),'failure detail never carries secrets');
 const slow:Partial<Adapters>={sources:async(_o,ids,_q,signal)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve(ids.map(id=>({id,sourceId:id,title:'doc',url:`https://site/${id}`,snippet:'x'}))),700);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('aborted'));});})};
 const running=runJoinedTask('owner',{requestText:'Read',specialists:[{profileId:'document-analyst',sourceIds:['src-b']}]},{adapters:adapters(slow),watchMs:50});
 await wait(150);
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('privacy-revision:owner','owner','privacy-revision',JSON.stringify({revision:7}),1,1);
 const finished=await running;
 assert.equal((await getChild('owner',finished.childIds[0]))!.status,'cancelled');
 assert.equal(finished.status,'cancelled');
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind NOT IN ('source','specialist-task','specialist-child','event','privacy-revision')").get()!.n,0,'no approvals, actions or messages were created');
});

test('the owner API runs, lists and cancels joined tasks with evidence-only output',async t=>{
 const {insert,sqlite}=fixture(t);seedSources(insert);
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner','owner',1);
 const call=async(method:'GET'|'POST',path:string,body?:unknown)=>{const request=new Request('https://oron.test/api/'+path,{method,headers:{'content-type':'application/json',origin:'https://oron.test'},...(body?{body:JSON.stringify(body)}:{})});const response=await (method==='GET'?ROUTE_GET:ROUTE_POST)(request);return {status:response.status,body:await response.json() as Data};};
 const profiles=await call('GET','specialists');
 assert.ok((profiles.body.profiles as Data[]).some(p=>p.id==='document-analyst'&&p.writes===false&&p.privacySlice==='selected_sources'));
 const bad=await call('POST','specialists/tasks',{requestText:'x',specialists:[{profileId:'document-analyst',sourceIds:['src-missing']}]});
 assert.equal(bad.status,409);
 const listed=await call('GET','specialists/tasks');
 assert.deepEqual(listed.body.tasks,[],'a rejected plan creates no task');
});

test('the production sources adapter reads only the selected documents and reports them even when the request shares no words',async t=>{
 const {insert}=fixture(t);
 insert('src-a','source',{provider:'notebook',title:'Launch notes',status:'ready',accessStatus:'available',content:'## Launch notes\nOwned QA fixture. The launch review is on Friday at 10:00. Maya owns the checklist.',revision:1,documentCount:1});
 insert('src-b','source',{provider:'notebook',title:'Private diary',status:'ready',accessStatus:'available',content:'## Private diary\nSecret plans for the Friday launch party.',revision:1,documentCount:1});
 const {defaultAdapters}=await import('../lib/oron/specialist-tasks.ts');
 const adapters=await defaultAdapters();
 const hits=await adapters.sources('owner',['src-a'],'what do my documents say',new AbortController().signal);
 assert.ok(hits.length>=1,'the chosen document is reported');
 assert.ok(hits.every(h=>h.sourceId==='src-a'),'nothing from an unselected source leaks into the slice');
 assert.match(hits.map(h=>h.snippet).join(' '),/launch review/i);
 assert.doesNotMatch(JSON.stringify(hits),/Secret plans/);
});

test('the chat commands run through ask(): specialists need a slice, tool calls need an approved connection, and neither creates an action',async t=>{
 const {sqlite}=fixture(t);
 const {ask}=await import('../lib/oron/agent.ts');
 const none=await ask('owner','specialists: what is on my plate',false,[]);
 assert.match(String(none.reply.summary),/Specialists need something to read/);
 assert.doesNotMatch(String(none.reply.summary),/[.]$|—/);
 const tool=await ask('owner','tool: echo {"text":"hi"}',false,[]);
 assert.match(String(tool.reply.summary),/not approved/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get()!.n,0,'no action draft was created');
});

const agenda={profileId:'calendar-analyst',date:'2028-02-29'};
const selected={profileId:'document-analyst',sourceIds:['src-a']};

test('both endpoints must be actual civil dates before dispatch',async t=>{
 const {sqlite}=fixture(t),calls:string[]=[];
 for(const date of ['2027-02-29','2028-02-30','2028-00-14','2028-04-31','2028-13-01','2028-03-00']){
  for(const specialist of [{...agenda,date},{...agenda,endDate:date}]){
   await assert.rejects(runJoinedTask('owner',{requestText:'Agenda',specialists:[specialist]},{adapters:adapters({},calls)}),/YYYY-MM-DD/);
  }
 }
 assert.deepEqual(calls,[]);
 assert.equal(sqlite.prepare('SELECT count(*) AS n FROM records').get()?.n,0);
 assert.equal((await planSlices('owner','Agenda',[{...agenda,endDate:'2028-03-06'}],'UTC')).length,1);
});

test('a late adapter cannot commit evidence before the timer gets CPU',async t=>{
 fixture(t);
 let clock=T0;
 t.mock.method(Date,'now',()=>clock);
 for(const budget of [1000,60000])for(const offset of [-1,0,1]){
  const task=await runJoinedTask('owner',{requestText:'Agenda',specialists:[agenda],budgetMs:budget},{adapters:adapters({
   calendar:async(...args)=>{clock+=Math.min(budget,15000)+offset;return adapters().calendar(...args);}
  })});
  assert.equal(task.synthesis?.perSpecialist[0].status,offset<0?'done':'expired');
  assert.equal(task.synthesis?.evidence.length,offset<0?1:0);
 }
});

test('missing child rows stay in their original slots and never make a join complete',async t=>{
 const {sqlite,insert}=fixture(t);seedSources(insert);
 for(const mask of [1,2,3]){
  const task=await runJoinedTask('owner',{requestText:'Read '+mask,specialists:[agenda,selected]},{adapters:adapters({
   calendar:async(...args)=>{
    sqlite.prepare("DELETE FROM records WHERE kind='specialist-child' AND ((1 << CAST(substr(id,instr(id,':')+1,1) AS INTEGER)) & ?) != 0").run(mask);
    return adapters().calendar(...args);
   }
  })});
  assert.equal(task.status,mask===3?'failed':'partial');
  assert.deepEqual(task.synthesis?.perSpecialist.map(p=>p.childId),task.childIds);
  assert.deepEqual(task.synthesis?.perSpecialist.map(p=>p.status),[1,2].map(bit=>bit&mask?'failed':'done'));
  assert.equal(task.synthesis?.evidence.length,mask===3?0:1);
 }
});

test('a declined final write cannot emit a completion receipt',async t=>{
 const {sqlite}=fixture(t);
 sqlite.exec("CREATE TRIGGER decline BEFORE UPDATE ON records WHEN OLD.kind='specialist-task' BEGIN SELECT RAISE(ABORT,'write failed'); END");
 await assert.rejects(runJoinedTask('owner',{requestText:'Agenda',specialists:[agenda]},{adapters:adapters()}),/write failed/);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='event'").get()?.n,0);
});

test('source expiry also fences raw fallback, planning and reads in flight',async t=>{
 const {insert,sqlite}=fixture(t);
 let clock=T0;
 t.mock.method(Date,'now',()=>clock);
 const {defaultAdapters}=await import('../lib/oron/specialist-tasks.ts');
 insert('src-a','source',{status:'ready',content:'Expired test content',expiresAt:T0+1});
 const task=await runJoinedTask('owner',{requestText:'Read',specialists:[selected]},{adapters:adapters({
  sources:async(...args)=>{clock++;return adapters().sources(...args);}
 })});
 assert.equal(task.status,'cancelled');
 assert.deepEqual(task.synthesis?.evidence,[]);
 for(const expiry of [clock,new Date(clock).toISOString(),String(clock-1),'invalid']){
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',?) WHERE id='src-a'").run(expiry);
  await assert.rejects(planSlices('owner','Read',[selected],'UTC'),/not available/);
  assert.deepEqual(await (await defaultAdapters()).sources('owner',['src-a'],'read',new AbortController().signal),[]);
 }
});


for(const kind of ['specialist-task','specialist-child'])test('same-tick cancellation wins the final '+kind+' write',async t=>{
 t.mock.method(Date,'now',()=>T0);
 let raced=false;
 const {sqlite}=fixture(t,values=>{
  if(values[3]!==kind||!['complete','done'].includes(JSON.parse(String(values[0])).status))return;
  raced=true;
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','cancelled') WHERE kind=?").run(kind);
 });
 const task=await runJoinedTask('owner',{requestText:'Agenda',specialists:[agenda]},{adapters:adapters()});
 assert.ok(raced);
 assert.equal(task.status,'cancelled');
 assert.equal((await getTask('owner',task.id))?.status,'cancelled');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='event' AND id LIKE '%:cancelled'").get()?.n,1);
 if(kind==='specialist-child')assert.deepEqual(task.synthesis?.evidence,[]);
});

test('owner abort releases a stalled adapter even when it ignores its signal',{timeout:2500},async t=>{
 fixture(t);
 const controller=new AbortController();
 const stalled=Promise.withResolvers<never[]>();
 t.after(()=>stalled.resolve([]));
 const task=await runJoinedTask('owner',{requestText:'Agenda',specialists:[agenda]},{signal:controller.signal,adapters:adapters({
  calendar:async()=>{queueMicrotask(()=>controller.abort());return stalled.promise;}
 })});
 assert.equal(task.status,'cancelled');
 assert.deepEqual(task.synthesis?.evidence,[]);
});

test('joining a slow sibling rechecks previously completed source evidence',async t=>{
 const {insert,sqlite}=fixture(t);seedSources(insert);
 const task=await runJoinedTask('owner',{requestText:'Compare',specialists:[selected,agenda]},{adapters:adapters({
  calendar:async(...args)=>{
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='specialist-child' AND json_extract(data,'$.status')='done'").get()?.n,1);
   sqlite.exec("UPDATE records SET data=json_set(data,'$.status','revoked') WHERE id='src-a'");
   return adapters().calendar(...args);
  }
 })});
 assert.equal(task.status,'partial');
 assert.deepEqual(task.synthesis?.perSpecialist.map(p=>p.status),['cancelled','done']);
 assert.deepEqual(task.synthesis?.evidence.map(e=>e.kind),['calendar']);
});

for(const kind of ['specialist-child','specialist-task'])for(const change of ['revoked','expired','privacy']){
 test(change+' at the '+kind+' evidence write prevents disclosure',async t=>{
  let raced=false;
  const {sqlite,insert}=fixture(t,values=>{
   if(raced||values[3]!==kind||!['complete','done'].includes(JSON.parse(String(values[0])).status))return;
   raced=true;
   if(change==='privacy')insert('privacy-revision:owner','privacy-revision',{revision:1});
   else if(change==='expired')sqlite.exec("UPDATE records SET data=json_set(data,'$.expiresAt',1) WHERE id='src-a'");
   else sqlite.exec("UPDATE records SET data=json_set(data,'$.status','revoking') WHERE id='src-a'");
  });
  seedSources(insert);
  const task=await runJoinedTask('owner',{requestText:'Read',specialists:[selected]},{adapters:adapters()});
  assert.ok(raced);
  assert.equal(task.status,'cancelled');
  assert.deepEqual(task.synthesis?.evidence,[]);
  assert.deepEqual((await getTask('owner',task.id))?.synthesis?.evidence,[]);
  if(kind==='specialist-child')assert.deepEqual((await getChild('owner',task.childIds[0]))?.evidence,[]);
 });
}

test('reading stored tasks respects source expiry and revocation removes both result records',async t=>{
 const {sqlite,insert}=fixture(t);seedSources(insert);
 const task=await runJoinedTask('owner',{requestText:'Read',specialists:[selected]},{adapters:adapters()});
 assert.equal((await listTasks('owner'))[0].synthesis?.evidence.length,1);
 sqlite.exec("UPDATE records SET data=json_set(data,'$.expiresAt',1) WHERE id='src-a'");
 assert.ok(!JSON.stringify(await getTask('owner',task.id)).includes('content of src-a'));
 assert.ok(!JSON.stringify(await listTasks('owner')).includes('content of src-a'));
 await invalidateSource('owner','src-a');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind IN ('specialist-task','specialist-child')").get()?.n,0);
});

test('the chat answer retains exactly the selected document revision',async t=>{
 const {insert,sqlite}=fixture(t);
 insert('src-a','source',{provider:'notebook',title:'Example',content:'Fixture review at ten.',status:'ready',revision:3});
 const {ask}=await import('../lib/oron/agent.ts');
 const result=await ask('owner','specialists: fixture review',false,['src-a']);
 assert.match(JSON.stringify(result.reply),/Fixture review at ten/);
 const row=sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.role')='assistant'").get();
 assert.deepEqual(JSON.parse(String(row?.data)).sourceRevisions,[{id:'src-a',revision:3}]);
});

test('a refreshed source cannot lend its revision to an earlier read',async t=>{
 const {sqlite,insert}=fixture(t);seedSources(insert);
 const task=await runJoinedTask('owner',{requestText:'Read',specialists:[selected]},{adapters:adapters({
  sources:async(...args)=>{
   sqlite.exec("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='src-a'");
   return adapters().sources(...args);
  }
 })});
 assert.equal(task.status,'cancelled');
 assert.deepEqual(task.synthesis?.evidence,[]);
});

test('legacy task history needs unchanged selected sources and is removed by revocation',async t=>{
 const {sqlite,insert}=fixture(t);seedSources(insert);
 const task=await runJoinedTask('owner',{requestText:'Legacy',specialists:[selected]},{adapters:adapters()});
 sqlite.exec("UPDATE records SET data=json_remove(data,'$.sourceRevisions') WHERE kind IN ('specialist-task','specialist-child')");
 assert.equal((await getTask('owner',task.id))?.synthesis?.evidence.length,1);
 sqlite.prepare("UPDATE records SET updated_at=? WHERE id='src-a'").run(task.createdAt+1);
 assert.equal(await getTask('owner',task.id),null);
 await invalidateSource('owner','src-a');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind IN ('specialist-task','specialist-child')").get()?.n,0);
});
