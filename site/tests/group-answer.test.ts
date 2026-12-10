import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {groupPlanFixture} from './group-plan-fixture.ts';
import type {Data} from '../lib/oron/store.ts';

type GroupFixture=ReturnType<typeof groupPlanFixture>;
async function setup(f:GroupFixture){
 const created=await f.request('sam','',{title:'Biology study'});assert.equal(created.status,201);
 const group=await created.json() as Data,id=String(group.id);let revision=String(group.revision);
 const change=async(actor:string,body:Data,status=200)=>{
  const response=await f.request(actor,id,{...body,revision}),data=await response.json() as Data;
  assert.equal(response.status,status,JSON.stringify(data));if(response.ok&&typeof data.revision==='string')revision=data.revision;
  return data;
 };
 await change('sam',{operation:'invite',participant:'mira'});
 await change('mira',{operation:'join'});
 const start=Math.ceil((Date.now()+86_400_000)/60_000)*60_000,end=start+3_600_000;
 for(const actor of ['sam','mira'])await change(actor,{operation:'share-availability',start,end});
 await change('sam',{operation:'propose-plan',title:'Biology review',start:start+60_000,end});
 const current=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string};
 const planId=(JSON.parse(current.data) as Data).plan.id;
 await change('sam',{operation:'accept-plan',planId});await change('mira',{operation:'accept-plan',planId});
 await change('sam',{operation:'add-task',title:'Prepare the biology worksheet'});
 return {id,get revision(){return revision;},change};
}
function responseChoice(includePlan:boolean,taskIndexes:number[]){
 return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({includePlan,taskIndexes})}]}]});
}

test('signed joined member gets only server-rendered selections from shared group facts',async t=>{
 const f=groupPlanFixture();t.after(f.close);const testEnv=env as unknown as Data,saved={OPENAI_API_KEY:testEnv.OPENAI_API_KEY,OPENAI_MODEL_INTERPRETATION:testEnv.OPENAI_MODEL_INTERPRETATION};
 Object.assign(testEnv,{OPENAI_API_KEY:'fixture-only',OPENAI_MODEL_INTERPRETATION:'gpt-6.1-terra'});t.after(()=>Object.assign(testEnv,saved));
 const requests:Data[]=[];const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async(_url,init)=>{requests.push(JSON.parse(String(init?.body)));return responseChoice(true,[0]);};
 const {id,revision}=await setup(f);
 const row=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string};
 const privateGroup=JSON.parse(row.data) as Data;
 privateGroup.members[0].notices=[{id:'PRIVATE_NOTICE_CANARY'}];privateGroup.members[0].telegram={binding:'PRIVATE_TELEGRAM_CANARY',generation:'PRIVATE_GENERATION_CANARY'};
 privateGroup.plan.place='Wifi password: Hx7!trellis9';privateGroup.tasks.push({id:'credential-task',title:'Wifi password: Hx7!trellis9',status:'open',assignee:'sam'});
 f.sqlite.prepare("UPDATE records SET data=? WHERE id=? AND kind='coordination-group'").run(JSON.stringify(privateGroup),id);
 f.sqlite.prepare("INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)").run('private-canary','sam','source',JSON.stringify({content:'PRIVATE_STORE_CANARY'}),1,1);
 const before=f.sqlite.prepare('SELECT id,owner,kind,data,created_at,updated_at FROM records ORDER BY id').all();
 const response=await f.request('mira',id+'/ask',{revision,question:'What is our agreed biology plan and open task?'});
 assert.equal(response.status,200);assert.deepEqual(await response.json(),{revision,kind:'answer',plan:{title:'Biology review',start:JSON.parse(row.data).plan.start,end:JSON.parse(row.data).plan.end,agreed:true},tasks:[{title:'Prepare the biology worksheet',status:'open',assignee:'owner'}]});
 assert.equal(requests.length,1);const wire=requests[0]!;
 assert.equal(wire.model,'gpt-6.1-terra');assert.equal(wire.store,false);assert.equal(wire.tools,undefined);assert.equal(wire.previous_response_id,undefined);
 const input=JSON.parse(wire.input as string) as Data;assert.equal(input.question,'What is our agreed biology plan and open task?');
 assert.equal(input.plan.title,'Biology review');assert.equal(input.tasks[0].assignee,'owner');
 for(const canary of ['sam','mira','PRIVATE_NOTICE_CANARY','PRIVATE_TELEGRAM_CANARY','PRIVATE_GENERATION_CANARY','PRIVATE_STORE_CANARY','Hx7!trellis9'])assert.equal(JSON.stringify(input).includes(canary),false,canary);
 assert.deepEqual(f.sqlite.prepare('SELECT id,owner,kind,data,created_at,updated_at FROM records ORDER BY id').all(),before,'asking must not write any group or private records');
 const {groupAnswerSnapshot,assertGroupAnswerCurrent}=await import('../lib/oron/group-coordination.ts'),snapshot=await groupAnswerSnapshot('mira',id,revision);
 assert.ok(snapshot.plan);await assert.rejects(()=>assertGroupAnswerCurrent('mira',snapshot,snapshot.plan!.end+1),{status:409},'a plan that expires during the model call is no longer returned');
});

