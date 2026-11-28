import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
const {studentDeliveryBinding,sendStudentCheckin}=await import('../lib/oron/student-telegram.ts');
const {saveSettings,settings,keySet}=await import('../lib/oron/store.ts');
const {handleUpdate}=await import('../lib/oron/telegram.ts');
const a='student-a',b='student-b',owner='private-owner';

test('two private Telegram accounts link by verified webhook then individual browser consent, with no owner or peer access',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 f.allowDelivery([]);assert.equal((await f.channel(a)).status,404);assert.equal((await f.landing(a)).props.telegram,false);
 f.allowDelivery(['*']);assert.equal((await f.channel(a)).status,404);
 f.allowDelivery([a,b]);assert.equal((await f.landing(a)).props.telegram,true);assert.equal((await f.channel(owner)).status,404);
 assert.equal((await f.channel(a,{operation:'start',version:null})).status,400);
 const token=await f.start(a),challenge='/start '+token;
 assert.ok(!JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-telegram-binding:*'").all()).includes(token));
 assert.equal((await f.hook(f.update(101,challenge),'wrong-webhook-secret')).status,401);
 const group=f.update(101,challenge);group.message.chat.type='group';await f.hook(group);
 const alien=f.update(101,challenge);alien.message.from.id=202;await f.hook(alien);
 const robot=f.update(101,challenge);robot.message.from.is_bot=true;await f.hook(robot);
 await f.hook(f.update(901,challenge));assert.equal((await f.channel(a)).data.status,'pending');
 await Promise.all([f.hook(f.update(101,challenge)),f.hook(f.update(202,challenge))]);
 const reviewed=(await f.channel(a)).data;assert.equal(reviewed.status,'review');
 assert.ok(reviewed.account==='@fixture101'||reviewed.account==='@fixture202');
 const chat=reviewed.account==='@fixture101'?101:202,other=chat===101?202:101;
 await f.hook(f.update(other,challenge));assert.equal((await f.channel(a)).data.account,reviewed.account);
 const grant=await studentWorkspace(a);assert.equal(grant.mode,'student');if(grant.mode!=='student')return;
 assert.equal(await studentDeliveryBinding(grant.grant),null);
 assert.equal((await f.channel(b,{operation:'confirm',version:reviewed.version})).status,409);
 assert.equal((await f.channel(a,{operation:'confirm',version:reviewed.version})).data.status,'linked');
 const binding=await studentDeliveryBinding(grant.grant);assert.ok(binding);assert.equal(binding.chatId,String(chat));
 const second=await f.start(b);await f.hook(f.update(chat,'/start '+second));const attempted=(await f.channel(b)).data;
 assert.equal((await f.channel(b,{operation:'confirm',version:attempted.version})).status,409);
 await f.link(b,other);assert.equal(f.sends.length,0,'pairing sends no external messages');
 await keySet('telegram-link',JSON.stringify({owner,code:'owner-challenge',expiresAt:Date.now()+600_000}));
 await handleUpdate(f.update(chat,'/start owner-challenge'));
 assert.equal((await settings(owner)).telegramChatId,'901');assert.equal(f.sends.length,0);
 await assert.rejects(sendStudentCheckin(grant.grant,binding,'Paused during check',async()=>false),{uncertain:false});
 assert.equal(f.sends.length,0);
 assert.deepEqual(await sendStudentCheckin(grant.grant,binding,'Private check-in fixture'),{messageId:101});
 assert.deepEqual(f.sends.map(v=>v.chatId),[String(chat)]);
 const before=(await f.channel(a)).data;
 await keySet('student-goal-chat:'+grant.grant.scope,'synthetic sealed conversation marker');
 await f.channel(a,{operation:'unlink',version:before.version});
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key=?').get('student-goal-chat:'+grant.grant.scope)!.n,0);
 await assert.rejects(sendStudentCheckin(grant.grant,binding,'Old destination'),{uncertain:false});
 assert.equal((await f.channel(b)).data.status,'linked');assert.equal((await settings(owner)).telegramChatId,'901');
});

