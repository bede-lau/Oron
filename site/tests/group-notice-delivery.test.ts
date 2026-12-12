import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {Data} from '../lib/oron/store.ts';

const a='student-a',b='student-b',owner='private-owner',path='/api/group-coordination';
const noon=Date.parse('2027-01-11T12:00:00Z'),hour=3600_000;
async function signedWake(){
 const secret='fixture-only-signed-group-service-secret';
 Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
 const {POST}=await import('../app/api/[...path]/route.ts');
 const {signSchedulerRequest}=await import('../lib/oron/scheduler-ingress.ts');
 const timestamp=String(noon/1000),nonce=crypto.randomUUID().replaceAll('-',''),signature=await signSchedulerRequest(secret,timestamp,nonce);
 const req=()=>new Request('https://fixture.example/api/scheduler/tick',{method:'POST',headers:{'content-type':'application/json','x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:'Oron-HMAC '+signature},body:'{}'});
 return ()=>POST(req());
}
async function fixture(){
 const f=await studentTelegramFixture();
 Object.assign(env,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify([a,b]),STUDENT_GROUP_TELEGRAM_PARTICIPANTS:JSON.stringify([a,b])});
 const {tickGroupNotices,groupNoticeMessage}=await import('../lib/oron/group-notice-delivery.ts');
 await f.link(a,101);await f.link(b,202);
 const response=await f.request(a,path,'POST',{title:'Private project group'});
 assert.equal(response.status,201);
 const group=await response.json() as Data,url=path+'/'+group.id;
 async function get(actor:string){return await (await f.request(actor,url)).json() as Data;}
 async function post(actor:string,data:Data,status=200){
  const r=await f.request(actor,url,'POST',{revision:(await get(actor)).revision,...data});
  const body=await r.json() as Data;assert.equal(r.status,status,JSON.stringify(body));return body;
 }
 await post(a,{operation:'invite',participant:b});await post(b,{operation:'join'});
 for(const actor of [a,b]){
  await post(actor,{operation:'share-availability',start:noon+48*hour,end:noon+54*hour});
  await post(actor,{operation:'set-plan-notices',enabled:true});
 }
 const enable=async(actor:string)=>post(actor,{operation:'set-telegram-notices',enabled:true,binding:(await get(actor)).telegramDestination.version});
 const propose=()=>post(a,{operation:'propose-plan',title:'Sensitive revision topic',start:noon+49*hour,end:noon+50*hour});
 const tick=(now=noon)=>tickGroupNotices(owner,now);
 const receipts=()=>f.sqlite.prepare("SELECT data FROM records WHERE kind IN ('student-group-notice-delivery','student-group-notice-pending')").all().map(r=>JSON.parse(String(r.data)) as Data);
 return {...f,get,post,enable,propose,tick,receipts,group,groupNoticeMessage};
}
test('losing a joined member’s pilot admission prevents a queued Telegram notice',async t=>{
 t.mock.method(Date,'now',()=>noon);
 const f=await fixture();t.after(f.close);
 await f.enable(b);
 await f.propose();
 assert.equal(f.receipts()[0].status,'queued');
 Object.assign(env,{GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify([b])});
 assert.equal((await f.get(b)).pilotPaused,true);
 await f.tick();
 assert.equal(f.receipts()[0].status,'cancelled');
 Object.assign(env,{GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify([a,b])});
 await f.tick();
 assert.deepEqual(f.sends,[]);
});

test('independent students opt in, receive only their own generic alerts via signed scheduler, and replay sends nothing',async t=>{
 t.mock.method(Date,'now',()=>noon);
 const f=await fixture();t.after(f.close);
 await f.post(a,{operation:'set-telegram-notices',enabled:true,actor:b},400);
 await f.post(b,{operation:'set-telegram-notices',enabled:true,binding:'stale-private-chat'},409);
 await f.enable(b);const plan=(await f.propose()).plan;
 assert.equal(f.receipts().length,1);assert.equal((await f.get(b)).notices[0].delivery,'queued');
 assert.ok(!JSON.stringify((await f.get(a)).members).includes('telegram'));
 const wake=await signedWake();assert.equal((await wake()).status,200);assert.equal((await wake()).status,401);
 assert.deepEqual(f.sends,[{chatId:'202',text:f.groupNoticeMessage}]);
 assert.equal((await f.get(b)).notices[0].delivery,'sent');assert.ok(f.receipts()[0].messageId);
 await f.post(b,{operation:'accept-plan',planId:plan.id});assert.equal(f.receipts().length,1);
 await f.enable(a);await f.post(b,{operation:'withdraw-plan-vote',planId:plan.id});
 await Promise.all([f.tick(),f.tick()]);await f.tick();assert.deepEqual(f.sends.map(s=>s.chatId),['202','101']);
 assert.ok(f.sends.every(s=>s.text===f.groupNoticeMessage));
});
test('signed upgrade wake keeps a legacy proposal alert but cancels unverifiable agreement and withdrawal; a fresh response delivers once',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);
 await f.enable(b);const plan=(await f.propose()).plan;
 await f.enable(a);await f.post(a,{operation:'accept-plan',planId:plan.id});await f.post(b,{operation:'accept-plan',planId:plan.id});
 await f.post(a,{operation:'withdraw-plan-vote',planId:plan.id});
 f.sqlite.prepare("UPDATE records SET data=json_remove(data,'$.plan.latestResponseNotice','$.plan.unavailableBy') WHERE id=?").run(f.group.id);
 const before=await f.get(b);assert.equal(before.plan.myResponse,'accepted');assert.equal(before.plan.agreed,false);
 assert.equal(before.notices.find((n:Data)=>n.kind==='vote-withdrawn').delivery,'queued');
 assert.equal((await f.get(a)).notices.find((n:Data)=>n.kind==='agreed').delivery,'queued');
 async function tick(){const wake=await signedWake();assert.equal((await wake()).status,200);}
 await tick();
 assert.deepEqual(f.sends,[{chatId:'202',text:f.groupNoticeMessage}]);
 assert.deepEqual(f.receipts().map(r=>r.status).sort(),['cancelled','cancelled','cancelled','sent']);
 const current=await f.post(a,{operation:'unavailable-plan',planId:plan.id});
 assert.equal(current.plan.unavailableCount,1);await tick();await tick();
 assert.deepEqual(f.sends.map(s=>s.chatId),['202','202']);
 assert.equal((await f.get(b)).notices.find((n:Data)=>n.kind==='response-changed').delivery,'sent');
});
test('legacy accepted votes survive; an unavailable answer supersedes a queued agreement and shares only a generic private prompt',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);
 const id=(await f.propose()).plan.id,accept={operation:'accept-plan',planId:id},decline={operation:'unavailable-plan',planId:id};
 await f.post(a,accept);
 f.sqlite.prepare("UPDATE records SET data=json_remove(data,'$.plan.unavailableBy','$.plan.latestResponseNotice') WHERE id=?").run(f.group.id);
 assert.equal((await f.get(a)).plan.myResponse,'accepted');assert.equal((await f.get(b)).plan.myResponse,'unanswered');
 await f.enable(a);await f.enable(b);await f.post(b,accept);
 const stale=(await f.get(a)).revision;await f.post(a,decline);await f.post(a,decline);
 await f.post(b,{operation:'export-plan',planId:id,revision:stale},409);await f.tick();await f.tick();
 assert.deepEqual(f.sends.map(s=>[s.chatId,s.text]),[['202',f.groupNoticeMessage]]);
 assert.deepEqual(f.receipts().map(r=>r.status).sort(),['cancelled','sent']);
 assert.equal((await f.get(b)).notices[0].kind,'response-changed');
 assert.equal((await f.get(b)).plan.unavailableCount,1);assert.equal((await f.get(b)).plan.myResponse,'accepted');
 const left=await f.post(b,{operation:'leave'});assert.equal(left.access,'left');assert.equal((await f.get(a)).plan,null);
 assert.equal((await f.request(b,path+'/'+f.group.id)).status,404);
});

