import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const dining='/api/student-workspace/dining',day='/api/student-workspace/day',studyGoals='/api/student-workspace/study-goals',accessPath='/api/student-workspace-access';
const actorA='student-a',actorB='student-b',owner='private-owner',zone='Europe/London',fixedNow=Date.parse('2026-12-10T12:00:00Z');
type Plan={venueId:string;date:string;partySize:number;slot:string;name:string;reminderDate:string;reminderTime:string};
type Fixture=ReturnType<typeof studentFixture>;
type Grant=import('../lib/oron/student-workspace.ts').StudentGrant;
type FollowUpResponse={kind:string;token:string;reminder:{id:string;title:string;nextDueAt:number}};
type ForgetReview={id:string;version:string;review:unknown;token:string};

async function services(){
 const [study,workspace,store]=await Promise.all([
  import('../lib/oron/student-study-goals.ts'),import('../lib/oron/student-workspace.ts'),import('../lib/oron/store.ts'),
 ]);
 return {...study,...workspace,...store};
}

function fixture(t:TestContext){
 const f=studentFixture();t.after(f.close);
 Object.assign(env,{STUDENT_DINING_PARTICIPANTS:JSON.stringify([actorA,actorB]),STUDENT_STUDY_GOAL_PARTICIPANTS:JSON.stringify([actorA,actorB])});
 t.mock.method(Date,'now',()=>fixedNow);
 return f;
}
function plan(date='2026-12-15',slot='19:30'):{venueId:string;date:string;partySize:number;slot:string;name:string;reminderDate:string;reminderTime:string}{
 return {venueId:'fixture-study-kitchen',date,partySize:2,slot:`${date}T${slot}:00.000Z`,name:'Fixture Study Kitchen',reminderDate:'2026-12-12',reminderTime:'08:15'};
}
async function grant(actor:string):Promise<Grant>{
 const {studentWorkspace}=await services(),access=await studentWorkspace(actor);assert.equal(access.mode,'student');if(access.mode!=='student')throw new Error('Expected an active student grant');return access.grant;
}
async function oldId(value:Plan){
 const source=JSON.stringify(['cheeky-table',value.venueId,value.date,value.partySize,value.slot]);
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(source));
 return 'student-dining-follow-up:'+Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function legacyProof(actor:string,value:Plan,reminderTime=value.reminderTime){
 const student=await grant(actor),{reviewStudyGoal,seal}=await services(),id=await oldId(value),now=Date.now(),expires=now+10*60_000;
 const title='Check my booking plan for '+value.name;
 const study=await reviewStudyGoal(student,{title,nextStep:title,timeZone:zone,tone:'gentle',schedule:{type:'once',date:value.reminderDate,time:reminderTime}},now,undefined,{person:null},{id},true);
 const aad=JSON.stringify(['student-dining-v1',student.scope,student.generation]);
 const handoffToken=await seal(JSON.stringify({kind:'handoff',id,name:value.name,expires}),aad);
 const followUpToken=await seal(JSON.stringify({kind:'follow-up',id,studyToken:study.token,nextDueAt:study.nextDueAt,expires:Math.min(expires,study.nextDueAt)}),aad);
 return {grant:student,id,name:value.name,date:value.reminderDate,time:reminderTime,title,studyToken:study.token,handoffToken,followUpToken,nextDueAt:study.nextDueAt};
}
async function post<T=FollowUpResponse>(f:Fixture,actor:string,path:string,body:object){
 const response=await f.request(actor,path,'POST',body),data=await response.json() as T;
 return {status:response.status,data};
}
const confirm=(token:string)=>({operation:'confirmFollowUp',token,approved:true});
const status=(token:string)=>({operation:'followUpStatus',token});
async function accessEntry(f:Fixture,actor:string){
 const response=await f.request(owner,accessPath),body=await response.json() as {participants:{actor:string;active:boolean;generation:string|null}[]};
 assert.equal(response.status,200);const entry=body.participants.find(item=>item.actor===actor);assert.ok(entry);return entry;
}

