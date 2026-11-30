import assert from 'node:assert/strict';
import test from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';
import type {StudentDayResult} from '../lib/oron/student-reminder-brief.ts';
import type {CommitmentChangeReview} from '../lib/oron/student-commitment-lifecycle.ts';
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
 assert.deepEqual(parse('I promised Maya Chen I’d send her the slides by tomorrow at 4pm'),{task:'send her the slides',person:'Maya Chen',personState:'named',date:'2026-11-26',time:'16:00',timeZone:zone,followUp:null});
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
 const fields={...c.commitmentFields!,followUp:undefined,task:'Return the blue notebook',person:'Ava Example',personState:'named',date:'2026-11-27',time:'15:30'};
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
 const review=await post({operation:'review-commitment',version:start.version,fields:{...start.commitmentFields,followUp:undefined}});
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

test('two students can correct a saved commitment in place, close it early, and forget it after a lost response',async t=>{
 const f=setup(t),a='student-a',b='student-b';
 const review=async(actor:string,body:object)=>{
  const r=await f.request(actor,path,'POST',{operation:'review-commitment-change',...body});
  return {status:r.status,data:await r.json() as CommitmentChangeReview};
 };
 const apply=(actor:string,preview:object)=>f.request(actor,path,'POST',{...preview,operation:'confirm-commitment-change'});
 const c=(await f.post(a,{text:'I promised Maya I would return the blue notebook by tomorrow at 16:00',timeZone:zone})).body;
 const ready=(await f.post(a,{operation:'review-commitment',version:c.version,fields:c.commitmentFields})).body;
 const cursor=f.sqlite.prepare("SELECT key,value FROM keys WHERE key LIKE 'student-reminder-chat:web:%'").get()!;
 const envelope=JSON.parse(String(cursor.value));
 const {unseal}=await import('../lib/oron/store.ts');
 const pending=JSON.parse(await unseal(envelope.sealed,JSON.stringify([cursor.key,envelope.generation,'web'])));
 assert.equal((await f.post(a,{text:'confirm reminder',version:ready.version})).body.stage,'saved');
 let [item]=(await f.read(a)).commitments!;const initial=item;
 assert.equal(item.fields.person,'Maya');assert.equal(item.status,'Unfinished');
 assert.equal((await review(b,{...item,action:'edit'})).status,409);
 const earlier=await review(a,{...item,action:'edit',fields:{...item.fields,task:'Read the first chapter'}});
 const changed=await review(a,{...item,action:'edit',fields:{...item.fields,person:'Mina',date:'2026-11-27'}});
 assert.equal((await apply(a,earlier.data)).status,409);assert.equal((await apply(b,changed.data)).status,409);
 assert.equal((await apply(a,{...changed.data,token:earlier.data.token})).status,409);
 assert.equal((await apply(a,changed.data)).status,200);assert.equal((await apply(a,changed.data)).status,200);
 const day=await f.read(a);[item]=day.commitments!;assert.equal(item.id,initial.id);assert.equal(item.fields.person,'Mina');
 assert.equal(item.fields.task,initial.fields.task);assert.equal(item.fields.time,initial.fields.time);assert.equal(item.fields.timeZone,zone);
 assert.doesNotMatch(JSON.stringify(day),/Maya/);assert.equal(day.items!.some(i=>i.id===item.id),false);assert.deepEqual((await f.read(b)).commitments,[]);
 const clear=await review(a,{...item,action:'edit',fields:{...item.fields,person:'',personState:'none'}});assert.equal((await apply(a,clear.data)).status,200);
 [item]=(await f.read(a)).commitments!;assert.equal(item.fields.personState,'none');
 const complete=await review(a,{...item,action:'complete'});assert.equal((await apply(a,complete.data)).status,200);
 let history=await f.read(a);[item]=history.commitments!;assert.equal(item.status,'Completed');assert.equal(history.reminders!.length,0);
 const direct=await f.request(a,goals,'POST',{operation:'remove',id:item.id,version:item.version});assert.equal(direct.status,409);
 // Reproduce a worker that originally committed the goal then lost its cursor-clearing write.
 f.sqlite.prepare('INSERT OR REPLACE INTO keys(key,value,updated_at) VALUES(?,?,?)').run(cursor.key,cursor.value,Date.now());
 const forget=await review(a,{...item,action:'forget'});assert.equal((await apply(b,forget.data)).status,409);
 assert.equal((await apply(a,forget.data)).status,200);assert.equal((await apply(a,forget.data)).status,200);
 f.set(Date.now()+600_001);
 assert.equal((await apply(a,forget.data)).status,200);
 assert.equal((await apply(a,{...forget.data,version:'forged'})).status,409);assert.equal((await apply(a,{...forget.data,token:'forged'})).status,409);
 assert.equal((await f.request(a,goals,'POST',{operation:'confirm',token:pending.token})).status,409);
 assert.equal((await apply(a,complete.data)).status,409);assert.equal((await apply(a,changed.data)).status,409);
 const replay=await f.post(a,{text:'confirm reminder',version:ready.version});assert.ok(replay.status===409||replay.body.stage==='cancelled');
 history=await f.read(a);assert.deepEqual(history.commitments,[]);assert.doesNotMatch(JSON.stringify(history),/notebook|Mina|Maya/);
 const tombstone=f.sqlite.prepare('SELECT kind,data FROM records WHERE id=?').get(item.id)!;
 assert.equal(tombstone.kind,'student-study-goal-removed');assert.deepEqual(Object.keys(JSON.parse(String(tombstone.data))).sort(),['commitmentReceipt','receiptGeneration']);
 assert.equal(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(cursor.key),undefined);
 assert.equal((await (await f.request(a,goals)).json() as {goals:unknown[]}).goals.length,0);assert.deepEqual(f.external,[]);
});

