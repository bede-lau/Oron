import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const route='/api/student-workspace/rail-journey',a='student-a',b='student-b';
const config=env as unknown as Record<string,unknown>;

test('student rail station search is local, bounded and participant gated',async t=>{
 const f=studentFixture();t.after(f.close);
 Object.assign(config,{STUDENT_RAIL_JOURNEY_PARTICIPANTS:JSON.stringify([a])});
 const outbound:string[]=[];t.mock.method(globalThis,'fetch',async(url:unknown)=>{outbound.push(String(url));throw new Error('Unexpected network request');});
 const call=async(actor:string,body:object)=>{const response=await f.request(actor,route,'POST',body);return {status:response.status,data:await response.json() as {stations?:{code:string;name:string}[];stationIndexDate?:string}};};
 assert.equal((await call(b,{operation:'search',query:'KGX'})).status,404);
 assert.equal((await call(a,{operation:'search',query:'K'})).status,400);
 const code=await call(a,{operation:'search',query:'KGX'});assert.equal(code.status,200);assert.equal(code.data.stations?.[0]?.code,'KGX');assert.match(code.data.stationIndexDate??'',/^\d{4}-\d{2}-\d{2}$/);
 const prefix=await call(a,{operation:'search',query:'Edin'});assert.ok(prefix.data.stations?.some(station=>station.code==='EDB'));
 const punctuation=await call(a,{operation:'search',query:"King's Cross"});assert.ok(punctuation.data.stations?.some(station=>station.code==='KGX'));
 assert.deepEqual(outbound,[]);
});

test('journey previews are student-bound and reminders require explicit confirmation',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([a,b]);
 Object.assign(config,{STUDENT_RAIL_JOURNEY_PARTICIPANTS:JSON.stringify([a,b])});
 let now=Date.parse('2026-12-10T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const call=async<T>(actor:string,body:object)=>{const response=await f.request(actor,route,'POST',body);return {status:response.status,data:await response.json() as T};};
 const preview=await call<{token:string;plannerUrl:string}>(a,{operation:'preview',from:'KGX',to:'EDB',date:'2027-01-01',time:'15:00'});
 assert.equal(preview.status,200);const planner=new URL(preview.data.plannerUrl);assert.equal(planner.origin+planner.pathname,'https://www.nationalrail.co.uk/journey-planner/');assert.equal(planner.searchParams.get('origin'),'KGX');assert.equal(planner.searchParams.get('destination'),'EDB');assert.equal(planner.searchParams.get('leavingDate'),'010127');
 const reminder=await call<{token:string;kind:string}>(a,{operation:'reviewFollowUp',token:preview.data.token,date:'2026-12-11',time:'09:00'});
 assert.equal(reminder.status,200);assert.equal(reminder.data.kind,'follow-up-review');assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-study-goal'").get()!.n,0);
 assert.equal((await call(b,{operation:'confirmFollowUp',approved:true,token:reminder.data.token})).status,409);
 assert.equal((await call(a,{operation:'confirmFollowUp',approved:false,token:reminder.data.token})).status,400);
 const saved=await call<{kind:string;reminder:{id:string}}>(a,{operation:'confirmFollowUp',approved:true,token:reminder.data.token});assert.equal(saved.status,200);assert.equal(saved.data.kind,'follow-up-saved');
 const replay=await call<{kind:string;reminder:{id:string}}>(a,{operation:'followUpStatus',token:reminder.data.token});assert.equal(replay.status,200);assert.equal(replay.data.reminder.id,saved.data.reminder.id);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-study-goal'").get()!.n,1);
 now=Date.parse('2026-12-11T09:01:00Z');const lateReplay=await call<{kind:string;reminder:{id:string}}>(a,{operation:'followUpStatus',token:reminder.data.token});assert.equal(lateReplay.status,200);assert.equal(lateReplay.data.reminder.id,saved.data.reminder.id);
});
