import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture} from './student-workspace-fixture.ts';
const {saveSettings}=await import('../lib/oron/store.ts');
const {tickAccountabilityJobs}=await import('../lib/oron/jobs.ts');
import type {StudyGoalReview,StudentStudyGoal} from '../lib/oron/student-study-goals.ts';

const endpoint='/api/student-workspace/study-goals';
const a='student-a',b='student-b',owner='private-owner';
const draft={operation:'review',title:'Revise algebra',nextStep:'Try one equation',schedule:{type:'daily',time:'18:00'},tone:'gentle',timeZone:'Europe/London'};

test('study goals stay opt-in; sealed proposals bind to a student and access generation; overdue web check-ins create no owner jobs or deliveries',async t=>{
 const f=studentFixture();t.after(f.close);
 let now=Date.parse('2026-11-25T17:55:00Z');t.mock.method(Date,'now',()=>now);
 const outbound:string[]=[];t.mock.method(globalThis,'fetch',async(url:unknown)=>{outbound.push(String(url));throw new Error('Unexpected external call');});
 await saveSettings(owner,{telegramChatId:'fixture-owner-destination',telegramUserId:'fixture-owner-account',telegramToken:'synthetic-transport-token',timeZone:'Europe/London'});
 const api=async<T>(actor:string,path=endpoint,input?:object)=>{
  const response=await f.request(actor,path,input?'POST':'GET',input);
  return {status:response.status,data:await response.json() as T};
 };
 const op=<T,>(actor:string,input:object)=>api<T>(actor,endpoint,input);
 const list=async(actor:string)=>(await api<{goals:StudentStudyGoal[]}>(actor)).data.goals;
 assert.equal((await f.landing(a)).props.studyGoals,false);
 assert.equal((await api(a)).status,404);
 f.allowGoals(['*']);assert.equal((await api(a)).status,404);
 f.allowGoals([a,b,'only-goals']);assert.equal((await api('only-goals')).status,404);assert.equal((await api(owner)).status,404);
 assert.equal((await f.landing(a)).props.studyGoals,true);
 assert.equal((await api(a,'/api/goals')).status,403);
 assert.equal((await op(a,{...draft,timeZone:'made-up'})).status,400);
 const saved=await op<StudyGoalReview>(a,draft);assert.equal(saved.status,200);assert.equal(saved.data.fields.nextStep,'Try one equation');
 assert.deepEqual(await list(a),[],'a review never creates an active goal');
 const confirm={operation:'confirm',token:saved.data.token};
 assert.equal((await op(b,confirm)).status,409);
 const [first,replayed]=await Promise.all([op<StudentStudyGoal>(a,confirm),op<StudentStudyGoal>(a,confirm)]);
 assert.equal(first.status,200);assert.equal(first.data.id,replayed.data.id);assert.equal((await list(a)).length,1);assert.deepEqual(await list(b),[]);
 const ownB=await op<StudyGoalReview>(b,{...draft,title:'Practise French'});
 const bg=(await op<StudentStudyGoal>(b,{operation:'confirm',token:ownB.data.token})).data;
 const check={operation:'check',id:first.data.id,version:first.data.version};
 assert.equal((await op(a,check)).status,409);
 now=Date.parse('2026-11-28T18:10:00Z');
 assert.equal((await list(a))[0].due,true);
 const scheduler=await tickAccountabilityJobs(owner,now);
 assert.equal(scheduler.due,0);assert.equal(scheduler.sent,0);
 assert.deepEqual(outbound,[]);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind IN ('job','goal-checkin-run','accountability-goal')").get()!.n,0);
 const checked=await op<StudentStudyGoal>(a,check);assert.equal(checked.status,200);
 assert.equal(checked.data.lastCheckedAt,now);assert.equal(checked.data.nextDueAt,Date.parse('2026-11-29T18:00:00Z'));
 assert.equal((await op(a,check)).status,409);assert.equal((await op(b,{operation:'stop',id:first.data.id,version:checked.data.version})).status,409);
 const stopped=await op<StudentStudyGoal>(a,{operation:'stop',id:first.data.id,version:checked.data.version});
 assert.equal(stopped.data.status,'stopped');assert.equal(stopped.data.nextDueAt,null);
 assert.equal((await list(b))[0].id,bg.id);assert.equal((await list(b))[0].status,'active');
 const raw=f.sqlite.prepare("SELECT data FROM records WHERE kind='student-study-goal'").all();
 assert.ok(raw.every(row=>!String(row.data).includes('algebra')&&!String(row.data).includes('French')));
 const review=await op<StudyGoalReview>(a,draft);
 const admin='/api/student-workspace-access';
 const denied=await api<{participants:{generation:string}[]}>(owner,admin,{actor:a,active:false,generation:null});
 assert.equal((await api(a)).status,404);assert.equal((await list(b))[0].status,'active');
 await api(owner,admin,{actor:a,active:true,generation:denied.data.participants[0].generation});
 assert.equal((await op(a,{operation:'confirm',token:review.data.token})).status,409);
 const restored=await list(a);assert.equal(restored[0].status,'stopped');
 const newReview=await op<StudyGoalReview>(a,{...draft,title:'Current review'});
 const ng=(await op<StudentStudyGoal>(a,{operation:'confirm',token:newReview.data.token})).data;
 const target=f.sqlite.prepare("SELECT key FROM keys WHERE key LIKE 'student-workspace-access:%'").get()!.key;
 f.onNext('UPDATE records SET data=',()=>{f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run('revoked:'+crypto.randomUUID(),target);});
 assert.equal((await op(a,{operation:'stop',id:ng.id,version:ng.version})).status,409);
 assert.deepEqual(outbound,[]);
});

