import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {Data} from '../lib/oron/store.ts';

const a='student-a',b='student-b',owner='private-owner',path='/api/group-coordination';
const noon=Date.parse('2027-01-11T12:00:00Z'),hour=3600_000;
async function fixture(){
 const f=await studentTelegramFixture();
 Object.assign(env,{GROUP_COORDINATION_PREVIEW:'true',STUDENT_GROUP_TELEGRAM_PARTICIPANTS:JSON.stringify([a,b])});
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
test('independent students opt in, receive only their own generic alerts via signed scheduler, and replay sends nothing',async t=>{
 t.mock.method(Date,'now',()=>noon);
 const f=await fixture();t.after(f.close);
 await f.post(a,{operation:'set-telegram-notices',enabled:true,actor:b},400);
 await f.post(b,{operation:'set-telegram-notices',enabled:true,binding:'stale-private-chat'},409);
 await f.enable(b);const plan=(await f.propose()).plan;
 assert.equal(f.receipts().length,1);assert.equal((await f.get(b)).notices[0].delivery,'queued');
 assert.ok(!JSON.stringify((await f.get(a)).members).includes('telegram'));
 const secret='fixture-only-signed-group-service-secret';
 Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
 const {POST}=await import('../app/api/[...path]/route.ts');
 const {signSchedulerRequest}=await import('../lib/oron/scheduler-ingress.ts');
 const timestamp=String(noon/1000),nonce=crypto.randomUUID().replaceAll('-',''),signature=await signSchedulerRequest(secret,timestamp,nonce);
 const req=()=>new Request('https://fixture.example/api/scheduler/tick',{method:'POST',headers:{'content-type':'application/json','x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:'Oron-HMAC '+signature},body:'{}'});
 assert.equal((await POST(req())).status,200);assert.equal((await POST(req())).status,401);
 assert.deepEqual(f.sends,[{chatId:'202',text:f.groupNoticeMessage}]);
 assert.equal((await f.get(b)).notices[0].delivery,'sent');assert.ok(f.receipts()[0].messageId);
 await f.post(b,{operation:'accept-plan',planId:plan.id});assert.equal(f.receipts().length,1);
 await f.enable(a);await f.post(b,{operation:'withdraw-plan-vote',planId:plan.id});
 await Promise.all([f.tick(),f.tick()]);await f.tick();assert.deepEqual(f.sends.map(s=>s.chatId),['202','101']);
 assert.ok(f.sends.every(s=>s.text===f.groupNoticeMessage));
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
 assert.equal(f.sends.length,12);assert.equal(f.receipts().filter(r=>r.status==='cancelled').length,1);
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
