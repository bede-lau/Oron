import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {Data} from '../lib/oron/store.ts';

async function setup(t:{after:(f:()=>void)=>void}){
 const f=await studentTelegramFixture();t.after(f.close);Object.assign(env,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify([a,b,c])});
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
test('an assignee shares one completion note with joined members and can withdraw it without reopening the task',async t=>{
 const f=await setup(t);await f.invite(b);await f.join(b);await f.invite(c);
 const opened=await f.change(a,{operation:'add-task',title:'Share lab handoff',participant:b});
 const taskId=opened.body.tasks[0].id;
 const accepted=await f.change(b,{operation:'accept-task',taskId});
 const complete={operation:'complete-task',taskId};
 assert.equal((await f.change(a,{...complete,completionNote:'Owner cannot take credit'})).status,404);
 assert.equal((await f.change(b,{...complete,completion:{by:a}})).status,400);
 assert.equal((await f.change(b,{operation:'release-task',taskId,completionNote:'Wrong action'})).status,400);
 for(const completionNote of [42,null,'x'.repeat(241),'Two\nlines','\nHeading','Hidden\u202e direction','access token: fixture-0042']){
  assert.equal((await f.change(b,{...complete,completionNote})).status,400);
 }
 assert.equal((await f.read(a)).revision,accepted.body.revision);
 const note='The checked figures are in the lab notebook.';
 const completed=await f.change(b,{...complete,completionNote:' '+note+' '});
 assert.equal(completed.status,200);
 assert.deepEqual(completed.body.tasks[0].completion,{by:b,note});
 assert.equal(completed.body.tasks[0].status,'done');
 assert.deepEqual((await f.read(a)).tasks[0],completed.body.tasks[0]);
 assert.equal((await f.read(c)).tasks,undefined);
 const unauthorized=await f.request('outsider',f.path);assert.equal(unauthorized.status,404);
 assert.doesNotMatch(await unauthorized.text(),/lab notebook/);
 assert.equal((await f.change(b,{...complete,completionNote:'Overwrite'},accepted.body.revision)).status,409);
 assert.equal((await f.change(b,{...complete,completionNote:'Overwrite'})).status,404);
 const withdraw={operation:'withdraw-task-completion-note',taskId};
 assert.equal((await f.change(a,withdraw)).status,404);
 const ready=(await f.read(b)).revision;
 const overlap=await Promise.all([f.change(b,withdraw,ready),f.change(b,withdraw,ready)]);
 assert.equal(overlap.filter(result=>result.status===200).length,1);
 assert.ok(overlap.every(result=>[200,404,409].includes(result.status)));
 const final=(await f.read(a)).tasks[0];
 assert.equal(final.status,'done');assert.deepEqual(final.completion,{by:b});
 assert.doesNotMatch(JSON.stringify(final),/lab notebook/);
 assert.deepEqual(f.sends,[]);
});

test('leaving and revocation remove completion attribution and note while retaining the task result',async t=>{
 const f=await setup(t);
 for(const mode of ['leave','revoke']){
  await f.invite(b);await f.join(b);
  const opened=await f.change(a,{operation:'add-task',title:'Lab handoff '+mode,participant:b});
  const taskId=opened.body.tasks.at(-1).id;
  await f.change(b,{operation:'accept-task',taskId});
  const note='Peer-only handoff '+mode;
  const completed=await f.change(b,{operation:'complete-task',taskId,completionNote:note});
  assert.deepEqual(completed.body.tasks.find((task:Data)=>task.id===taskId).completion,{by:b,note});
  const transition=mode==='leave'?await f.change(b,{operation:'leave'}):await f.change(a,{operation:'revoke',participant:b});
  assert.equal(transition.status,200);
  const own=(await f.read(a)).tasks.find((task:Data)=>task.id===taskId);
  assert.equal(own.status,'done');assert.equal(own.assignee,null);assert.equal(own.completion,undefined);
  const lost=await f.request(b,f.path);assert.equal(lost.status,404);assert.ok(!(await lost.text()).includes(note));
  const stored=f.sqlite.prepare("SELECT data FROM records WHERE id=?").get(f.created.id);
  assert.ok(!String(stored?.data).includes(note),'retiring a membership removes the note from saved board data');
 }
 assert.deepEqual(f.sends,[]);
});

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
 const completed=(await f.change(b,{operation:'complete-task',taskId:id,completionNote:'   '})).body.tasks[0];
 assert.equal(completed.status,'done');assert.deepEqual(completed.completion,{by:b});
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

