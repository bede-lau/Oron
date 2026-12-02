import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture} from './student-workspace-fixture.ts';
import type {MerchantDraft} from '../lib/oron/student-merchant-requests.ts';

const endpoint='/api/student-workspace/merchant-requests',student='student-a',peer='student-b',owner='private-owner';
const fields={kind:'refund',merchant:'Northstar Books',recipient:'',subject:'Refund request',body:'Please confirm whether a refund can be issued and when.'};

test('merchant request review is private and explicit, save is scoped and replay returns the same receipt',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([student,peer]);
 t.mock.method(globalThis,'fetch',async()=>{assert.fail('Merchant request drafts do not call providers or models');});
 const call=async<T=unknown>(actor:string,input?:object)=>{
  const response=await f.request(actor,endpoint,input?'POST':'GET',input);
  return {status:response.status,data:await response.json() as T};
 };
 for(const bad of [
  {...fields,kind:'order'},
  {...fields,recipient:'one@example.test,other@example.test'},
  {...fields,recipient:'javascript:alert@example.test'},
  {...fields,merchant:'Northstar\nBooks'},
  {...fields,body:'request\u0000text'},
  {...fields,body:'Password: xA3%rT9!kP0vZ2mQ'},
  {...fields,extra:'ignored'},
 ])assert.equal((await call(student,{operation:'review',...bad})).status,400);
 const review=await call<{phase:string;fields:typeof fields;token:string;expires:number}>(student,{operation:'review',...fields});
 assert.equal(review.status,200);assert.equal(review.data.phase,'review');assert.deepEqual(review.data.fields,fields);
 assert.equal((await call(student)).status,200);
 assert.deepEqual((await call<{drafts:MerchantDraft[]}>(student)).data.drafts,[]);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-merchant-draft'").get()!.n,0,'review must not persist a draft');
 assert.equal((await call(peer,{operation:'confirm',token:review.data.token,approved:true})).status,409);
 assert.equal((await call(student,{operation:'confirm',token:review.data.token})).status,400,'approval is a separate explicit field');
 const confirmation=await call<{phase:string;draft:MerchantDraft}>(student,{operation:'confirm',token:review.data.token,approved:true});
 assert.equal(confirmation.status,200);assert.equal(confirmation.data.phase,'saved');
 const saved=confirmation.data.draft;
 const {id:savedId,version:savedVersion,savedAt:savedAt,...savedFields}=saved;
 assert.equal(typeof savedId,'string');assert.equal(typeof savedVersion,'string');assert.equal(typeof savedAt,'number');assert.deepEqual(savedFields,fields);
 const repeated=await call<{phase:string;draft:MerchantDraft}>(student,{operation:'confirm',token:review.data.token,approved:true});
 assert.equal(repeated.status,200);assert.deepEqual(repeated.data,confirmation.data);assert.equal(repeated.data.draft.id,saved.id);assert.equal(repeated.data.draft.version,saved.version);
 assert.deepEqual((await call<{drafts:MerchantDraft[]}>(student)).data.drafts,[saved]);
 assert.deepEqual((await call<{drafts:MerchantDraft[]}>(peer)).data.drafts,[]);
 const raw=f.sqlite.prepare("SELECT data FROM records WHERE kind='student-merchant-draft'").all();
 assert.equal(raw.length,1);assert.doesNotMatch(String(raw[0].data),/Northstar|Refund request|Please confirm|example\.test/);
 assert.equal((await call(owner)).status,404);
});