test('same-plan legacy approvals held by two students save as separate scoped receipts',async t=>{
 const f=fixture(t),value=plan(),[a,b]=await Promise.all([legacyProof(actorA,value),legacyProof(actorB,value)]);
 assert.equal(a.id,b.id,'pre-repair proof format had the same deterministic global ID');
 const [savedA,savedB]=await Promise.all([post(f,actorA,dining,confirm(a.followUpToken)),post(f,actorB,dining,confirm(b.followUpToken))]);
 assert.equal(savedA.status,200);assert.equal(savedB.status,200);assert.equal(savedA.data.kind,'follow-up-saved');assert.equal(savedB.data.kind,'follow-up-saved');
 assert.notEqual(savedA.data.reminder.id,savedB.data.reminder.id);
 assert.equal(savedA.data.reminder.title,a.title);assert.equal(savedB.data.reminder.title,b.title);
 const rows=f.sqlite.prepare("SELECT id,owner,kind FROM records WHERE kind='student-study-goal' ORDER BY owner").all() as {id:string;owner:string;kind:string}[];
 assert.equal(rows.length,2);assert.deepEqual(rows.map(row=>row.owner).sort(),[a.grant.scope,b.grant.scope].sort());
 assert.deepEqual(rows.map(row=>row.id).sort(),[savedA.data.reminder.id,savedB.data.reminder.id].sort());
 assert.deepEqual(await post(f,actorA,dining,confirm(a.followUpToken)),savedA);
 assert.deepEqual(await post(f,actorB,dining,confirm(b.followUpToken)),savedB);
 assert.deepEqual(await post(f,actorA,dining,status(a.followUpToken)),savedA);
 assert.deepEqual(await post(f,actorB,dining,status(b.followUpToken)),savedB);
});

test('an existing legacy reminder stays byte-for-byte unchanged after a new review and old-token retry',async t=>{
 const f=fixture(t),{confirmStudyGoal}=await services(),value=plan(),legacy=await legacyProof(actorA,value);
 await confirmStudyGoal(legacy.grant,legacy.studyToken,Date.now());
 const before=f.sqlite.prepare('SELECT id,owner,kind,data,updated_at FROM records WHERE id=?').get(legacy.id) as {id:string;owner:string;kind:string;data:string;updated_at:number};
 assert.ok(before);
 const attempted=await post(f,actorA,dining,{operation:'reviewFollowUp',token:legacy.handoffToken,date:legacy.date,time:'09:15',timeZone:zone});
 assert.equal(attempted.status,409,'a new review cannot replace an existing legacy reminder');
 const replay=await post(f,actorA,dining,confirm(legacy.followUpToken));
 assert.equal(replay.status,200);assert.equal(replay.data.kind,'follow-up-saved');assert.equal(replay.data.reminder.id,legacy.id);
 assert.deepEqual(await post(f,actorA,dining,confirm(legacy.followUpToken)),replay);
 assert.deepEqual(await post(f,actorA,dining,status(legacy.followUpToken)),replay);
 const after=f.sqlite.prepare('SELECT id,owner,kind,data,updated_at FROM records WHERE id=?').get(legacy.id);
 assert.deepEqual(after,before,'new review and legacy retries must not revise the existing row');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS count FROM records WHERE owner=? AND kind='student-study-goal'").get(legacy.grant.scope)!.count,1);
});

