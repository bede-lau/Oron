import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {StudentDayResult} from '../lib/oron/student-reminder-brief.ts';
import type {CommitmentChangeReview,CommitmentItem} from '../lib/oron/student-commitment-lifecycle.ts';

const owner='private-owner',first='day-invitee-a',peer='day-invitee-b';
const day='/api/student-workspace/day',invitations='/api/student-invitations',acceptance='/api/student-workspace/invitation';
const initialNow=Date.parse('2027-05-05T12:00:00Z'),zone='Europe/London';

test('accepted invitees can privately review, save and manage Your day without implicit integrations',async t=>{
 let now=initialNow;t.mock.method(Date,'now',()=>now);
 const f=await studentTelegramFixture();t.after(f.close);
 const cfg=env as unknown as Record<string,unknown>;
 // Invitees are intentionally absent from all legacy study and provider rosters.
 f.allow([]);f.allowGoals([]);f.allowDelivery([]);
 for(const key of ['STUDENT_STUDY_GOAL_PARTICIPANTS','STUDENT_GOOGLE_CALENDAR_PARTICIPANTS','STUDENT_GMAIL_PARTICIPANTS','STUDENT_CONTACTS_PARTICIPANTS'])cfg[key]='[]';
 const call=async<T=Record<string,unknown>>(actor:string|null,path:string,body?:object,status=200)=>{
  const response=await f.request(actor,path,body?'POST':'GET',body),text=await response.clone().text();
  assert.equal(response.status,status,`${body?'POST':'GET'} ${path}: ${text}`);
  return {response,data:(text?JSON.parse(text):{}) as T};
 };
 const invite=async(actor:string)=>{
  const issued=await call<{code:string}>(owner,invitations,{operation:'create',email:actor+'@example.test'});
  assert.ok(issued.data.code);
  await call(actor,acceptance,{operation:'accept',code:issued.data.code,consentVersion:'student-workspace-consent-v1'});
 };
 const getDay=async(actor:string,which:'today'|'tomorrow',status=200)=>call<StudentDayResult>(actor,day+'?day='+which+'&zone='+encodeURIComponent(zone),undefined,status);
 const postDay=async<T=StudentDayResult>(actor:string,body:object,status=200)=>call<T>(actor,day,body,status);
 const reviewChange=async(actor:string,item:CommitmentItem,action:'edit'|'complete',fields?:CommitmentItem['fields'])=>
  postDay<CommitmentChangeReview>(actor,{operation:'review-commitment-change',id:item.id,version:item.version,action,...(fields?{fields}:{})});
 const applyChange=async(actor:string,review:CommitmentChangeReview,status=200)=>postDay(actor,{
  operation:'confirm-commitment-change',id:review.id,version:review.version,review:review.review,token:review.token,
 },status);

 await invite(first);await invite(peer);
 await call('outsider',day+'?day=today',undefined,404);
 await call(owner,day+'?day=today',undefined,404);
 await call(first,'/api/student-workspace/google-calendar',undefined,404);
 await call(first,'/api/student-workspace/gmail',undefined,404);
 await call(first,'/api/student-workspace/contacts',undefined,404);

 const start=await postDay(first,{text:'I promised Maya Example I would return the blue notebook by tomorrow at 16:00',timeZone:zone});
 assert.equal(start.data.stage,'pending');
 assert.equal((await getDay(first,'today')).data.commitments?.length,0);
 const fields={...start.data.commitmentFields!,task:'Return the blue notebook',person:'Maya Example',personState:'named' as const,date:'2027-05-06',time:'16:00',timeZone:zone,followUp:undefined};
 const corrected=await postDay(first,{operation:'review-commitment',version:start.data.version,fields});
 assert.equal(corrected.data.stage,'review');
 assert.equal((await postDay(peer,{operation:'review-commitment',version:corrected.data.version,fields},409)).response.status,409);
 assert.equal((await getDay(first,'tomorrow')).data.commitments?.length,0,'review does not persist a commitment');
 // Expire only once the database begins its first write. A rejected review must create no item.
 f.onNext('INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at)',()=>{now=initialNow+600_000;});
 try{await postDay(first,{text:'confirm reminder',version:corrected.data.version},409);}finally{now=initialNow;}
 assert.equal((await getDay(first,'tomorrow')).data.commitments?.length,0);
 const [saved,replayed]=await Promise.all([
  postDay(first,{text:'confirm reminder',version:corrected.data.version}),
  postDay(first,{text:'confirm reminder',version:corrected.data.version}),
 ]);
 assert.equal(saved.data.stage,'saved');assert.equal(replayed.data.stage,'saved');
 assert.equal((await postDay(first,{text:'confirm reminder',version:corrected.data.version})).data.stage,'saved');
 const savedView=(await getDay(first,'tomorrow')).data;
 assert.equal(savedView.commitments?.length,1);
 const item=savedView.commitments![0]!;assert.equal(item.status,'Unfinished');
 assert.equal(item.fields.task,'Return the blue notebook');assert.equal(item.fields.person,'Maya Example');
 assert.deepEqual((await getDay(peer,'tomorrow')).data.commitments,[]);

 const deferredFields={...item.fields,date:'2027-05-08',time:'17:30'};
 const superseded=await reviewChange(first,item,'edit',deferredFields);
 const currentReview=await reviewChange(first,item,'edit',deferredFields);
 assert.equal((await applyChange(peer,currentReview.data,409)).response.status,409);
 assert.equal((await applyChange(first,superseded.data,409)).response.status,409,'a superseded edit review cannot be applied');
 await applyChange(first,currentReview.data);
 await applyChange(first,currentReview.data);
 const deferred=(await getDay(first,'tomorrow')).data;
 assert.equal(deferred.commitments?.length,1);assert.equal(deferred.commitments?.[0]?.fields.date,'2027-05-08');
 assert.equal(deferred.items?.some(item=>item.kind==='Commitment deadline'),false,'deferred deadline is absent from tomorrow timeline');
 assert.deepEqual((await getDay(peer,'tomorrow')).data.commitments,[]);

 const current=deferred.commitments![0]!;
 const near=await reviewChange(first,current,'edit',{...current.fields,date:'2027-05-05',time:'13:05'});
 f.onNext('UPDATE records SET kind=?,data=?,updated_at=?',()=>{now=initialNow+300_000;});
 try{await applyChange(first,near.data,409);}finally{now=initialNow;}
 assert.equal((await getDay(first,'tomorrow')).data.commitments?.[0]?.version,current.version);
 const crossed=await reviewChange(first,current,'edit',{...current.fields,date:'2027-05-07',time:'17:30'});
 f.onNext('UPDATE records SET kind=?,data=?,updated_at=?',()=>{now=Date.parse('2027-05-07T16:31:00Z');});
 try{await applyChange(first,crossed.data,409);}finally{now=initialNow;}
 const staleAfterRestore=await reviewChange(first,(await getDay(first,'tomorrow')).data.commitments![0]!,'complete');
 const access='/api/student-workspace-access';
 const roster=await call<{participants:{actor:string;generation:string|null}[]}>(owner,access);
 const generation=roster.data.participants.find(participant=>participant.actor===first)?.generation;
 assert.equal(generation,null,'invitation grants do not require a legacy roster generation');
 const revoked=await call<{participants:{actor:string;generation:string|null}[]}>(owner,access,{actor:first,active:false,generation});
 assert.equal((await getDay(first,'today',404)).response.status,404);
 const revokedGeneration=revoked.data.participants.find(participant=>participant.actor===first)?.generation;
 assert.ok(revokedGeneration?.startsWith('revoked:'));
 await call(owner,access,{actor:first,active:true,generation:revokedGeneration});
 assert.equal((await getDay(first,'today')).response.status,200,'restoring access restores the accepted grant with a new generation');
 assert.equal((await applyChange(first,staleAfterRestore.data,409)).response.status,409,'a review from before revocation cannot apply after restoration');
 const restoredItem=(await getDay(first,'tomorrow')).data.commitments![0]!;
 const unrelated=await postDay(first,{text:'I promised Pat Example I would share my notes tomorrow at 15:00',timeZone:zone});
 assert.equal(unrelated.data.stage,'pending');
 const completion=await reviewChange(first,restoredItem,'complete');
 assert.equal((await applyChange(peer,completion.data,409)).response.status,409);
 await applyChange(first,completion.data);await applyChange(first,completion.data);
 const cancel=await postDay(first,{text:'cancel reminder',version:unrelated.data.version});
 assert.equal(cancel.data.stage,'cancelled','completing another commitment preserves an unrelated pending draft');
 const completed=(await getDay(first,'tomorrow')).data;
 assert.equal(completed.commitments?.[0]?.status,'Completed');
 assert.equal(completed.items?.some(item=>item.kind==='Commitment deadline'),false);
 assert.deepEqual((await getDay(peer,'today')).data.commitments,[]);
 assert.deepEqual(f.sends,[]);
});
