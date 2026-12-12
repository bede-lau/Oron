import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {groupPlanFixture} from './group-plan-fixture.ts';
import type {Data} from '../lib/oron/store.ts';
import {seal,unseal} from '../lib/oron/store.ts';

type Fixture=ReturnType<typeof groupPlanFixture>;
const answerQuestion='PRIVATE_GROUP_QUESTION_CANARY: who owns chapter four?';
const instructionsProse='PRIVATE_MODEL_PROSE_CANARY';
const aad=(actor:string,id:string)=>JSON.stringify(['group-answer-share',actor,id]);

async function setup(f:Fixture){
 const created=await f.request('sam','',{title:'Revision group'});assert.equal(created.status,201);
 const group=await created.json() as Data,id=String(group.id);let revision=String(group.revision);
 const change=async(actor:string,body:Data,status=200)=>{
  const response=await f.request(actor,id,{...body,revision}),data=await response.json() as Data;
  assert.equal(response.status,status,JSON.stringify(data));if(response.ok&&typeof data.revision==='string')revision=data.revision;
  return data;
 };
 await change('sam',{operation:'invite',participant:'mira'});await change('mira',{operation:'join'});
 await change('sam',{operation:'add-task',title:'Read chapter three'});
 await change('sam',{operation:'add-task',title:'Review chapter four',participant:'mira'});
 const row=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string};
 const taskId=(JSON.parse(row.data) as Data).tasks[1].id;
 await change('mira',{operation:'accept-task',taskId});
 return {id,get revision(){return revision;},change};
}

function configure(t:{after:(fn:()=>void)=>void}){
 const testEnv=env as unknown as Data,keys=['OPENAI_API_KEY','OPENAI_MODEL_INTERPRETATION','TOKEN_ENCRYPTION_KEY','ORON_AGENT_RUNTIME_URL','ORON_AGENT_RUNTIME_SECRET'];
 const old=Object.fromEntries(keys.map(key=>[key,testEnv[key]]));
 Object.assign(testEnv,{OPENAI_API_KEY:'fixture-only',OPENAI_MODEL_INTERPRETATION:'gpt-6.1-terra',TOKEN_ENCRYPTION_KEY:btoa('s'.repeat(32)),ORON_AGENT_RUNTIME_URL:'',ORON_AGENT_RUNTIME_SECRET:''});
 t.after(()=>Object.assign(testEnv,old));
}
function modelChoice(){return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({includePlan:false,taskIndexes:[1]})}]}]});}
async function privateAnswer(f:Fixture,id:string,revision:string){
 const response=await f.request('mira',id+'/ask',{revision,question:answerQuestion});assert.equal(response.status,200);
 return await response.json() as Data;
}

test('private question can explicitly publish a reader-relative, reference-only group card once',async t=>{
 const f=groupPlanFixture();t.after(f.close);configure(t);const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 let providerCalls=0;globalThis.fetch=async(_url,init)=>{providerCalls++;const body=JSON.parse(String(init?.body)) as Data;assert.equal(body.store,false);assert.equal(body.tools,undefined);assert.equal(body.previous_response_id,undefined);return modelChoice();};
 const setupResult=await setup(f),{id}=setupResult;await setupResult.change('sam',{operation:'invite',participant:'jay'});
 const answer=await privateAnswer(f,id,setupResult.revision);
 assert.equal(answer.kind,'answer');assert.equal(answer.tasks[0].assignee,'you');assert.equal(typeof answer.shareToken,'string');
 const token=String(answer.shareToken),claims=JSON.parse(await unseal(token,aad('mira',id))) as Data;
 assert.equal(claims.groupId,id);assert.equal(claims.actor,'mira');assert.equal(claims.revision,setupResult.revision);assert.equal(claims.taskIds.length,1);
 assert.equal(claims.planId,null);assert.equal(claims.digest.length>20,true);
 assert.deepEqual(Object.keys(claims).sort(),['actor','digest','expiresAt','groupId','kind','planId','revision','shareId','taskIds']);
 for(const value of [answerQuestion,instructionsProse])assert.equal(JSON.stringify(claims).includes(value),false);
 for(const value of [answerQuestion,instructionsProse])assert.equal(token.includes(value),false);
 const before=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string};
 const notApproved=await f.request('mira',id+'/share-answer',{token,approved:false});assert.equal(notApproved.status,400);
 assert.equal((f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string}).data,before.data,'cancel does not write the group');
 const ownerOnly=await f.request('sam',id+'/share-answer',{token,approved:true});assert.equal(ownerOnly.status,409,'proof is bound to the asker');
 const other=(await f.request('mira','',{title:'Another group'})).json() as Promise<Data>,otherId=String((await other).id);
 assert.equal((await f.request('mira',otherId+'/share-answer',{token,approved:true})).status,409,'proof is bound to its group');
 const expiredClaims={...claims,expiresAt:Date.now()-1},expired=await seal(JSON.stringify(expiredClaims),aad('mira',id));
 assert.equal((await f.request('mira',id+'/share-answer',{token:expired,approved:true})).status,409,'expired preview cannot be confirmed');
 assert.ok(claims.expiresAt>Date.now());
 const audit=f.sqlite;
 audit.exec('CREATE TABLE share_audit (writes INTEGER NOT NULL); INSERT INTO share_audit VALUES (0); CREATE TRIGGER count_group_share AFTER UPDATE ON records WHEN OLD.kind=\'coordination-group\' AND OLD.id=\''+id+'\' BEGIN UPDATE share_audit SET writes=writes+1; END;');
 const [first,second]=await Promise.all([f.request('mira',id+'/share-answer',{token,approved:true}),f.request('mira',id+'/share-answer',{token,approved:true})]);
 assert.equal(first.status,200,await first.clone().text());assert.equal(second.status,200,await second.clone().text());const result=await first.json() as Data,replay=await second.json() as Data;
 assert.deepEqual(replay,result);assert.equal(result.id,claims.shareId);
 assert.equal(audit.prepare('SELECT writes FROM share_audit').get()?.writes,1,'concurrent confirmation has one CAS write');
 const saved=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string};
 const record=JSON.parse(saved.data) as Data;
 assert.equal(result.revision,record.revision);
 assert.deepEqual(Object.keys(record.sharedAnswer).sort(),['createdAt','expiresAt','id','planId','revision','taskIds']);
 assert.equal(JSON.stringify(record).includes(answerQuestion),false);assert.equal(JSON.stringify(record).includes(instructionsProse),false);
 const ownerView=await f.request('sam',id),memberView=await f.request('mira',id),ownerData=await ownerView.json() as Data,memberData=await memberView.json() as Data;
 assert.equal(ownerData.sharedAnswer.tasks[0].assignee,'member');assert.equal(memberData.sharedAnswer.tasks[0].assignee,'you');
 assert.equal(ownerData.sharedAnswer.id,claims.shareId);assert.equal(providerCalls,1,'sharing and replay make no model call');
 const invited=await f.request('jay',id),invitedData=await invited.json() as Data;
 assert.equal(invitedData.access,'invited');assert.equal(invitedData.sharedAnswer,undefined,'pending invitees do not see shared answer cards');
 const revisionAfter=record.revision;
 await f.request('sam',id,{operation:'add-task',title:'Later board update',revision:revisionAfter});
 const afterChange=await f.request('mira',id),afterData=await afterChange.json() as Data;
 assert.equal(afterData.sharedAnswer,undefined,'later board revision hides the old reference card');
});

