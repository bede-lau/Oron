import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {tickHeaders} from '../../scheduler-service/index.mjs';
import {vortexFeed,vortexListing} from '../lib/oron/vortex-events.ts';
import type {StudentWatchReview,StudentWatchView} from '../lib/oron/student-public-watch.ts';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import {venueEvent,venueResponse} from './vortex-calendar-fixture.ts';
const {POST}=await import('../app/api/[...path]/route.ts');
const a='student-a',b='student-b',hour=3_600_000,path='/api/student-workspace/watches';
type Listing=[id:number,title:string,start?:string,extra?:string];
async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);
 const cfg=env as unknown as Record<string,unknown>,secret='signed-vortex-scheduler-fixture'.repeat(2);
 Object.assign(cfg,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify([a,b]),SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:secret});
 let now=Date.parse('2026-07-01T10:00:00Z'),rows:Listing[]=[[1,'Existing concert']],healthy=true;
 t.mock.method(Date,'now',()=>now);
 const reads:string[]=[],previous=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  if(String(input).startsWith('https://api.telegram.org/'))return previous(input,init);
  assert.equal(String(input),vortexFeed);assert.equal(init?.redirect,'manual');assert.deepEqual(Object.fromEntries(new Headers(init?.headers)),{accept:'text/calendar'});
  reads.push(String(input));if(!healthy)return new Response(null,{status:503});
  return venueResponse(rows.map(([id,title,start,extra])=>venueEvent(id,title,Date.parse(start??'2026-07-04T19:30:00Z'),now-hour,now,extra)));
 };
 const api=async<T>(actor:string,body?:object)=>{const r=await f.request(actor,path,body?'POST':'GET',body);return {status:r.status,data:await r.json() as T};};
 const review=(actor:string,phrase?:string,telegram=false,hours=1)=>api<StudentWatchReview>(actor,{operation:'review',source:'vortex-concerts',phrase,telegram,hours});
 const confirm=(actor:string,token:string)=>api<StudentWatchView>(actor,{operation:'confirm',token});
 const save=async(actor:string,phrase?:string,telegram=false,hours=1)=>{
  const r=await review(actor,phrase,telegram,hours);assert.equal(r.status,200);
  const saved=await confirm(actor,r.data.token);assert.equal(saved.status,200);return saved.data;
 };
 const list=async(actor:string)=>(await api<{watches:StudentWatchView[]}>(actor)).data.watches;
 const tick=async()=>{const r=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(secret,now,{automationId:'vortex-watch-fixture'}) as Record<string,string>,body:'{}'}));assert.equal(r.status,200);};
 return {...f,cfg,reads,api,review,confirm,save,list,tick,advance:(hours=1)=>{now+=hours*hour;},listings:(value:Listing[])=>{rows=value;},healthy:(value:boolean)=>{healthy=value;}};
}

test('review binds exact venue and privately normalized phrase to one enrolled student, with separate filters and unchanged identity on retry',async t=>{
 const f=await setup(t);
 for(const phrase of ['*','f'.repeat(81),'Lee\nShaw','\u202eLee'])assert.equal((await f.review(a,phrase)).status,400);
 for(const bad of [{url:vortexListing+'?q=private'},{where:'London'}, {hours:2}])assert.equal((await f.api(a,{operation:'review',source:'vortex-concerts',hours:1,telegram:false,...bad})).status,400);
 assert.equal((await f.review(a,'Trio',true)).status,409);
 const r=await f.review(a,'Lée   Shaw');assert.equal(r.status,200);assert.equal(r.data.phrase,'Lée Shaw');assert.equal(r.data.url,vortexListing);
 assert.match(r.data.coverage,/first check is silent/i);assert.equal((await f.confirm(b,r.data.token)).status,409);
 const saved=await f.confirm(a,r.data.token);assert.equal(saved.status,200);assert.equal((await f.confirm(a,r.data.token)).data.id,saved.data.id);
 assert.equal((await f.confirm(a,(await f.review(a,'lee-shaw')).data.token)).status,409);
 await f.save(a,'Other Quartet');await f.save(a);await f.save(b,'lee-shaw');
 assert.equal((await f.list(a)).length,3);assert.deepEqual((await f.list(b)).map(w=>w.phrase),['lee-shaw']);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT data FROM records').all()),/Lée|Shaw|Other Quartet/i);
 f.cfg.STUDENT_PUBLIC_WATCH_PARTICIPANTS=JSON.stringify([a]);assert.equal((await f.review(b,'Trio')).status,404);assert.deepEqual(f.reads,[]);
});

