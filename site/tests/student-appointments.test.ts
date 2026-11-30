import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {studentAppointmentFixture} from './student-appointment-fixture.ts';
import type {StudentAppointmentReview} from '../lib/oron/student-appointment-sandbox.ts';
import {updateStudentAccess} from '../lib/oron/student-workspace.ts';

const a='student-a',b='student-b',path='/api/student-workspace/appointments';
function fixture(t:TestContext){
 const f=studentAppointmentFixture();t.after(f.close);
 const api=async<T>(actor:string|null,body?:object)=>{const r=await f.request(actor,path,body?'POST':'GET',body);return {status:r.status,data:await r.json() as T};};
 const draft=async(actor:string,time='10:00')=>{const r=await api<StudentAppointmentReview>(actor,{operation:'review',date:f.day,time});assert.equal(r.status,200);return r.data;};
 const action=(actor:string,r:StudentAppointmentReview,operation='approve')=>api<StudentAppointmentReview>(actor,{operation,id:r.id,revision:r.revision});
 const status=(actor:string)=>api<{configured:boolean;reviews:StudentAppointmentReview[]}>(actor);
 const slots=()=>api<{kind:string;slots:string[]}>(a,{operation:'slots',date:f.day});
 return {...f,api,draft,action,status,slots};
}
test('signed test appointments require a dedicated isolated bridge, distinct generation-bound customers and exact free service; verified empty is distinct from unavailable',async t=>{
 const f=fixture(t);assert.equal((await f.api(null)).status,401);assert.equal((await f.api('outsider')).status,404);
 assert.equal((await f.status(a)).data.configured,true);assert.deepEqual(f.reads,[]);
 for(const body of [{operation:'slots',date:'2030-02-30'},{operation:'review',date:f.day,time:'10:00',customerId:32},{operation:'slots',date:f.day,url:'https://example.test'}])assert.equal((await f.api(a,body)).status,400);
 f.identify(false);assert.equal((await f.slots()).data.kind,'unavailable');assert.deepEqual(f.reads,[]);f.identify(true);
 f.available([]);assert.deepEqual((await f.slots()).data.slots,[]);assert.equal((await f.slots()).data.kind,'available');
 f.providerDown(true);assert.equal((await f.slots()).data.kind,'unavailable');f.providerDown(false);f.available(['24:00']);assert.equal((await f.slots()).data.kind,'unavailable');
 f.settings.bindings[1].customerId=31;f.configure();assert.equal((await f.status(a)).data.configured,false);
 f.settings.bindings[1].customerId=32;f.configure();f.cfg.APPOINTMENT_SANDBOX=JSON.stringify({origin:f.settings.origin});assert.equal((await f.status(a)).data.configured,false);
 f.cfg.APPOINTMENT_SANDBOX=JSON.stringify({origin:'http://127.0.0.1:29841'});assert.equal((await f.status(a)).data.configured,false);
 delete f.cfg.APPOINTMENT_SANDBOX;f.settings.origin='https://merchant.example';f.configure();assert.equal((await f.status(a)).data.configured,false);assert.equal(f.posts.length,0);
});
test('handshake and read redirects are unavailable; a dispatched redirected write stays unknown until exact reconciliation',async t=>{
 const f=fixture(t);f.redirectHandshake(true);
 assert.equal((await f.slots()).data.kind,'unavailable');assert.equal(f.posts.length,0);
 f.redirectHandshake(false);const review=await f.draft(a);f.redirectPost(true);
 assert.equal((await f.action(a,review)).data.state,'unknown');assert.equal(f.posts.length,1);
 f.redirectPath('appointments');assert.equal((await f.action(a,review,'check')).data.state,'unknown');
 f.redirectPath('appointments/101');assert.equal((await f.action(a,review,'check')).data.state,'unknown');
 f.redirectPath('');assert.equal((await f.action(a,review,'check')).data.state,'confirmed');
 assert.equal(f.posts.length,1);assert.equal((await f.status(b)).data.reviews.length,0);
});
test('each customer reviews exact terms, drafts can be replaced or cancelled, and only a verified receipt acknowledges a replay',async t=>{
 const f=fixture(t);const old=await f.draft(a),r=await f.draft(a);
 assert.notEqual(old.revision,r.revision);assert.equal((await f.action(a,old)).status,409);assert.equal((await f.action(b,r)).status,409);assert.equal((await f.status(b)).data.reviews.length,0);
 assert.equal(r.quote.price,0);assert.match(r.quote.customer,/Student A/);assert.equal(r.quote.end,f.day+' 10:30:00');
 assert.doesNotMatch(JSON.stringify(r),/customerId|providerId|authorization|Bearer/);assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT data FROM records').all()),/Student A|Campus test/);
 assert.equal((await f.action(a,r,'cancel')).data.state,'cancelled');assert.equal((await f.action(a,r)).data.state,'cancelled');assert.equal(f.posts.length,0);
 const current=await f.draft(a),other=await f.draft(b,'11:00');assert.match(other.quote.customer,/Student B/);
 const [one,two]=await Promise.all([f.action(a,current),f.action(a,current)]);assert.ok([one,two].some(x=>x.data.state==='confirmed'));
 assert.equal((await f.action(a,current)).data.receipt,101);assert.equal((await f.action(b,other)).data.state,'confirmed');assert.deepEqual(f.posts.map(p=>p.customerId),[31,32]);
 assert.ok(f.reads.some(u=>u.pathname.endsWith('/appointments/101')));assert.equal((await f.status(a)).data.reviews.length,1);
});
test('paid or multi-attendant quotes fail closed; changed duration, a lost slot and expiry cannot dispatch',async t=>{
 const f=fixture(t);const r=await f.draft(a);
 f.service.price=5;assert.equal((await f.slots()).data.kind,'unavailable');assert.equal((await f.action(a,r)).status,503);
 f.service.price=0;f.service.attendantsNumber=3;assert.equal((await f.slots()).data.kind,'unavailable');
 f.service.attendantsNumber=1;f.service.duration=45;assert.equal((await f.action(a,r)).data.state,'failed');
 const revised=await f.draft(a);f.available([]);assert.equal((await f.action(a,revised)).data.state,'failed');f.available(['10:00']);
 const expires=await f.draft(a);let now=expires.expires-1;t.mock.method(Date,'now',()=>now);
 f.onNext("UPDATE records SET data=json_set(data,'$.state','executing')",()=>{now=expires.expires;});
 assert.equal((await f.action(a,expires)).data.state,'failed');assert.equal(f.posts.length,0);
});

