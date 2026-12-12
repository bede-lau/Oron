import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {StudentWatchReview,StudentWatchView} from '../lib/oron/student-public-watch.ts';
const {POST}=await import('../app/api/[...path]/route.ts');
const {signSchedulerRequest}=await import('../lib/oron/scheduler-ingress.ts');
const a='student-a',b='student-b',endpoint='/api/student-workspace/watches',worker='/api/scheduler/student-topic-watches';

test('separate signed topic worker holds baseline, isolates students and never replays unchanged matches',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);const cfg=env as unknown as Record<string,unknown>,secret='fixture-scheduler-secret-'.repeat(2);
 Object.assign(cfg,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify([a,b]),SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:secret,OPENAI_API_KEY:'fixture-only'});
 let now=Date.parse('2027-07-01T10:00:00Z');t.mock.method(Date,'now',()=>now);let calls=0,items=['one'],fail=false,changed=false;const old=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  if(String(input).startsWith('https://api.telegram.org/'))return old(input,init);
  calls++;const request=JSON.parse(String(init?.body)) as {max_tool_calls:number;max_output_tokens:number};assert.ok(request.max_tool_calls>=2&&request.max_tool_calls<=6);assert.ok(request.max_output_tokens<=1600);
  if(fail)return Response.json({status:'incomplete',output:[]});
  const urls=items.map(id=>'https://www.gov.uk/news/'+id),data=items.map((id,i)=>({sourceUrl:urls[i],title:'Student finance '+id,summary:'Student finance update',publishedAt:{value:'2027-07-01',evidenceText:'2027-07-01'},updatedAt:null,eventDate:null,location:null,price:null,availability:changed&&id==='two'?{value:{state:'available',value:'available'},evidenceText:'available'}:null,variant:null,unknowns:[],conflictingFacts:false}));
  return Response.json({status:'completed',output:[{type:'web_search_call',action:{sources:urls.map(url=>({url}))}},{type:'message',content:[{type:'output_text',text:JSON.stringify({items:data})}]}]});
 };t.after(()=>{globalThis.fetch=old;});
 const api=async<T>(actor:string,body?:object)=>{const r=await f.request(actor,endpoint,body?'POST':'GET',body);return {status:r.status,data:await r.json() as T};};
 const review=(actor:string)=>api<StudentWatchReview>(actor,{operation:'review',source:'public-topic',query:'student finance',hours:1,telegram:true});
 assert.equal((await review(a)).status,404);assert.equal((await api<{topicWatches?:boolean}>(a)).data.topicWatches,undefined);
 cfg.STUDENT_TOPIC_WATCHES_ENABLED='true';assert.equal((await api<{topicWatches?:boolean}>(a)).data.topicWatches,true);await f.link(a,101);await f.link(b,202);
 const save=async(actor:string)=>{const r=await review(actor);assert.equal(r.status,200);assert.equal(r.data.query,'student finance');const saved=await api<StudentWatchView>(actor,{operation:'confirm',token:r.data.token});assert.equal(saved.status,200);return saved.data;};
 const wa=await save(a),wb=await save(b);assert.equal((await api(b,{operation:'confirm',token:(await review(a)).data.token})).status,409);
 const manual=await api(a,{operation:'checkNow',id:wa.id,version:wa.version,requestId:crypto.randomUUID()});assert.equal(manual.status,409);assert.equal(calls,0);
 const wake=async(path=worker)=>{const timestamp=String(Math.floor(now/1000)),nonce=crypto.randomUUID().replaceAll('-',''),signature=await signSchedulerRequest(secret,timestamp,nonce,path);return POST(new Request('http://localhost'+path,{method:'POST',headers:{'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:'Oron-HMAC '+signature}}));};
 assert.equal((await wake('/api/scheduler/tick')).status,200);assert.equal(calls,0);
 assert.equal((await wake()).status,200);assert.equal((await wake()).status,200);assert.equal(calls,2);assert.equal(f.sends.length,0);
 items=['one','two'];now+=3_600_000;await wake();await wake();assert.equal(f.sends.length,2);assert.deepEqual(f.sends.map(x=>x.chatId).sort(),['101','202']);
 const matched=(await api<{watches:StudentWatchView[]}>(b)).data.watches[0];assert.equal(matched.query,'student finance');assert.equal(matched.outcome,'New cited topic matches');
 items=['one'];now+=3_600_000;await wake();await wake();assert.equal(f.sends.length,2);
 items=['one','two'];now+=3_600_000;await wake();await wake();assert.equal(f.sends.length,2);
 changed=true;now+=3_600_000;await wake();await wake();assert.equal(f.sends.length,4);
 items=[];now+=3_600_000;await wake();await wake();assert.match((await api<{watches:StudentWatchView[]}>(a)).data.watches[0].failureReason??'',/No matching public results/);
 fail=true;now+=15*60_000;await wake();await wake();const incomplete=(await api<{watches:StudentWatchView[]}>(a)).data.watches[0];assert.match(incomplete.outcome,/previous baseline retained/);assert.match(incomplete.failureReason??'',/search was incomplete/);
 items=['one','two'];
 fail=false;now+=15*60_000;await wake();await wake();assert.equal(f.sends.length,4);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT data FROM records').all()),/student finance/i);
 assert.equal(wb.source,'public-topic');
});

test('signed replay, pause and feature revocation fence an in-flight topic observation',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);const cfg=env as unknown as Record<string,unknown>,secret='fixture-scheduler-secret-'.repeat(2);
 Object.assign(cfg,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify([a]),SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:secret,OPENAI_API_KEY:'fixture-only',STUDENT_TOPIC_WATCHES_ENABLED:'true'});
 const old=globalThis.fetch;let begin!:()=>void,release!:()=>void,calls=0;const started=new Promise<void>(r=>{begin=r;}),gate=new Promise<void>(r=>{release=r;});
 globalThis.fetch=async(input,init)=>{if(String(input).startsWith('https://api.telegram.org/'))return old(input,init);calls++;begin();await gate;return Response.json({status:'incomplete',output:[]});};t.after(()=>{globalThis.fetch=old;});
 const op=async(body:object)=>{const r=await f.request(a,endpoint,'POST',body);return {status:r.status,data:await r.json() as StudentWatchReview&StudentWatchView};};
 const review=await op({operation:'review',source:'public-topic',query:'student finance',hours:1,telegram:false});const saved=await op({operation:'confirm',token:review.data.token});assert.equal(saved.status,200);
 const now=Date.now(),timestamp=String(Math.floor(now/1000)),nonce=crypto.randomUUID().replaceAll('-',''),signature=await signSchedulerRequest(secret,timestamp,nonce,worker),headers={'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:'Oron-HMAC '+signature};
 const wake=()=>POST(new Request('http://localhost'+worker,{method:'POST',headers}));const inFlight=wake();await started;assert.equal((await wake()).status,401);
 const active=await f.request(a,endpoint);const current=(await active.json() as {watches:StudentWatchView[]}).watches[0];
 assert.equal((await op({operation:'pause',id:saved.data.id,version:current.version})).status,200);
 cfg.STUDENT_TOPIC_WATCHES_ENABLED='false';const off=await f.request(a,endpoint);const paused=(await off.json() as {watches:StudentWatchView[]}).watches[0];assert.equal(paused.status,'paused');assert.equal(paused.query,'student finance');
 assert.equal((await op({operation:'stop',id:paused.id,version:paused.version})).status,200);release();assert.equal((await inFlight).status,200);assert.equal(calls,1);assert.equal(f.sends.length,0);
 cfg.STUDENT_TOPIC_WATCHES_ENABLED='true';const final=await f.request(a,endpoint);const row=(await final.json() as {watches:StudentWatchView[]}).watches[0];assert.equal(row.status,'stopped');assert.equal(row.checkedAt,null);
 assert.equal(JSON.parse(String((f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(saved.data.id) as {data:string}).data)).lane,'public-topic');
});


test('feature shutdown after quota reservation prevents provider dispatch',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);const cfg=env as unknown as Record<string,unknown>,secret='fixture-scheduler-secret-'.repeat(2);
 Object.assign(cfg,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify([a]),SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:secret,OPENAI_API_KEY:'fixture-only',STUDENT_TOPIC_WATCHES_ENABLED:'true'});
 const old=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error('unexpected provider');};t.after(()=>{globalThis.fetch=old;});
 const op=async(body:object)=>{const r=await f.request(a,endpoint,'POST',body);return await r.json() as StudentWatchReview&StudentWatchView;};
 const review=await op({operation:'review',source:'public-topic',query:'student finance',hours:1,telegram:false});await op({operation:'confirm',token:review.token});
 f.onNext("json_extract(keys.value,'$.minute')",()=>{cfg.STUDENT_TOPIC_WATCHES_ENABLED='false';});
 const timestamp=String(Math.floor(Date.now()/1000)),nonce=crypto.randomUUID().replaceAll('-',''),signature=await signSchedulerRequest(secret,timestamp,nonce,worker);
 const response=await POST(new Request('http://localhost'+worker,{method:'POST',headers:{'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:'Oron-HMAC '+signature}}));
 assert.equal(response.status,200);assert.equal(calls,0);
 const read=await f.request(a,endpoint);const row=(await read.json() as {watches:StudentWatchView[]}).watches[0];assert.equal(row.query,'student finance');assert.equal((await op({operation:'stop',id:row.id,version:row.version})).status,'stopped');
});

// Historical topic fixture shared by both adjacent but independently replayed changes.
function historicalTopicReply(items:readonly string[],changed=false,phase='completed'){
 const urls=items.map(id=>'https://www.gov.uk/news/'+id);
 const candidates=items.map((id,i)=>({sourceUrl:urls[i],title:'Student finance '+id,summary:'Student finance update',publishedAt:{value:'2027-07-01',evidenceText:'2027-07-01'},updatedAt:null,eventDate:null,location:null,price:null,availability:changed&&id==='returning'?{value:{state:'available',value:'available'},evidenceText:'available'}:null,variant:null,unknowns:[],conflictingFacts:false}));
 return Response.json({status:phase,output:phase==='completed'?[{type:'web_search_call',action:{sources:urls.map(url=>({url}))}},{type:'message',content:[{type:'output_text',text:JSON.stringify({items:candidates})}]}]:[]});
}

// Historical fix 8af05b2b
for(const omissions of [1,3,8])test('An unchanged cited topic result is quiet after ranking omissions: '+omissions,async t=>{
 const f=await studentTelegramFixture();t.after(f.close);const config=env as unknown as Record<string,unknown>;
 Object.assign(config,{OPENAI_API_KEY:'fixture-only'});
 let now=Date.parse('2027-07-01T10:00:00Z');const start=now;t.mock.method(Date,'now',()=>now);
 const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});
 let items=['stable','returning'],changed=false;
 globalThis.fetch=async input=>{assert.equal(String(input),'https://api.openai.com/v1/responses');return historicalTopicReply(items,changed);};
 const {observeStudentTopic}=await import('../lib/oron/student-topic-observation.ts');
 let baseline:string|null=null;
 const read=async()=>{const result=await observeStudentTopic('historical-rank','student finance',baseline,start,now,async()=>true);baseline=result.baseline;now+=3_600_000;return result.changes;};
 assert.deepEqual(await read(),[]);
 items=['stable'];
 for(let i=0;i<omissions;i++)assert.deepEqual(await read(),[]);
 items=['returning','stable'];
 assert.deepEqual(await read(),[],'the original qualifying item is still known after rank churn');
 changed=true;
 assert.deepEqual((await read()).map(x=>x.url),['https://www.gov.uk/news/returning']);
 assert.deepEqual(await read(),[],'unchanged material evidence is never re-announced');
});

