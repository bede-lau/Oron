import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {Data} from '../lib/oron/store.ts';

async function setup(t:{after:(f:()=>void)=>void}){
 const f=await studentTelegramFixture();t.after(f.close);Object.assign(env,{GROUP_COORDINATION_PREVIEW:'true'});
 const api='/api/group-coordination';
 const start=await f.request('student-a',api,'POST',{title:'Workshop partners'});assert.equal(start.status,201);
 const created=await start.json() as Data,path=api+'/'+created.id;
 const read=async(actor:string|null)=>(await (await f.request(actor,path)).json()) as Data;
 async function change(actor:string|null,action:Data,revision?:string){
  const rev=revision??(await read(actor)).revision;
  const r=await f.request(actor,path,'POST',{...action,revision:rev});return {status:r.status,body:await r.json() as Data};
 }
 const invite=(actor:string)=>change('student-a',{operation:'invite',participant:actor});
 const join=(actor:string)=>change(actor,{operation:'join'});
 return {...f,created,read,change,invite,join,path};
}
const a='student-a',b='student-b',c='student-c';
test('only the invited joined member can accept a task and then mark it done, with no outbound delivery',async t=>{
 const f=await setup(t);await f.invite(b);
 const pending=await f.read(b);assert.equal(pending.access,'invited');assert.equal(pending.tasks,undefined);
 assert.equal((await f.change(a,{operation:'add-task',title:'Bring slides',participant:b})).status,400);
 assert.equal((await f.change(b,{operation:'add-task',title:'Unjoined task'})).status,404);
 await f.join(b);await f.invite(c);await f.join(c);
 assert.equal((await f.change(a,{operation:'add-task',title:'Wrong account',participant:'stranger'})).status,400);
 const response=await f.change(a,{operation:'add-task',title:'Bring slides',participant:b});
 assert.equal(response.status,200);const task=response.body.tasks[0],id=task.id;
 assert.equal(task.assignee,null);assert.deepEqual(task.ownership,{state:'offered',from:a,to:b});
 for(const who of [a,c,'outsider'])assert.equal((await f.change(who,{operation:'accept-task',taskId:id},response.body.revision)).status,404);
 assert.equal((await f.change(b,{operation:'complete-task',taskId:id})).status,404);
 assert.equal((await f.change(b,{operation:'accept-task',taskId:id,assignee:c})).status,400);
 assert.equal((await f.change(null,{operation:'accept-task',taskId:id},response.body.revision)).status,401);
 const accepted=await f.change(b,{operation:'accept-task',taskId:id});assert.equal(accepted.body.tasks[0].assignee,b);
 assert.equal((await f.change(a,{operation:'withdraw-task-offer',taskId:id},response.body.revision)).status,409);
 assert.equal((await f.change(a,{operation:'complete-task',taskId:id})).status,404);
 assert.equal((await f.change(c,{operation:'complete-task',taskId:id})).status,404);
 assert.equal((await f.change(b,{operation:'complete-task',taskId:id})).body.tasks[0].status,'done');
 assert.equal((await f.read(a)).plan,null);assert.deepEqual(f.sends,[]);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM records WHERE kind<>'coordination-group'").get()?.n,0);
});
test('declining and withdrawing release invitations; leaving or revocation cannot restore previous ownership on rejoin',async t=>{
 const f=await setup(t);await f.invite(b);await f.join(b);
 const made=await f.change(a,{operation:'add-task',title:'Draft agenda',participant:b}),id=made.body.tasks[0].id;
 const declined=await f.change(b,{operation:'decline-task',taskId:id});assert.equal(declined.body.tasks[0].ownership.state,'declined');
 await f.change(a,{operation:'offer-task',taskId:id,participant:b});
 const withdrew=await f.change(a,{operation:'withdraw-task-offer',taskId:id});assert.equal(withdrew.body.tasks[0].ownership.state,'unassigned');
 await f.change(b,{operation:'offer-task',taskId:id,participant:a});await f.change(b,{operation:'leave'});
 assert.equal((await f.read(a)).tasks[0].ownership.state,'unassigned');
 assert.equal((await f.change(a,{operation:'accept-task',taskId:id})).status,404);
 await f.invite(b);await f.join(b);await f.change(a,{operation:'offer-task',taskId:id,participant:b});
 const accepted=await f.change(b,{operation:'accept-task',taskId:id});await f.change(a,{operation:'revoke',participant:b});
 assert.equal((await f.change(b,{operation:'complete-task',taskId:id},accepted.body.revision)).status,404);
 const released=(await f.read(a)).tasks[0];assert.equal(released.assignee,null);assert.equal(released.ownership.state,'unassigned');
 await f.invite(b);await f.join(b);assert.equal((await f.change(b,{operation:'complete-task',taskId:id})).status,404);
 assert.equal((await f.change(a,{operation:'offer-task',taskId:id,participant:a})).body.tasks[0].assignee,a);
 assert.equal((await f.change(a,{operation:'complete-task',taskId:id})).body.tasks[0].status,'done');
 assert.deepEqual(f.sends,[]);
});
test('concurrent accept and withdraw share one revision; historic self-tasks retain their original owner control',async t=>{
 const f=await setup(t);await f.invite(b);await f.join(b);
 const made=await f.change(a,{operation:'add-task',title:'Lab notes',participant:b}),taskId=made.body.tasks[0].id;
 const raced=await Promise.all([f.change(a,{operation:'withdraw-task-offer',taskId},made.body.revision),f.change(b,{operation:'accept-task',taskId},made.body.revision)]);
 assert.deepEqual(raced.map(r=>r.status).sort(),[200,409]);
 const legacy={id:'legacy-id',title:'Archived board task',assignee:b,status:'open'};
 f.sqlite.prepare("UPDATE records SET data=json_insert(data,'$.tasks[#]',json(?)) WHERE id=?").run(JSON.stringify(legacy),f.created.id);
 assert.equal((await f.change(a,{operation:'complete-task',taskId:legacy.id})).body.tasks.at(-1).status,'done');
 const own=await f.change(b,{operation:'add-task',title:'Prepare my questions'});
 assert.equal(own.body.tasks.at(-1).assignee,b);assert.equal((await f.change(a,{operation:'complete-task',taskId:own.body.tasks.at(-1).id})).status,404);
});
test('reviewed tasks preserve an agreed plan, availability and notice inboxes; pending invitations retire with a revoked recipient',async t=>{
 const f=await setup(t);await f.invite(b);await f.join(b);
 const start=Math.ceil(Date.now()/60_000)*60_000+86_400_000,end=start+2*3_600_000;
 for(const who of [a,b]){await f.change(who,{operation:'share-availability',start,end});await f.change(who,{operation:'set-plan-notices',enabled:true});}
 const proposed=await f.change(a,{operation:'propose-plan',title:'Study hour',start,end:start+3_600_000});const planId=proposed.body.plan.id;
 for(const who of [a,b])await f.change(who,{operation:'accept-plan',planId});
 const before=await f.read(b);assert.equal(before.plan.agreed,true);
 const invited=await f.change(a,{operation:'add-task',title:'Choose examples',participant:b});const taskId=invited.body.tasks[0].id;
 const after=await f.read(b);assert.deepEqual(after.plan,before.plan);assert.deepEqual(after.overlap,before.overlap);assert.deepEqual(after.notices,before.notices);
 await f.change(a,{operation:'revoke',participant:b});assert.equal((await f.read(a)).tasks[0].ownership.state,'unassigned');
 await f.invite(b);await f.join(b);assert.equal((await f.change(b,{operation:'accept-task',taskId},invited.body.revision)).status,409);
 assert.equal((await f.change(b,{operation:'accept-task',taskId})).status,404);assert.deepEqual(f.sends,[]);
});
test('reviewed and personal tasks share the existing forty-task limit',async t=>{
 const f=await setup(t);await f.invite(b);await f.join(b);
 for(let i=0;i<40;i++)assert.equal((await f.change(a,{operation:'add-task',title:'Practice '+(i+1),participant:i%2?a:b})).status,200);
 assert.equal((await f.change(b,{operation:'add-task',title:'Another entry',participant:a})).status,409);
 assert.equal((await f.read(a)).tasks.length,40);
});
