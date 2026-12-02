import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture} from './student-workspace-fixture.ts';
import type {StudyGoalReview,StudentStudyGoal} from '../lib/oron/student-study-goals.ts';

const endpoint='/api/student-workspace/study-goals',student='student-a',peer='student-b';
const routine:{type:'routine';slots:{weekday:number;time:string;label:string}[]}={type:'routine',slots:[{weekday:0,time:'09:00',label:'Easy run'},{weekday:2,time:'18:15',label:'Strength'}]};
const draft={operation:'review',title:'Weekly movement',nextStep:'Set out clothes and water',tone:'gentle',timeZone:'Europe/London',schedule:routine};

test('routine helper follows London DST and returns the exact original slot label',async t=>{
 const f=studentFixture();t.after(f.close);
 const {nextStudentGoalOccurrence,previousStudentGoalOccurrence,workoutSessionAt}=await import('../lib/oron/student-workout-routine.ts');
 const schedule=routine;
 const beforeDst=Date.parse('2027-03-26T16:00:00Z'),sunday=Date.parse('2027-03-28T08:00:00Z');
 assert.equal(nextStudentGoalOccurrence(schedule,'Europe/London',beforeDst),sunday);
 assert.equal(previousStudentGoalOccurrence(schedule,'Europe/London',sunday),sunday);
 assert.equal(workoutSessionAt(schedule,'Europe/London',sunday),'Easy run');
 assert.equal(workoutSessionAt(schedule,'Europe/London',Date.parse('2027-03-28T07:00:00Z')),undefined);
 const beforeFall=Date.parse('2027-10-29T12:00:00Z'),fallSlot=Date.parse('2027-10-31T09:00:00Z');
 assert.equal(nextStudentGoalOccurrence(schedule,'Europe/London',beforeFall),fallSlot);
 assert.equal(workoutSessionAt(schedule,'Europe/London',fallSlot),'Easy run');
});

test('signed workout routine review validates slots, fences exact outcomes, and retains session history through edits and stop',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([student,peer]);
 let now=Date.parse('2027-03-26T16:00:00Z');t.mock.method(Date,'now',()=>now);
 t.mock.method(globalThis,'fetch',async()=>{assert.fail('Workout routine review and outcomes must not call providers');});
 const call=async<T,>(actor:string,input?:object)=>{
  const response=await f.request(actor,endpoint,input?'POST':'GET',input);
  return {status:response.status,data:await response.json() as T};
 };
 const invalid=[
  {...draft,schedule:{type:'routine',slots:[]}},
  {...draft,schedule:{type:'routine',slots:Array.from({length:8},(_,weekday)=>({weekday,time:'09:00',label:'Session'}))}},
  {...draft,schedule:{type:'routine',slots:[{weekday:0,time:'9:00',label:'Run'}]}},
  {...draft,schedule:{type:'routine',slots:[{weekday:0,time:'09:00',label:'Run'},{weekday:0,time:'10:00',label:'Ride'}]}},
  {...draft,schedule:{type:'routine',slots:[{weekday:0,time:'09:00',label:'bad\nlabel'}]}},
  {...draft,schedule:{type:'routine',slots:[{weekday:0,time:'09:00',label:'Run',extra:true}]}},
 ];
 for(const input of invalid){const response=await call(student,input);assert.equal(response.status,400,JSON.stringify(response.data));}
 const reviewed=await call<StudyGoalReview>(student,draft);assert.equal(reviewed.status,200);
 assert.deepEqual(reviewed.data.fields.schedule,routine);
 assert.deepEqual((await call<{goals:StudentStudyGoal[]}>(student)).data.goals,[]);
 assert.equal((await call(peer,{operation:'confirm',token:reviewed.data.token})).status,409);
 const goal=(await call<StudentStudyGoal>(student,{operation:'confirm',token:reviewed.data.token})).data;
 assert.equal(goal.nextDueAt,Date.parse('2027-03-28T08:00:00Z'));
 assert.deepEqual(goal.schedule,routine);
 assert.equal(goal.telegram,undefined);
 now=goal.nextDueAt!;
 const current=(await call<{goals:StudentStudyGoal[]}>(student)).data.goals.find(item=>item.id===goal.id)!;
 assert.equal(current.stepOccurrence,now);
 assert.equal((await call(peer,{operation:'completeStep',id:goal.id,version:current.version,occurrence:now})).status,409);
 assert.equal((await call(student,{operation:'completeStep',id:goal.id,version:current.version,occurrence:now+1})).status,409);
 const completed=await call<StudentStudyGoal>(student,{operation:'completeStep',id:goal.id,version:current.version,occurrence:now});
 assert.equal(completed.status,200);
 const outcome=completed.data.lastStepOutcome!;
 assert.deepEqual(outcome,{status:'completed',scheduledFor:now,recordedAt:now});
 assert.deepEqual(completed.data.workoutHistory,[{...outcome,session:'Easy run'}]);
 const revision=await call<StudyGoalReview>(student,{...draft,operation:'reviewRevision',id:goal.id,version:completed.data.version,nextStep:'Pack shoes'});
 assert.equal(revision.status,200);
 const revised=await call<StudentStudyGoal>(student,{operation:'confirm',token:revision.data.token});
 assert.equal(revised.status,200);assert.deepEqual(revised.data.workoutHistory,completed.data.workoutHistory);
 const modeSwitch=await call(student,{...draft,schedule:{type:'weekly',weekday:0,time:'09:00'},operation:'reviewRevision',id:goal.id,version:revised.data.version});
 assert.equal(modeSwitch.status,409);
 const stopped=await call<StudentStudyGoal>(student,{operation:'stop',id:goal.id,version:revised.data.version});
 assert.equal(stopped.status,200);assert.deepEqual(stopped.data.workoutHistory,completed.data.workoutHistory);
 const study=(await call<StudyGoalReview>(peer,{...draft,operation:'review',schedule:{type:'weekly',weekday:0,time:'09:00'}})).data;
 const studyGoal=(await call<StudentStudyGoal>(peer,{operation:'confirm',token:study.token})).data;
 const reverseSwitch=await call(peer,{...draft,operation:'reviewRevision',id:studyGoal.id,version:studyGoal.version});
 assert.equal(reverseSwitch.status,409);
 assert.deepEqual((await call<{goals:StudentStudyGoal[]}>(peer)).data.goals.map(goal=>goal.id),[studyGoal.id]);
});

