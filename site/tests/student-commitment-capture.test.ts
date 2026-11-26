import assert from 'node:assert/strict';
import test from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';
import type {StudentDayResult} from '../lib/oron/student-reminder-brief.ts';
import type {StudentStudyGoal} from '../lib/oron/student-study-goals.ts';
import {extractStudentCommitment} from '../lib/oron/student-commitment-capture.ts';
const path='/api/student-workspace/day',goals='/api/student-workspace/study-goals',zone='Europe/London';
const now=Date.parse('2026-11-25T12:00:00Z');
function setup(t:import('node:test').TestContext){
 const f=studentFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 const original=Date.now;let clock=now;Date.now=()=>clock;t.after(()=>{Date.now=original;});
 const external:string[]=[];t.mock.method(globalThis,'fetch',async(target:RequestInfo|URL)=>{external.push(String(target));throw Error('Unexpected provider');});
 const post=async(actor:string,body:object)=>{const r=await f.request(actor,path,'POST',body);return {status:r.status,body:await r.json() as StudentDayResult};};
 const read=async(actor:string,date='tomorrow')=>await (await f.request(actor,path+'?day='+date+'&zone='+zone)).json() as StudentDayResult;
 return {...f,post,read,external,set:(value:number)=>{clock=value;}};
}
test('named promise, ambiguity and literal-date parsing leave uncertain details for the student',()=>{
 const parse=(s:string)=>extractStudentCommitment(s,zone,now);
 assert.deepEqual(parse('I promised Maya Chen I’d send her the slides by tomorrow at 4pm'),{task:'send her the slides',person:'Maya Chen',personState:'named',date:'2026-11-26',time:'16:00',timeZone:zone});
 for(const phrase of ['I promised them I would return the notes by Friday afternoon','I told Maya or Jo I would return the notes by Friday afternoon']){
  const draft=parse(phrase);assert.equal(draft.personState,'unresolved');assert.equal(draft.person,'');assert.equal(draft.date,'');assert.equal(draft.time,'');
 }
 assert.equal(parse('Capture a commitment: Read chapter one by tomorrow at 4').time,'');
 assert.equal(parse('Capture a commitment: Read chapter one by tomorrow at 16:00').personState,'none');
});
test('exact private commitment review, correction, stale/replayed confirmation, reschedule, overdue and dismissal stay inside one student',async t=>{
 const f=setup(t),a='student-a',b='student-b';
 const capture=await f.post(a,{text:'I promised them I would return the notes by Friday afternoon',timeZone:zone,notifyTelegram:true});
 assert.equal(capture.status,200);const c=capture.body;assert.equal(c.stage,'pending');assert.equal(c.commitmentFields?.personState,'unresolved');
 const fields={...c.commitmentFields!,task:'Return the blue notebook',person:'Ava Example',personState:'named',date:'2026-11-27',time:'15:30'};
 const review=(actor:string,version:string|undefined,values:object)=>f.post(actor,{operation:'review-commitment',version,fields:values});
 const confirm=(who:string,version:string|undefined)=>f.post(who,{text:'confirm reminder',version});
 assert.equal((await confirm(a,c.version)).body.stage,'pending');assert.equal((await review(b,c.version,fields)).status,409);
 assert.equal((await review('outsider',c.version,fields)).status,404);
 const first=(await review(a,c.version,fields)).body;assert.equal(first.stage,'review');assert.match(first.message,/Ava Example/);
 const refused=(await review(a,first.version,{...fields,person:'them'})).body;assert.equal(refused.stage,'pending');
 assert.equal((await confirm(a,first.version)).status,409);assert.equal((await confirm(a,refused.version)).body.stage,'pending');
 const final=(await review(a,refused.version,{...fields,person:'Maya Example',time:'16:30'})).body;
 assert.match(final.message,/Return the blue notebook[\s\S]*Maya Example[\s\S]*16:30 Europe\/London/);
 assert.equal((await f.read(a)).reminders?.length,0);
 assert.equal((await confirm(b,final.version)).status,409);
 const results=await Promise.all([confirm(a,final.version),confirm(a,final.version)]);
 assert.deepEqual(results.map(r=>r.status),[200,200]);assert.ok(results.every(r=>r.body.stage==='saved'));
 assert.equal((await confirm(a,final.version)).body.stage,'saved');
 const saved=(await f.read(a)).reminders!;assert.equal(saved.length,1);assert.deepEqual(saved[0].commitment,{person:'Maya Example'});assert.equal(saved[0].telegram,false);
 assert.deepEqual((await f.read(b)).reminders,[]);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT data FROM records').all()),/Maya Example|Return the blue notebook/);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT value FROM keys').all()),/Maya Example|Return the blue notebook/);
 const enabled=await f.request(a,goals,'POST',{operation:'enableTelegram',id:saved[0].id,version:saved[0].version});assert.equal(enabled.status,400);
 const move=(await f.post(a,{text:'Move reminder “Return the blue notebook” to 2026-11-28 at 18:00',target:{id:saved[0].id,version:saved[0].version}})).body;
 assert.equal(move.stage,'review');assert.match(move.message,/Person: Maya Example/);assert.equal((await confirm(a,move.version)).body.stage,'saved');
 const after=(await f.read(a)).reminders![0];assert.deepEqual(after.commitment,{person:'Maya Example'});assert.equal(after.at,Date.parse('2026-11-28T18:00:00Z'));
 f.set(after.at+86_400_000);const overdue=(await f.read(a,'today')).reminders![0];assert.equal(overdue.overdue,true);assert.equal(overdue.version,after.version);
 assert.equal((await f.post(a,{operation:'dismiss',id:overdue.id,version:overdue.version})).status,200);
 const history=await (await f.request(a,goals)).json() as {goals:StudentStudyGoal[]};assert.equal(history.goals[0].status,'stopped');assert.deepEqual(history.goals[0].commitment,{person:'Maya Example'});
 assert.deepEqual(f.external,[]);
});
test('a private commitment stays out of signed Telegram briefs, dismissal and background dispatch',async t=>{
 const {studentTelegramFixture}=await import('./student-telegram-fixture.ts');
 const f=await studentTelegramFixture();t.after(f.close);await f.link('student-a',101);
 const original=Date.now;let clock=now;Date.now=()=>clock;t.after(()=>{Date.now=original;});
 const post=async(body:object)=>await (await f.request('student-a',path,'POST',body)).json() as StudentDayResult;
 const start=await post({text:'I promised Maya Example I would send the blue worksheet by today at 14:00',timeZone:zone});
 const review=await post({operation:'review-commitment',version:start.version,fields:start.commitmentFields});
 assert.equal((await post({text:'confirm reminder',version:review.version})).stage,'saved');assert.equal(f.sends.length,0);
 await f.hook(f.update(101,'show me my brief for today'));
 assert.doesNotMatch(f.sends.at(-1)!.text,/blue worksheet|Maya Example/i);
 await f.hook(f.update(101,'dismiss my reminder: send the blue worksheet'));
 assert.match(f.sends.at(-1)!.text,/couldn’t find/);assert.equal((await (await f.request('student-a',path)).json() as StudentDayResult).reminders!.length,1);
 const before=f.sends.length;clock=Date.parse('2026-11-25T14:00:00Z');
 const {tickStudentStudyGoals}=await import('../lib/oron/student-study-delivery.ts');
 assert.equal((await tickStudentStudyGoals('private-owner',clock,'/internal/serviceTick')).sent,0);assert.equal(f.sends.length,before);
});

test('cancel, ambiguous local clocks, invalid dates and grant revocation create no commitments',async t=>{
 const f=setup(t),a='student-a';const create=()=>f.post(a,{text:'Capture a commitment: Read the notes by tomorrow at 16:00',timeZone:zone});
 const start=(await create()).body;const fields=start.commitmentFields!;
 let version=start.version;
 for(const patch of [{date:'2027-03-28',time:'01:30'},{date:'2027-02-31'},{date:'2026-01-01'}]){
  const response=await f.post(a,{operation:'review-commitment',version,fields:{...fields,...patch}});assert.equal(response.body.stage,'pending');
  version=response.body.version;
 }
 assert.equal((await f.post(a,{text:'cancel reminder',version})).body.stage,'cancelled');
 const another=(await create()).body;
 const ready=(await f.post(a,{operation:'review-commitment',version:another.version,fields:another.commitmentFields})).body;
 assert.equal(ready.stage,'review');assert.match(ready.message,/No person/);
 f.allowGoals([]);assert.equal((await f.post(a,{text:'confirm reminder',version:ready.version})).status,404);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()!.n,0);assert.deepEqual(f.external,[]);
});
