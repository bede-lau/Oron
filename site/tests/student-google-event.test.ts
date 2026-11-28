import test from 'node:test';
import assert from 'node:assert/strict';
import {eventApi,googleFixture,type GoogleOptions} from './student-google-calendar-fixture.ts';
const a='student-a',b='student-b',sub='100000000000000101';
const year=new Date().getUTCFullYear()+1;
const fields={title:'Algebra workshop',start:year+'-06-15T15:00',end:year+'-06-15T16:15',zone:'Europe/London',location:'Science Hall'};
async function fixture(t:{after:(fn:()=>void)=>void}){
 const g=googleFixture();t.after(g.close);g.enableWrites();
 const read=await g.connect(a,sub);
 async function op(actor:string,body:object){
  const r=await g.request(actor,eventApi,'POST',body);return {status:r.status,data:await r.json() as {version:string;phase:string;eventId?:string;url:string;fields:typeof fields}};
 }
 const state=async(actor=a)=>await (await g.request(actor,eventApi)).json() as {version:string;phase:string;fields:typeof fields};
 const review=async(v:string|null=null,input:object=fields)=>op(a,{operation:'review',version:v,readVersion:read.version,fields:input});
 async function auth(v:string,account=sub,options:GoogleOptions={}){
  const result=await op(a,{operation:'authorize',version:v});assert.equal(result.status,200);
  const url=new URL(result.data.url);assert.equal(url.searchParams.get('scope'),'openid https://www.googleapis.com/auth/calendar.events.owned');
  assert.equal(url.searchParams.get('access_type'),'online');assert.equal(url.searchParams.get('include_granted_scopes'),'false');
  return g.approvalPath(url,account,options);
 }
 async function ready(){
  const proposal=await review();assert.equal(proposal.status,200);const url=await auth(proposal.data.version);
  assert.equal((await g.request(a,url)).status,303);return state();
 }
 return {...g,read,op,state,review,auth,ready};
}
test('write consent and final confirmation independently gate a precise single primary-calendar event',async t=>{
 const f=await fixture(t);assert.equal((await f.state()).phase,'empty');
 const reviewed=await f.review();assert.equal(reviewed.status,200);
 assert.equal((await f.op(a,{operation:'create',version:reviewed.data.version})).status,409);assert.equal(f.inserts.length,0);
 const path=await f.auth(reviewed.data.version);assert.equal((await f.request(b,path)).status,409);assert.equal((await f.request(null,path)).status,401);
 const cb=await f.request(a,path);assert.equal(cb.status,303);assert.equal((await f.request(a,path)).status,409);
 const ready=await f.state();assert.equal(ready.phase,'ready');assert.deepEqual(ready.fields,fields);assert.equal(f.inserts.length,0);
 assert.equal((await f.op(b,{operation:'create',version:ready.version})).status,409);assert.equal((await f.op('private-owner',{operation:'create',version:ready.version})).status,404);
 const created=await f.op(a,{operation:'create',version:ready.version});assert.equal(created.status,200);assert.equal(created.data.phase,'verified');
 const [insert]=f.inserts;assert.equal(insert.sub,sub);assert.equal(insert.body.id,created.data.eventId);assert.equal(insert.body.summary,fields.title);
 assert.deepEqual(insert.body.start,{dateTime:year+'-06-15T14:00:00.000Z',timeZone:'Europe/London'});assert.equal(insert.body.visibility,'private');
 assert.equal(insert.body.attendees,undefined);assert.deepEqual(insert.body.reminders,{useDefault:false});
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,1);
 assert.equal((await f.state(b)).phase,'empty');assert.equal((await f.status(a)).phase,'connected');
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-google-event:*'").all()),/Algebra workshop|fixture-access-|Science Hall|oronReview/);
});
test('lost insert response and mismatched readback never authorize a duplicate post',async t=>{
 const f=await fixture(t),ready=await f.ready();f.hideRead(true);f.loseInsert(true);
 const result=await Promise.all([f.op(a,{operation:'create',version:ready.version}),f.op(a,{operation:'create',version:ready.version})]);
 assert.equal(f.inserts.length,1);assert.deepEqual(result.map(r=>r.status).sort(),[200,409]);const waiting=await f.state();assert.equal(waiting.phase,'checking');
 assert.equal((await f.review(waiting.version)).status,409);
 f.hideRead(false);const [key,original]=[...f.providerEvents.entries()][0];f.providerEvents.set(key,{...original,summary:'Another event'});
 assert.equal((await f.op(a,{operation:'check',version:waiting.version})).data.phase,'checking');
 f.providerEvents.set(key,{...original,extendedProperties:{private:{oronReview:'unrelated'}}});
 assert.equal((await f.op(a,{operation:'check',version:waiting.version})).data.phase,'checking');
 f.providerEvents.set(key,original);
 assert.equal((await f.op(a,{operation:'check',version:waiting.version})).data.phase,'verified');assert.equal(f.inserts.length,1);
});
test('write and readback redirects stay checking until an explicit exact GET proves the event',async t=>{
 const f=await fixture(t),ready=await f.ready();f.redirectInsert(true);f.redirectRead(true);
 const redirected=await f.op(a,{operation:'create',version:ready.version});assert.equal(redirected.status,200);assert.equal(redirected.data.phase,'checking');
 assert.equal(f.inserts.length,1);assert.equal(f.providerEvents.size,1);
 assert.equal(f.calls.some(call=>call.path.startsWith('attacker.example/')),false);
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,1);
 f.redirectInsert(false);f.redirectRead(false);
 const waiting=await f.state();const reconciled=await f.op(a,{operation:'check',version:waiting.version});
 assert.equal(reconciled.status,200);assert.equal(reconciled.data.phase,'verified');assert.equal(reconciled.data.eventId,f.inserts[0].body.id);
 assert.equal(f.inserts.length,1);assert.equal(f.calls.some(call=>call.path.startsWith('attacker.example/')),false);
});
test('edited or cancelled review, mismatching Google subject and incorrect write scope cannot dispatch',async t=>{
 const f=await fixture(t);let p=await f.review();assert.equal((await f.request(a,await f.auth(p.data.version,'other-sub'))).status,409);
 p=await f.review();assert.equal((await f.request(a,await f.auth(p.data.version,sub,{scope:'openid https://www.googleapis.com/auth/calendar'}))).status,409);
 const ready=await f.ready(),edited=await f.review(ready.version,{...fields,title:'Updated seminar'});assert.equal(edited.data.phase,'review');
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);
 const path=await f.auth(edited.data.version);const pending=await f.state();
 assert.equal((await f.op(a,{operation:'discard',version:pending.version})).status,200);assert.equal((await f.request(a,path)).status,409);
 assert.equal(f.inserts.length,0);assert.equal((await f.status(a)).phase,'connected');
});
test('feature default-off, project isolation, clock validation and private read unlink invalidate the write path',async t=>{
 const f=await fixture(t);
 f.config.STUDENT_GOOGLE_EVENT_PARTICIPANTS='[]';assert.equal((await f.request(a,eventApi)).status,404);assert.equal((await f.status(a)).phase,'connected');f.enableWrites();
 assert.equal((await f.review(null,{...fields,attendees:['nobody@example.test']})).status,400);
 const lastSunday=(month:number)=>new Date(Date.UTC(year,month,0)).getUTCDate()-new Date(Date.UTC(year,month,0)).getUTCDay();
 for(const m of [3,10]){
  const date=year+'-'+String(m).padStart(2,'0')+'-'+String(lastSunday(m)).padStart(2,'0');
  assert.equal((await f.review(null,{...fields,start:date+'T01:30',end:date+'T04:00'})).status,400);
 }
 let p=await f.review();f.config.STUDENT_GOOGLE_WRITE_PROJECT_NUMBER='771122';assert.equal((await f.op(a,{operation:'authorize',version:p.data.version})).status,503);f.enableWrites();
 const cb=await f.auth(p.data.version);assert.equal((await f.request(a,cb)).status,303);p={status:200,data:{...p.data,...await f.state()}};
 await f.request(a,'/api/student-workspace/google-calendar','POST',{operation:'disconnect',version:f.read.version});
 assert.equal((await f.op(a,{operation:'create',version:p.data.version})).status,409);assert.equal(f.inserts.length,0);
});
test('a definite refusal plus absent readback is reported and an HTTP 409 needs matching readback',async t=>{
 const f=await fixture(t),first=await f.ready();f.refuseInsert(true);
 const failed=await f.op(a,{operation:'create',version:first.version});assert.equal(failed.data.phase,'rejected');
 assert.equal((await f.op(a,{operation:'create',version:first.version})).status,409);
 f.refuseInsert(false);f.duplicateInsert(true);const revised=await f.review(failed.data.version);assert.equal(revised.data.phase,'review');
 assert.equal((await f.request(a,await f.auth(revised.data.version))).status,303);const second=await f.state();
 assert.equal((await f.op(a,{operation:'create',version:second.version})).data.phase,'verified');assert.equal(f.inserts.length,2);
});
test('unlink while an accepted request is being verified suppresses stale receipt and leaves provider state alone',async t=>{
 const f=await fixture(t),ready=await f.ready();f.atExactRead(async()=>{
  assert.equal((await f.request(a,'/api/student-workspace/google-calendar','POST',{operation:'disconnect',version:f.read.version})).status,200);
 });
 const returned=await f.op(a,{operation:'create',version:ready.version});assert.equal(returned.status,409);
 assert.equal(f.inserts.length,1);assert.equal(f.providerEvents.size,1);assert.equal((await f.state()).phase,'empty');
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,1);
});