test('the default-off group preview gates both response controls and an already queued alert',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);
 const proposal=await f.propose();await f.enable(b);await f.post(a,{operation:'unavailable-plan',planId:proposal.plan.id});
 Object.assign(env,{GROUP_COORDINATION_PREVIEW:undefined});
 const url=path+'/'+f.group.id;
 assert.equal((await f.request(b,url)).status,404);
 assert.equal((await f.request(b,url,'POST',{operation:'accept-plan',planId:proposal.plan.id,revision:proposal.revision})).status,404);
 assert.deepEqual(await f.tick(),{checked:0});assert.equal(f.sends.length,0);
});

test('a response racing a reschedule belongs only to the exact previously reviewed revision',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);
 const proposal=await f.propose(),plan=proposal.plan,url=path+'/'+f.group.id;
 const reschedule={operation:'reschedule-plan',planId:plan.id,start:plan.start+60000,end:plan.end};
 const [decline,moved]=await Promise.all([
  f.request(b,url,'POST',{operation:'unavailable-plan',planId:plan.id,revision:proposal.revision}),
  f.request(a,url,'POST',{...reschedule,revision:proposal.revision}),
 ]);
 assert.deepEqual([decline.status,moved.status].sort(),[200,409]);
 let current=await f.get(a);
 if(current.plan.id===plan.id){assert.equal(current.plan.unavailableCount,1);current=await f.post(a,reschedule);}
 assert.equal(current.plan.unavailableCount,0);assert.equal(current.plan.awaitingCount,2);
 await f.post(b,{operation:'unavailable-plan',planId:plan.id},409);
});