test('distinct students racing overlapping starts against an always-available provider make one write; adjacent intervals succeed',async t=>{
 const f=fixture(t);f.unguardedSlots(true);
 const left=await f.draft(a),right=await f.draft(b,'10:15');
 const results=await Promise.all([f.action(a,left),f.action(b,right)]);assert.deepEqual(results.map(r=>r.data.state).sort(),['confirmed','failed']);assert.equal(f.posts.length,1);
 const adjacent=await f.draft(b,'10:30');
 if(f.posts[0].start.endsWith('10:00:00'))assert.equal((await f.action(b,adjacent)).data.state,'confirmed');
 else assert.equal((await f.action(b,adjacent)).data.state,'failed');
});
test('lost provider receipt retains interval across confirmation retry, outage, duplicate exact evidence and foreign rows; only scoped readback can settle',async t=>{
 const f=fixture(t);f.unguardedSlots(true);const r=await f.draft(a),overlap=await f.draft(b,'10:15');
 f.dropAck(true);assert.equal((await f.action(a,r)).data.state,'unknown');assert.equal((await f.action(a,r)).data.state,'unknown');assert.equal((await f.action(b,overlap)).data.state,'failed');assert.equal(f.posts.length,1);
 f.providerDown(true);assert.equal((await f.action(a,r,'check')).data.state,'unknown');f.providerDown(false);
 f.posts.push({...f.posts[0],id:107});assert.equal((await f.action(a,r,'check')).data.state,'unknown');f.posts.pop();
 f.posts[0].customerId=32;assert.equal((await f.action(a,r,'check')).data.state,'unknown');f.posts[0].customerId=31;
 const before=f.reads.length;assert.equal((await f.action(a,r,'check')).data.receipt,101);assert.deepEqual(f.reads.slice(before).map(u=>u.pathname.split('/').pop()),['appointments','101']);assert.equal(f.posts.length,1);
});
test('revocation, restored grants and configuration rotation before or after dispatch cannot expose another receipt or clear unresolved intervals',async t=>{
 const f=fixture(t),r=await f.draft(a);
 const token=f.settings.authorization;f.settings.authorization+='-rotated';f.configure();
 assert.equal((await f.action(a,r)).status,409);assert.deepEqual((await f.status(a)).data.reviews,[]);f.settings.authorization=token;f.configure();
 f.onNext("UPDATE records SET data=json_set(data,'$.state','executing')",()=>{f.cfg.STUDENT_APPOINTMENT_PARTICIPANTS=JSON.stringify([b]);});
 assert.equal((await f.action(a,r)).status,404);assert.equal(f.posts.length,0);f.cfg.STUDENT_APPOINTMENT_PARTICIPANTS=JSON.stringify([a,b]);
 const fresh=await f.draft(a);f.unguardedSlots(true);f.observe(async(_path,method)=>{if(method==='POST')assert.equal(await updateStudentAccess('private-owner',a,false,null),true);});
 assert.equal((await f.action(a,fresh)).status,404);assert.equal(f.posts.length,1);
 const rev=f.sqlite.prepare("SELECT value FROM keys WHERE key LIKE 'student-workspace-access:%'").get()?.value as string;
 assert.equal(await updateStudentAccess('private-owner',a,true,rev),true);assert.equal((await f.status(a)).data.configured,false);
 assert.equal((await f.action(b,await f.draft(b,'10:15'))).data.state,'failed');assert.equal(f.posts.length,1);
});
