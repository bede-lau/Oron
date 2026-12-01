import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {studentAppointmentFixture} from './student-appointment-fixture';
import type {StudentAppointmentReview} from '../lib/oron/student-appointment-sandbox';

const endpoint='/api/student-workspace/appointments', a='student-a',b='student-b';
function setup(t:TestContext){
 const f=studentAppointmentFixture();t.after(f.close);
 const post=(actor:string,body:object)=>f.request(actor,endpoint,'POST',body);
 async function ok<T=StudentAppointmentReview>(request:Promise<Response>){const res=await request;assert.equal(res.status,200,await res.clone().text());return await res.json() as T;}
 const read=(actor=a)=>ok<{reviews:StudentAppointmentReview[];cancellationEnabled?:true}>(f.request(actor,endpoint));
 const book=async(actor=a)=>{
  const review=await ok(post(actor,{operation:'review',date:f.day,time:'10:00'}));
  const booked=await ok(post(actor,{operation:'approve',id:review.id,revision:review.revision}));
  assert.equal(booked.state,'confirmed');return booked;
 };
 const operation=(op:string,row:StudentAppointmentReview,actor=a,extra:object={})=>post(actor,{operation:op,id:row.id,revision:row.revision,...(row.cancellation?{cancellationVersion:row.cancellation.version}:{}),...extra});
 return {...f,post,ok,read,book,operation};
}

test('reviewed test appointment cancellation needs exact consent and verifies a single provider operation',async t=>{
 const f=setup(t),booked=await f.book();
 assert.equal((await f.read()).cancellationEnabled,undefined);
 assert.equal((await f.operation('review-cancellation',booked)).status,409);
 f.enableCancellation();assert.equal((await f.read()).cancellationEnabled,true);
 assert.equal((await f.operation('review-cancellation',booked,b)).status,409);
 const move=await f.ok(f.post(a,{operation:'review-reschedule',id:booked.id,revision:booked.revision,date:f.day,time:'11:00'}));
 assert.equal(move.reschedule?.state,'draft');assert.equal((await f.operation('review-cancellation',booked)).status,409);
 await f.ok(f.post(a,{operation:'discard-reschedule-review',id:booked.id,revision:booked.revision,rescheduleVersion:move.reschedule!.version}));
 const prior=await f.ok(f.operation('review-cancellation',booked));
 const review=await f.ok(f.operation('review-cancellation',booked));
 assert.deepEqual(review.quote,booked.quote);assert.equal(review.receipt,booked.receipt);assert.equal(review.cancellation?.state,'draft');
 assert.equal((await f.post(a,{operation:'review-reschedule',id:booked.id,revision:booked.revision,date:f.day,time:'11:00'})).status,409);
 assert.deepEqual(f.cancellations,[]);
 assert.equal((await f.operation('approve-cancellation',prior)).status,409);
 assert.equal((await f.operation('approve-cancellation',review,b)).status,409);
 const checkedBefore=f.reads.length;
 await Promise.all([f.ok(f.operation('approve-cancellation',review)),f.ok(f.operation('approve-cancellation',review))]);
 const verified=await f.ok(f.operation('check-cancellation',review));
 assert.equal(verified.state,'cancelled');assert.equal(verified.cancellation?.state,'verified');assert.equal(verified.receipt,booked.receipt);
 assert.ok(Number.isFinite(verified.cancellation?.checkedAt));assert.deepEqual(f.cancellations,[booked.receipt]);
 assert.ok(f.reads.slice(checkedBefore).filter(url=>url.pathname.endsWith('/appointments/'+booked.receipt)).length>=2,'the approval rechecks the booking and independently verifies provider absence');
 assert.equal(f.posts.length,1,'the simulated provider retained its original fixture row');
 assert.equal((await f.ok(f.operation('approve-cancellation',review))).cancellation?.state,'verified');assert.equal(f.cancellations.length,1);
 const again=await f.book();assert.notEqual(booked.id,again.id);assert.notEqual(booked.receipt,again.receipt);
 assert.equal((await f.read()).reviews.find(v=>v.id===booked.id)?.cancellation?.state,'verified','rebooking the slot keeps historical proof');
 assert.deepEqual((await f.read(b)).reviews,[]);
});

test('lost provider acknowledgement keeps the interval until a trusted readback verifies absence',async t=>{
 const f=setup(t);f.enableCancellation();const booked=await f.book();
 const review=await f.ok(f.operation('review-cancellation',booked));f.dropCancellationAck(true);
 const unknown=await f.ok(f.operation('approve-cancellation',review));
 assert.equal(unknown.state,'confirmed');assert.equal(unknown.cancellation?.state,'unknown');assert.equal(unknown.cancellation?.checkedAt,undefined);
 assert.deepEqual(f.cancellations,[booked.receipt]);
 f.unguardedSlots(true);
 const contested=await f.ok(f.post(b,{operation:'review',date:f.day,time:'10:00'}));
 assert.equal((await f.ok(f.operation('approve',contested,b))).state,'failed','local slot stays reserved while cancellation is uncertain');
 assert.equal(f.posts.length,1);
 for(const witness of ['unmarked','html'] as const){
  f.absenceWitness(witness);assert.equal((await f.ok(f.operation('check-cancellation',unknown))).cancellation?.state,'unknown');
 }
 f.absenceWitness('marked');f.enableCancellation(false);
 const verified=await f.ok(f.operation('check-cancellation',unknown));
 assert.equal(verified.cancellation?.state,'verified');assert.equal(verified.state,'cancelled');assert.equal(verified.receipt,booked.receipt);
 assert.deepEqual(f.cancellations,[booked.receipt]);
 assert.equal((await f.book(b)).state,'confirmed','provider-backed cancellation releases the exact slot');
});

test('a definitive cancellation refusal requires fresh review and a still-present ambiguous request is never replayed',async t=>{
 const f=setup(t);f.enableCancellation();const booked=await f.book();
 const review=await f.ok(f.operation('review-cancellation',booked));
 f.refuseCancellation(true);
 const failed=await f.ok(f.operation('approve-cancellation',review));
 assert.equal(failed.state,'confirmed');assert.equal(failed.cancellation?.state,'failed');
 assert.equal((await f.ok(f.operation('approve-cancellation',review))).cancellation?.state,'failed');
 assert.equal(f.cancellations.length,1);
 f.refuseCancellation(false);f.holdCancellation(true);
 const again=await f.ok(f.operation('review-cancellation',booked));
 const uncertain=await f.ok(f.operation('approve-cancellation',again));
 assert.equal(uncertain.cancellation?.state,'unknown');
 assert.equal((await f.ok(f.operation('check-cancellation',uncertain))).cancellation?.state,'unknown');
 assert.equal((await f.operation('review-cancellation',booked)).status,409);
 assert.equal(f.cancellations.length,2);
});