for(const action of ['reschedule','revoke','expired','expiry during final authorization'] as const)test('queued unavailable response is withheld after '+action,async t=>{
 let now=noon;t.mock.method(Date,'now',()=>now);const f=await fixture();t.after(f.close);
 const plan=(await f.propose()).plan;await f.enable(b);await f.post(a,{operation:'unavailable-plan',planId:plan.id});
 if(action==='reschedule'){
  const moved=await f.post(a,{operation:'reschedule-plan',planId:plan.id,start:plan.start+60000,end:plan.end});
  assert.notEqual(moved.plan.id,plan.id);assert.equal(moved.plan.unavailableCount,0);assert.equal(moved.plan.awaitingCount,2);
  await f.post(b,{operation:'accept-plan',planId:plan.id},409);
 }else if(action==='revoke'){await f.post(a,{operation:'revoke',participant:b});}
 else if(action==='expiry during final authorization'){
  now=plan.start-1;
  f.onNext('SELECT 1 AS ok FROM records WHERE id=? AND owner=? AND kind=? AND data=?',()=>{now=plan.start;});
 }else now=plan.start;
 await f.tick(now);await f.tick(now);assert.ok(f.receipts().some(r=>r.status==='cancelled'));
 assert.equal(f.sends.length,action==='reschedule'?1:0);
});

test('quiet hours defer, preference edits release, and membership removal between claim and dispatch withholds the alert',async t=>{
 const now=noon+11*hour;t.mock.method(Date,'now',()=>now);
 const f=await fixture();t.after(f.close);
 await f.enable(b);const plan=(await f.propose()).plan;await f.tick(now);
 assert.equal((await f.get(b)).notices[0].delivery,'deferred');assert.equal(f.sends.length,0);
 const pref=await f.request(b,'/api/student-workspace/notification-preferences','POST',{grantVersion:null,version:null,timeZone:'America/New_York',quietHours:{start:'22:00',end:'07:00'}});
 assert.equal(pref.status,200);await f.tick(now);
 assert.equal((await f.get(b)).notices[0].delivery,'sent');assert.equal(f.sends.length,1);
 await f.post(a,{operation:'accept-plan',planId:plan.id});
 f.onNext('SELECT 1 AS ok FROM records WHERE id=? AND owner=? AND kind=? AND data=?',()=>{
  const before=f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(f.group.id)!;
  const g=JSON.parse(String(before.data));g.members.find((m:Data)=>m.actor===b).state='revoked';
  f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(g),f.group.id);
 });
 await f.tick(now);await f.tick(now);assert.equal(f.sends.length,1);assert.ok(f.receipts().some(r=>r.status==='cancelled'));
 assert.equal((await f.request(b,path+'/'+f.group.id)).status,404);
});
for(const change of ['unlink/relink','disable board','clear','student revoked','lost receipt','provider rejected'] as const){
 test('group delivery handles '+change+' without rerouting or replaying',async t=>{
  t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);await f.enable(b);await f.propose();
  if(change==='unlink/relink'){await f.channel(b,{operation:'unlink',version:(await f.channel(b)).data.version});await f.link(b,303);}
  else if(change==='disable board')await f.post(b,{operation:'set-plan-notices',enabled:false});
  else if(change==='clear')await f.post(b,{operation:'clear-plan-notices'});
  else if(change==='student revoked')assert.equal((await f.request(owner,'/api/student-workspace-access','POST',{actor:b,active:false,generation:null})).status,200);
  else if(change==='lost receipt')f.respond(()=>{throw new Error('connection lost');});
  else f.respond(()=>Response.json({ok:false,error_code:403,description:'fixture rejection'},{status:403}));
  await f.tick();await f.tick();
  const status=change==='lost receipt'?'uncertain':change==='provider rejected'?'failed':'cancelled';
  assert.equal(f.receipts()[0].status,status);assert.equal(f.sends.length,['uncertain','failed'].includes(status)?1:0);
  assert.ok(f.sends.every(s=>s.chatId==='202'));
 });
}

