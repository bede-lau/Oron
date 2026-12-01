import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import type {StudentAppointmentReview} from '../lib/oron/student-appointment-sandbox.ts';

test('two signed students verify distinct independent appointments and a lost response in the pinned no-egress Easy!Appointments container',{skip:process.env.ORON_STUDENT_APPOINTMENT_DOCKER!=='disposable-fixture'},async t=>{
 const {ORON_STUDENT_APPOINTMENT_ORIGIN:origin,ORON_STUDENT_APPOINTMENT_AUTH:authorization,ORON_STUDENT_APPOINTMENT_INSTANCE:instance,ORON_STUDENT_APPOINTMENT_CUSTOMERS:customers}=process.env;
 assert.match(origin??'',/^http:\/\/127\.0\.0\.1:[1-9]\d*$/);assert.ok(customers&&authorization&&instance);
 const ids=JSON.parse(customers) as number[];assert.equal(new Set(ids).size,2);
 const cancelEnabled=process.env.ORON_STUDENT_APPOINTMENT_CANCEL==='true';
 const actors=['student-a','student-b'],f=studentFixture(),cfg=env as unknown as Record<string,unknown>;t.after(f.close);
 cfg.STUDENT_APPOINTMENT_PARTICIPANTS=JSON.stringify(actors);
 cfg.STUDENT_APPOINTMENT_SANDBOX=JSON.stringify({mode:'isolated-loopback-v1',origin,authorization,instance,merchant:'Disposable campus test',terms:'Free test only. No charge or cancellation fee.',serviceId:1,providerId:2,allowCancellation:cancelEnabled,bindings:actors.map((actor,i)=>({actor,generation:null,customerId:ids[i]}))});
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const moveEnabled=process.env.ORON_STUDENT_APPOINTMENT_MOVE==='true';
 let drop=false,posts=0,updates=0,cancellations=0;
 globalThis.fetch=async(input,init)=>{
  assert.equal(new URL(String(input)).origin,origin);
  const r=await original(input,init);
  if(init?.method==='POST'){posts++;if(drop&&r.status===201){await r.body?.cancel();throw Error('The isolated provider committed before the response was lost.');}}
  if(init?.method==='PUT'){
   updates++;
   if(r.status===200){await r.body?.cancel();throw Error('The isolated provider updated before the response was lost.');}
  }
  if(init?.method==='DELETE'){
   cancellations++;assert.ok(cancelEnabled&&cancellations===1&&r.status===204);
   assert.equal(r.headers.get('x-oron-isolated-instance'),instance);
   await r.body?.cancel();throw Error('The isolated provider cancelled the synthetic appointment before the response was lost.');
  }
  return r;
 };
 const post=async<T>(actor:string,input:object)=>{
  const r=await f.request(actor,'/api/student-workspace/appointments','POST',input);assert.equal(r.status,200);return await r.json() as T;
 };
 let date=new Date(Date.now()+2*86400_000);while([0,6].includes(date.getUTCDay()))date=new Date(date.getTime()+86400_000);const day=date.toISOString().slice(0,10);
 const receipts:number[]=[];
 for(const [i,actor] of actors.entries()){
  const availability=await post<{kind:string;slots:string[]}>(actor,{operation:'slots',date:day});assert.equal(availability.kind,'available');assert.ok(availability.slots.length);
  const review=await post<StudentAppointmentReview>(actor,{operation:'review',date:day,time:availability.slots[0]});assert.equal(review.quote.customer,'Campus Fixture Student '+(i===0?'A':'B'));assert.equal(review.quote.price,0);
  const command={id:review.id,revision:review.revision};drop=i===1;
  const outcome=await post<StudentAppointmentReview>(actor,{operation:'approve',...command});assert.equal(outcome.state,drop?'unknown':'confirmed');
  const receipt=await post<StudentAppointmentReview>(actor,{operation:'check',...command});assert.equal(receipt.state,'confirmed');assert.ok(receipt.receipt);receipts.push(receipt.receipt);
  assert.equal((await post<StudentAppointmentReview>(actor,{operation:'approve',...command})).receipt,receipt.receipt);
  if(i===0&&moveEnabled){
   const {slots}=await post<{slots:string[]}>(actor,{operation:'slots',date:day});
   const newTime=slots.find(time=>time>=receipt.quote.end.slice(11,16));assert.ok(newTime);
   const move=await post<StudentAppointmentReview>(actor,{operation:'review-reschedule',...command,date:day,time:newTime});
   assert.equal(move.reschedule?.state,'draft');assert.equal(move.reschedule.previous.start,receipt.quote.start);assert.equal(updates,0);
   const version=move.reschedule.version;
   const exact={...command,rescheduleVersion:version};
   const uncertain=await post<StudentAppointmentReview>(actor,{operation:'approve-reschedule',...exact});
   assert.equal(uncertain.reschedule?.state,'unknown');
   assert.equal((await post<StudentAppointmentReview>(actor,{operation:'approve-reschedule',...exact})).reschedule?.state,'unknown');
   const moved=await post<StudentAppointmentReview>(actor,{operation:'check-reschedule',...exact});
   assert.equal(moved.reschedule?.state,'verified');assert.equal(moved.receipt,receipt.receipt);assert.equal(moved.quote.start,day+' '+newTime+':00');
   const independent:Response=await original(origin+'/index.php/api/v1/appointments/'+moved.receipt,{headers:{Authorization:authorization!}});
   assert.equal(independent.status,200);
   const outcome=await independent.json() as {id:number;start:string;end:string;status:string};
   assert.deepEqual([outcome.id,outcome.start,outcome.end,outcome.status],[receipt.receipt,moved.quote.start,moved.quote.end,'Booked']);
  }
  if(i===0&&cancelEnabled){
   const reviewed=await post<StudentAppointmentReview>(actor,{operation:'review-cancellation',...command});
   assert.equal(reviewed.cancellation?.state,'draft');assert.equal(cancellations,0);assert.equal(reviewed.receipt,receipt.receipt);
   const exact={...command,cancellationVersion:reviewed.cancellation.version};
   assert.equal((await post<StudentAppointmentReview>(actor,{operation:'approve-cancellation',...exact})).cancellation?.state,'unknown');
   const verified=await post<StudentAppointmentReview>(actor,{operation:'check-cancellation',...exact});
   assert.equal(verified.state,'cancelled');assert.equal(verified.cancellation?.state,'verified');assert.equal(verified.receipt,receipt.receipt);
   assert.equal((await post<StudentAppointmentReview>(actor,{operation:'approve-cancellation',...exact})).cancellation?.state,'verified');
   const independent:Response=await original(origin+'/index.php/api/v1/appointments/'+receipt.receipt,{headers:{Authorization:authorization!}});
   assert.equal(independent.status,404);assert.equal(independent.headers.get('x-oron-isolated-instance'),instance);assert.equal(await independent.text(),'');
   console.log('The pinned provider independently confirmed the exact synthetic appointment was absent.');
  }
 }
 assert.equal(posts,2);assert.equal(new Set(receipts).size,2);
 assert.equal(updates,moveEnabled?1:0);
 assert.equal(cancellations,cancelEnabled?1:0);
});