test('editing binds the exact saved version and status reports changed, reviewable, expired, or saved without another write',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([student]);
 let now=Date.parse('2026-12-02T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const call=async<T=unknown>(input?:object)=>{
  const response=await f.request(student,endpoint,input?'POST':'GET',input);
  return {status:response.status,data:await response.json() as T};
 };
 const firstReview=(await call<{token:string}>( {operation:'review',...fields})).data;
 assert.equal((await call<{phase:string}>({operation:'status',token:firstReview.token})).data.phase,'reviewable');
 const first=(await call<{draft:MerchantDraft}>({operation:'confirm',token:firstReview.token,approved:true})).data.draft;
 const edit={...fields,subject:'Updated refund request',target:{id:first.id,version:first.version}};
 const editedReview=(await call<{token:string;fields:typeof fields}>({operation:'review',...edit})).data;
 assert.equal(editedReview.fields.subject,edit.subject);
 assert.equal((await call({operation:'confirm',token:editedReview.token,approved:true})).status,200);
 const edited=(await call<{drafts:MerchantDraft[]}>()).data.drafts[0];
 assert.equal((await call<{phase:string}>({operation:'status',token:firstReview.token})).data.phase,'changed','an earlier creation receipt cannot describe a later edited draft');
 assert.equal((await call<{phase:string;draft:MerchantDraft}>({operation:'status',token:editedReview.token})).data.phase,'saved');
 assert.equal((await call({operation:'confirm',token:editedReview.token,approved:true})).status,200);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-merchant-draft'").get()!.n,1);
 const pending=(await call<{token:string;expires:number}>({operation:'review',...fields,target:{id:edited.id,version:edited.version}})).data;
 const staleReview=(await call<{token:string}>({operation:'review',...fields,subject:'Second edit',target:{id:edited.id,version:edited.version}})).data;
 assert.equal((await call({operation:'confirm',token:pending.token,approved:true})).status,200);
 assert.equal((await call<{phase:string}>({operation:'status',token:staleReview.token})).data.phase,'changed');
 assert.equal((await call({operation:'confirm',token:staleReview.token,approved:true})).status,409);
 const expired=(await call<{token:string;expires:number}>({operation:'review',...fields})).data;
 now=expired.expires;
 assert.equal((await call<{phase:string}>({operation:'status',token:expired.token})).data.phase,'expired');
 assert.equal((await call({operation:'confirm',token:expired.token,approved:true})).status,409);
 assert.equal(edited.id,first.id);
});

test('merchant drafts are bounded to 24 per current student generation',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([student]);
 const call=async<T=unknown>(input?:object)=>{
  const response=await f.request(student,endpoint,input?'POST':'GET',input);
  return {status:response.status,data:await response.json() as T};
 };
 for(let index=0;index<24;index++){
  const proposal=(await call<{token:string}>({operation:'review',...fields,merchant:`Merchant ${index}`})).data;
  const saved=await call({operation:'confirm',token:proposal.token,approved:true});assert.equal(saved.status,200);
 }
 const last=(await call<{drafts:MerchantDraft[]}>()).data.drafts;
 assert.equal(last.length,24);
 const excess=(await call<{token:string}>({operation:'review',...fields,merchant:'Merchant 25'})).data;
 assert.equal((await call({operation:'confirm',token:excess.token,approved:true})).status,409);
 assert.equal((await call<{drafts:MerchantDraft[]}>()).data.drafts.length,24);
});

test('maximum-length Unicode review token round-trips without exceeding its bounded token limit',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([student]);
 const call=async<T=unknown>(input?:object)=>{
  const response=await f.request(student,endpoint,input?'POST':'GET',input);
  return {status:response.status,data:await response.json() as T};
 };
 const longFields={...fields,body:'界'.repeat(3500)};
 const reviewed=await call<{token:string;fields:typeof longFields}>({operation:'review',...longFields});
 assert.equal(reviewed.status,200);assert.ok(reviewed.data.token.length>10000);assert.ok(reviewed.data.token.length<=24000);
 assert.deepEqual(reviewed.data.fields,longFields);
 const saved=await call<{phase:string;draft:MerchantDraft}>({operation:'confirm',token:reviewed.data.token,approved:true});
 assert.equal(saved.status,200);assert.equal(saved.data.phase,'saved');assert.equal(saved.data.draft.body,longFields.body);
});