test('an assignee can relinquish an open task without leaving or changing the group plan',async t=>{
 const f=await setup(t);await f.invite(b);await f.join(b);await f.invite(c);await f.join(c);
 const start=Math.ceil(Date.now()/60_000)*60_000+86_400_000,end=start+3_600_000;
 for(const who of [a,b,c]){await f.change(who,{operation:'share-availability',start,end});await f.change(who,{operation:'set-plan-notices',enabled:true});}
 const proposed=await f.change(a,{operation:'propose-plan',title:'Study',start,end});const planId=proposed.body.plan.id;
 for(const who of [a,b,c])await f.change(who,{operation:'accept-plan',planId});
 const made=await f.change(a,{operation:'add-task',title:'Prepare notes',participant:b}),taskId=made.body.tasks[0].id;
 const accepted=await f.change(b,{operation:'accept-task',taskId});const before=await f.read(b);
 const released=await f.change(b,{operation:'release-task',taskId});assert.equal(released.status,200);
 assert.equal(released.body.tasks[0].status,'open');assert.equal(released.body.tasks[0].assignee,null);assert.deepEqual(released.body.tasks[0].ownership,{state:'unassigned'});
 assert.deepEqual(released.body.plan,before.plan);assert.deepEqual(released.body.overlap,before.overlap);assert.deepEqual(released.body.notices,before.notices);
 assert.equal(released.body.members.find((m:Data)=>m.actor===b).state,'joined');assert.notEqual(released.body.revision,accepted.body.revision);
 assert.equal((await f.change(a,{operation:'offer-task',taskId,participant:b})).status,200);assert.equal((await f.change(b,{operation:'accept-task',taskId})).body.tasks[0].assignee,b);
 for(const who of [a,c,'outsider'])assert.equal((await f.change(who,{operation:'release-task',taskId},(await f.read(b)).revision)).status,404);
 assert.equal((await f.change(null,{operation:'release-task',taskId},(await f.read(b)).revision)).status,401);
 assert.equal((await f.change(b,{operation:'release-task',taskId,actor:a})).status,400);
 assert.equal((await f.change(b,{operation:'release-task',taskId},accepted.body.revision)).status,409);
 const rev=(await f.read(b)).revision;const raced=await Promise.all([f.change(b,{operation:'release-task',taskId},rev),f.change(b,{operation:'complete-task',taskId},rev)]);
 assert.deepEqual(raced.map(r=>r.status).sort(),[200,409]);const after=(await f.read(b)).tasks[0];
 if(after.status==='done')assert.equal((await f.change(b,{operation:'release-task',taskId})).status,404);
 else {assert.equal(after.assignee,null);assert.equal(after.ownership.state,'unassigned');}
 const completed=await f.change(b,{operation:'add-task',title:'Finished task'}),completedId=completed.body.tasks.at(-1).id;
 assert.equal((await f.change(b,{operation:'complete-task',taskId:completedId})).status,200);
 assert.equal((await f.change(b,{operation:'release-task',taskId:completedId})).status,404);
 assert.deepEqual(f.sends,[]);
});

test('legacy assigned open tasks may be relinquished only by their assigned joined member',async t=>{
 const f=await setup(t);await f.invite(b);await f.join(b);
 const legacy={id:'legacy-release',title:'Historical task',assignee:b,status:'open'};
 f.sqlite.prepare("UPDATE records SET data=json_insert(data,'$.tasks[#]',json(?)) WHERE id=?").run(JSON.stringify(legacy),f.created.id);
 assert.equal((await f.change(a,{operation:'release-task',taskId:legacy.id})).status,404);
 const result=await f.change(b,{operation:'release-task',taskId:legacy.id});assert.equal(result.status,200);assert.equal(result.body.tasks[0].assignee,null);assert.equal(result.body.tasks[0].ownership.state,'unassigned');
 const own=await f.change(a,{operation:'add-task',title:'Owner task'}),ownId=own.body.tasks.at(-1).id;const ownerRelease=await f.change(a,{operation:'release-task',taskId:ownId});assert.equal(ownerRelease.status,200);assert.equal(ownerRelease.body.tasks.at(-1).assignee,null);
});