test('competing confirmations, expired links, withdrawal/restoration, and bot changes fence the exact private channel',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 const old=await f.start(a);now+=6*60_000;await f.hook(f.update(303,'/start '+old));assert.equal((await f.channel(a)).data.status,'expired');
 for(const actor of [a,b]){
  const token=await f.start(actor);await f.hook(f.update(303,'/start '+token));
 }
 const av=(await f.channel(a)).data.version,bv=(await f.channel(b)).data.version;
 const results=await Promise.all([f.channel(a,{operation:'confirm',version:av}),f.channel(b,{operation:'confirm',version:bv})]);
 assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
 const winner=results[0].status===200?a:b;
 const grant=await studentWorkspace(winner);assert.equal(grant.mode,'student');if(grant.mode!=='student')return;
 const binding=await studentDeliveryBinding(grant.grant);assert.ok(binding);
 f.respond(()=>Response.json({ok:true,result:{message_id:20,chat:{id:404,type:'private'}}}));
 await assert.rejects(sendStudentCheckin(grant.grant,binding,'Fixture receipt mismatch'),{uncertain:true});
 f.respond(()=>Response.json({ok:false,error_code:502},{status:502}));
 await assert.rejects(sendStudentCheckin(grant.grant,binding,'Ambiguous gateway response'),{uncertain:true});
 f.respond(()=>Response.json({ok:false,error_code:403},{status:403}));
 await assert.rejects(sendStudentCheckin(grant.grant,binding,'Bot blocked fixture'),{uncertain:false});
 const saved=await settings(owner);
 await saveSettings(owner,{...saved,telegramTransport:'polling'});
 assert.equal((await f.channel(winner)).data.status,'inactive');assert.equal(await studentDeliveryBinding(grant.grant),null);
 await saveSettings(owner,saved);
 const admin='/api/student-workspace-access';
 const deny=await f.request(owner,admin,'POST',{actor:winner,active:false,generation:null});assert.equal(deny.status,200);
 const rows=(await deny.json() as {participants:{actor:string;generation:string}[]}).participants;
 await assert.rejects(sendStudentCheckin(grant.grant,binding,'Revoked'),{uncertain:false});
 await f.request(owner,admin,'POST',{actor:winner,active:true,generation:rows.find(p=>p.actor===winner)!.generation});
 assert.equal((await f.channel(winner)).data.status,'off');
 assert.equal((await settings(owner)).telegramChatId,'901');assert.deepEqual(f.sends.map(x=>x.chatId),['303','303','303']);
});

test('in-flight student messages stay bound to the original link across a different-chat and a same-chat relink',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 let current=101;
 await f.link(a,current);
 const original=crypto.subtle.digest.bind(crypto.subtle);
 let gate:{arrived:()=>void;resume:Promise<void>}|undefined;
 t.mock.method(crypto.subtle,'digest',async(algorithm:AlgorithmIdentifier,input:BufferSource)=>{
  const snapshot=gate;
  if(snapshot){gate=undefined;snapshot.arrived();await snapshot.resume;}
  return original(algorithm,input);
 });
 for(const [index,replacement] of [202,202].entries()){
  const id=70100+index;
  const lookup=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  // The first query returns the incoming chat's link; scope derivation below it is asynchronous.
  f.onNext("json_extract(value,'$.state')='linked' AND json_extract(value,'$.chatId')=? LIMIT 1",
   ()=>{gate={arrived:lookup.resolve,resume:release.promise};});
  const processing=f.hook(f.update(current,'Help me set a study goal',id));
  await lookup.promise;
  try{
   const previous=(await f.channel(a)).data;
   await f.channel(a,{operation:'unlink',version:previous.version});
   const linked=await f.link(a,replacement);
   assert.notEqual(linked.version,previous.version);
  }finally{release.resolve();}
  assert.equal((await processing).status,200);
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM keys WHERE key=?').get('student-telegram-reply:123456:'+id)!.n,0);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key GLOB 'student-goal-chat:*'").get()!.n,0);
  assert.equal(f.sends.length,0);
  current=replacement;
 }
 const stillLinked=await f.channel(a);
 assert.equal(stillLinked.data.status,'linked');
 assert.equal(stillLinked.data.account,'@fixture202');
});

