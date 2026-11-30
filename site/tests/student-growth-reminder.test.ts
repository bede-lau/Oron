import test from 'node:test';
import assert from 'node:assert/strict';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
const {studentDayBrief,studentDayTurn}=await import('../lib/oron/student-reminder-brief.ts');
const {reviewStudyGoal,confirmStudyGoal}=await import('../lib/oron/student-study-goals.ts');
const {studentDeliveryBinding}=await import('../lib/oron/student-telegram.ts');
const a='student-a',b='student-b',journal='/api/student-workspace/journal',path=journal+'/growth-reminder';
type Entry={id:string;revision:string};type Review={token:string;title:string};
async function setup(t:{after:(f:()=>void)=>void}){
 const f=await studentTelegramFixture();t.after(f.close);const now=Date.parse('2027-07-01T10:00:00Z');
 const api=async<T>(actor:string|null,url:string,method='GET',body?:object)=>{const r=await f.request(actor,url,method,body);return {status:r.status,data:await r.json() as T};};
 const enable=async(actor:string,enabled:boolean)=>api(actor,journal+'/preferences','POST',{enabled,overview:false});
 const add=async(actor:string)=>api<Entry>(actor,journal,'POST',{date:'2027-07-01',mood:3,note:'Private reflection never copied',prompt:'Private prompt',growthGoal:'Private goal',nextStep:'Draw a small sketch',requestId:crypto.randomUUID()});
 const review=(actor:string,id:string,revision:string,title='Draw a small sketch')=>api<Review>(actor,path,'POST',{operation:'review',id,revision,title,date:'2027-07-02',time:'12:00',timeZone:'Europe/London'});
 const confirm=(actor:string,token:string)=>api<{saved:boolean}>(actor,path,'POST',{operation:'confirm',token});
 return {...f,now,api,enable,add,review,confirm};
}

test('signed journal step review creates exactly one workspace-only reminder without disclosing the reflection',async t=>{
 const f=await setup(t);t.mock.method(Date,'now',()=>f.now);await f.link(a,101);await f.link(b,202);await f.enable(a,true);await f.enable(b,true);
 const entry=(await f.add(a)).data;assert.equal((await f.review(b,entry.id,entry.revision)).status,409);
 const review=await f.review(a,entry.id,entry.revision);assert.equal(review.status,200);assert.equal(review.data.title,'Draw a small sketch');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0);
 assert.equal((await f.confirm(b,review.data.token)).status,409);assert.equal((await f.api(a,'/api/student-workspace/study-goals','POST',{operation:'confirm',token:review.data.token})).status,409);const results=await Promise.all([f.confirm(a,review.data.token),f.confirm(a,review.data.token)]);assert.ok(results.every(r=>r.status===200&&r.data.saved));
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,1);assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal' AND json_extract(data,'$.telegram.enabled')=1").get()?.n,0);
 const goals=await f.api<{goals:{id:string;version:string;title:string;workspaceOnly?:boolean}[]}>(a,'/api/student-workspace/study-goals');const goal=goals.data.goals[0];assert.equal(goal.title,'Draw a small sketch');assert.equal(goal.workspaceOnly,true);
 assert.equal((await f.api(a,'/api/student-workspace/study-goals','POST',{operation:'enableTelegram',id:goal.id,version:goal.version})).status,400);
 const access=await studentWorkspace(a);assert.equal(access.mode,'student');if(access.mode!=='student')throw Error();
 const day=await studentDayBrief(access.grant,'tomorrow','Europe/London',f.now,false);assert.equal(day.reminders?.[0].workspaceOnly,true);
 const telegram=await studentDayBrief(access.grant,'tomorrow','Europe/London',f.now,true);assert.doesNotMatch(telegram.message,/Draw a small sketch/);
 const binding=await studentDeliveryBinding(access.grant);assert.ok(binding);const chat=await studentDayTurn(access.grant,'dismiss my reminder: Draw a small sketch',{binding,updateId:70001},f.now);assert.ok(chat);assert.doesNotMatch(chat.message,/Dismissed|Draw a small sketch/);
 const changed=await reviewStudyGoal(access.grant,{title:'Redraw',nextStep:'Redraw',timeZone:'Europe/London',tone:'gentle',schedule:{type:'once',date:'2027-07-02',time:'13:00'}},f.now,{id:goal.id,version:goal.version});
 const updated=await confirmStudyGoal(access.grant,changed.token,f.now);assert.equal(updated.workspaceOnly,true);
 assert.doesNotMatch((await studentDayBrief(access.grant,'tomorrow','Europe/London',f.now,true)).message,/Redraw/);
 assert.equal((await f.api(a,'/api/student-workspace/study-goals','POST',{operation:'enableTelegram',id:updated.id,version:updated.version})).status,400);
 assert.equal((await f.api<{goals:unknown[]}>(b,'/api/student-workspace/study-goals')).data.goals.length,0);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT data FROM records WHERE kind='student-study-goal'").all()),/Private reflection|Private prompt|Private goal|Draw a small sketch/);assert.deepEqual(f.sends,[]);
 await f.enable(a,false);assert.equal((await f.api(a,journal+'/'+entry.id,'DELETE',{revision:entry.revision})).status,200);assert.equal((await f.confirm(a,review.data.token)).status,200);assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,1);
});

