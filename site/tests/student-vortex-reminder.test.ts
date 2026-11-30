import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import {vortexFeed} from '../lib/oron/vortex-events.ts';
import {venueEvent,venueResponse} from './vortex-calendar-fixture.ts';
const a='student-a',b='student-b',path='/api/student-workspace/vortex-reminders';
type Event={id:string;title:string;url:string;listedStart:string};
type Reply={events:Event[];event:Event;token:string;saved:boolean;partial:boolean};
test('official listing review saves one private reminder and reconciles retry independently',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([a,b]);Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:'["student-a","student-b"]'});
 const now=Date.parse('2027-07-01T10:00:00Z');t.mock.method(Date,'now',()=>now);let title='Jazz Quartet',reads=0;const status='';
 const old=globalThis.fetch;globalThis.fetch=async(input,init)=>{assert.equal(String(input),vortexFeed);assert.equal(init?.redirect,'manual');reads++;return venueResponse([venueEvent(1,title,Date.parse('2027-07-02T19:00:00Z'),now-1000,now,status)]);};t.after(()=>{globalThis.fetch=old;});
 const op=async(actor:string|null,body:object)=>{const r=await f.request(actor,path,'POST',body);return {status:r.status,data:await r.json() as Reply};};
 assert.equal((await op(null,{operation:'list'})).status,401);assert.equal((await op('private-owner',{operation:'list'})).status,404);assert.equal(reads,0);
 const list=await op(a,{operation:'list'});assert.equal(list.status,200);assert.equal(list.data.events.length,1);assert.equal(list.data.events[0].listedStart,'2027-07-02 19:00');
 assert.equal((await op(a,{operation:'review',id:list.data.events[0].id,date:'2027-07-02',time:'20:00'})).status,400);
 for(const [date,time] of [['2027-02-30','12:00'],['2027-07-02','25:00'],['2027-03-28','01:30']])assert.equal((await op(a,{operation:'review',id:list.data.events[0].id,date,time})).status,400);
 const review=await op(a,{operation:'review',id:list.data.events[0].id,date:'2027-07-02',time:'17:00'});assert.equal(review.status,200);assert.equal(review.data.event.title,title);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0);assert.equal((await op(b,{operation:'confirm',token:review.data.token})).status,409);
 assert.equal((await f.request(a,'/api/student-workspace/study-goals','POST',{operation:'confirm',token:review.data.token})).status,409);
 const results=await Promise.all([op(a,{operation:'confirm',token:review.data.token}),op(a,{operation:'confirm',token:review.data.token})]);assert.deepEqual(results.map(r=>r.status),[200,200]);assert.ok(results.every(r=>r.data.saved));const prior=reads;
 title='Changed title';assert.equal((await op(a,{operation:'confirm',token:review.data.token})).status,200);assert.equal(reads,prior);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,1);
 const goals=await (await f.request(a,'/api/student-workspace/study-goals')).json() as {goals:{title:string;nextStep:string}[]};assert.equal(goals.goals[0].title,'Jazz Quartet');assert.match(goals.goals[0].nextStep,/Jazz Quartet.*vortexjazz/);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT data FROM records WHERE kind='student-study-goal'").all()),/Jazz Quartet/);
});

test('changed, cancelled or unavailable listings never create reminders',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([a,b]);Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:'["student-a","student-b"]'});
 const now=Date.parse('2027-07-01T10:00:00Z');t.mock.method(Date,'now',()=>now);let title='Jazz Quartet',extra='',redirect=false;
 const old=globalThis.fetch;globalThis.fetch=async()=>redirect?new Response(null,{status:302,headers:{Location:'https://hostile.example/'}}):venueResponse([venueEvent(1,title,Date.parse('2027-07-02T19:00:00Z'),now-1000,now,extra)]);t.after(()=>{globalThis.fetch=old;});
 const op=async(body:object)=>{const r=await f.request(a,path,'POST',body);return {status:r.status,data:await r.json() as Reply};};
 const list=await op({operation:'list'}),review=await op({operation:'review',id:list.data.events[0].id,date:'2027-07-02',time:'17:00'});assert.equal(review.status,200);
 title='Changed title';assert.equal((await op({operation:'confirm',token:review.data.token})).status,409);title='Jazz Quartet';extra='STATUS:CANCELLED';assert.equal((await op({operation:'confirm',token:review.data.token})).status,409);
 redirect=true;assert.equal((await op({operation:'confirm',token:review.data.token})).status,502);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0);
});


test('revocation during source verification prevents the reminder write',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([a,b]);const cfg=env as unknown as Record<string,unknown>;Object.assign(cfg,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:'["student-a","student-b"]'});
 const now=Date.parse('2027-03-27T10:00:00Z');t.mock.method(Date,'now',()=>now);let revoke=false,calls=0;const old=globalThis.fetch;
 globalThis.fetch=async()=>{calls++;if(revoke)cfg.STUDENT_PUBLIC_WATCH_PARTICIPANTS='["student-b"]';return venueResponse([venueEvent(1,'Jazz Quartet',Date.parse('2027-03-29T19:00:00Z'),now-1000,now)]);};t.after(()=>{globalThis.fetch=old;});
 const op=async(body:object)=>{const r=await f.request(a,path,'POST',body);return {status:r.status,data:await r.json() as Reply};};
 const list=await op({operation:'list'});const before=calls;assert.equal((await op({operation:'review',id:list.data.events[0].id,date:'2027-03-28',time:'01:30'})).status,400);assert.equal(calls,before);
 const review=await op({operation:'review',id:list.data.events[0].id,date:'2027-03-29',time:'17:00'});assert.equal(review.status,200);revoke=true;assert.equal((await op({operation:'confirm',token:review.data.token})).status,404);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0);
});

test('long source title remains exact in review and is safely shortened only for the saved reminder title',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([a]);Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:'["student-a"]'});
 const now=Date.parse('2027-07-01T10:00:00Z');t.mock.method(Date,'now',()=>now);const title='Concert '+('🎵'.repeat(100));
 const old=globalThis.fetch;globalThis.fetch=async()=>venueResponse([venueEvent(1,title,Date.parse('2027-07-02T19:00:00Z'),now-1000,now)]);t.after(()=>{globalThis.fetch=old;});
 const op=async(body:object)=>{const r=await f.request(a,path,'POST',body);return {status:r.status,data:await r.json() as Reply};};
 const list=await op({operation:'list'}),review=await op({operation:'review',id:list.data.events[0].id,date:'2027-07-02',time:'17:00'});assert.equal(review.data.event.title,title);
 assert.equal((await op({operation:'confirm',token:review.data.token})).status,200);
 const goals=await (await f.request(a,'/api/student-workspace/study-goals')).json() as {goals:{title:string;nextStep:string}[]};const saved=goals.goals[0];
 assert.ok(saved.title.length<=120);assert.ok(saved.title.endsWith('…'));assert.doesNotMatch(saved.title,/\uFFFD/);assert.ok(saved.nextStep.includes(title));
});