test('invalid, stale, outsider and invited requests fail before provider access; empty selections report no match',async t=>{
 const f=groupPlanFixture();t.after(f.close);const testEnv=env as unknown as Data,saved={OPENAI_API_KEY:testEnv.OPENAI_API_KEY,OPENAI_MODEL_INTERPRETATION:testEnv.OPENAI_MODEL_INTERPRETATION};
 Object.assign(testEnv,{OPENAI_API_KEY:'fixture-only',OPENAI_MODEL_INTERPRETATION:'gpt-6.1-terra'});t.after(()=>Object.assign(testEnv,saved));
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});let calls=0;
 globalThis.fetch=async()=>{calls++;return responseChoice(false,[]);};
 const configured=await setup(f),{id,change}=configured;
 await change('sam',{operation:'invite',participant:'jay'});
 const revision=configured.revision;
 const stale=await f.request('sam',id+'/ask',{revision:'00000000-0000-4000-8000-000000000000',question:'What is planned?'});assert.equal(stale.status,409);
 for(const body of [{revision,question:'Wifi password: Hx7!trellis9'}, {revision,question:'  '},{revision,question:'x'.repeat(401)},{revision,question:'What is planned?',extra:'field'}])assert.equal((await f.request('mira',id+'/ask',body)).status,400,`invalid request: ${Object.keys(body).join(',')}/${String(body.question).length}`);
 assert.equal((await f.request(null,id+'/ask',{revision,question:'What is planned?'})).status,401);
 assert.equal((await f.request('outsider',id+'/ask',{revision,question:'What is planned?'})).status,404);
 assert.equal((await f.request('jay',id+'/ask',{revision,question:'What is planned?'})).status,404);
 assert.equal(calls,0);
 const noMatch=await f.request('mira',id+'/ask',{revision,question:'What is the group email password?'});
 assert.equal(noMatch.status,200);assert.deepEqual(await noMatch.json(),{revision,kind:'no-match',plan:null,tasks:[]});assert.equal(calls,1);
 Object.assign(testEnv,{GROUP_COORDINATION_PREVIEW:'false'});assert.equal((await f.request('mira',id+'/ask',{revision,question:'What is the plan?'})).status,404);assert.equal(calls,1);
});