test('forgetting a legacy reminder tombstones it for its student while a peer saves the same plan',async t=>{
 const f=fixture(t),{confirmStudyGoal}=await services(),value=plan(),legacy=await legacyProof(actorA,value),peer=await legacyProof(actorB,value);
 await confirmStudyGoal(legacy.grant,legacy.studyToken,Date.now());
 const goalsResponse=await f.request(actorA,studyGoals),goals=await goalsResponse.json() as {goals:{id:string;version:string}[]};
 assert.equal(goalsResponse.status,200);assert.equal(goals.goals.length,1);
 const reviewedForget=await post<ForgetReview>(f,actorA,day,{operation:'review-commitment-change',action:'forget',id:goals.goals[0].id,version:goals.goals[0].version});
 assert.equal(reviewedForget.status,200);
 const removed=await post(f,actorA,day,{operation:'confirm-commitment-change',id:reviewedForget.data.id,version:reviewedForget.data.version,review:reviewedForget.data.review,token:reviewedForget.data.token});
 assert.equal(removed.status,200);
 const tombstone=f.sqlite.prepare('SELECT id,owner,kind,data FROM records WHERE id=?').get(legacy.id) as {id:string;owner:string;kind:string;data:string};
 assert.equal(tombstone.id,legacy.id);assert.equal(tombstone.owner,legacy.grant.scope);assert.equal(tombstone.kind,'student-study-goal-removed');
 const tombstoneData=JSON.parse(tombstone.data);assert.deepEqual(Object.keys(tombstoneData).sort(),['commitmentReceipt','receiptGeneration']);assert.equal(tombstoneData.receiptGeneration,null);
 assert.doesNotMatch(tombstone.data,/Fixture Study Kitchen|Check my booking plan/);
 assert.equal((await post(f,actorA,dining,confirm(legacy.followUpToken))).status,409,'an old approval cannot revive the forgotten legacy ID');
 assert.equal((await post(f,actorA,dining,{operation:'reviewFollowUp',token:legacy.handoffToken,date:legacy.date,time:'09:15',timeZone:zone})).status,409,'a new review cannot bypass the tombstone');
 const peerReview=await post(f,actorB,dining,{operation:'reviewFollowUp',token:peer.handoffToken,date:peer.date,time:peer.time,timeZone:zone});
 assert.equal(peerReview.status,200);assert.equal(peerReview.data.kind,'follow-up-review');
 const peerSaved=await post(f,actorB,dining,confirm(peerReview.data.token));assert.equal(peerSaved.status,200);assert.equal(peerSaved.data.kind,'follow-up-saved');
 assert.notEqual(peerSaved.data.reminder.id,legacy.id);assert.equal(peerSaved.data.reminder.title,peer.title);
 const tombstoneAfter=f.sqlite.prepare('SELECT id,owner,kind,data FROM records WHERE id=?').get(legacy.id) as typeof tombstone;
 assert.equal(tombstoneAfter.id,tombstone.id);assert.equal(tombstoneAfter.owner,tombstone.owner);assert.equal(tombstoneAfter.kind,tombstone.kind);assert.equal(tombstoneAfter.data,tombstone.data);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS count FROM records WHERE owner=? AND kind='student-study-goal'").get(peer.grant.scope)!.count,1);
});

test('old and new same-student approvals racing for one plan return one receipt',async t=>{
 const f=fixture(t),value=plan(),legacy=await legacyProof(actorA,value);
 const currentReview=await post(f,actorA,dining,{operation:'reviewFollowUp',token:legacy.handoffToken,date:legacy.date,time:legacy.time,timeZone:zone});
 assert.equal(currentReview.status,200);assert.equal(currentReview.data.kind,'follow-up-review');
 const [oldSaved,newSaved]=await Promise.all([post(f,actorA,dining,confirm(legacy.followUpToken)),post(f,actorA,dining,confirm(currentReview.data.token))]);
 assert.equal(oldSaved.status,200);assert.equal(newSaved.status,200);assert.equal(oldSaved.data.kind,'follow-up-saved');assert.deepEqual(newSaved,oldSaved);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS count FROM records WHERE owner=? AND kind='student-study-goal'").get(legacy.grant.scope)!.count,1);
 assert.deepEqual(await post(f,actorA,dining,confirm(legacy.followUpToken)),oldSaved);
 assert.deepEqual(await post(f,actorA,dining,confirm(currentReview.data.token)),oldSaved);
});

