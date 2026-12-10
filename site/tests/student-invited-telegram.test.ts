import assert from 'node:assert/strict';
import test from 'node:test';
import {createHmac} from 'node:crypto';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const owner='private-owner',invitations='/api/student-invitations',acceptance='/api/student-workspace/invitation';
const agenda='/api/student-workspace/daily-agenda',access='/api/student-workspace-access';
const {POST}=await import('../app/api/[...path]/route.ts');

test('an invited student explicitly links Telegram before a scheduled check-in; peer, owner and revoked grants receive none',async t=>{
 let now=Date.parse('2026-12-10T06:00:00Z');t.mock.method(Date,'now',()=>now);
 const f=await studentTelegramFixture(),cfg=env as unknown as Record<string,unknown>;
 // The dynamic invitees are intentionally absent from the legacy Telegram and study rosters.
 f.allowDelivery([]);
 const secret='synthetic-invited-student-scheduler-secret';
 Object.assign(cfg,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
 const fixtureFetch=globalThis.fetch,telegramMethods:string[]=[];
 globalThis.fetch=(async(input,init)=>{
  const url=new URL(String(input));if(url.origin==='https://api.telegram.org')telegramMethods.push(url.pathname.split('/').at(-1)??'');
  return fixtureFetch(input,init);
 }) as typeof fetch;
 t.after(()=>{globalThis.fetch=fixtureFetch;f.close();});

 const request=async(actor:string|null,path:string,method='GET',body?:object,expected=200):Promise<Record<string,unknown>>=>{
  const response=await f.request(actor,path,method,body),text=await response.clone().text();
  assert.equal(response.status,expected,`${method} ${path}: ${text}`);
  return text?JSON.parse(text) as Record<string,unknown>:{};
 };
 const invite=async(actor:string)=>{
  const created=await request(owner,invitations,'POST',{operation:'create',email:actor+'@example.test'});
  assert.equal(typeof created.code,'string');
  const code=created.code as string;
  await request(actor,acceptance,'POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
  return code;
 };
 const tick=async()=>{
  const path='/api/scheduler/tick',timestamp=String(Math.floor(now/1000)),nonce=crypto.randomUUID().replaceAll('-','');
  const identity=JSON.stringify({automationId:'student-agenda',deploymentId:'00000000-0000-4000-8000-000000000001',replicaId:'00000000-0000-4000-8000-000000000002'});
  const signature=createHmac('sha256',secret).update(['v2',timestamp,nonce,path,identity].join('.')).digest('hex');
  const response=await POST(new Request('http://localhost'+path,{method:'POST',body:'{}',headers:{
   'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,'x-oron-scheduler-caller':identity,'authorization':'Oron-HMAC-v2 '+signature,
  }}));
  assert.equal(response.status,200,await response.clone().text());
 };
 const saveGoal=async(actor:string,title:string)=>{
  const proposal=await request(actor,'/api/student-workspace/study-goals','POST',{operation:'review',title,nextStep:'Private step',timeZone:'Europe/London',tone:'gentle',schedule:{type:'daily',time:'16:00'}});
  const goal=await request(actor,'/api/student-workspace/study-goals','POST',{operation:'confirm',token:proposal.token});
  return request(actor,'/api/student-workspace/study-goals','POST',{operation:'enableTelegram',id:goal.id,version:goal.version});
 };
 const planAgenda=async(actor:string)=>{
  const review=await request(actor,agenda,'POST',{operation:'review',version:null,day:'today',time:'07:00',timeZone:'Europe/London'});
  assert.equal(typeof review.sample,'string');assert.match(review.sample as string,/1 study goal/);
  return request(actor,agenda,'POST',{operation:'confirm',token:review.token});
 };

 assert.equal((await f.channel('not-invited')).status,404,'an unknown signed actor cannot open Telegram settings');
 const inviteCode=await invite('invitee-a');await invite('invitee-b');
 const invitedStatus=await f.channel('invitee-a'),peerStatus=await f.channel('invitee-b');
 assert.equal(invitedStatus.status,200);assert.equal(invitedStatus.data.status,'off');
 assert.equal(peerStatus.status,200);assert.equal(peerStatus.data.status,'off');
 assert.deepEqual(telegramMethods,[],'rendering or reading the default off state makes no Telegram request');
 assert.equal(f.sends.length,0);

 const startToken=await f.start('invitee-a');
 const pending=await f.channel('invitee-a');assert.equal(pending.data.status,'pending');
 assert.equal((await f.channel('invitee-b',{operation:'confirm',version:pending.data.version})).status,409,
  'a peer cannot confirm a pairing stored in another student scope');
 const group={...f.update(101,'/start '+startToken),message:{...f.update(101,'/start '+startToken).message,chat:{id:-100,type:'group'}}};
 assert.equal((await f.hook(group)).status,200);
 assert.equal((await f.channel('invitee-a')).data.status,'pending','a group /start cannot link a student account');
 const mismatched={...f.update(101,'/start '+startToken),message:{...f.update(101,'/start '+startToken).message,from:{id:999,is_bot:false},chat:{id:101,type:'private'}}};
 await f.hook(mismatched);
 assert.equal((await f.channel('invitee-a')).data.status,'pending','chat and sender identities must match');
 const forwarded={...f.update(101,'/start '+startToken),message:{...f.update(101,'/start '+startToken).message,forward_date:Math.floor(now/1000)}};
 await f.hook(forwarded);
 assert.equal((await f.channel('invitee-a')).data.status,'pending','a forwarded pairing payload is not a direct account link');
 await f.hook(f.update(101,'/start '+startToken));
 const review=await f.channel('invitee-a');assert.equal(review.data.status,'review');
 const reviewedChannel=review.data as typeof review.data & {chatSuffix?:string};
 assert.equal(reviewedChannel.chatSuffix,'101');assert.equal(review.data.account,'@fixture101');
 assert.equal((await f.channel('invitee-b',{operation:'confirm',version:review.data.version})).status,409);
 assert.equal((await f.channel('invitee-a',{operation:'confirm',version:review.data.version})).data.status,'linked');

 const peerToken=await f.start('invitee-b');await f.hook(f.update(202,'/start '+peerToken));
 const peerReview=await f.channel('invitee-b');assert.equal(peerReview.data.status,'review');
 await f.channel('invitee-b',{operation:'confirm',version:peerReview.data.version});
 await saveGoal('invitee-a','A private scheduled goal');
 await saveGoal('invitee-b','B private scheduled goal');
 const firstPlan=await planAgenda('invitee-a'),peerPlan=await planAgenda('invitee-b');
 assert.equal(firstPlan.enabled,true);assert.equal(peerPlan.enabled,true);
 await f.channel('invitee-b',{operation:'unlink',version:(await f.channel('invitee-b')).data.version});
 now=Date.parse('2026-12-10T07:00:00Z');await tick();
 assert.deepEqual(f.sends.map(item=>item.chatId),['101'],'only the currently linked student receives their reviewed scheduled check-in');
 assert.match(f.sends[0]!.text,/1 study goal/);
 assert.doesNotMatch(f.sends[0]!.text,/A private scheduled goal|B private scheduled goal|invitee-a|invitee-b/);
 assert.ok(!f.sends.some(item=>['901','202'].includes(item.chatId)),'neither the owner bot chat nor an unlinked peer receives the check-in');
 await tick();assert.equal(f.sends.length,1,'a repeated signed scheduler wake does not duplicate the check-in');

 const roster=await request(owner,access),row=(roster.participants as {actor:string;generation:string|null}[]).find(item=>item.actor==='invitee-a');
 assert.ok(row);
 await request(owner,access,'POST',{actor:'invitee-a',active:false,generation:row!.generation});
 assert.equal((await f.channel('invitee-a')).status,404,'owner revocation closes Telegram controls immediately');
 now=Date.parse('2026-12-11T07:00:00Z');await tick();
 assert.equal(f.sends.length,1,'a previously linked but revoked student receives no later check-in');
 assert.ok(!f.sends.some(item=>['901','202'].includes(item.chatId)));
 await request('invitee-a',acceptance,'POST',{operation:'preview',code:inviteCode},409);
 assert.equal(telegramMethods.filter(method=>method==='sendMessage').length,1);
});
