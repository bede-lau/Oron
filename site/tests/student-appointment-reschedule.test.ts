import test from 'node:test';
import assert from 'node:assert/strict';
import {studentAppointmentFixture} from './student-appointment-fixture.ts';
import type {StudentAppointmentReview} from '../lib/oron/student-appointment-sandbox.ts';
const path='/api/student-workspace/appointments';
test('rescheduling is reviewed once, recovered by readback and releases the original slot',async t=>{
 const f=studentAppointmentFixture();t.after(f.close);const base=globalThis.fetch;let writes=0,drop=true;
 globalThis.fetch=(async(input,init)=>{if(init?.method!=='PUT')return base(input,init);writes++;const id=Number(new URL(String(input)).pathname.split('/').pop()),row=f.posts.find(x=>x.id===id)!;Object.assign(row,JSON.parse(String(init.body)));if(drop){drop=false;throw Error('lost response');}return Response.json(row,{headers:{'x-oron-isolated-instance':f.settings.instance}});}) as typeof fetch;
 const op=async(actor:string,body:object)=>{const r=await f.request(actor,path,'POST',body);return {status:r.status,data:await r.json() as StudentAppointmentReview};};
 const draft=await op('student-a',{operation:'review',date:f.day,time:'10:00'});assert.equal(draft.status,200);
 const booked=await op('student-a',{operation:'approve',id:draft.data.id,revision:draft.data.revision});assert.equal(booked.data.state,'confirmed');
 const request={operation:'review-reschedule',id:booked.data.id,revision:booked.data.revision,date:f.day,time:'11:00'};
 assert.equal((await op('student-b',request)).status,409);
 const review=await op('student-a',request);assert.equal(review.status,200);assert.equal(review.data.reschedule?.state,'draft');
 const cmd={id:booked.data.id,revision:booked.data.revision,rescheduleVersion:review.data.reschedule!.version};
 const sent=await op('student-a',{operation:'approve-reschedule',...cmd});assert.equal(sent.data.reschedule?.state,'unknown');assert.equal(writes,1);
 f.unguardedSlots(true);
 for(const time of ['10:00','11:00']){const competing=await op('student-b',{operation:'review',date:f.day,time});assert.equal(competing.status,200);const refused=await op('student-b',{operation:'approve',id:competing.data.id,revision:competing.data.revision});assert.equal(refused.data.state,'failed');}
 assert.equal(f.posts.length,1);f.unguardedSlots(false);
 const recovered=await op('student-a',{operation:'check-reschedule',...cmd});assert.equal(recovered.data.reschedule?.state,'verified');assert.equal(recovered.data.quote.start,f.day+' 11:00:00');
 await op('student-a',{operation:'approve-reschedule',...cmd});assert.equal(writes,1);
 const original=await op('student-a',{operation:'review',date:f.day,time:'10:00'});assert.equal(original.status,200);assert.equal(original.data.state,'draft');assert.notEqual(original.data.id,booked.data.id);
});
test('discarded and competing reviews cannot produce an extra update',async t=>{
 const f=studentAppointmentFixture();t.after(f.close);const base=globalThis.fetch;let writes=0;
 globalThis.fetch=(async(input,init)=>{if(init?.method!=='PUT')return base(input,init);writes++;const id=Number(new URL(String(input)).pathname.split('/').pop()),row=f.posts.find(x=>x.id===id)!;Object.assign(row,JSON.parse(String(init.body)));return Response.json(row,{headers:{'x-oron-isolated-instance':f.settings.instance}});}) as typeof fetch;
 const op=async(actor:string,body:object)=>{const r=await f.request(actor,path,'POST',body);return {status:r.status,data:await r.json() as StudentAppointmentReview};};
 const book=async(actor:string,time:string)=>{const draft=await op(actor,{operation:'review',date:f.day,time});return (await op(actor,{operation:'approve',id:draft.data.id,revision:draft.data.revision})).data;};
 const a=await book('student-a','10:00'),b=await book('student-b','10:30');f.unguardedSlots(true);
 const review=async(actor:string,row:StudentAppointmentReview)=>op(actor,{operation:'review-reschedule',id:row.id,revision:row.revision,date:f.day,time:'11:00'});
 const cancelled=await review('student-a',a),old={id:a.id,revision:a.revision,rescheduleVersion:cancelled.data.reschedule!.version};
 assert.equal((await op('student-a',{operation:'discard-reschedule-review',...old})).status,200);assert.equal((await op('student-a',{operation:'approve-reschedule',...old})).status,409);assert.equal(writes,0);
 const [ra,rb]=await Promise.all([review('student-a',a),review('student-b',b)]);
 const act=(actor:string,row:StudentAppointmentReview,r:StudentAppointmentReview)=>op(actor,{operation:'approve-reschedule',id:row.id,revision:row.revision,rescheduleVersion:r.reschedule!.version});
 const results=await Promise.all([act('student-a',a,ra.data),act('student-b',b,rb.data)]);assert.equal(writes,1);assert.equal(results.filter(x=>x.data.reschedule?.state==='verified').length,1);
});