test('malformed model selections and out-of-range task indexes fail closed',async t=>{
 const f=groupPlanFixture();t.after(f.close);const testEnv=env as unknown as Data,saved={OPENAI_API_KEY:testEnv.OPENAI_API_KEY,OPENAI_MODEL_INTERPRETATION:testEnv.OPENAI_MODEL_INTERPRETATION};
 Object.assign(testEnv,{OPENAI_API_KEY:'fixture-only',OPENAI_MODEL_INTERPRETATION:'gpt-6.1-terra'});t.after(()=>Object.assign(testEnv,saved));
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});let choice={includePlan:false,taskIndexes:[9]};
 globalThis.fetch=async()=>responseChoice(choice.includePlan,choice.taskIndexes);
 const {id,revision}=await setup(f);
 assert.equal((await f.request('mira',id+'/ask',{revision,question:'Which task is open?'})).status,502);
 choice={includePlan:true,taskIndexes:[]};assert.equal((await f.request('mira',id+'/ask',{revision,question:'What plan did we agree?'})).status,200);
 choice={includePlan:false,taskIndexes:[0,0]};assert.equal((await f.request('mira',id+'/ask',{revision,question:'Which task is open?'})).status,502);
 globalThis.fetch=async()=>Response.json({status:'in_progress',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({includePlan:true,taskIndexes:[]})}]}]});
 assert.equal((await f.request('mira',id+'/ask',{revision,question:'What plan did we agree?'})).status,502,'partial provider envelopes cannot leak an answer');
});

test('a member leaving during the model call loses the pending private answer',async t=>{
 const f=groupPlanFixture();t.after(f.close);const testEnv=env as unknown as Data,saved={OPENAI_API_KEY:testEnv.OPENAI_API_KEY,OPENAI_MODEL_INTERPRETATION:testEnv.OPENAI_MODEL_INTERPRETATION};
 Object.assign(testEnv,{OPENAI_API_KEY:'fixture-only',OPENAI_MODEL_INTERPRETATION:'gpt-6.1-terra'});t.after(()=>Object.assign(testEnv,saved));
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});let calls=0;
 const {id,revision}=await setup(f);
 globalThis.fetch=async()=>{calls++;const row=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string};const current=JSON.parse(row.data) as Data;
  const left=await f.request('mira',id,{operation:'leave',revision:current.revision});assert.equal(left.status,200);return responseChoice(true,[0]);};
 const response=await f.request('mira',id+'/ask',{revision,question:'What is our plan?'});assert.equal(response.status,404);assert.equal(calls,1);
});

test('an owner revoking the requesting member during the model call withholds the answer',async t=>{
 const f=groupPlanFixture();t.after(f.close);const testEnv=env as unknown as Data,saved={OPENAI_API_KEY:testEnv.OPENAI_API_KEY,OPENAI_MODEL_INTERPRETATION:testEnv.OPENAI_MODEL_INTERPRETATION};
 Object.assign(testEnv,{OPENAI_API_KEY:'fixture-only',OPENAI_MODEL_INTERPRETATION:'gpt-6.1-terra'});t.after(()=>Object.assign(testEnv,saved));
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});let calls=0;
 const {id,revision}=await setup(f);
 globalThis.fetch=async()=>{calls++;const row=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string};const current=JSON.parse(row.data) as Data;
  const revoked=await f.request('sam',id,{operation:'revoke',participant:'mira',revision:current.revision});assert.equal(revoked.status,200);return responseChoice(true,[0]);};
 const response=await f.request('mira',id+'/ask',{revision,question:'What is our plan?'});assert.equal(response.status,404);assert.equal(calls,1);
});

test('a changed group revision during the model call discards the answer',async t=>{
 const f=groupPlanFixture();t.after(f.close);const testEnv=env as unknown as Data,saved={OPENAI_API_KEY:testEnv.OPENAI_API_KEY,OPENAI_MODEL_INTERPRETATION:testEnv.OPENAI_MODEL_INTERPRETATION};
 Object.assign(testEnv,{OPENAI_API_KEY:'fixture-only',OPENAI_MODEL_INTERPRETATION:'gpt-6.1-terra'});t.after(()=>Object.assign(testEnv,saved));
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});let calls=0;
 const {id,revision}=await setup(f);
 globalThis.fetch=async()=>{calls++;const row=f.sqlite.prepare("SELECT data FROM records WHERE id=? AND kind='coordination-group'").get(id) as {data:string};const current=JSON.parse(row.data) as Data;
  const changed=await f.request('sam',id,{operation:'add-task',title:'New task after snapshot',revision:current.revision});assert.equal(changed.status,200);return responseChoice(true,[0]);};
 const response=await f.request('mira',id+'/ask',{revision,question:'What is our plan?'});assert.equal(response.status,409);assert.equal(calls,1);
});