test('rotating access invalidates old approvals but preserves same-scope reminders and tombstones',async t=>{
 const f=fixture(t),existingPlan=plan('2026-12-15','19:30'),removedPlan=plan('2026-12-16','18:30'),pendingPlan=plan('2026-12-17','20:00');
 const existing=await legacyProof(actorA,existingPlan),removed=await legacyProof(actorA,removedPlan),pending=await legacyProof(actorA,pendingPlan);
 const existingReview=await post(f,actorA,dining,{operation:'reviewFollowUp',token:existing.handoffToken,date:existing.date,time:existing.time,timeZone:zone});
 assert.equal(existingReview.status,200);
 const saved=await post(f,actorA,dining,confirm(existingReview.data.token));assert.equal(saved.status,200);assert.equal(saved.data.kind,'follow-up-saved');
 const existingRowBefore=f.sqlite.prepare('SELECT id,owner,kind,data,updated_at FROM records WHERE id=?').get(saved.data.reminder.id);
 assert.ok(existingRowBefore);
 f.sqlite.prepare("INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(removed.id,removed.grant.scope,'student-study-goal-removed','{}',Date.now(),Date.now());
 const beforeAccess=await accessEntry(f,actorA);assert.equal(beforeAccess.active,true);
 assert.equal((await f.request(owner,accessPath,'POST',{actor:actorA,active:false,generation:beforeAccess.generation})).status,200);
 const revoked=await accessEntry(f,actorA);assert.equal(revoked.active,false);assert.notEqual(revoked.generation,beforeAccess.generation);
 assert.equal((await f.request(owner,accessPath,'POST',{actor:actorA,active:true,generation:revoked.generation})).status,200);
 const afterAccess=await accessEntry(f,actorA);assert.equal(afterAccess.active,true);assert.notEqual(afterAccess.generation,revoked.generation);
 const restored=await grant(actorA);assert.equal(restored.scope,existing.grant.scope);assert.notEqual(restored.generation,existing.grant.generation);
 assert.equal((await post(f,actorA,dining,confirm(pending.followUpToken))).status,409,'the pre-rotation approval is invalid under the new generation');
 assert.equal((await post(f,actorA,dining,{operation:'reviewFollowUp',token:(await legacyProof(actorA,existingPlan)).handoffToken,date:existing.date,time:'09:15',timeZone:zone})).status,409,'a newly reviewed journey still sees its same-scope reminder');
 assert.equal((await post(f,actorA,dining,{operation:'reviewFollowUp',token:(await legacyProof(actorA,removedPlan)).handoffToken,date:removed.date,time:'09:15',timeZone:zone})).status,409,'a newly reviewed journey still sees its same-scope tombstone');
 assert.equal((await post(f,actorA,dining,status(existingReview.data.token))).status,409,'old sealed approvals remain bound to the prior generation');
 assert.deepEqual(f.sqlite.prepare('SELECT id,owner,kind,data,updated_at FROM records WHERE id=?').get(saved.data.reminder.id),existingRowBefore,'the durable same-scope reminder survives access rotation unchanged');
 assert.equal(f.sqlite.prepare('SELECT kind,data FROM records WHERE id=?').get(removed.id)!.kind,'student-study-goal-removed');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS count FROM records WHERE owner=? AND kind='student-study-goal'").get(existing.grant.scope)!.count,1);
});

test('an earlier scoped handoff and a v401 review share one reminder and reject mismatched proof IDs',async t=>{
 const f=fixture(t),legacy=await legacyProof(actorA,plan()),{seal,unseal}=await services();
 const aad=JSON.stringify(['student-dining-v1',legacy.grant.scope,legacy.grant.generation]);
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode((env as {TOKEN_ENCRYPTION_KEY:string}).TOKEN_ENCRYPTION_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const mac=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(JSON.stringify(['student-dining-follow-up-v2',legacy.grant.scope,legacy.id])));
 const scopedId='student-dining-follow-up:'+Buffer.from(mac).toString('hex');
 const earlier=await seal(JSON.stringify({kind:'handoff',id:scopedId,legacyId:legacy.id,name:legacy.name,expires:Date.now()+600000}),aad);
 const review=(token:string)=>post(f,actorA,dining,{operation:'reviewFollowUp',token,date:legacy.date,time:legacy.time,timeZone:zone});
 const [a,b]=await Promise.all([review(earlier),review(legacy.handoffToken)]);
 assert.equal(a.status,200);assert.equal(b.status,200);
 const first=await post(f,actorA,dining,confirm(a.data.token));
 const second=await post(f,actorA,dining,confirm(b.data.token));
 assert.equal(first.status,200);assert.deepEqual(second,first);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-study-goal'").get()!.n,1);
 const proof=JSON.parse(await unseal(b.data.token,aad));
 const altered=await seal(JSON.stringify({...proof,id:scopedId}),aad);
 assert.equal((await post(f,actorA,dining,status(altered))).status,409);
});