test('the signed worker processes eight at most and only still-visible notices; receipts expire without touching other records',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);
 await f.enable(b);let plan=(await f.propose()).plan;
 for(let i=0;i<12;i++){
  const start=noon+(i%2?49:50)*hour;
  plan=(await f.post(a,{operation:'reschedule-plan',planId:plan.id,start,end:start+1800000})).plan;
 }
 assert.equal((await f.get(b)).notices.length,12);
 assert.equal((await f.tick()).checked,8);assert.ok(f.sends.length<=8);
 assert.equal((await f.tick()).checked,5);
 assert.equal(f.sends.length,1,'only the latest current plan time is eligible');assert.equal(f.receipts().filter(r=>r.status==='cancelled').length,12);
 await f.tick(noon+15*24*hour);assert.equal(f.receipts().length,0);
 assert.equal((await f.get(b)).access,'member');
});

test('expired or cleared opt-in cannot resume when a member re-enables Telegram',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);await f.enable(b);
 const plan=(await f.propose()).plan;
 await f.post(b,{operation:'set-telegram-notices',enabled:false});await f.enable(b);
 await f.tick();assert.equal(f.sends.length,0);
 await f.post(a,{operation:'accept-plan',planId:plan.id});await f.tick(noon+8*24*hour);
 assert.equal(f.sends.length,0);assert.ok(f.receipts().every(r=>r.status==='cancelled'));
});

test('removing a plan window cancels obsolete queued proposals and delivers the withdrawal',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);await f.enable(b);
 const plan=(await f.propose()).plan;await f.post(a,{operation:'reschedule-plan',planId:plan.id,start:noon+50*hour,end:noon+51*hour});assert.equal(f.receipts().length,2);const lost=await f.post(a,{operation:'withdraw-availability-window',start:noon+48*hour,end:noon+54*hour});
 assert.equal(lost.plan,null);assert.equal(f.receipts().length,3);await f.tick();await f.tick();
 assert.deepEqual(f.receipts().map(r=>r.status).sort(),['cancelled','cancelled','sent']);assert.deepEqual(f.sends,[{chatId:'202',text:f.groupNoticeMessage}]);
 const notices=(await f.get(b)).notices;assert.equal(notices.find((n:Data)=>n.kind==='proposed').delivery,'cancelled');assert.equal(notices.find((n:Data)=>n.kind==='time-changed').delivery,'cancelled');assert.equal(notices.find((n:Data)=>n.kind==='withdrawn').delivery,'sent');
});

test('explicitly withdrawing a plan cancels the queued proposal alert and delivers only the withdrawal',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);await f.enable(b);
 const plan=(await f.propose()).plan;
 await f.post(a,{operation:'withdraw-plan',planId:plan.id});
 assert.equal(f.receipts().length,2);
 await f.tick();
 assert.deepEqual(f.receipts().map(r=>r.status).sort(),['cancelled','sent']);
 assert.deepEqual(f.sends,[{chatId:'202',text:f.groupNoticeMessage}]);
 const notices=(await f.get(b)).notices;
 assert.equal(notices.find((n:Data)=>n.kind==='proposed').delivery,'cancelled');
 assert.equal(notices.find((n:Data)=>n.kind==='withdrawn').delivery,'sent');
});