test('a deferred workout outcome records its original slot and a later missed slot does not inherit the old session',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([student]);
 let now=Date.parse('2027-03-26T16:00:00Z');t.mock.method(Date,'now',()=>now);
 const call=async<T,>(input?:object)=>{const response=await f.request(student,endpoint,input?'POST':'GET',input);return {status:response.status,data:await response.json() as T};};
 const review=(await call<StudyGoalReview>(draft)).data;
 const goal=(await call<StudentStudyGoal>({operation:'confirm',token:review.token})).data;
 now=Date.parse('2027-03-28T08:00:00Z');
 const due=(await call<{goals:StudentStudyGoal[]}>()).data.goals[0];
 const deferred=(await call<StudentStudyGoal>({operation:'defer',id:goal.id,version:due.version,occurrence:now})).data;
 assert.equal(deferred.nextDueAt,now+30*60_000);
 now=deferred.nextDueAt!;
 const snoozed=(await call<{goals:StudentStudyGoal[]}>()).data.goals[0];
 assert.equal(snoozed.stepOccurrence,now);
 const outcome=await call<StudentStudyGoal>({operation:'completeStep',id:goal.id,version:snoozed.version,occurrence:now});
 assert.equal(outcome.status,200);
 assert.deepEqual(outcome.data.lastStepOutcome,{status:'completed',scheduledFor:Date.parse('2027-03-28T08:00:00Z'),recordedAt:now});
 assert.equal(outcome.data.workoutHistory?.[0].session,'Easy run');
 now=Date.parse('2027-03-30T17:15:00Z');
 const next=(await call<{goals:StudentStudyGoal[]}>()).data.goals[0];
 assert.equal(next.stepOccurrence,now);
 const completed=await call<StudentStudyGoal>({operation:'completeStep',id:goal.id,version:next.version,occurrence:now});
 assert.equal(completed.status,200);
 assert.deepEqual(completed.data.workoutHistory?.map(item=>item.session),['Easy run','Strength']);
 assert.deepEqual(completed.data.workoutHistory?.map(item=>item.scheduledFor),[Date.parse('2027-03-28T08:00:00Z'),now]);
});