test('stale and revoked source cannot be shared after private review',async t=>{
 const f=groupPlanFixture();t.after(f.close);configure(t);const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async()=>modelChoice();
 const setupResult=await setup(f),{id,change}=setupResult,answer=await privateAnswer(f,id,setupResult.revision),token=String(answer.shareToken);
 await change('sam',{operation:'add-task',title:'Board changed after review'});
 assert.equal((await f.request('mira',id+'/share-answer',{token,approved:true})).status,409);
 const current=setupResult.revision;
 const nextAnswer=await privateAnswer(f,id,current),revocation=String(nextAnswer.shareToken);
 await change('sam',{operation:'revoke',participant:'mira'});
 assert.equal((await f.request('mira',id+'/share-answer',{token:revocation,approved:true})).status,404);
 await change('sam',{operation:'invite',participant:'mira'});
 const invitation=await f.request('mira',id);
 assert.equal((await invitation.json() as Data).access,'invited');
 assert.equal((await f.request('mira',id+'/share-answer',{token:revocation,approved:true})).status,404);
 await change('mira',{operation:'join'});
 assert.equal((await f.request('mira',id+'/share-answer',{token:revocation,approved:true})).status,409,'rejoining does not revive the earlier review');
 const row=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string};
 assert.equal((JSON.parse(row.data) as Data).sharedAnswer,undefined);
 const fresh=await privateAnswer(f,id,setupResult.revision);
 assert.equal((await f.request('mira',id+'/share-answer',{token:fresh.shareToken,approved:true})).status,200);
});

test('a shared plan reference expires with its selected plan without a board write',async t=>{
 const f=groupPlanFixture();t.after(f.close);configure(t);const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({includePlan:true,taskIndexes:[]})}]}]});
 const {id,change}=await setup(f),start=Math.ceil((Date.now()+86_400_000)/60_000)*60_000,end=start+3_600_000;
 for(const actor of ['sam','mira'])await change(actor,{operation:'share-availability',start,end});
 await change('sam',{operation:'propose-plan',title:'Chemistry review',start:start+60_000,end});
 const row=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string},planId=(JSON.parse(row.data) as Data).plan.id;
 await change('sam',{operation:'accept-plan',planId});await change('mira',{operation:'accept-plan',planId});
 const latest=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string},latestRevision=(JSON.parse(latest.data) as Data).revision;
 const answer=await privateAnswer(f,id,latestRevision);
 const token=String(answer.shareToken),published=await f.request('mira',id+'/share-answer',{token,approved:true});assert.equal(published.status,200);
 const receiptData=(await f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string}).data,receiptGroup=JSON.parse(receiptData) as Data;
 assert.equal(receiptGroup.sharedAnswer.expiresAt,end);
 const {readGroup}=await import('../lib/oron/group-coordination.ts'),current=await readGroup('sam',id);
 if(current.access!=='owner')throw new Error('Expected the owner board view.');
 assert.equal(current.sharedAnswer?.plan?.title,'Chemistry review');
 const duringPlan=await readGroup('mira',id,start+60_001);
 if(duringPlan.access!=='member')throw new Error('Expected the member board view during the meeting.');
 assert.equal(duringPlan.plan,null,'the regular plan controls are no longer available');
 assert.equal(duringPlan.sharedAnswer?.plan?.title,'Chemistry review','the reviewed card remains readable during the meeting');
 const afterPlanEnd=await readGroup('sam',id,end);
 if(afterPlanEnd.access!=='owner')throw new Error('Expected the owner board view after plan expiry.');
 assert.equal(afterPlanEnd.sharedAnswer,undefined);
 assert.equal((f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string}).data,receiptData,'expiry is evaluated on read without a write');
});