test('rescheduling before delivery cancels the old proposal and delivers only the current time change',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);await f.enable(b);
 const original=(await f.propose()).plan;
 const changed=await f.post(a,{operation:'reschedule-plan',planId:original.id,start:original.start+hour,end:original.end+hour});
 assert.notEqual(changed.plan.id,original.id);
 await f.tick();
 assert.deepEqual(f.receipts().map(r=>r.status).sort(),['cancelled','sent']);
 assert.deepEqual(f.sends,[{chatId:'202',text:f.groupNoticeMessage}]);
 const notices=(await f.get(b)).notices;
 assert.equal(notices.find((n:Data)=>n.kind==='proposed').delivery,'cancelled');
 assert.equal(notices.find((n:Data)=>n.kind==='time-changed').delivery,'sent');
});

test('a plan alert expires when the start passes before the scheduler claims it',async t=>{
 let now=noon;t.mock.method(Date,'now',()=>now);const f=await fixture();t.after(f.close);await f.enable(b);
 const plan=(await f.propose()).plan;now=plan.start;
 await f.tick(now);
 assert.deepEqual(f.receipts().map(r=>r.status),['cancelled']);
 assert.deepEqual(f.sends,[]);
});

test('a plan alert whose start passes after claim is withheld before Telegram dispatch',async t=>{
 let now=noon;t.mock.method(Date,'now',()=>now);const f=await fixture();t.after(f.close);await f.enable(b);
 const plan=(await f.propose()).plan;
 f.onNext('SELECT 1 AS ok FROM records WHERE id=? AND owner=? AND kind=? AND data=?',()=>{now=plan.start;});
 await f.tick(noon);
 assert.deepEqual(f.sends,[]);
 await f.tick(plan.start);
 assert.deepEqual(f.receipts().map(r=>r.status),['cancelled']);
});

test('window withdrawal preserves previously sent and uncertain delivery receipts',async t=>{
 t.mock.method(Date,'now',()=>noon);const f=await fixture();t.after(f.close);await f.enable(b);
 const plan=(await f.propose()).plan;await f.tick();assert.equal(f.receipts()[0].status,'sent');
 await f.post(a,{operation:'reschedule-plan',planId:plan.id,start:noon+50*hour,end:noon+51*hour});f.respond(()=>{throw Error('Synthetic lost receipt');});await f.tick();
 assert.deepEqual(f.receipts().map(r=>r.status).sort(),['sent','uncertain']);
 await f.post(a,{operation:'withdraw-availability-window',start:noon+48*hour,end:noon+54*hour});f.respond(undefined);await f.tick();
 assert.deepEqual(f.receipts().map(r=>r.status).sort(),['sent','sent','uncertain']);assert.equal(f.sends.length,3);
});