test('source edit, deletion, consent ABA and write-time races invalidate unconfirmed reviews',async t=>{
 const f=await setup(t);t.mock.method(Date,'now',()=>f.now);await f.enable(a,true);
 const one=(await f.add(a)).data,review=(await f.review(a,one.id,one.revision)).data;
 assert.equal((await f.api(a,journal+'/'+one.id,'PATCH',{revision:one.revision,date:'2027-07-01',mood:3,note:'Edited',growthGoal:'Goal',nextStep:'Changed'})).status,200);
 assert.equal((await f.confirm(a,review.token)).status,409);
 const two=(await f.add(a)).data,deleteReview=(await f.review(a,two.id,two.revision)).data;assert.equal((await f.api(a,journal+'/'+two.id,'DELETE',{revision:two.revision})).status,200);assert.equal((await f.confirm(a,deleteReview.token)).status,409);
 const three=(await f.add(a)).data,consentReview=(await f.review(a,three.id,three.revision)).data;await f.enable(a,false);await f.enable(a,true);assert.equal((await f.confirm(a,consentReview.token)).status,409);
 const four=(await f.add(a)).data,raced=(await f.review(a,four.id,four.revision)).data;
 f.onNext('INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) SELECT',()=>{f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',?) WHERE id=?").run(crypto.randomUUID(),four.id);});
 assert.equal((await f.confirm(a,raced.token)).status,409);assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0);
});


test('no-step entries, disabled access and a consent ABA at atomic write are rejected',async t=>{
 const f=await setup(t);t.mock.method(Date,'now',()=>f.now);await f.enable(a,true);
 const noStep=await f.api<Entry>(a,journal,'POST',{date:'2027-07-01',mood:3,note:'Reflection only',requestId:crypto.randomUUID()});
 assert.equal((await f.review(a,noStep.data.id,noStep.data.revision)).status,409);
 const entry=(await f.add(a)).data;assert.equal((await f.review(a,entry.id,entry.revision,'')).status,400);for(const title of ['two\nlines','two\u2028lines','two\u202elines'])assert.equal((await f.review(a,entry.id,entry.revision,title)).status,400);
 const prepared=(await f.review(a,entry.id,entry.revision)).data;
 const access=await studentWorkspace(a);assert.equal(access.mode,'student');if(access.mode!=='student')throw Error();
 const key='wellbeing-journal-consent:'+access.grant.scope;
 f.onNext('INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) SELECT',()=>{
  f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({enabled:false,overview:false,revision:crypto.randomUUID()}),key);
  f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({enabled:true,overview:false,revision:crypto.randomUUID()}),key);
 });
 assert.equal((await f.confirm(a,prepared.token)).status,409);assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0);
 f.allowGoals([]);assert.equal((await f.review(a,entry.id,entry.revision)).status,404);
});
