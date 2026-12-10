import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import type {Data} from '../lib/oron/store.ts';

const owner='private-owner',first='student-a',peer='student-b';
const invitations='/api/student-invitations',resolve='/api/student-workspace/invitation';
const access='/api/student-workspace-access',groups='/api/group-coordination';

test('a consented F00 student joins one private group, loses it on revocation, and returns only through fresh group consent',async t=>{
 const f=studentFixture();t.after(f.close);f.allow([]);
 Object.assign(env,{
  GROUP_COORDINATION_PREVIEW:'true',
  GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify([owner]),
  STUDENT_GROUP_TELEGRAM_PARTICIPANTS:'[]',
 });
 const call=async(actor:string|null,path:string,method='GET',body?:object,status=200)=>{
  const response=await f.request(actor,path,method,body),text=await response.clone().text();
  assert.equal(response.status,status,`${method} ${path}: ${text}`);
  return {response,text,data:text?JSON.parse(text) as Data:{} as Data};
 };
 const enroll=async(actor:string)=>{
  const made=await call(owner,invitations,'POST',{operation:'create',email:actor+'@example.test'});
  const code=String(made.data.code);
  await call(actor,resolve,'POST',{operation:'preview',code});
  await call(actor,resolve,'POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
  return code;
 };
 await enroll(first);await enroll(peer);
 await call(first,'/api/student-workspace/journal/preferences','POST',{enabled:true,overview:false});
 await call(peer,'/api/student-workspace/journal/preferences','POST',{enabled:true,overview:false});
 const firstGrant=await import('../lib/oron/student-workspace.ts').then(({studentWorkspace})=>studentWorkspace(first));
 assert.equal(firstGrant.mode,'student');
 if(firstGrant.mode!=='student')throw new Error('missing first student grant');
 await call(first,'/api/student-workspace/journal','POST',{
  date:'2026-12-10',mood:4,note:'PRIVATE_FIRST_STUDENT_JOURNAL_CANARY',
 },201);
 await call(peer,'/api/student-workspace/journal','POST',{
  date:'2026-12-10',mood:3,note:'PRIVATE_PEER_STUDENT_JOURNAL_CANARY',
 },201);

 const created=await call(owner,groups,'POST',{title:'Chemistry study group'},201);
 const groupId=String(created.data.id),path=groups+'/'+groupId;
 await call(peer,groups);
 assert.deepEqual((await call(peer,groups)).data,{entries:[],next:null},'the second consented student sees no unrelated groups');
 const pending=await call(owner,path,'POST',{
  operation:'invite',participant:first,revision:created.data.revision,
 });
 const oldInviteRevision=String(pending.data.revision);
 const firstPreview=await call(first,path);
 assert.deepEqual(Object.keys(firstPreview.data).sort(),['access','expiresAt','id','revision','title']);
 assert.equal(firstPreview.data.access,'invited');
 assert.doesNotMatch(firstPreview.text,/PRIVATE_(?:FIRST|PEER)_STUDENT_JOURNAL_CANARY/);
 const peerDenied=await call(peer,path,'GET',undefined,404);
 assert.doesNotMatch(peerDenied.text,/Chemistry study group|PRIVATE_(?:FIRST|PEER)_STUDENT_JOURNAL_CANARY/);
 assert.equal((await call(peer,groups+'/'+groupId+'/ask','POST',{revision:oldInviteRevision,question:'What is the group doing? '},404)).response.status,404);

 const joined=await call(first,path,'POST',{operation:'join',revision:firstPreview.data.revision});
 assert.equal(joined.data.access,'member');
 const offered=await call(owner,path,'POST',{
  operation:'add-task',title:'Bring the lab notes',participant:first,revision:joined.data.revision,
 });
 const taskId=String((offered.data.tasks as Data[])[0]?.id);
 assert.ok(taskId);
 const accepted=await call(first,path,'POST',{operation:'accept-task',taskId,revision:offered.data.revision});
 assert.equal((accepted.data.tasks as Data[])[0]?.assignee,first);
 assert.equal((await call(first,path,'POST',{operation:'accept-task',taskId,revision:offered.data.revision},409)).response.status,409,
  'a previously reviewed task action cannot be replayed against a newer group revision');
 assert.doesNotMatch(JSON.stringify(accepted.data),/PRIVATE_(?:FIRST|PEER)_STUDENT_JOURNAL_CANARY/);

 const accessList=await call(owner,access);
 const admitted=(accessList.data.participants as Data[]).find(item=>item.actor===first);
 assert.ok(admitted);
 await call(owner,access,'POST',{actor:first,active:false,generation:admitted!.generation});
 assert.equal((await call(first,path,'GET',undefined,404)).response.status,404,'workspace revocation immediately blocks group reads');
 assert.equal((await call(first,path,'POST',{operation:'complete-task',taskId,revision:accepted.data.revision},404)).response.status,404,
  'workspace revocation blocks an old member action');
 const paused=await call(owner,path);
 assert.equal(paused.data.pilotPaused,true);
 const removed=await call(owner,path,'POST',{operation:'revoke',participant:first,revision:paused.data.revision});
 assert.equal(removed.data.pilotPaused,undefined,'the static group owner can remove an inactive dynamic member');

 const revoked=await call(owner,access);
 const revokedGrant=(revoked.data.participants as Data[]).find(item=>item.actor===first);
 await call(owner,access,'POST',{actor:first,active:true,generation:revokedGrant!.generation});
 assert.equal((await call(first,path,'GET',undefined,404)).response.status,404,'F00 restoration alone does not restore old group consent');
 const reissued=await call(owner,path,'POST',{operation:'invite',participant:first,revision:removed.data.revision});
 assert.notEqual(reissued.data.revision,oldInviteRevision);
 const renewedPreview=await call(first,path);
 assert.equal(renewedPreview.data.access,'invited');
 await call(first,path,'POST',{operation:'join',revision:oldInviteRevision},409);
 const rejoined=await call(first,path,'POST',{operation:'join',revision:renewedPreview.data.revision});
 assert.equal(rejoined.data.access,'member');
 await call(first,path,'POST',{operation:'accept-task',taskId,revision:rejoined.data.revision},404);
 const newTask=await call(owner,path,'POST',{
  operation:'add-task',title:'Review the lab notes',participant:first,revision:rejoined.data.revision,
 });
 const proposed=(newTask.data.tasks as Data[]).find(item=>item.title==='Review the lab notes');
 assert.ok(proposed?.id,JSON.stringify(newTask.data.tasks));
 assert.equal((proposed.ownership as Data)?.state,'offered',JSON.stringify(proposed));
 assert.equal((proposed.ownership as Data)?.to,first,JSON.stringify(proposed));
 const newTaskId=String(proposed.id);
 const newAcceptance=await call(first,path,'POST',{operation:'accept-task',taskId:newTaskId,revision:newTask.data.revision});
 assert.equal((newAcceptance.data.tasks as Data[]).find(item=>item.id===newTaskId)?.assignee,first,
  'fresh group consent restores only new, current shared task actions');
 assert.doesNotMatch(JSON.stringify(newAcceptance.data),/PRIVATE_(?:FIRST|PEER)_STUDENT_JOURNAL_CANARY/);
 assert.deepEqual((await call(peer,groups)).data,{entries:[],next:null});
});