test('overdue correction preserves elapsed deadline and distinguishes dismissal; forgetting fences pending rescheduling and expired consent',async t=>{
 const f=setup(t),a='student-a';
 const post=async(body:object)=>{const r=await f.request(a,path,'POST',body);return {status:r.status,data:await r.json() as CommitmentChangeReview};};
 const preview=(item:object,action:string,fields?:object)=>post({...item,operation:'review-commitment-change',action,...fields&&{fields}});
 const apply=(p:object)=>post({...p,operation:'confirm-commitment-change'});
 const c=(await f.post(a,{text:'I promised Maya I would bring her notes by tomorrow at 16:00',timeZone:zone})).body;
 const ready=(await f.post(a,{operation:'review-commitment',version:c.version,fields:{...c.commitmentFields,followUp:undefined}})).body;
 await f.post(a,{text:'confirm reminder',version:ready.version});f.set(Date.parse('2026-11-27T12:00:00Z'));
 let [item]=(await f.read(a)).commitments!;const p=await preview(item,'edit',{...item.fields,person:'Mina'});
 assert.equal((await apply(p.data)).status,200);[item]=(await f.read(a)).commitments!;assert.equal(item.fields.date,'2026-11-26');
 const future=await preview(item,'edit',{...item.fields,date:'2026-11-28'});assert.equal((await apply(future.data)).status,200);
 [item]=(await f.read(a)).commitments!;
 const pending=await f.post(a,{text:'Move reminder “'+item.fields.task+'” to 2026-11-29 at 14:00',target:{id:item.id,version:item.version}});assert.equal(pending.body.stage,'review');
 const key=String(f.sqlite.prepare("SELECT key FROM keys WHERE key LIKE 'student-reminder-chat:web:%'").get()!.key);
 // Existing releases stored the reschedule target only inside the encrypted browser cursor.
 f.sqlite.prepare("UPDATE keys SET value=json_remove(value,'$.targetId') WHERE key=?").run(key);
 assert.equal((await f.post(a,{operation:'dismiss',id:item.id,version:item.version})).status,200);
 [item]=(await f.read(a)).commitments!;assert.equal(item.status,'Dismissed');
 const expiresAt=Date.now()+600_000,expired=await preview(item,'forget');
 f.set(expiresAt-1);
 f.onNext('SELECT * FROM records WHERE owner=? AND kind=? AND id=?',()=>f.set(expiresAt));
 assert.equal((await apply(expired.data)).status,409);
 assert.equal((await apply(expired.data)).status,409);
 assert.equal((await f.read(a)).commitments![0].id,item.id);
 const removed=await preview(item,'forget');assert.equal((await apply(removed.data)).status,200);
 assert.equal(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(key),undefined);
 assert.equal((await f.post(a,{text:'confirm reminder',version:pending.body.version})).status,409);
 assert.deepEqual((await f.read(a)).commitments,[]);assert.deepEqual(f.external,[]);
});

