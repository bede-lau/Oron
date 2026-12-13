import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture} from './student-workspace-fixture.ts';

const start=Date.parse('2026-12-10T12:00:00Z');
const soon='12:05', later='16:00';
const cases=[
 // A newly created recurring goal may already have a due first occurrence.
 {type:'daily',time:soon,minutes:10},
 {type:'once',time:later,minutes:10},
 {type:'once',time:soon,minutes:5},
 {type:'daily',original:later,time:later,minutes:10},
 {type:'daily',original:later,time:soon,minutes:5},
 {type:'once',original:soon,time:later,minutes:5},
 {type:'once',original:later,time:soon,minutes:5},
 {type:'once',original:later,time:later,minutes:10},
];

for(const {type,original,time,minutes} of cases)for(const offset of [-1,0,1]){
 test(`study goal admission at write: ${type} ${original??'new'} to ${time} at bound ${offset} ms`,async t=>{
  const f=studentFixture();
  t.after(f.close);
  f.allowGoals(['student-a']);
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const post=async(body:object,status=200,route="study-goals")=>{
   const response=await f.request('student-a','/api/student-workspace/'+route,'POST',body);
   assert.equal(response.status,status);
   return await response.json() as Record<string,unknown>;
  };
  const fields=(at:string)=>({
   title:'Revise algebra',nextStep:'Try one equation',tone:'gentle',timeZone:'Europe/London',
   schedule:type==='once'?{type,date:'2026-12-10',time:at}:{type,time:at},
  });
  let review=await post({operation:'review',...fields(original??time)});
  const confirm=()=>({operation:'confirm',token:review.token});
  const move=type==='once'&&original;
  if(original){
   const {id,version}=await post(confirm());
   review=move
    ?await post({text:'Move reminder “Revise algebra” to '+time,timeZone:'Europe/London'},200,'day')
    :await post({operation:'reviewRevision',id,version,...fields(time),nextStep:'Try two equations'});
  }
  const snapshot=()=>f.sqlite.prepare("SELECT * FROM records WHERE kind='student-study-goal'").all();
  const before=snapshot(),deadline=start+minutes*60_000;
  now=deadline-1;
  let writes=0;
  f.onNext(original?'UPDATE records SET data=':'INSERT OR IGNORE INTO records',()=>{
   writes++;
   now=deadline+offset;
  });
  const expected=offset<0?200:409;
  const result=move?await post({text:'confirm reminder',version:review.version},expected,'day'):await post(confirm(),expected);
  assert.equal(writes,1);
  const after=snapshot();
  if(offset>=0){
   assert.deepEqual(after,before);
   return;
  }
  assert.equal(after.length,1);
  assert.notDeepEqual(after,before);
  if(move){
   assert.equal(result.stage,'saved');
   return;
  }
  now=start+11*60_000;
  const recovered=await post(confirm());
  assert.equal(recovered.id,result.id);
  assert.equal(recovered.version,result.version);
  assert.deepEqual(snapshot(),after);
 });
}