test('private Telegram help shows the recurring public topic example only when both student watch gates are active',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 const cfg=env as unknown as Record<string,unknown>;
 cfg.STUDENT_PUBLIC_WATCH_PARTICIPANTS=JSON.stringify([a]);
 cfg.STUDENT_TOPIC_WATCHES_ENABLED='true';
 cfg.STUDENT_SOCIAL_READ_PARTICIPANTS=JSON.stringify([a]);
 await f.link(a,101);
 await f.hook(f.update(101,'help'));
 assert.match(f.sends.at(-1)!.text,/watch public topic: free pop-ups in London every 6 hours and alert me here/);
 assert.match(f.sends.at(-1)!.text,/paste a public Instagram, Facebook, X or YouTube post to review a one-time read/);
 await f.hook(f.update(101,'watch public topic: https://www.instagram.com/p/AbCd1234/ free pop-ups in London every 6 hours and alert me here'));
 assert.match(f.sends.at(-1)!.text,/Choose a short public topic without links/);
 assert.doesNotMatch(f.sends.at(-1)!.text,/Review this Instagram post|instagram\.com/);

 cfg.STUDENT_TOPIC_WATCHES_ENABLED='false';
 await f.hook(f.update(101,'help'));
 assert.doesNotMatch(f.sends.at(-1)!.text,/watch public topic:/);
 assert.match(f.sends.at(-1)!.text,/paste a public Instagram, Facebook, X or YouTube post to review a one-time read/);

 cfg.STUDENT_TOPIC_WATCHES_ENABLED='true';cfg.STUDENT_PUBLIC_WATCH_PARTICIPANTS='[]';
 await f.hook(f.update(101,'help'));
 assert.doesNotMatch(f.sends.at(-1)!.text,/watch public topic:/);
 assert.match(f.sends.at(-1)!.text,/paste a public Instagram, Facebook, X or YouTube post to review a one-time read/);
});

test('private Telegram Calendar help is capability-gated and bare tomorrow remains a local brief',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 const cfg=env as unknown as Record<string,unknown>;
 cfg.STUDENT_PUBLIC_WATCH_PARTICIPANTS='[]';cfg.STUDENT_TOPIC_WATCHES_ENABLED='false';cfg.STUDENT_SOCIAL_READ_PARTICIPANTS='[]';
 cfg.STUDENT_GOOGLE_CALENDAR_PARTICIPANTS=JSON.stringify([a]);
 await f.link(a,101);
 await f.hook(f.update(101,'help'));
 assert.match(f.sends.at(-1)!.text,/my Google Calendar tomorrow/);

 const transport=globalThis.fetch,googleRequests:string[]=[];
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(['www.googleapis.com','oauth2.googleapis.com','openidconnect.googleapis.com'].includes(url.hostname))googleRequests.push(url.origin+url.pathname);
  return transport(input,init);
 };
 try{
  await f.hook(f.update(101,'my Google Calendar tomorrow'));
  assert.match(f.sends.at(-1)!.text,/Connect your private Google Calendar in your student workspace first/);
  await f.hook(f.update(101,'tomorrow'));
  assert.match(f.sends.at(-1)!.text,/^Tomorrow · /);
  assert.doesNotMatch(f.sends.at(-1)!.text,/Review Google Calendar/);
  assert.deepEqual(googleRequests,[],'a generic local day request must not read Google Calendar');
 }finally{globalThis.fetch=transport;}

 cfg.STUDENT_GOOGLE_CALENDAR_PARTICIPANTS='[]';
 await f.hook(f.update(101,'help'));
 assert.doesNotMatch(f.sends.at(-1)!.text,/my Google Calendar tomorrow/);
});