test('removing a stopped goal clears private content and a late review retry cannot recreate it',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([a]);
 const call=async <T,>(input:object)=>{const res=await f.request(a,endpoint,'POST',input);return {status:res.status,data:await res.json() as T};};
 const review=(await call<StudyGoalReview>(draft)).data;
 const confirm={operation:'confirm',token:review.token};
 const created=(await call<StudentStudyGoal>(confirm)).data;
 const stopped=(await call<StudentStudyGoal>({operation:'stop',id:created.id,version:created.version})).data;
 assert.equal((await call({operation:'remove',id:stopped.id,version:stopped.version})).status,200);
 assert.equal((await call(confirm)).status,409);
 assert.equal(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(created.id)!.data,'{}');
 f.allowGoals([]);assert.equal((await f.request(a,endpoint)).status,404);assert.equal((await f.request(a,'/api/student-workspace/journal')).status,200);
});

test('study step outcomes use the current local cadence across clock changes and retain one scoped result through goal changes',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([a,b]);
 let now=0;t.mock.method(Date,'now',()=>now);
 t.mock.method(globalThis,'fetch',async()=>{assert.fail('Step controls should use local storage only');});
 const call=async <T,>(actor:string,input?:object)=>{
  const r=await f.request(actor,endpoint,input?'POST':'GET',input);
  return {status:r.status,data:await r.json() as T};
 };
 const list=async(actor:string)=>(await call<{goals:StudentStudyGoal[]}>(actor)).data.goals;
 const scenarios=[
  {title:'Weekly spring',schedule:{type:'weekly',weekday:0,time:'09:00'},initial:'2027-03-21T09:00:00Z',current:'2027-03-28T08:00:00Z',next:'2027-04-04T08:00:00Z'},
  {title:'Daily autumn',schedule:{type:'daily',time:'09:00'},initial:'2027-10-30T08:00:00Z',current:'2027-10-31T09:00:00Z',next:'2027-11-01T09:00:00Z'},
 ];
 for(const [index,{title,schedule,initial,current,next}] of scenarios.entries()){
  const firstAt=Date.parse(initial),currentAt=Date.parse(current),nextAt=Date.parse(next);
  now=firstAt-60_000;
  const proposal={...draft,title,schedule};
  const review=await call<StudyGoalReview>(a,proposal);assert.equal(review.status,200);
  const goal=(await call<StudentStudyGoal>(a,{operation:'confirm',token:review.data.token})).data;
  const input={operation:'completeStep',id:goal.id,version:goal.version,occurrence:currentAt};
  assert.equal(goal.nextDueAt,firstAt);assert.equal(goal.stepOccurrence,undefined);
  assert.equal((await call(a,input)).status,409);
  now=currentAt;
  const window=(await list(a)).find(g=>g.id===goal.id)!;
  assert.equal(window.nextDueAt,firstAt);assert.equal(window.stepOccurrence,currentAt);
  assert.equal((await call(b,input)).status,409);assert.equal((await call(a,{...input,occurrence:firstAt})).status,409);
  assert.equal((await call(a,{...input,occurrence:String(currentAt)})).status,400);
  assert.equal((await call(a,{...input,recordedAt:currentAt})).status,400);
  const winner=await Promise.all([call<StudentStudyGoal>(a,input),call<StudentStudyGoal>(a,{...input,operation:'deferStep'})]);
  assert.deepEqual(winner.map(r=>r.status).sort(),[200,409]);
  const result=winner.find(r=>r.status===200)!.data,outcome=result.lastStepOutcome!;
  assert.deepEqual(outcome,{status:winner[0].status===200?'completed':'deferred',scheduledFor:currentAt,recordedAt:currentAt});
  assert.equal(result.nextDueAt,nextAt);assert.equal(result.lastCheckedAt,null);assert.equal(result.stepOccurrence,undefined);
  assert.equal((await call(a,input)).status,409);
  const revised=await call<StudyGoalReview>(a,{...proposal,operation:'reviewRevision',id:goal.id,version:result.version,nextStep:'Read one paragraph'});
  assert.equal(revised.status,200);
  const currentGoal=(await call<StudentStudyGoal>(a,{operation:'confirm',token:revised.data.token})).data;
  assert.deepEqual(currentGoal.lastStepOutcome,outcome);
  now=nextAt;
  const snoozed=(await call<StudentStudyGoal>(a,{operation:'defer',id:goal.id,version:currentGoal.version,occurrence:nextAt})).data;
  assert.equal(snoozed.nextDueAt,nextAt+30*60_000);
  assert.deepEqual(snoozed.lastStepOutcome,outcome);
  if(index===0){
   const stopped=await call<StudentStudyGoal>(a,{operation:'stop',id:goal.id,version:snoozed.version});
   assert.equal(stopped.status,200);assert.deepEqual(stopped.data.lastStepOutcome,outcome);
  }else{
   const achievement=await call<{token:string}>(a,{operation:'reviewAchievement',id:goal.id,version:snoozed.version});
   assert.equal(achievement.status,200);
   const done=await call<StudentStudyGoal>(a,{operation:'confirmAchievement',id:goal.id,version:snoozed.version,token:achievement.data.token,confirmed:true});
   assert.equal(done.status,200);assert.equal(done.data.status,'completed');assert.deepEqual(done.data.lastStepOutcome,outcome);
  }
 }
 assert.deepEqual(await list(b),[]);
});