// Historical fix 0ad4a671
for(const phase of ['completed','incomplete','cited-match'] as const)test('Topic watch truthfully labels provider outcome: '+phase,async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 const config=env as unknown as Record<string,unknown>,secret='historical-topic-scheduler-'.repeat(2);
 Object.assign(config,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify([a]),SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:secret,OPENAI_API_KEY:'fixture-only',STUDENT_TOPIC_WATCHES_ENABLED:'true'});
 let now=Date.parse('2027-07-01T10:00:00Z');t.mock.method(Date,'now',()=>now);
 const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});
 let calls=0;
 globalThis.fetch=async input=>{
  assert.equal(String(input),'https://api.openai.com/v1/responses');
  return ++calls===1?historicalTopicReply(['stable']):phase==='cited-match'?historicalTopicReply(['stable','returning']):historicalTopicReply([],false,phase);
 };
 const op=async(body:object)=>{const response=await f.request(a,endpoint,'POST',body);assert.equal(response.status,200);return await response.json() as StudentWatchReview;};
 const read=async()=>{const response=await f.request(a,endpoint);assert.equal(response.status,200);return (await response.json() as {watches:StudentWatchView[]}).watches[0];};
 const tick=async()=>{
  const timestamp=String(Math.floor(now/1000)),nonce=crypto.randomUUID().replaceAll('-',''),signature=await signSchedulerRequest(secret,timestamp,nonce,worker);
  const response=await POST(new Request('http://localhost'+worker,{method:'POST',headers:{'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:'Oron-HMAC '+signature}}));
  assert.equal(response.status,200);
 };
 const pending=await op({operation:'review',source:'public-topic',query:'student finance',hours:1,telegram:false});
 await op({operation:'confirm',token:pending.token});
 await tick();const initial=await read();assert.equal(initial.outcome,'Baseline saved');assert.equal(initial.verifiedAt,now);
 const baselineAt=now;now+=3_600_000;await tick();const row=await read();
 if(phase==='cited-match'){
  assert.equal(row.outcome,'New cited topic matches');assert.equal(row.verifiedAt,now);assert.equal(row.failureReason,null);
 }else{
  assert.equal(row.verifiedAt,baselineAt);assert.equal(row.failureAt,now);
  assert.match(row.failureReason??'',phase==='completed'?/No matching public results.*baseline was retained/:/public search was incomplete.*baseline was retained/);
 }
 assert.equal(calls,2);assert.equal(f.sends.length,0);
});