test('signed scheduler deduplicates stable listings across edits, disappearance, outage and two separate student filters',async t=>{
 const f=await setup(t);await f.link(a,101);await f.save(a,'Lee Shaw',true);await f.save(b,'Trio');
 await f.tick();assert.equal(f.reads.length,2);assert.equal(f.sends.length,0);assert.deepEqual((await f.list(a))[0].news,[]);
 f.listings([[1,'Lée Shaw (renamed)'],[2,'Lée Shaw Trio'],[3,'Lee Shawson Quartet'],[4,'Lee Shaw Cancelled',undefined,'STATUS:CANCELLED'],[5,'Lee Shaw yesterday','2026-06-30T20:00Z']]);
 f.advance();await f.tick();assert.equal(f.sends.length,1);
 assert.equal(f.sends[0].chatId,'101');assert.match(f.sends[0].text,/1 new listing\nLée Shaw Trio · Calendar start 2026-07-04 19:30 \(London\)\nhttps:\/\/www\.vortexjazz\.co\.uk\/event\/event-2\//);
 assert.doesNotMatch(f.sends[0].text,/ticket|stage|GMT|UTC|student-|Shawson/);
 assert.deepEqual((await f.list(b))[0].news?.map(i=>i.title),['Lée Shaw Trio']);
 f.advance();f.healthy(false);await f.tick();assert.match((await f.list(a))[0].outcome,/previous baseline retained/);
 f.advance(.25);f.healthy(true);f.listings([]);await f.tick();f.advance();f.listings([[2,'Lee Shaw Trio returns','2026-07-05T20:00Z']]);await f.tick();
 assert.equal(f.sends.length,1);assert.equal((await f.list(a))[0].outcome,'No change');
});

test('after quiet hours a fresh official read removes cancelled or elapsed listings, retries outage, and sends one remaining match',async t=>{
 const f=await setup(t);await f.link(a,101);
 const quiet='/api/student-workspace/notification-preferences',initial=await(await f.request(a,quiet)).json() as {version:string|null;grantVersion:string|null};
 assert.equal((await f.request(a,quiet,'POST',{version:initial.version,grantVersion:initial.grantVersion,timeZone:'UTC',quietHours:{start:'15:00',end:'18:00'}})).status,200);
 await f.save(a,undefined,true,6);await f.tick();f.advance(6);
 f.listings([[2,'Cancelled later'],[3,'Ends in quiet hours','2026-07-01T18:30Z'],[4,'Only remaining concert']]);
 await f.tick();assert.equal((await f.list(a))[0].pending?.count,3);assert.equal(f.sends.length,0);
 f.advance(2);f.healthy(false);await f.tick();assert.equal(f.sends.length,0);assert.equal((await f.list(a))[0].pending?.count,3);
 f.advance(.25);f.healthy(true);f.listings([[2,'Cancelled later',undefined,'STATUS:CANCELLED'],[3,'Ends in quiet hours','2026-07-01T18:30Z'],[4,'Only remaining concert','2026-07-05T20:00Z']]);
 await f.tick();assert.equal(f.sends.length,1);assert.match(f.sends[0].text,/1 new listing\nOnly remaining concert · Calendar start 2026-07-05 20:00 \(London\)/);
 assert.doesNotMatch(f.sends[0].text,/event-[23]|Cancelled later|Ends in quiet/);await f.tick();assert.equal(f.sends.length,1);assert.equal((await f.list(a))[0].pending,null);
});

test('manual Vortex checks retain the existing quiet release and nominal cadence, including an outage, then signed release revalidates eligibility',async t=>{
 const f=await setup(t);await f.link(a,101);
 const quiet='/api/student-workspace/notification-preferences',prior=await(await f.request(a,quiet)).json() as {version:string|null;grantVersion:string|null};
 assert.equal((await f.request(a,quiet,'POST',{version:prior.version,grantVersion:prior.grantVersion,timeZone:'UTC',quietHours:{start:'15:00',end:'18:00'}})).status,200);
 await f.save(a,undefined,true,6);await f.tick();f.advance(6);f.listings([[2,'Earlier show']]);await f.tick();
 const [held]=await f.list(a),releaseAt=held.pending?.releaseAt;assert.ok(releaseAt&&releaseAt>Date.now());
 const manual=(row:StudentWatchView)=>f.api<{kind:string;watch:StudentWatchView}>(a,{operation:'checkNow',id:row.id,version:row.version,requestId:crypto.randomUUID()});
 f.advance(.25);f.listings([[2,'Earlier show'],[3,'Later show']]);const good=(await manual(held)).data;
 assert.equal(good.kind,'checked');assert.equal(good.watch.pending?.count,2);assert.equal(good.watch.pending?.releaseAt,releaseAt);assert.equal(good.watch.nextAt,held.nextAt);
 f.advance(.25);f.healthy(false);const failed=(await manual(good.watch)).data;
 assert.equal(failed.kind,'unavailable');assert.equal(failed.watch.pending?.releaseAt,releaseAt);assert.equal(failed.watch.pending?.count,2);assert.equal(f.sends.length,0);
 f.advance(1.5);f.healthy(true);f.listings([[2,'Earlier show',undefined,'STATUS:CANCELLED'],[3,'Later show']]);await f.tick();await f.tick();
 assert.equal(f.sends.length,1);assert.match(f.sends[0].text,/Later show/);assert.doesNotMatch(f.sends[0].text,/Earlier show/);
});

test('removing the enrolled student while the final database send fence resolves suppresses delivery',async t=>{
 const f=await setup(t);await f.link(a,101);await f.save(a,'Trio',true);await f.tick();
 f.advance();f.listings([[2,'Trio']]);
 f.onNext('SELECT 1 AS ok FROM records WHERE owner=? AND kind=? AND id=?',()=>{f.cfg.STUDENT_PUBLIC_WATCH_PARTICIPANTS=JSON.stringify([b]);});
 await f.tick();assert.equal(f.sends.length,0);
 const prior=f.reads.length;f.advance();await f.tick();assert.equal(f.reads.length,prior);assert.equal(f.sends.length,0);assert.equal((await f.api(a)).status,404);
});
