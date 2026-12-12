import assert from 'node:assert/strict';
import test from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';

const owner='private-owner',endpoint='/api/student-invitations',resolve='/api/student-workspace/invitation';
const access='/api/student-workspace-access',self='/api/student-workspace/self-access';
type Invitation={id:string;email:string;status:string;expiresAt:number};
type Reply={invitation?:Invitation;invitations?:Invitation[];code?:string;status?:string;features?:string[];consentVersion?:string;generation?:string|null;nonce?:string;review?:unknown;attentionBrief?:{day:string};messages?:{id:string;role:string;text:string}[];participants?:{actor:string;active:boolean;generation:string|null;canRestore?:boolean}[]};

function setup(t:{after:(fn:()=>void)=>void}){
 const f=studentFixture();t.after(f.close);
 const call=async(actor:string|null,path:string,method='GET',body?:object,expected=200)=>{
  const response=await f.request(actor,path,method,body),text=await response.clone().text();
  assert.equal(response.status,expected,`${method} ${path}: ${text}`);
  return {response,data: text?JSON.parse(text) as Reply:null as Reply|null};
 };
 const create=async(email:string)=>{
  const result=await call(owner,endpoint,'POST',{operation:'create',email});
  assert.ok(result.data?.code);assert.ok(result.data?.invitation);return result.data as Reply & {code:string;invitation:Invitation};
 };
 return {f,call,create};
}

test('owner creates, lists and cancels a private invitation without exposing its code or address at rest',async t=>{
 const {f,call,create}=setup(t);
 const empty=await call(owner,endpoint);assert.deepEqual(empty.data,{invitations:[]});
 const made=await create('  Invitee@Example.Test '),invite=made.invitation,code=made.code;
 assert.equal(invite.email,'invitee@example.test');assert.equal(invite.status,'pending');assert.ok(invite.expiresAt-Date.now()<=24*60*60_000&&invite.expiresAt-Date.now()>24*60*60_000-1000);
 assert.match(code,/^[a-f0-9]{48}$/);
 const listed=await call(owner,endpoint);assert.deepEqual(listed.data?.invitations,[invite]);
 assert.equal(JSON.stringify(listed.data).includes(code),false);
 const raw=JSON.stringify(f.sqlite.prepare("SELECT id,data FROM records WHERE kind='student-workspace-invitation'").all());
 assert.equal(raw.includes('invitee@example.test'),false,'recipient email is sealed at rest');assert.equal(raw.includes(code),false,'the bearer code is stored only as a hash');
 await call('invitee',endpoint, 'GET',undefined,403);
 await call(owner,endpoint,'POST',{operation:'create',email:'private-owner@example.test'},400);
 await call(owner,endpoint,'POST',{operation:'create',email:'not-an-email'},400);
 await call(owner,endpoint,'POST',{operation:'cancel',id:invite.id,code},400);
 const cancelled=await call(owner,endpoint,'POST',{operation:'cancel',id:invite.id});assert.equal(cancelled.data?.invitation?.status,'cancelled');
 await call('invitee',resolve,'POST',{operation:'preview',code},409);
 await call(owner,endpoint,'POST',{operation:'cancel',id:invite.id},409);
});