test('a mixed board sends only separately opted-in generic notices and fences a revoked invitation grant at send time',async t=>{
 t.mock.method(Date,'now',()=>noon);
 const f=await fixture();t.after(f.close);
 const invited='dynamic-group-recipient';
 const issue=await f.request(owner,'/api/student-invitations','POST',{operation:'create',email:invited+'@example.test'});
 assert.equal(issue.status,200);
 const {code}=await issue.json() as {code:string};
 const joined=await f.request(invited,'/api/student-workspace/invitation','POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
 assert.equal(joined.status,200);
 await f.post(a,{operation:'invite',participant:invited});await f.post(invited,{operation:'join'});
 await f.post(invited,{operation:'share-availability',start:noon+48*hour,end:noon+54*hour});
 await f.link(invited,303);
 await f.post(invited,{operation:'set-plan-notices',enabled:true});
 assert.equal((await f.get(invited)).telegramEligible,false);
 await f.post(invited,{operation:'set-telegram-notices',enabled:true,binding:'unavailable'},404);
 Object.assign(env,{STUDENT_GROUP_TELEGRAM_PARTICIPANTS:JSON.stringify([a,b,invited])});
 assert.equal((await f.get(invited)).telegramEnabled,false);
 await f.enable(invited);await f.enable(b);
 const plan=(await f.propose()).plan;
 const wake=await signedWake();assert.equal((await wake()).status,200);
 assert.deepEqual(f.sends.map(message=>message.chatId).sort(),['202','303']);
 assert.ok(f.sends.every(message=>message.text===f.groupNoticeMessage));
 assert.equal((await (await signedWake())()).status,200);assert.equal(f.sends.length,2);
 assert.doesNotMatch(JSON.stringify((await f.get(a)).members),/student-journal:|invitation|generation/);

 await f.post(a,{operation:'accept-plan',planId:plan.id});
 const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
 const access=await studentWorkspace(invited);assert.equal(access.mode,'student');
 f.onNext('SELECT 1 AS ok FROM records WHERE id=? AND owner=? AND kind=? AND data=?',()=>{
  f.sqlite.prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
   .run('student-workspace-access:'+access.grant.scope,'revoked:'+crypto.randomUUID(),noon);
 });
 assert.equal((await (await signedWake())()).status,200);
 assert.equal((await (await signedWake())()).status,200);
 assert.equal(f.sends.length,2,'neither recipient receives a queued notice for a paused board');
 assert.equal((await f.request(invited,path+'/'+f.group.id)).status,404);
 assert.equal((await f.get(a)).pilotPaused,true);
});

// Historical property for 8d9aaa7d. The same rules apply after several plan revisions.
for (const revisions of [1, 2, 3]) {
 for (const deliveryOffset of [-1, 0, 1]) {
  test(`Current group notice after ${revisions} revisions at start offset ${deliveryOffset}`, async t => {
   let now = noon;
   t.mock.method(Date, 'now', () => now);
   const f = await fixture();
   t.after(f.close);
   await f.enable(b);
   let plan = (await f.propose()).plan;
   for (let index = 0; index < revisions; index++) {
    const prior = plan;
    plan = (await f.post(a, {
     operation: 'reschedule-plan', planId: prior.id, start: prior.start + hour, end: prior.end + hour,
    })).plan;
    assert.notEqual(plan.id, prior.id);
   }
   assert.equal(f.receipts().length, revisions + 1);

   now = plan.start + deliveryOffset;
   await f.tick(now);
   const expected = deliveryOffset < 0 ? 'sent' : 'cancelled';
   const notices = (await f.get(b)).notices.filter((notice: Data) => ['proposed', 'time-changed'].includes(notice.kind));
   assert.equal(notices.length, revisions + 1);
   const current = notices.find((notice: Data) => notice.planId === plan.id);
   assert.ok(current);
   assert.equal(current.delivery, expected);
   const earlier = notices.filter((notice: Data) => notice.id !== current.id);
   assert.deepEqual(earlier.map((notice: Data) => notice.delivery), Array(revisions).fill('cancelled'));
   const sends = expected === 'sent' ? [{ chatId: '202', text: f.groupNoticeMessage }] : [];
   assert.deepEqual(f.sends, sends);
   await f.tick(now + 1);
   assert.deepEqual(f.sends, sends);
  });
 }
}

for(const proof of ['missing','explicit null'] as const)test('historical group response delivery requires current proof: '+proof,async t=>{
 t.mock.method(Date,'now',()=>noon);
 const f=await fixture();t.after(f.close);
 await f.enable(b);const plan=(await f.propose()).plan;
 await f.enable(a);
 await f.post(a,{operation:'accept-plan',planId:plan.id});
 await f.post(b,{operation:'accept-plan',planId:plan.id});
 await f.post(a,{operation:'withdraw-plan-vote',planId:plan.id});
 const update=proof==='missing'?"json_remove(data,'$.plan.latestResponseNotice','$.plan.unavailableBy')":
  "json_set(json_remove(data,'$.plan.unavailableBy'),'$.plan.latestResponseNotice',NULL)";
 f.sqlite.prepare('UPDATE records SET data='+update+' WHERE id=?').run(f.group.id);
 await f.tick();await f.tick();
 assert.deepEqual(f.sends,[{chatId:'202',text:f.groupNoticeMessage}]);
});
