import assert from 'node:assert/strict';
import test from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';
import {commitmentUtterances} from './fixtures/student-capture/commitment-utterances.ts';
import {startsStudentCommitment,extractStudentCommitment,type CommitmentFields} from '../lib/oron/student-commitment-capture.ts';
import type {CommitmentChangeReview} from '../lib/oron/student-commitment-lifecycle.ts';
import type {StudentDayResult} from '../lib/oron/student-reminder-brief.ts';

const now=Date.parse('2026-11-27T00:15:00Z'),zone='Europe/London',day='/api/student-workspace/day';
for(const entry of commitmentUtterances)test('synthetic commitment: '+entry.label,()=>{
 assert.equal(startsStudentCommitment(entry.text),true);
 assert.deepEqual(extractStudentCommitment(entry.text,zone,now),{...entry.expected,followUp:null});
});

test('all labelled transcripts require review through authenticated day capture; uncertain fields cannot be confirmed unchanged',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);t.mock.method(Date,'now',()=>now);
 t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected external call');});
 const post=async(user:string,body:object)=>{const r=await f.request(user,day,'POST',body);assert.equal(r.status,200);return await r.json() as StudentDayResult;};
 for(const sample of commitmentUtterances){
  const capture=await post('student-a',{text:sample.text,timeZone:zone,role:'owner',actor:'student-b',notifyTelegram:true});
  assert.equal(capture.stage,'pending',sample.label);assert.deepEqual(capture.commitmentFields,{...sample.expected,followUp:null},sample.label);assert.equal(capture.captureText,sample.text);
  const check=await post('student-a',{operation:'review-commitment',version:capture.version,fields:sample.expected});
  assert.equal(check.stage,sample.ready?'review':'pending',sample.label);
  if(!sample.ready)assert.equal((await post('student-a',{text:'confirm reminder',version:check.version})).stage,'pending');
  assert.equal((await post('student-a',{text:'cancel reminder',version:check.version})).stage,'cancelled');
 }
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM records WHERE kind='student-study-goal'").get()!.n,0);
});
test('a student corrects the name, local date and zone; crossed roles, saved capture replays and forgotten text stay private',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);t.mock.method(Date,'now',()=>now);
 const calls:string[]=[];t.mock.method(globalThis,'fetch',async(target:RequestInfo|URL)=>{calls.push(String(target));throw Error('Unexpected external call');});
 const post=(user:string,body:object)=>f.request(user,day,'POST',body);
 const capture=await(await post('student-a',{text:'Um, I promised Mina or Meena I would return the indigo atlas by tomorrow at 4pm CST',timeZone:zone})).json() as StudentDayResult;
 const fields:CommitmentFields={...capture.commitmentFields!,person:'Meena Dao',personState:'named',date:'2026-11-27',time:'16:00',timeZone:'America/Chicago'};
 const ambiguous=await(await post('student-a',{operation:'review-commitment',version:capture.version,fields:{...fields,timeZone:'CST'}})).json() as StudentDayResult;
 assert.equal(ambiguous.stage,'pending');assert.match(ambiguous.message,/exact deadline time zone/);
 const draft={operation:'review-commitment',fields,version:ambiguous.version};
 assert.equal((await post('student-b',{...draft,actor:'student-a',role:'owner'})).status,409);
 const review=await(await post('student-a',draft)).json() as StudentDayResult;
 assert.equal(review.stage,'review');assert.match(review.message,/Meena Dao/);assert.match(review.message,/2026-11-27 at 16:00 America\/Chicago/);
 assert.equal((await post('student-a',{text:'confirm reminder',version:capture.version})).status,409);
 assert.equal((await post('student-b',{text:'confirm reminder',version:review.version,actor:'student-a'})).status,409);
 assert.equal((await(await post('student-a',{text:'confirm reminder',version:review.version})).json() as StudentDayResult).stage,'saved');
 const read=async(user:string)=>await(await f.request(user,day+'?day=today&zone=America%2FChicago')).json() as StudentDayResult;
 const [item]=(await read('student-a')).commitments!;assert.deepEqual(item.fields,fields);
 assert.deepEqual((await read('student-b')).commitments,[]);
 const forget=await(await post('student-a',{operation:'review-commitment-change',id:item.id,version:item.version,action:'forget'})).json() as CommitmentChangeReview;
 const clear={...forget,operation:'confirm-commitment-change'};
 assert.equal((await post('student-b',{...clear,actor:'student-a',role:'owner'})).status,409);
 assert.equal((await post('student-a',clear)).status,200);
 const replay=await post('student-a',{text:'confirm reminder',version:review.version});
 assert.doesNotMatch(await replay.text(),/indigo atlas|Meena Dao/);
 for(const user of ['student-a','student-b']){const brief=await read(user);assert.deepEqual(brief.commitments,[]);assert.doesNotMatch(JSON.stringify(brief),/indigo atlas|Meena Dao/);}
 assert.deepEqual(calls,[]);
});