test('consent admits only the invited signed-in account and grants private journal, memory and chat',async t=>{
 const {f,call,create}=setup(t),made=await create('invitee@example.test'),code=made.code;
 assert.equal((await f.landing('invitee')).branch,'OwnerShell','a signed account is not a student before consent');
 await call('invitee','/api/student-workspace/journal', 'GET',undefined,404);
 await call('invitee','/api/student-workspace/memory', 'GET',undefined,404);
 await call('invitee','/api/student-workspace/chat', 'GET',undefined,404);
 await call('invitee','/api/student-workspace/telegram','GET',undefined,404);
 await call('private-owner',resolve,'POST',{operation:'preview',code},409);
 await call('wrong-account',resolve,'POST',{operation:'preview',code},409);
 const preview=await call('invitee',resolve,'POST',{operation:'preview',code});
 assert.deepEqual(preview.data,{status:'pending',expiresAt:made.invitation.expiresAt,consentVersion:'student-workspace-consent-v1',features:['Private journal','Private memory','Web chat','Study goals and reminders']});
 await call('invitee',resolve,'POST',{operation:'accept',code,consentVersion:'wrong'},400);
 await call('invitee',resolve,'POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1',extra:true},400);
 const accepted=await call('invitee',resolve,'POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
 assert.equal(accepted.data?.status,'accepted');assert.deepEqual(accepted.data?.features,preview.data?.features);
 const landing=await f.landing('invitee');assert.equal(landing.branch,'StudentShell');assert.equal(landing.props.invitedStudy,true);
 assert.equal(landing.props.studyGoals,undefined,'the invited lane does not imply the optional legacy study pilot');
 assert.equal((await call('invitee','/api/student-workspace/telegram')).data?.status,'off','the accepted invited lane offers a consent-gated Telegram connection');
 await call('invitee','/api/student-workspace/journal/preferences','POST',{enabled:true,overview:false});
 await call('invitee','/api/student-workspace/journal','POST',{date:'2026-12-10',mood:4,note:'Invitee private journal marker'},201);
 const peer=await create('second@example.test');
 await call('second',resolve,'POST',{operation:'accept',code:peer.code,consentVersion:'student-workspace-consent-v1'});
 const ownJournal=await call('invitee','/api/student-workspace/journal');
 const otherJournal=await call('second','/api/student-workspace/journal');
 assert.match(JSON.stringify(ownJournal.data),/Invitee private journal marker/);
 assert.doesNotMatch(JSON.stringify(otherJournal.data),/Invitee private journal marker/);
 const memory=await call('invitee','/api/student-workspace/memory','POST',{operation:'review',title:'Private invite memory',text:'Blue notebook stays with me.'});
 assert.equal(memory.response.status,200);assert.ok(memory.data?.nonce);
 await call('invitee','/api/student-workspace/memory','POST',{operation:'confirm',nonce:memory.data!.nonce});
 const memories=await call('invitee','/api/student-workspace/memory'),peerMemories=await call('second','/api/student-workspace/memory');
 assert.match(JSON.stringify(memories.data),/Blue notebook/);assert.doesNotMatch(JSON.stringify(peerMemories.data),/Blue notebook/);
 const chat=await call('invitee','/api/student-workspace/chat');assert.deepEqual(chat.data,{messages:[],review:null});
 await call('invitee','/api/student-workspace/study-goals');
 await call('invitee','/api/student-workspace/google-calendar', 'GET',undefined,404);
 await call('invitee',resolve,'POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
 await call('wrong-account',resolve,'POST',{operation:'preview',code},409);
 const listed=await call('private-owner',endpoint);
 assert.equal(listed.data?.invitations?.length,2);
 assert.equal(JSON.stringify(listed.data).includes(peer.code),false,'owner listing never repeats invitation codes');
});

test('decline is final, malformed codes are rejected, and the expiry predicate protects the first database write',async t=>{
 const {f,call,create}=setup(t),declined=await create('declined@example.test');
 await call('declined',resolve,'POST',{operation:'decline',code:declined.code});
 await call('declined',resolve,'POST',{operation:'preview',code:declined.code});
 await call('declined',resolve,'POST',{operation:'accept',code:declined.code,consentVersion:'student-workspace-consent-v1'},409);
 await call('declined',resolve,'POST',{operation:'preview',code:'not-a-code'},400);
 await call('declined',resolve,'POST',{operation:'preview',code:declined.code.toUpperCase()});

 let now=Date.parse('2026-12-10T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const expiring=await create('expiring@example.test');now=expiring.invitation.expiresAt-1;
 f.onNext('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=?',()=>{now=expiring.invitation.expiresAt;});
 await call('expiring',resolve,'POST',{operation:'accept',code:expiring.code,consentVersion:'student-workspace-consent-v1'},409);
 const ownerRows=await call(owner,endpoint);
 assert.equal(ownerRows.data?.invitations?.find(item=>item.id===expiring.invitation.id)?.status,'expired');
 assert.equal((await f.landing('expiring')).branch,'OwnerShell');
});

test('concurrent consent is idempotent; owner revoke and restore are scoped, but voluntary leave cannot be restored',async t=>{
 const {f,call,create}=setup(t),made=await create('invitee@example.test'),code=made.code;
 const envelope={operation:'accept',code,consentVersion:'student-workspace-consent-v1'};
 const [first,second]=await Promise.all([
  f.request('invitee',resolve,'POST',envelope),f.request('invitee',resolve,'POST',envelope),
 ]);
 assert.equal(first.status,200,await first.clone().text());assert.equal(second.status,200,await second.clone().text());
 assert.deepEqual(await first.json(),await second.json());
 assert.equal(Number(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-workspace-invitation' AND json_extract(data,'$.status')='accepted'").get()?.n),1);
 const current=await call(owner,access),row=current.data?.participants?.find(item=>item.actor==='invitee');assert.ok(row?.active);
 await call(owner,access,'POST',{actor:'invitee',active:false,generation:row!.generation});
 assert.equal((await f.landing('invitee')).branch,'main');
 const revoked=(await call(owner,access)).data?.participants?.find(item=>item.actor==='invitee');assert.ok(revoked?.generation?.startsWith('revoked:'));
 await call(owner,access,'POST',{actor:'invitee',active:true,generation:revoked!.generation});
 assert.equal((await f.landing('invitee')).branch,'StudentShell');
 const review=await call('invitee',self,'POST',{operation:'review'});assert.equal(review.data?.status,'review');
 const leave=await call('invitee',self,'POST',{operation:'leave',token:(review.data as unknown as {token:string}).token});assert.equal(leave.data?.status,'left');
 assert.equal((await f.landing('invitee')).branch,'main');
 await call('invitee','/api/student-workspace/journal','GET',undefined,404);
 await call('invitee',resolve,'POST',envelope,409);
 const left=(await call(owner,access)).data?.participants?.find(item=>item.actor==='invitee');
 assert.equal(left?.active,false);assert.equal(left?.canRestore,false);assert.ok(left?.generation?.startsWith('left:'));
 await call(owner,access,'POST',{actor:'invitee',active:true,generation:left!.generation},409);
 assert.equal((await f.landing('invitee')).branch,'main','old consent never revives a voluntarily left grant');
});

test('a student can rejoin after voluntary leave with a fresh invitation on the same private workspace',async t=>{
 const {f,call,create}=setup(t),first=await create('returning@example.test'),oldCode=first.code;
 await call('returning',resolve,'POST',{operation:'preview',code:oldCode});
 await call('returning',resolve,'POST',{operation:'accept',code:oldCode,consentVersion:'student-workspace-consent-v1'});
 const original=await f.landing('returning'),scope=original.props.scope as string;
 assert.equal(original.branch,'StudentShell');assert.ok(scope);assert.equal(original.props.invitedStudy,true);
 await call('returning','/api/student-workspace/journal/preferences','POST',{enabled:true,overview:false});
 await call('returning','/api/student-workspace/journal','POST',{date:'2026-12-10',mood:5,note:'Returning student private journal'},201);
 const priorAccess=(await call(owner,access)).data?.participants?.find(item=>item.actor==='returning');
 assert.ok(priorAccess?.active,'the owner can see the currently admitted student');
 const chatWrite=await call('returning','/api/student-workspace/chat','POST',{
  operation:'send',requestId:crypto.randomUUID(),text:'Show me my schedule for tomorrow',timeZone:'Europe/London',
 });
 assert.equal(chatWrite.data?.review,null);
 assert.equal(chatWrite.data?.attentionBrief?.day,'tomorrow');
 assert.deepEqual(chatWrite.data?.messages,[],'the private schedule question stays out of history');
 const former=await call('returning','/api/student-workspace/chat','POST',{
  operation:'send',requestId:crypto.randomUUID(),text:'Remind me to finish the previous report',timeZone:'Europe/London',
 });
 assert.equal(former.data?.messages?.length,2);
 assert.ok(former.data?.review);

 const leaveReview=await call('returning',self,'POST',{operation:'review'});
 await call('returning',self,'POST',{operation:'leave',token:(leaveReview.data as unknown as {token:string}).token});
 const left=(await call(owner,access)).data?.participants?.find(item=>item.actor==='returning');
 assert.ok(left?.generation?.startsWith('left:'));assert.equal(left?.canRestore,false);
 await call(owner,access,'POST',{actor:'returning',active:true,generation:left!.generation},409);
 await call('returning',resolve,'POST',{operation:'accept',code:oldCode,consentVersion:'student-workspace-consent-v1'},409);
 await call('returning','/api/student-workspace/journal','GET',undefined,404);
 await call('returning','/api/student-workspace/telegram','GET',undefined,404);

 const renewed=await create(' RETURNING@example.test '),newCode=renewed.code;
 assert.notEqual(newCode,oldCode);
 const preview=await call('returning',resolve,'POST',{operation:'preview',code:newCode});
 assert.equal(preview.data?.status,'pending');
 await call('returning',resolve,'POST',{operation:'accept',code:newCode,consentVersion:'student-workspace-consent-v1'});
 const rejoined=await f.landing('returning');assert.equal(rejoined.branch,'StudentShell');assert.equal(rejoined.props.invitedStudy,true);
 assert.equal(rejoined.props.scope,scope,'the stable private scope is reused for the same owner and student');
 const retained=await call('returning','/api/student-workspace/journal');
 assert.match(JSON.stringify(retained.data),/Returning student private journal/);
 const active=(await call(owner,access)).data?.participants?.find(item=>item.actor==='returning');
 assert.ok(active?.active,'the owner can manage the newly admitted generation');
 assert.equal(active?.canRestore,undefined);
 const newChat=await call('returning','/api/student-workspace/chat','POST',{
  operation:'send',requestId:crypto.randomUUID(),text:'Show me my schedule for tomorrow',timeZone:'Europe/London',
 });
 assert.equal(newChat.data?.review,null);
 assert.equal(newChat.data?.attentionBrief?.day,'tomorrow');
 assert.deepEqual(newChat.data?.messages,[],'prior chat and the temporary brief are both absent after renewed consent');
 const newNote='Remind me to prepare for the new seminar';
 await call('returning','/api/student-workspace/chat','POST',{
  operation:'send',requestId:crypto.randomUUID(),text:newNote,timeZone:'Europe/London',
 });
 const transcript=await call('returning','/api/student-workspace/chat');
 assert.equal(transcript.data?.messages?.length,2,'a fresh private chat can be started after renewed consent');
 assert.equal(transcript.data?.messages?.[0]?.text,newNote);
 assert.equal(transcript.data?.attentionBrief,undefined);
 await call('returning','/api/student-workspace/google-calendar','GET',undefined,404);
 assert.equal((await call('returning','/api/student-workspace/telegram')).data?.status,'off','a renewed invitation starts with Telegram disconnected');
 await call('returning',resolve,'POST',{operation:'preview',code:oldCode},409);
 const invites=(await call(owner,endpoint)).data?.invitations;
 assert.equal(invites?.find(item=>item.id===first.invitation.id)?.status,'superseded');
 assert.equal(invites?.find(item=>item.id===renewed.invitation.id)?.status,'accepted');
});