test('revocation invalidates a reviewed forget across restoration, while a damaged workspace cursor cannot trap the commitment',async t=>{
 const f=setup(t),a='student-a';
 const r=await f.post(a,{text:'I promised Maya I would return her notes by tomorrow at 16:00',timeZone:zone});
 const v=await f.post(a,{operation:'review-commitment',version:r.body.version,fields:r.body.commitmentFields});
 await f.post(a,{text:'confirm reminder',version:v.body.version});
 const [item]=(await f.read(a)).commitments!,admin='/api/student-workspace-access';
 const review=async()=>await (await f.request(a,path,'POST',{...item,operation:'review-commitment-change',action:'forget'})).json() as CommitmentChangeReview;
 const apply=(p:object)=>f.request(a,path,'POST',{...p,operation:'confirm-commitment-change'});
 const old=await review();const revoke=await f.request('private-owner',admin,'POST',{actor:a,active:false,generation:null});assert.equal(revoke.status,200);
 assert.equal((await apply(old)).status,404);const participants=(await revoke.json() as {participants:{actor:string;generation:string}[]}).participants;
 const restored=await f.request('private-owner',admin,'POST',{actor:a,active:true,generation:participants.find(x=>x.actor===a)!.generation});assert.equal(restored.status,200);
 assert.equal((await apply(old)).status,409);assert.equal((await f.read(a)).commitments!.length,1);
 const current=await review();
 f.sqlite.prepare("UPDATE keys SET value='broken' WHERE key LIKE 'student-reminder-chat:web:%'").run();
 assert.equal((await apply(current)).status,200);assert.equal((await f.read(a)).commitments!.length,0);assert.deepEqual(f.external,[]);
});

test('independent follow-up and no follow-up preserve deadline, private scope and lifecycle',async t=>{
 const f=setup(t),a='student-a';
 const create=async(text:string,followUp?:object|null)=>{
  const c=(await f.post(a,{text,timeZone:zone})).body;
  const fields=followUp===undefined?c.commitmentFields:{...c.commitmentFields,followUp};
  const review=(await f.post(a,{operation:'review-commitment',version:c.version,fields})).body;
  assert.equal(review.stage,'review');assert.equal((await f.post(a,{text:'confirm reminder',version:review.version})).body.stage,'saved');
 };
 await create('Capture a commitment: Finish essay by 2026-11-28 at 16:00');
 let day=await f.read(a);assert.equal(day.commitments!.length,1);assert.equal(day.reminders!.length,0);assert.equal(day.commitments![0].fields.followUp,null);
 assert.equal((await f.post(a,{operation:'dismiss',id:day.commitments![0].id,version:day.commitments![0].version})).status,409);
 assert.match((await f.post(a,{text:'dismiss reminder: Finish essay'})).body.message,/couldn’t find/);
 await create('Capture a commitment: Return notes by 2026-11-28 at 16:00',{date:'2026-11-26',time:'12:00',timeZone:zone});
 day=await f.read(a);let item=day.commitments!.find(x=>x.fields.task==='Return notes')!;assert.equal(day.reminders!.length,1);assert.equal(item.deadlineAt,Date.parse('2026-11-28T16:00:00Z'));
 f.set(Date.parse('2026-11-27T12:00:00Z'));day=await f.read(a);item=day.commitments!.find(x=>x.id===item.id)!;assert.equal(item.overdue,false);
 const oldClient={...item.fields};delete oldClient.followUp;
 const r=await f.request(a,path,'POST',{operation:'review-commitment-change',id:item.id,version:item.version,action:'edit',fields:{...oldClient,task:'Return notes amended'}});const review=await r.json() as CommitmentChangeReview;assert.equal(r.status,200);
 assert.equal((await f.request(a,path,'POST',{operation:'confirm-commitment-change',...review})).status,200);
 item=(await f.read(a)).commitments!.find(x=>x.id===item.id)!;assert.equal(item.fields.followUp?.date,'2026-11-26');assert.equal(item.overdue,false);
 assert.deepEqual((await f.read('student-b')).commitments,[]);assert.deepEqual(f.external,[]);
});
