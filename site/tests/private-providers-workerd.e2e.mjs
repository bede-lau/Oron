import assert from 'node:assert/strict';
import {createCipheriv,createHash,randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';
import {TICK_PATH,tickHeaders} from '../../scheduler-service/index.mjs';

// Run from site/ after build. All authorities, provider data and recipients are synthetic.
const origin='https://private-providers-fixture.chatgpt.site';
const webhook=origin+'/api/telegram/webhook';
const owner='fixture-owner',a='student-a',b='student-b',roster=JSON.stringify([a,b]);
const bank='/api/bank-sandbox';
const appointments='/api/student-workspace/appointments';
const grocery='/api/student-workspace/grocery',grocer='https://hodmedods.co.uk';
const groceryCatalogue='/api/2026-10/graphql.json';
const telegram='/api/student-workspace/telegram';
const telegramSecret='private-provider-fixture-webhook';
const schedulerSecret='private-provider-fixture-signed-scheduler';
const bot='123456:fixture_token_abcdefghijklmnopqrstuvwxyz';
const voiceCredential='fake-transcription-fixture-only';
const bridge={mode:'isolated-loopback-v1',origin:'http://127.0.0.1:18391',instance:'fixture-appointment-isolated-01',
 authorization:'Bearer synthetic-fixture-token-01',merchant:'Campus test appointments',terms:'Free test appointment.',
 providerId:2,serviceId:1,bindings:[{actor:a,generation:null,customerId:31},{actor:b,generation:null,customerId:32}]};
const redirect=body=>Response.json(body,{status:302,headers:{Location:'https://fixture-redirect.invalid/'}});

async function openWorker(t,handle,allowCancellation=false){
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(n=>n!==cfg.main&&/\.m?js$/.test(n))]
  .map(n=>({type:'ESModule',path:join(compiled,n)}));
 const unexpected=[];
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),
  bindings:{SITE_OWNER_PRIVATE:'true',TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,28).toString('base64'),
   STUDENT_JOURNAL_PARTICIPANTS:roster,STUDENT_APPOINTMENT_PARTICIPANTS:roster,STUDENT_APPOINTMENT_SANDBOX:JSON.stringify({...bridge,...(allowCancellation?{allowCancellation:true}:{})}),
   STUDENT_STUDY_GOAL_PARTICIPANTS:roster,STUDENT_TELEGRAM_PARTICIPANTS:roster,STUDENT_GROCERY_PARTICIPANTS:roster,
   STUDENT_DINING_PARTICIPANTS:roster,STUDENT_LEDGER_PARTICIPANTS:roster,STUDENT_RAIL_JOURNEY_PARTICIPANTS:JSON.stringify([a,b,'day-student']),
   STUDENT_WEB_SOCIAL_READ_PARTICIPANTS:JSON.stringify(['post-reader','post-peer']),
   ORON_SOCIAL_SERVICE_URL:'https://synthetic-post-fixture.up.railway.app',ORON_SOCIAL_SERVICE_TOKEN:'fixture-only',
   TELEGRAM_BOT_TOKEN:bot,TELEGRAM_WEBHOOK_URL:webhook,TELEGRAM_WEBHOOK_SECRET:telegramSecret,
   SCHEDULER_SECRET:schedulerSecret,SERVICE_TICKS_ENABLED:'true',
   OPENAI_API_KEY:voiceCredential,PLAID_SANDBOX_CLIENT_ID:'synthetic-id',PLAID_SANDBOX_SECRET:'synthetic-secret'},
  async outboundService(req){
   const url=new URL(req.url);
   const response=await handle(req,url);
   if(response)return response;
   unexpected.push({host:url.host,hasCredential:req.headers.has('authorization')||req.headers.has('plaid-secret')});
   throw new Error('Unexpected fixture outbound destination');
  },
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 await db.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);');
 await db.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);');
 await db.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL);');
 await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner',owner,Date.now()).run();
 await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('settings:'+owner,JSON.stringify({telegramTransport:'webhook',telegramWebhookUrl:webhook,telegramChatId:'901',telegramUserId:'901'}),Date.now()).run();
 async function api(actor,path,input,status=200){
  const multipart=input instanceof FormData?new Response(input):null;
  const res=await worker.dispatchFetch(origin+path,{method:input?'POST':'GET',
   headers:{origin,'content-type':multipart?.headers.get('content-type')??'application/json','oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.invalid'},
   ...(input?{body:multipart?new Uint8Array(await multipart.arrayBuffer()):JSON.stringify(input)}:{})});
  const body=await res.json();
  assert.equal(res.status,status,JSON.stringify({status:res.status,error:body.error}));
  return body;
 }
 let seq=0;
 function update(chat,body){
  const id=41000+ ++seq;
  return {update_id:id,message:{date:Math.floor(Date.now()/1000),message_id:id,from:{id:chat,is_bot:false},chat:{id:chat,type:'private'},...body}};
 }
 async function hook(payload){
  const res=await worker.dispatchFetch(webhook,{method:'POST',headers:{'content-type':'application/json','X-Telegram-Bot-Api-Secret-Token':telegramSecret},
   body:JSON.stringify(payload)});
  assert.equal(res.status,200,await res.text());
 }
 async function link(actor,chat){
  const status=await api(actor,telegram);
  const started=await api(actor,telegram,{operation:'start',version:status.version,consent:true});
  await hook(update(chat,{text:'/start '+new URL(started.url).searchParams.get('start')}));
  const review=await api(actor,telegram);
  assert.equal(review.status,'review');
  assert.equal((await api(actor,telegram,{operation:'confirm',version:review.version})).status,'linked');
 }
 async function tick(){
  const response=await worker.dispatchFetch(origin+TICK_PATH,{method:'POST',
   headers:tickHeaders(schedulerSecret,Date.now(),{automationId:'compiled-private-providers-fixture'}),body:'{}'});
  assert.equal(response.status,200,await response.text());
 }
 return {api,db,update,hook,link,tick,unexpected};
}

test('compiled invited chat routes a public post to one private review before fetching any media',{timeout:30_000},async t=>{
 const actor='post-reader',peer='post-peer',chat='/api/student-workspace/chat',read='/api/student-workspace/social-read';
 const requests=[],posts=['https://www.instagram.com/reel/AbCd1234/','https://www.facebook.com/reel/123456789/','https://x.com/artist/status/123456789','https://youtu.be/jNQXAC9IVRw'];
 const f=await openWorker(t,async(req,url)=>{
  if(url.href!=='https://synthetic-post-fixture.up.railway.app/v1/read')return;
  const body=await req.json();
  requests.push(body);
  return Response.json({titleOnly:true,caption:'Campus concert title',author:'Test venue'});
 });
 for(const who of [actor,peer]){
  const invite=await f.api(owner,'/api/student-invitations',{operation:'create',email:who+'@example.invalid'});
  await f.api(who,'/api/student-workspace/invitation',{operation:'accept',code:invite.code,consentVersion:'student-workspace-consent-v1'});
 }
 for(const [index,url] of posts.entries()){
  const text='What is shown and said here? '+url+'?share=private';
  const turn=await f.api(actor,chat,{operation:'send',text,timeZone:'Europe/London',requestId:crypto.randomUUID()});
  assert.equal(turn.socialReview.url,url);
  assert.deepEqual(turn.messages,[]);
  const confirm={operation:'confirm',token:turn.socialReview.token};
  await f.api(peer,read,confirm,409);
  assert.equal(requests.length,index);
  const reply=await f.api(actor,read,confirm);
  assert.equal(reply.reply.sources[0].url,url);
  assert.match(reply.reply.summary,/metadata only/);
  assert.deepEqual(reply.reply.sections.map(section=>section.title),['Post title']);
  await f.api(actor,read,confirm,409);
  assert.deepEqual(requests[index],{url});
 }
 assert.equal(requests.length,posts.length);
 assert.deepEqual(await f.api(actor,chat),{messages:[],review:null});
 assert.deepEqual(f.unexpected,[]);
});

test('compiled invited Your day keeps the timetable, unfinished work and journal steps private across restore',{timeout:35_000},async t=>{
 const f=await openWorker(t,async()=>undefined);
 const actor='day-student',peer='day-peer',root='/api/student-workspace/',day=root+'day',access='/api/student-workspace-access';
 const view=who=>f.api(who,day+'?day=tomorrow&zone=UTC');
 const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
 await f.api(actor,day,undefined,404);
 for(const who of [actor,peer]){
  const invite=await f.api(owner,'/api/student-invitations',{operation:'create',email:who+'@example.invalid'});
  await f.api(who,root+'invitation',{operation:'accept',code:invite.code,consentVersion:'student-workspace-consent-v1'});
 }
 for(const provider of ['google-calendar','gmail','contacts'])await f.api(actor,root+provider,undefined,404);
 const icsDate=tomorrow.replaceAll('-','');
 const ics=['BEGIN:VCALENDAR','VERSION:2.0','METHOD:PUBLISH','BEGIN:VEVENT','UID:class-01','DTSTAMP:20260101T090000Z','SEQUENCE:0',
  'SUMMARY:Private seminar','DTSTART:'+icsDate+'T093000Z','DTEND:'+icsDate+'T103000Z','END:VEVENT','END:VCALENDAR'].join('\r\n');
 const imports=root+'calendar-import';
 const preview=await f.api(actor,imports,{operation:'review',file:'campus.ics',timeZone:'UTC',ics});
 const confirm={operation:'confirm',token:preview.token,selected:[0]};
 await f.api(peer,imports,confirm,409);
 assert.equal((await view(actor)).items.length,0);
 assert.equal((await f.api(actor,imports,confirm)).count,1);
 const capture=await f.api(actor,day,{text:'I promised Maya I would return her notes tomorrow at 4pm',timeZone:'UTC'});
 assert.equal(capture.stage,'pending');
 const fields={task:'Return the seminar notes',person:'Maya',personState:'named',date:tomorrow,time:'16:00',timeZone:'UTC',followUp:null};
 const reviewed=await f.api(actor,day,{operation:'review-commitment',fields,version:capture.version});
 assert.equal(reviewed.stage,'review');
 const approve={text:'confirm reminder',version:reviewed.version};
 await f.api(peer,day,approve,409);
 assert.equal((await view(actor)).commitments.length,0);
 for(let i=0;i<2;i++)assert.equal((await f.api(actor,day,approve)).stage,'saved');
 const brief=await view(actor);
 assert.deepEqual(brief.items.map(item=>item.title),['Private seminar','Return the seminar notes']);
 assert.equal(brief.commitments.length,1);
 const item=brief.commitments[0];
 assert.equal(item.status,'Unfinished');assert.equal(item.fields.person,'Maya');
 assert.deepEqual((await view(peer)).items,[]);
 const finish=()=>f.api(actor,day,{operation:'review-commitment-change',id:item.id,version:item.version,action:'complete'});
 const apply=review=>({...review,operation:'confirm-commitment-change'});
 const old=await finish();
 await f.api(peer,day,apply(old),409);
 const changeAccess=async active=>{
  const student=(await f.api(owner,access)).participants.find(x=>x.actor===actor);
  await f.api(owner,access,{actor,active,generation:student.generation});
 };
 await changeAccess(false);
 await f.api(actor,day,undefined,404);
 await changeAccess(true);
 await f.api(actor,day,apply(old),409);
 const current=await finish();
 for(let i=0;i<2;i++)assert.equal((await f.api(actor,day,apply(current))).saved,true);
 const done=await view(actor);
 assert.equal(done.commitments[0].status,'Completed');assert.deepEqual(done.items.map(item=>item.title),['Private seminar']);
 const journal=root+'journal',growth=journal+'/growth-reminder';
 await f.api(actor,journal+'/preferences',{enabled:true,overview:false});
 const note=await f.api(actor,journal,{date:new Date().toISOString().slice(0,10),mood:3,note:'Personal reflection',growthGoal:'More outdoor breaks',nextStep:'Take a short walk'},201);
 const step=await f.api(actor,growth,{operation:'review',id:note.id,revision:note.revision,title:'Take a short walk',date:tomorrow,time:'12:00',timeZone:'UTC'});
 await f.api(peer,growth,{operation:'confirm',token:step.token},409);
 await f.api(actor,growth,{operation:'confirm',token:step.token});
 const own=await view(actor);
 assert.equal(own.reminders.filter(r=>r.title==='Take a short walk'&&r.workspaceOnly&&!r.telegram).length,1);
 assert.doesNotMatch(JSON.stringify(own),/Personal reflection/);
 const rail=root+'rail-journey',query={operation:'search',query:'KGX'};
 await f.api(peer,rail,query,404);
 assert.equal((await f.api(actor,rail,query)).stations[0].code,'KGX');
 const journey=await f.api(actor,rail,{operation:'preview',from:'KGX',to:'EDB',date:tomorrow,time:'16:30'});
 assert.equal(new URL(journey.plannerUrl).origin,'https://www.nationalrail.co.uk');
 const train=await f.api(actor,rail,{operation:'reviewFollowUp',token:journey.token,date:tomorrow,time:'13:30'});
 assert.doesNotMatch(JSON.stringify(await view(actor)),/Edinburgh/);
 for(let i=0;i<2;i++)assert.equal((await f.api(actor,rail,{operation:'confirmFollowUp',token:train.token,approved:true})).kind,'follow-up-saved');
 assert.equal((await view(actor)).commitments.filter(item=>item.fields.task.includes('Edinburgh')).length,1);
 assert.doesNotMatch(JSON.stringify(await view(peer)),/Edinburgh/);
 assert.deepEqual(f.unexpected,[]);
 assert.doesNotMatch(JSON.stringify(await view(peer)),/Private seminar|Maya|seminar notes|Personal reflection|Take a short walk/);
});

test('compiled owner invitation requires exact student consent and keeps Telegram unlinked until opted in',{timeout:35_000},async t=>{
 const fixture=await openWorker(t,async()=>undefined);
 const actor='invited-pilot-student',peer='uninvited-pilot-student';
 const invitations='/api/student-invitations',join='/api/student-workspace/invitation';
 const chat='/api/student-workspace/chat',access='/api/student-workspace-access';
 const issued=await fixture.api(owner,invitations,{operation:'create',email:actor+'@example.invalid'});
 const review={operation:'preview',code:issued.code};
 const accept={operation:'accept',code:issued.code,consentVersion:'student-workspace-consent-v1'};
 await fixture.api(peer,join,review,409);
 await fixture.api(actor,chat,undefined,404);
 assert.equal((await fixture.api(actor,join,review)).status,'pending');
 const [first,duplicate]=await Promise.all([fixture.api(actor,join,accept),fixture.api(actor,join,accept)]);
 assert.deepEqual(first,duplicate);
 assert.equal(first.status,'accepted');
 assert.deepEqual(await fixture.api(actor,chat),{messages:[],review:null});
 assert.equal((await fixture.api(actor,telegram)).status,'off');
 await fixture.api(actor,'/api/student-workspace/google-calendar',undefined,404);
 const role=(await fixture.api(owner,access)).participants.find(student=>student.actor===actor);
 assert.equal(role.active,true);
 assert.equal(role.studyGoals,true);
 await fixture.api(owner,access,{actor,active:false,generation:role.generation});
 await fixture.api(actor,chat,undefined,404);
 await fixture.api(actor,join,accept,409);
 const revoked=(await fixture.api(owner,access)).participants.find(student=>student.actor===actor);
 await fixture.api(owner,access,{actor,active:true,generation:revoked.generation});
 const leave='/api/student-workspace/self-access';
 const proof=await fixture.api(actor,leave,{operation:'review'});
 assert.equal((await fixture.api(actor,leave,{operation:'leave',token:proof.token})).status,'left');
 const withdrawn=(await fixture.api(owner,access)).participants.find(student=>student.actor===actor);
 assert.equal(withdrawn.canRestore,false);
 await fixture.api(owner,access,{actor,active:true,generation:withdrawn.generation},409);
 await fixture.api(actor,chat,undefined,404);
 await fixture.api(actor,join,accept,409);
 const replacement=await fixture.api(owner,invitations,{operation:'create',email:actor+'@example.invalid'});
 const replacementConsent={...accept,code:replacement.code};
 const [joinedAgain,replayed]=await Promise.all([fixture.api(actor,join,replacementConsent),fixture.api(actor,join,replacementConsent)]);
 assert.deepEqual(joinedAgain,replayed);
 assert.equal(joinedAgain.status,'accepted');
 assert.deepEqual(await fixture.api(actor,chat),{messages:[],review:null});
 const receipts=(await fixture.api(owner,invitations)).invitations;
 assert.equal(receipts.find(item=>item.id===issued.invitation.id).status,'superseded');
 assert.equal(receipts.find(item=>item.id===replacement.invitation.id).actor,actor);
 await fixture.api(actor,join,accept,409);
 assert.deepEqual(fixture.unexpected,[]);
});

test('compiled invited student confirms an exact private Telegram link and receives one scheduled check-in',{timeout:40_000},async t=>{
 const sends=[],calls=[];
 const fixture=await openWorker(t,async(request,url)=>{
  if(url.origin!=='https://api.telegram.org')return;
  const method=url.pathname.split('/').at(-1);
  calls.push(method);
  if(method==='getMe')return Response.json({ok:true,result:{id:123456,is_bot:true,username:'PrivateFixtureBot'}});
  if(method==='getWebhookInfo')return Response.json({ok:true,result:{url:webhook}});
  if(method==='sendMessage'){
   const {chat_id,text}=await request.json(),id=sends.length+1000;
   sends.push({chatId:String(chat_id),text,id});
   return Response.json({ok:true,result:{message_id:id,chat:{id:Number(chat_id),type:'private'}}});
  }
 });
 const actor='invited-telegram-pilot',goals='/api/student-workspace/study-goals';
 const invite=await fixture.api(owner,'/api/student-invitations',{operation:'create',email:actor+'@example.invalid'});
 await fixture.api(actor,'/api/student-workspace/invitation',{operation:'accept',code:invite.code,consentVersion:'student-workspace-consent-v1'});
 assert.equal((await fixture.api(actor,telegram)).status,'off');
 assert.deepEqual(calls,[]);
 await fixture.link(b,202);
 const started=await fixture.api(actor,telegram,{operation:'start',version:null,consent:true});
 const text='/start '+new URL(started.url).searchParams.get('start');
 await fixture.hook(fixture.update(901,{text}));
 assert.equal((await fixture.api(actor,telegram)).status,'pending','the owner chat cannot claim a student link');
 await fixture.hook(fixture.update(101,{text}));
 const review=await fixture.api(actor,telegram);
 assert.equal(review.status,'review');
 assert.equal(review.chatSuffix,'101');
 await fixture.api(b,telegram,{operation:'confirm',version:review.version},409);
 assert.equal((await fixture.api(actor,telegram,{operation:'confirm',version:review.version})).status,'linked');
 assert.deepEqual(sends,[]);

 const offset=12-new Date().getUTCHours();
 const zone=offset===0?'UTC':'Etc/GMT'+(offset>0?'-':'+')+Math.abs(offset);
 const proposed=await fixture.api(actor,goals,{operation:'review',title:'Invited student chemistry',nextStep:'Review one experiment',schedule:{type:'daily',time:'18:00'},timeZone:zone,tone:'gentle'});
 const saved=await fixture.api(actor,goals,{operation:'confirm',token:proposed.token});
 const enabled=await fixture.api(actor,goals,{operation:'enableTelegram',id:saved.id,version:saved.version});
 const due=Date.now()-1000;
 await fixture.db.prepare("UPDATE records SET data=json_set(data,'$.telegram.dueAt',?,'$.telegram.readyAt',?) WHERE id=?").bind(due,due,enabled.id).run();
 await fixture.tick();
 assert.deepEqual(sends.map(send=>send.chatId),['101']);
 assert.match(sends[0].text,/Invited student chemistry/);
 assert.doesNotMatch(JSON.stringify((await fixture.api(b,goals)).goals),/Invited student chemistry/);
 const delivered=(await fixture.api(actor,goals)).goals.find(goal=>goal.id===saved.id);
 assert.equal(delivered.telegram.latest.status,'sent');
 assert.equal(delivered.telegram.latest.messageId,sends[0].id);
 await fixture.tick();
 assert.equal(sends.length,1,'a second signed wake cannot resend the same occurrence');

 const rosterPath='/api/student-workspace-access';
 const participant=(await fixture.api(owner,rosterPath)).participants.find(user=>user.actor===actor);
 await fixture.api(owner,rosterPath,{actor,active:false,generation:participant.generation});
 await fixture.api(actor,telegram,undefined,404);
 await fixture.db.prepare("UPDATE records SET data=json_set(data,'$.telegram.dueAt',?,'$.telegram.readyAt',?) WHERE id=?").bind(due,due,enabled.id).run();
 await fixture.tick();
 assert.equal(sends.length,1,'revocation suppresses a newly due wake');
 assert.deepEqual(fixture.unexpected,[]);
});

test('compiled student chat separates conversation, review and one private approval',{timeout:35_000},async t=>{
 const calls=[];
 const fixture=await openWorker(t,async(req,url)=>{
  if(url.href!=='https://api.openai.com/v1/responses')return;
  calls.push(await req.json());
  const reply=calls.length===1?{intent:'commitment',message:'Let’s review the task.'}:{intent:'conversation',message:'We can split the study session into three short blocks.'};
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',
   text:JSON.stringify(reply)}]}]});
 });
 const path='/api/student-workspace/chat';
 const text='Need to return the violet workbook by tomorrow at 16:00';
 const request={operation:'send',text,requestId:crypto.randomUUID(),timeZone:'Europe/London'};
 const draft=await fixture.api(a,path,request);
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0].input,[{role:'user',content:text}]);
 assert.equal(calls[0].store,false);
 assert.equal(calls[0].tools,undefined);
 assert.equal(draft.review.fields.task,'return the violet workbook');
 assert.equal(draft.review.stage,'draft');
 assert.deepEqual(await fixture.api(b,path),{messages:[],review:null});
 assert.equal((await fixture.api(owner,path,undefined,404)).error,'Student chat unavailable.');
 const count=async()=>(await fixture.db.prepare("SELECT count(*) AS count FROM records WHERE kind='student-study-goal'").first()).count;
 assert.equal(await count(),0);
 const ready=await fixture.api(a,path,{operation:'review',reviewId:draft.review.id,fields:draft.review.fields});
 assert.equal(ready.review.stage,'ready');
 assert.equal(Object.hasOwn(ready.review,'token'),false);
 assert.equal(await count(),0);
 const approval={operation:'confirm',reviewId:ready.review.id};
 await fixture.api(b,path,approval,409);
 const [first,second]=await Promise.all([fixture.api(a,path,approval),fixture.api(a,path,approval)]);
 assert.deepEqual(first,second);
 assert.equal(first.review,null);
 assert.equal(first.messages.at(-1).text,'Saved “return the violet workbook” to your private workspace.');
 assert.equal(await count(),1);
 assert.deepEqual(await fixture.api(a,path),first);
 assert.deepEqual(await fixture.api(b,path),{messages:[],review:null});
 const agenda=await fixture.api(a,path,{...request,text:'Show my schedule for tomorrow',requestId:crypto.randomUUID()});
 assert.equal(agenda.attentionBrief.day,'tomorrow');
 assert.deepEqual(agenda.attentionBrief.items,[{kind:'Reminder',title:'return the violet workbook',time:'16:00'}]);
 assert.deepEqual(agenda.messages,first.messages,'the agenda is only in the temporary response');
 assert.deepEqual(await fixture.api(a,path),first,'no schedule question or result was stored');
 assert.equal(calls.length,1,'local workspace reads do not use the provider');
 const chat=await fixture.api(a,path,{...request,text:'Can you help me plan a study session?',requestId:crypto.randomUUID()});
 assert.match(chat.messages.at(-1).text,/three short blocks/);
 assert.equal(calls.length,2);
 const sent=JSON.stringify(calls[1].input);
 assert.match(sent,/Can you help me plan/);
 assert.doesNotMatch(sent,/Show my schedule for tomorrow|Tomorrow ·|Saved “return the violet workbook”/);
 assert.deepEqual(fixture.unexpected,[]);
});

test('compiled invited chat returns only its current private unfinished commitments without history or model use',{timeout:35_000},async t=>{
 const calls=[],f=await openWorker(t,async(req,url)=>{
  if(url.href!=='https://api.openai.com/v1/responses')return;
  calls.push(await req.json());
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({intent:'conversation',message:'Fixture model reply.'})}]}]});
 });
 const actor='open-commitment-student',peer='open-commitment-peer';
 const chat='/api/student-workspace/chat',day='/api/student-workspace/day',access='/api/student-workspace-access';
 for(const who of [actor,peer]){
  const invite=await f.api(owner,'/api/student-invitations',{operation:'create',email:who+'@example.invalid'});
  await f.api(who,'/api/student-workspace/invitation',{operation:'accept',code:invite.code,consentVersion:'student-workspace-consent-v1'});
 }
 const tomorrow=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
 const capture=await f.api(actor,day,{text:'I promised Maya I would return her notes tomorrow at 4pm',timeZone:'UTC'});
 const fields={task:'Return the seminar notes',person:'Maya',personState:'named',date:tomorrow,time:'16:00',timeZone:'UTC',followUp:null};
 const review=await f.api(actor,day,{operation:'review-commitment',fields,version:capture.version});
 for(let i=0;i<2;i++)assert.equal((await f.api(actor,day,{text:'confirm reminder',version:review.version})).stage,'saved');
 const [item]=(await f.api(actor,day+'?day=tomorrow&zone=UTC')).commitments;
 const result=items=>({messages:[],review:null,openCommitments:{filter:'all',items}});
 const expected=[{id:item.id,version:item.version,task:'Return the seminar notes',person:'Maya',date:tomorrow,time:'16:00',timeZone:'UTC',overdue:false}];
 const send=(who,text,status=200)=>f.api(who,chat,{operation:'send',text,timeZone:'UTC',requestId:crypto.randomUUID()},status);
 assert.deepEqual(await send(actor,"What haven't I finished?"),result(expected));
 assert.deepEqual(await send(actor,'Show my unfinished commitments'),result(expected));
 assert.deepEqual(await send(peer,'Show my unfinished commitments'),result([]));
 assert.equal(calls.length,0,'commitment questions must not call the model');
 assert.deepEqual(await f.api(actor,chat),{messages:[],review:null});
 assert.deepEqual(await f.api(peer,chat),{messages:[],review:null});
 const change=await f.api(actor,day,{operation:'review-commitment-change',id:item.id,version:item.version,action:'complete'});
 assert.equal((await f.api(actor,day,{...change,operation:'confirm-commitment-change'})).saved,true);
 assert.deepEqual(await send(actor,'Show my unfinished commitments'),result([]));
 const grant=(await f.api(owner,access)).participants.find(student=>student.actor===actor);
 await f.api(owner,access,{actor,active:false,generation:grant.generation});
 await send(actor,'Show my unfinished commitments',404);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled grocery interpretation keeps unmatched text private and review preserves the exact budget condition',{timeout:30_000},async t=>{
 const product='gid://shopify/Product/2223503769654',variant='20904720433206',reads=[];
 const f=await openWorker(t,async(req,url)=>{
  assert.equal(url.origin,grocer);
  assert.equal(req.headers.get('authorization'),null);
  assert.equal(req.headers.get('cookie'),null);
  reads.push(url.pathname);
  if(url.pathname==='/.well-known/ucp'){
   assert.equal(req.method,'GET');
   return Response.json({ucp:{capabilities:{'dev.ucp.shopping.permalink':[{version:'2026-08-25',config:{endpoint:grocer+'/buy'}}]}}});
  }
  assert.equal(url.pathname,groceryCatalogue);
  assert.equal(req.method,'POST');
  const body=await req.json();
  assert.deepEqual(body.variables,{ids:[product]});
  assert.match(body.query,/^query OronGrocery/);
  assert.doesNotMatch(body.query,/mutation\b|checkout|cartCreate/i);
  const pack='500g';
  return Response.json({data:{localization:{country:{isoCode:'GB'}},nodes:[{
   id:product,handle:'jumbo-oats-organic',title:'Jumbo Oats, Organic',onlineStoreUrl:grocer+'/products/jumbo-oats-organic',
   requiresSellingPlan:false,variants:{pageInfo:{hasNextPage:false},nodes:[{id:'gid://shopify/ProductVariant/'+variant,
    sku:'OKJO/500G',title:pack,selectedOptions:[{name:'Size - buy more & save',value:pack}],
    availableForSale:true,currentlyNotInStock:false,quantityRule:{minimum:1,maximum:null,increment:1},price:{amount:'5.00',currencyCode:'GBP'}}]},
  }]}});
 });
 const request={operation:'interpret',text:'2 bags of oats and lentils, under £10'};
 await f.api('outside-student',grocery,request,404);
 const draft=await f.api(a,grocery,request);
 assert.deepEqual(draft.items,[{product:'oats',pack:null,quantity:2}]);
 assert.deepEqual(draft.unmatched,['lentils']);
 assert.deepEqual(draft.budget,{amount:'10.00',strict:true});
 assert.equal(await f.db.prepare("SELECT COUNT(*) AS n FROM keys WHERE key LIKE 'student-grocery:%'").first('n'),0);
 assert.deepEqual(reads,[]);
 const items=draft.items.map(item=>({...item,pack:'500g'}));
 const check={operation:'review',consent:true,items,budget:draft.budget.amount,strict:draft.budget.strict,version:null};
 const blocked=await f.api(a,grocery,check);
 assert.equal(blocked.review,null);
 assert.match(blocked.message,/outside/i);
 assert.equal(blocked.href,undefined);
 const reviewed=await f.api(a,grocery,{...check,budget:'10.01',version:blocked.version});
 assert.equal(reviewed.review.strict,true);
 assert.deepEqual(reviewed.review.items,items);
 assert.equal(reviewed.href,undefined);
 const reinterpreted=await f.api(a,grocery,{operation:'interpret',text:'one litre of milk'});
 assert.deepEqual(reinterpreted.items,[]);
 assert.deepEqual(reinterpreted.unmatched,['one litre of milk']);
 assert.equal((await f.api(a,grocery)).version,reviewed.version);
 assert.equal((await f.api(b,grocery)).review,null);
 await f.api(b,grocery,{operation:'open',consent:true,version:reviewed.version},409);
 await f.api(a,grocery,{operation:'open',consent:true,version:reviewed.version,strict:false},400);
 assert.deepEqual(reads,[groceryCatalogue,groceryCatalogue]);
 const handoff=await f.api(a,grocery,{operation:'open',consent:true,version:reviewed.version});
 assert.equal(handoff.href,grocer+'/buy/'+variant+':2?continue_to=%2Fcart');
 assert.deepEqual(reads,[groceryCatalogue,groceryCatalogue,groceryCatalogue,'/.well-known/ucp']);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled grocery follow-up saves one open private commitment from an exact basket review',{timeout:30_000},async t=>{
 const product='gid://shopify/Product/2223503769654',variant='20904720433206',reads=[];
 const f=await openWorker(t,async(req,url)=>{
  reads.push(url.pathname);
  assert.equal(url.origin,grocer);assert.equal(url.pathname,groceryCatalogue);assert.equal(req.method,'POST');
  assert.deepEqual((await req.json()).variables,{ids:[product]});
  return Response.json({data:{localization:{country:{isoCode:'GB'}},nodes:[{
   id:product,handle:'jumbo-oats-organic',title:'Jumbo Oats, Organic',onlineStoreUrl:grocer+'/products/jumbo-oats-organic',
   requiresSellingPlan:false,variants:{pageInfo:{hasNextPage:false},nodes:[{id:'gid://shopify/ProductVariant/'+variant,
    sku:'OKJO/500G',title:'500g',selectedOptions:[{name:'Size - buy more & save',value:'500g'}],
    availableForSale:true,currentlyNotInStock:false,quantityRule:{minimum:1,maximum:null,increment:1},price:{amount:'5.00',currencyCode:'GBP'}}]},
  }]}});
 });
 const quote=actor=>f.api(actor,grocery,{operation:'review',version:null,consent:true,items:[{product:'oats',pack:'500g',quantity:1}],budget:'10'});
 const own=await quote(a),peer=await quote(b);
 assert.ok(own.review,own.message);assert.ok(peer.review,peer.message);
 const day=actor=>f.api(actor,'/api/student-workspace/day?day=tomorrow&zone=UTC');
 assert.deepEqual((await day(a)).commitments,[],'quoting a basket does not create a task');
 const date=new Date(Date.now()+86400_000).toISOString().slice(0,10),time='17:30';
 const review=(actor,version,at=time)=>f.api(actor,grocery,{operation:'reviewFollowUp',version,date,time:at,timeZone:'UTC'});
 const reviewed=await review(a,own.version),different=await review(a,own.version,'18:30'),pending=await review(b,peer.version);
 assert.equal(typeof reviewed.token,'string');
 const confirm=(actor,token,status=200)=>f.api(actor,grocery,{operation:'confirmFollowUp',token,approved:true},status);
 const receipt=(actor,token,status=200)=>f.api(actor,grocery,{operation:'followUpStatus',token},status);
 assert.deepEqual((await day(a)).commitments,[],'reviewing the time does not create a task');
 await confirm(b,reviewed.token,409);
 await receipt(b,reviewed.token,409);
 await f.api(a,grocery,{operation:'confirmFollowUp',token:reviewed.token,approved:false},400);
 assert.equal((await receipt(a,reviewed.token)).phase,'reviewable');
 assert.equal((await confirm(a,reviewed.token)).phase,'saved');
 const conflict=await confirm(a,different.token);
 assert.equal(conflict.phase,'conflict');assert.equal(conflict.reminder.time,time);
 await f.api(a,grocery,{operation:'cancel',version:own.version});
 assert.equal((await receipt(a,reviewed.token)).phase,'saved');
 assert.equal((await confirm(a,reviewed.token)).phase,'saved');
 await f.api(b,grocery,{operation:'cancel',version:peer.version});
 assert.equal((await receipt(b,pending.token)).phase,'changed');
 await confirm(b,pending.token,409);
 const saved=await day(a);
 assert.equal(saved.commitments.length,1);
 assert.match(saved.commitments[0].fields.task,/^Check whether I /);
 assert.equal(saved.commitments[0].fields.time,time);
 assert.equal(saved.commitments[0].status,'Unfinished');
 assert.equal(saved.reminders.length,1);assert.equal(saved.reminders[0].telegram,false);
 assert.deepEqual((await day(b)).commitments,[]);
 assert.deepEqual(reads,[groceryCatalogue,groceryCatalogue]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled grocery request checks one real retailer pack after explicit selection',{
 timeout:30_000,skip:process.env.ORON_VERIFY_GROCERY_REQUEST_LIVE!=='1',
},async t=>{
 const productId=456602732,profilePath='/products/split-yellow-peas.js',reads=[];
 const f=await openWorker(t,async(req,url)=>{
  assert.equal(url.origin,grocer);
  assert.equal(url.pathname,groceryCatalogue);
  assert.equal(req.method,'POST');
  assert.equal(req.headers.has('authorization'),false);
  assert.equal(req.headers.has('cookie'),false);
  const body=await req.json();
  assert.deepEqual(body.variables,{ids:['gid://shopify/Product/'+productId]});
  assert.match(body.query,/^query OronGrocery/);
  reads.push(url.pathname);
  const response=await fetch(url,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},
   body:JSON.stringify(body),redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(8_000)});
  return new Response(response.body,{status:response.status,headers:{'content-type':response.headers.get('content-type')??''}});
 });
 const draft=await f.api(a,grocery,{operation:'interpret',text:'500g split yellow peas and milk, under £20'});
 assert.deepEqual(draft.items,[{product:'yellow',pack:'500g',quantity:1}]);
 assert.deepEqual(draft.unmatched,['milk']);
 assert.deepEqual(draft.budget,{amount:'20.00',strict:true});
 assert.deepEqual(reads,[]);
 const result=await f.api(a,grocery,{operation:'review',version:null,consent:true,items:draft.items,budget:draft.budget.amount,strict:draft.budget.strict});
 assert.ok(result.review,result.message);
 assert.equal(result.href,undefined);
 assert.deepEqual(reads,[groceryCatalogue]);
 const exact=await fetch(grocer+profilePath,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(8_000)});
 assert.equal(exact.status,200);
 const offer=await exact.json();
 assert.equal(offer.id,productId);
 const pack=offer.variants.find(candidate=>candidate.title==='500g'&&candidate.available===true);
 assert.ok(pack);
 const quoted=JSON.stringify(result.review.sections);
 assert.ok(quoted.includes(pack.sku)&&quoted.includes('£'+(pack.price/100).toFixed(2)));
 assert.deepEqual(f.unexpected,[]);
 t.diagnostic(offer.title+' '+pack.title+' · '+pack.sku+' · £'+(pack.price/100).toFixed(2));
});

test('compiled test appointment cancellation confirms one exact provider absence without replay',{timeout:40_000},async t=>{
 let row,attempted=0,marked=false;
 const response=(value,status=200)=>Response.json(value,{status,headers:{'x-oron-isolated-instance':bridge.instance}});
 const f=await openWorker(t,async(req,url)=>{
  if(url.origin!==bridge.origin)return;
  if(url.pathname==='/.well-known/oron-appointment-sandbox')return new Response(null,{status:204,headers:{'x-oron-isolated-instance':bridge.instance}});
  assert.equal(req.headers.get('authorization'),bridge.authorization);
  const path=url.pathname.slice('/index.php/api/v1/'.length);
  if(path==='services/1')return response({id:1,name:'Study skills session',price:0,duration:30,attendantsNumber:1});
  if(path==='providers/2')return response({id:2,firstName:'Campus',lastName:'Fixture',timezone:'UTC',services:[1]});
  if(path==='customers/31')return response({id:31,firstName:'Fixture',lastName:'Student A'});
  if(path==='availabilities')return response(['10:00']);
  if(path==='appointments'&&req.method==='POST'){row={...await req.json(),id:101};return response(row,201);}
  if(path==='appointments/101'&&req.method==='DELETE'){assert.equal(url.search,'');attempted++;return redirect({id:101});}
  if(path==='appointments/101'&&req.method==='GET')return attempted?new Response(null,{status:404,...(marked?{headers:{'x-oron-isolated-instance':bridge.instance}}:{})}):response(row);
 },true);
 const req=(actor,input,status)=>f.api(actor,appointments,input,status);
 const date=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
 const draft=await req(a,{operation:'review',date,time:'10:00'}),address={id:draft.id,revision:draft.revision};
 assert.equal((await req(a,{operation:'approve',...address})).receipt,101);
 const reviewed=await req(a,{operation:'review-cancellation',...address});
 assert.equal(reviewed.cancellation.state,'draft');assert.equal(attempted,0);
 const exact={...address,cancellationVersion:reviewed.cancellation.version};
 await req(b,{operation:'approve-cancellation',...exact},409);
 assert.equal((await req(a,{operation:'approve-cancellation',...exact})).cancellation.state,'unknown');
 assert.equal((await req(a,{operation:'check-cancellation',...exact})).cancellation.state,'unknown');
 marked=true;
 const cancelled=await req(a,{operation:'check-cancellation',...exact});
 assert.equal(cancelled.state,'cancelled');assert.equal(cancelled.cancellation.state,'verified');assert.equal(cancelled.receipt,101);
 assert.equal((await req(a,{operation:'approve-cancellation',...exact})).cancellation.state,'verified');
 assert.equal(attempted,1);assert.equal(row.id,101);assert.deepEqual(f.unexpected,[]);
});

test('compiled Plaid Sandbox preserves an uncertain exchange and refuses forged provider outcomes on redirects',{timeout:35_000},async t=>{
 let mode='exchange';
 const calls=[];
 const f=await openWorker(t,async(req,url)=>{
  if(url.origin!=='https://sandbox.plaid.com')return;
  calls.push(url.pathname);
  assert.equal(req.method,'POST');
  assert.equal(req.headers.get('plaid-client-id'),'synthetic-id');
  assert.equal(req.headers.get('plaid-secret'),'synthetic-secret');
  const data=await req.json();
  switch(url.pathname){
   case '/link/token/create':
    assert.deepEqual(data.country_codes,['GB']);
    return Response.json({hosted_link_url:'https://secure.plaid.com/hl/fixture',link_token:'link-sandbox-fixture',expiration:new Date(Date.now()+600_000).toISOString()});
   case '/link/token/get':
    assert.equal(data.link_token,'link-sandbox-fixture');
    return Response.json({link_sessions:[{link_session_id:'fixture-session',results:{item_add_results:[{public_token:'public-sandbox-fixture'}]}}]});
   case '/item/public_token/exchange':
    assert.equal(data.public_token,'public-sandbox-fixture');
    return mode==='exchange'?redirect({error_code:'INVALID_PUBLIC_TOKEN'}):Response.json({access_token:'access-sandbox-fixture'});
   case '/item/get':
    assert.equal(data.access_token,'access-sandbox-fixture');
    return mode==='read'?redirect({error_code:'ITEM_LOGIN_REQUIRED'}):Response.json({status:{transactions:{last_successful_update:new Date().toISOString()}}});
   case '/transactions/get':
    return Response.json({accounts:[{name:'Fixture account',account_id:'private-fixture-id',balances:{current:7,iso_currency_code:'GBP'}}],transactions:[],total_transactions:0});
   case '/item/remove':
    assert.equal(data.access_token,'access-sandbox-fixture');
    return mode==='remove'?redirect({error_code:'ITEM_NOT_FOUND'}):Response.json({request_id:'fixture-remove'});
   default: return undefined;
  }
 });
 const status=()=>f.api(owner,bank),action=(op,input={},expected=200)=>f.api(owner,bank+'/'+op,input,expected);
 assert.equal((await action('start')).stage,'pending');
 await action('finish',{},502);
 const unresolved=await status();
 assert.equal(unresolved.stage,'exchange_unknown');
 const count=calls.length;
 assert.equal((await action('finish')).stage,'exchange_unknown');
 assert.equal(calls.length,count);
 assert.equal((await action('abandon',{abandonId:unresolved.abandonId})).stage,'disconnected');
 mode='normal';
 await action('start');
 assert.equal((await action('finish')).stage,'connected');
 const overview=await action('overview');
 assert.equal(overview.accounts[0].balance,7);
 assert.doesNotMatch(JSON.stringify(overview),/access-sandbox|private-fixture-id/);
 mode='read';
 await action('overview',{reviewRecurring:true},502);
 assert.equal((await status()).stage,'connected');
 mode='remove';
 await action('disconnect',{},502);
 assert.equal((await status()).stage,'disconnecting');
 mode='normal';
 assert.equal((await action('disconnect')).stage,'disconnected');
 assert.deepEqual(f.unexpected,[]);
});

test('compiled isolated appointment bridge verifies one attempted booking after redirect and refuses cross-student checks',{timeout:35_000},async t=>{
 const posts=[],providerRequests=[];
 let mode='handshake';
 const response=(body,status=200)=>Response.json(body,{status,headers:{'x-oron-isolated-instance':bridge.instance}});
 const f=await openWorker(t,async(req,url)=>{
  if(url.origin!==bridge.origin)return;
  providerRequests.push({method:req.method,path:url.pathname});
  if(url.pathname==='/.well-known/oron-appointment-sandbox'){
   assert.equal(req.headers.has('authorization'),false);
   return mode==='handshake'?redirect({instance:bridge.instance}):new Response(null,{status:204,headers:{'x-oron-isolated-instance':bridge.instance}});
  }
  assert.equal(req.headers.get('authorization'),bridge.authorization);
  const path=url.pathname.slice('/index.php/api/v1/'.length);
  if(path==='services/1')return response({id:1,name:'Study skills session',price:0,duration:30,attendantsNumber:1});
  if(path==='providers/2')return response({id:2,firstName:'Fixture',lastName:'Tutor',timezone:'UTC',services:[1]});
  if(path==='customers/31')return response({id:31,firstName:'Fixture',lastName:'Student A'});
  if(path==='availabilities')return response(['10:00','10:15','10:30']);
  if(path==='appointments'&&req.method==='POST'){
   const item={...await req.json(),id:101};posts.push(item);
   return redirect(item);
  }
  if(path==='appointments'){
   assert.equal(url.searchParams.get('customerId'),'31');
   return response(posts);
  }
  if(path==='appointments/101')return mode==='readback'?redirect(posts[0]):response(posts[0]);
  return undefined;
 });
 const date=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
 const req=(actor,input,status)=>f.api(actor,appointments,input,status);
 assert.equal((await req(a,{operation:'slots',date})).kind,'unavailable');
 mode='readback';
 assert.equal((await req(a,{operation:'slots',date})).kind,'available');
 const review=await req(a,{operation:'review',date,time:'10:00'});
 const ids={id:review.id,revision:review.revision};
 await req(b,{operation:'approve',...ids},409);
 assert.equal((await req(a,{operation:'approve',...ids})).state,'unknown');
 assert.equal((await req(a,{operation:'approve',...ids})).state,'unknown');
 assert.equal((await req(a,{operation:'check',...ids})).state,'unknown');
 mode='normal';
 const receipt=await req(a,{operation:'check',...ids});
 assert.equal(receipt.state,'confirmed');
 assert.equal(receipt.receipt,101);
 assert.equal(posts.length,1);
 // Keep the actual provider receipt, but represent a previous grant in the fixture's local record.
 const previousGeneration='active:11111111-1111-4111-8111-111111111111';
 const binding={...bridge.bindings[0],generation:previousGeneration};
 const fingerprint=createHash('sha256').update(JSON.stringify([
  bridge.origin,bridge.instance,bridge.authorization,bridge.providerId,bridge.serviceId,bridge.merchant,bridge.terms,binding,
 ])).digest('hex');
 assert.equal((await f.db.prepare("UPDATE records SET data=json_set(data,'$.generation',?,'$.fingerprint',?) WHERE id=?")
  .bind(previousGeneration,fingerprint,receipt.id).run()).meta.changes,1);
 const beforeRecovery=providerRequests.length;
 const pending=await req(a);
 assert.deepEqual(pending.reviews,[]);
 assert.equal(pending.recoveryAvailable,true);
 assert.equal((await req(b)).recoveryAvailable,undefined);
 assert.equal(providerRequests.length,beforeRecovery,'status never requests a provider receipt');
 const snapshot=await req(a,{operation:'recover-confirmed'});
 const recovered=snapshot.reviews.find(row=>row.id===receipt.id);
 assert.ok(recovered);assert.equal(recovered.receipt,receipt.receipt);
 assert.equal(recovered.state,'confirmed');assert.notEqual(recovered.revision,receipt.revision);
 assert.deepEqual(providerRequests.slice(beforeRecovery).filter(call=>call.path.endsWith('/appointments/101')),
  [{method:'GET',path:'/index.php/api/v1/appointments/101'}]);
 assert.ok(providerRequests.slice(beforeRecovery).every(call=>call.method==='GET'));
 const afterRecovery=providerRequests.length;
 const retry=await req(a,{operation:'recover-confirmed'});
 assert.deepEqual(retry.reviews,snapshot.reviews);
 assert.equal(retry.recoveryAvailable,undefined);
 assert.equal(providerRequests.length,afterRecovery,'recovery replay must not read the same provider receipt again');
 await req(a,{operation:'approve',...ids},409);
 const nextPreview=await req(a,{operation:'review-reschedule',id:recovered.id,revision:recovered.revision,date,time:'10:30'});
 assert.equal(nextPreview.reschedule.state,'draft');
 assert.equal(posts.length,1);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled appointment move verifies the same receipt after a lost update and holds both slots while uncertain',{timeout:40_000},async t=>{
 const providerRows=new Map(),posts=[],updates=[];
 let providerBeforeMove,blockUpdatedReceipt=false;
 const response=(body,status=200)=>Response.json(body,{status,headers:{'x-oron-isolated-instance':bridge.instance}});
 const f=await openWorker(t,async(req,url)=>{
  if(url.origin!==bridge.origin)return;
  if(url.pathname==='/.well-known/oron-appointment-sandbox'){
   assert.equal(req.headers.has('authorization'),false);
   return new Response(null,{status:204,headers:{'x-oron-isolated-instance':bridge.instance}});
  }
  assert.equal(req.headers.get('authorization'),bridge.authorization);
  const path=url.pathname.slice('/index.php/api/v1/'.length);
  if(path==='services/1')return response({id:1,name:'Study skills session',price:0,duration:30,attendantsNumber:1});
  if(path==='providers/2')return response({id:2,firstName:'Fixture',lastName:'Tutor',timezone:'UTC',services:[1]});
  if(path==='customers/31')return response({id:31,firstName:'Fixture',lastName:'Student A'});
  if(path==='customers/32')return response({id:32,firstName:'Fixture',lastName:'Student B'});
  if(path==='availabilities')return response(['10:00','11:00','12:00']);
  if(path==='appointments'&&req.method==='POST'){
   const body=await req.json(),id=101+posts.length;
   providerRows.set(id,{...body,id});posts.push(id);
   return response(providerRows.get(id),201);
  }
  if(/^appointments\/\d+$/.test(path)){
   const item=providerRows.get(Number(path.split('/')[1]));
   if(req.method==='PUT'){
    assert.equal(item.id,101);
    const changes=await req.json();updates.push(changes);
    for(const key of ['id','serviceId','providerId','customerId','status','notes'])if(key in changes)assert.equal(changes[key],item[key]);
    assert.equal(Object.keys(changes).some(key=>!['id','serviceId','providerId','customerId','status','notes','start','end'].includes(key)),false);
    providerBeforeMove=item;
    providerRows.set(item.id,{...item,...changes});
    blockUpdatedReceipt=true;
    return redirect(providerRows.get(item.id));
   }
   assert.equal(req.method,'GET');
   return response(blockUpdatedReceipt&&item.id===101?providerBeforeMove:item);
  }
  return undefined;
 });
 const date=new Date(Date.now()+3*86_400_000).toISOString().slice(0,10);
 const req=(actor,input,status)=>f.api(actor,appointments,input,status);
 async function draft(actor,time){return req(actor,{operation:'review',date,time});}
 const original=await draft(a,'10:00');
 const booking={id:original.id,revision:original.revision};
 const confirmed=await req(a,{operation:'approve',...booking});
 assert.equal(confirmed.state,'confirmed');
 assert.equal(confirmed.receipt,101);
 const move=await req(a,{operation:'review-reschedule',...booking,date,time:'11:00'});
 assert.equal(move.reschedule.state,'draft');
 assert.equal(move.reschedule.previous.start,date+' 10:00:00');
 assert.equal(move.reschedule.quote.start,date+' 11:00:00');
 assert.equal(updates.length,0);
 const command={...booking,rescheduleVersion:move.reschedule.version};
 await req(b,{operation:'approve-reschedule',...command},409);
 const unknown=await req(a,{operation:'approve-reschedule',...command});
 assert.equal(unknown.reschedule.state,'unknown');
 assert.equal((await req(a,{operation:'approve-reschedule',...command})).reschedule.state,'unknown');
 assert.equal((await req(a,{operation:'check-reschedule',...command})).reschedule.state,'unknown');
 for(const time of ['10:00','11:00']){
  const conflicting=await draft(b,time);
  const result=await req(b,{operation:'approve',id:conflicting.id,revision:conflicting.revision});
  assert.equal(result.state,'failed');
 }
 assert.deepEqual(posts,[101]);assert.equal(updates.length,1);
 blockUpdatedReceipt=false;
 const moved=await req(a,{operation:'check-reschedule',...command});
 assert.equal(moved.reschedule.state,'verified');
 assert.equal(moved.quote.start,date+' 11:00:00');
 assert.equal(moved.receipt,101);
 assert.equal(updates.length,1);
 const reopened=await draft(a,'10:00');
 assert.notEqual(reopened.id,original.id);
 assert.equal((await req(a,{operation:'approve',id:reopened.id,revision:reopened.revision})).receipt,102);
 assert.deepEqual(posts,[101,102]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled voice transport separates one-use reminder consent from private commitment review',{timeout:35_000},async t=>{
 const files={ogg:await readFile(new URL('./fixtures/student-capture/reminder.ogg',import.meta.url)),
  m4a:await readFile(new URL('./fixtures/student-capture/reminder.m4a',import.meta.url))};
 const messages=[],calls=[];
 let rejected=true,transcript='Remind me to pack the index card';
 const f=await openWorker(t,async(req,url)=>{
  if(url.origin==='https://api.telegram.org'){
   const method=url.pathname.split('/').at(-1);
   if(url.pathname.startsWith('/file/bot'+bot+'/voice/')){
    const extension=method.split('.').at(-1);assert.ok(files[extension]);
    return new Response(files[extension]);
   }
   assert.ok(url.pathname.startsWith('/bot'+bot+'/'));
   if(method==='getMe')return Response.json({ok:true,result:{id:123456,is_bot:true,username:'PrivateFixtureBot'}});
   if(method==='getWebhookInfo')return Response.json({ok:true,result:{url:webhook}});
   if(method==='getFile'){
    const {file_id:id}=await req.json();assert.ok(files[id]);
    return Response.json({ok:true,result:{file_id:id,file_unique_id:'unique_'+id,file_size:files[id].length,file_path:'voice/'+id+'.'+id}});
   }
   if(method==='sendMessage'){
    const {chat_id,text}=await req.json();messages.push({chat:String(chat_id),text});
    return Response.json({ok:true,result:{chat:{type:'private',id:Number(chat_id)},message_id:100+messages.length}});
   }
  }
  if(url.href==='https://api.openai.com/v1/audio/transcriptions'){
   assert.equal(req.headers.get('authorization'),'Bearer '+voiceCredential);
   const form=await req.formData(),file=form.get('file'),ext=file.name.split('.').at(-1);
   assert.deepEqual(Buffer.from(await file.arrayBuffer()),files[ext]);calls.push(ext);
   return rejected?redirect({text:transcript}):Response.json({text:transcript});
  }
  return undefined;
 });
 const voice=(id,chat=101)=>f.update(chat,{voice:{file_id:id,file_unique_id:'unique_'+id,file_size:files[id].length,duration:4,mime_type:id==='ogg'?'audio/ogg':'audio/x-m4a'}});
 const say=async(chat,text)=>{await f.hook(f.update(chat,{text}));return messages.at(-1).text;};
 const brief=actor=>f.api(actor,'/api/student-workspace/day?day=tomorrow&zone=Europe%2FLondon');
 await f.link(a,101);await f.link(b,202);
 await f.hook(voice('ogg'));assert.deepEqual(calls,[]);
 assert.match(await say(101,'voice reminder'),/one voice note.*OpenAI/);
 const refused=voice('ogg');
 await f.hook(refused);
 assert.match(messages.at(-1).text,/couldn’t use that voice note/);
 assert.doesNotMatch(messages.at(-1).text,/index card/);
 await f.hook(refused);
 assert.deepEqual(calls,['ogg']);
 assert.equal((await brief(a)).reminders.length,0);
 rejected=false;
 await say(101,'voice reminder');await f.hook(voice('m4a'));
 assert.match(messages.at(-1).text,/When should I remind you.*index card/);
 assert.equal((await brief(a)).reminders.length,0);
 assert.match(await say(202,'confirm reminder'),/no current reminder/i);
 assert.match(await say(101,'tomorrow at 15:30'),/index card[\s\S]*15:30/);
 assert.match(await say(101,'confirm reminder'),/Saved.*index card/);
 assert.equal((await brief(a)).reminders.length,1);
 assert.equal((await brief(b)).reminders.length,0);
 transcript='I promised Noor I would bring the poster by tomorrow at 4pm.';
 const readyAt=messages.length;
 await say(202,'voice commitment');await f.hook(voice('ogg',202));
 assert.match(messages.at(-1).text,/voice commitment is ready for review in Your day/);
 const day='/api/student-workspace/day',load={operation:'load-voice-commitment'};
 await f.api(a,day,load,409);
 assert.deepEqual(await f.api(b,day,load),{text:transcript});
 assert.deepEqual((await brief(b)).commitments,[]);
 const candidate=await f.api(b,day,{text:transcript,timeZone:'Europe/London'});
 assert.equal(candidate.stage,'pending');assert.equal(candidate.commitmentFields.person,'Noor');assert.equal(candidate.commitmentFields.time,'16:00');
 const review=await f.api(b,day,{operation:'review-commitment',fields:candidate.commitmentFields,version:candidate.version});
 assert.equal(review.stage,'review');assert.deepEqual((await brief(b)).commitments,[]);
 const approve={text:'confirm reminder',version:review.version};
 await f.api(a,day,approve,409);await f.api(b,day,approve);await f.api(b,day,approve);
 assert.deepEqual((await brief(a)).commitments,[]);
 assert.deepEqual((await brief(b)).commitments.map(c=>[c.fields.person,c.fields.time,c.status]),[['Noor','16:00','Unfinished']]);
 assert.deepEqual((await brief(b)).reminders,[]);
 assert.doesNotMatch(JSON.stringify(messages.slice(readyAt)),/Noor|poster|tomorrow|4pm/);
 assert.deepEqual(calls,['ogg','m4a','ogg']);
 assert.deepEqual(f.unexpected,[]);
});

const dining='/api/student-workspace/dining',cheeky='https://cheekytable.com';
const dish='https://www.dishoom.com/borough/';

test('compiled student rail handoff keeps exact stations and saves only one approved private reminder',{timeout:30_000},async t=>{
 const f=await openWorker(t,async()=>null);
 const path='/api/student-workspace/rail-journey';
 const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',dateStyle:'short'});
 const [year,month,day]=dateFormat.format(Date.now()).split('-').map(Number);
 const dateAfter=days=>new Date(Date.UTC(year,month-1,day+days)).toISOString().slice(0,10);
 const date=dateAfter(2),reminderDate=dateAfter(1);
 const stationSearch={operation:'search',query:'KGX'};
 const result=await f.api(a,path,stationSearch);
 assert.deepEqual(result.stations[0],{code:'KGX',name:'London Kings Cross'});
 assert.ok(result.stations.length<=8);
 assert.match(result.stationIndexDate,/^\d{4}-\d{2}-\d{2}$/);
 assert.deepEqual((await f.api(b,path,{operation:'search',query:'Bristol Temple Meads'})).stations[0],
  {code:'BRI',name:'Bristol Temple Meads'});
 await f.api('outside-student',path,stationSearch,404);
 await f.api(owner,path,stationSearch,404);
 const preview={operation:'preview',from:'KGX',to:'EDB',date,time:'10:15'};
 await f.api(a,path,{...preview,to:'KGX'},400);
 await f.api(a,path,{...preview,time:'10:17'},400);
 await f.api(a,path,{...preview,date:dateAfter(-1)},400);
 await f.api(a,path,{...preview,from:'ZZT'},400);
 const journey=await f.api(a,path,preview);
 assert.equal(journey.kind,'journey');
 assert.deepEqual(journey.from,{code:'KGX',name:'London Kings Cross'});
 assert.deepEqual(journey.to,{code:'EDB',name:'Edinburgh'});
 assert.equal(journey.date,date);assert.equal(journey.time,'10:15');
 const link=new URL(journey.plannerUrl);
 assert.equal(link.origin,'https://www.nationalrail.co.uk');
 assert.equal(link.pathname,'/journey-planner/');assert.equal(link.hash,'');
 assert.deepEqual(Object.fromEntries(link.searchParams),{
  type:'single',origin:'KGX',destination:'EDB',leavingType:'departing',
  leavingDate:date.slice(8)+date.slice(5,7)+date.slice(2,4),leavingHour:'10',leavingMin:'15',adults:'1',
 });
 const followUp={operation:'reviewFollowUp',token:journey.token,date:reminderDate,time:'18:00'};
 await f.api(b,path,followUp,409);
 await f.api(a,path,{...followUp,date,time:'10:15'},400);
 const pending=await f.api(a,path,followUp);
 const alternate=await f.api(a,path,{...followUp,time:'19:00'});
 assert.equal(pending.kind,'follow-up-review');
 assert.equal(pending.date,reminderDate);
 assert.equal(pending.time,'18:00');
 assert.match(pending.title,/London Kings Cross.*Edinburgh/);
 const status={operation:'followUpStatus',token:pending.token};
 assert.equal((await f.api(a,path,status)).kind,'follow-up-reviewable');
 const agenda=actor=>f.api(actor,'/api/student-workspace/day?day=tomorrow&zone=Europe%2FLondon');
 assert.deepEqual((await agenda(a)).commitments,[]);
 const confirm={operation:'confirmFollowUp',token:pending.token,approved:true};
 await f.api(a,path,{...confirm,approved:false},400);
 await f.api(b,path,confirm,409);
 assert.deepEqual((await agenda(a)).commitments,[]);
 const [saved,replay]=await Promise.all([f.api(a,path,confirm),f.api(a,path,confirm)]);
 assert.equal(saved.kind,'follow-up-saved');assert.deepEqual(replay,saved);
 assert.deepEqual(await f.api(a,path,status),saved);
 assert.deepEqual(await f.api(a,path,{...confirm,token:alternate.token}),{
  kind:'follow-up-conflict',reminder:saved.reminder,
 });
 const updated=await agenda(a);
 assert.equal(updated.commitments.length,1);
 assert.equal(updated.reminders.length,1);
 assert.equal(updated.reminders[0].telegram,false);
 assert.deepEqual((await agenda(b)).commitments,[]);
 const peerJourney=await f.api(b,path,preview);
 const peerReview=await f.api(b,path,{...followUp,token:peerJourney.token});
 const peerSaved=await f.api(b,path,{...confirm,token:peerReview.token});
 assert.equal(peerSaved.kind,'follow-up-saved');
 assert.notEqual(peerSaved.reminder.id,saved.reminder.id);
 assert.equal((await agenda(a)).reminders[0].id,saved.reminder.id);
 assert.equal((await agenda(b)).reminders[0].id,peerSaved.reminder.id);
 const accessPath='/api/student-workspace-access';
 const accessChange=async(active,generation)=>{
  const roster=await f.api(owner,accessPath,{actor:a,active,generation});
  return roster.participants.find(participant=>participant.actor===a);
 };
 const revoked=await accessChange(false,null);
 await f.api(a,path,status,404);
 const restored=await accessChange(true,revoked.generation);
 assert.equal(restored.active,true);assert.notEqual(restored.generation,revoked.generation);
 await f.api(a,path,confirm,409);
 const reopened=await f.api(a,path,preview);
 const restoredReceipt=await f.api(a,path,{...followUp,token:reopened.token});
 assert.equal(restoredReceipt.kind,'follow-up-saved');
 assert.deepEqual(restoredReceipt.reminder,saved.reminder);
 assert.equal((await agenda(a)).reminders.length,1);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student dining verifies an exact live-shaped slot and saves one private follow-up',{timeout:35_000},async t=>{
 const slug='fixture-study-kitchen',listPath='/api/agents/restaurants',name='Fixture Study Kitchen';
 const location={slug,name,city:'London',address:'22 Fixture Street, London',timezone:'UTC',url:cheeky+'/'+slug,
  bookingUrl:cheeky+'/'+slug+'/book',maxPartySize:8,maxAdvanceDays:20,bookingLeadMinutes:0,bookingNotice:null};
 const calls=[];
 let directory='ready',availability='ready';
 const date=new Date(Date.now()+2*86400_000).toISOString().slice(0,10);
 const reminderDate=new Date(Date.now()+86400_000).toISOString().slice(0,10);
 const startTime=date+'T19:30:00Z';
 const f=await openWorker(t,async(req,url)=>{
  assert.equal(req.method,'GET');
  assert.equal(req.headers.get('authorization'),null);
  assert.equal(req.headers.get('cookie'),null);
  assert.equal(req.headers.get('referer'),null);
  calls.push(url.href);
  if(url.href===dish)return new Response('<title>Indian Restaurant Borough | London Bridge | Dishoom</title>',{headers:{'content-type':'text/html; charset=utf-8'}});
  assert.equal(url.origin,cheeky);
  if(url.pathname===listPath){
   assert.deepEqual(Object.fromEntries(url.searchParams),{city:'London',limit:'12'});
   if(directory==='outage')return new Response(null,{status:503});
   return Response.json({data:{restaurants:directory==='empty'?[]:[location],nextCursor:null}});
  }
  if(url.pathname===listPath+'/'+slug)return Response.json({data:location});
  assert.equal(url.pathname,listPath+'/'+slug+'/availability');
  assert.deepEqual(Object.fromEntries(url.searchParams),{date,partySize:'3'});
  return Response.json({data:{restaurant:name,timezone:'UTC',date,partySize:3,isOpen:true,bookingMode:'human_confirmation_required',
   notice:'Confirm terms in the venue booking form.',bookingUrl:location.bookingUrl,
   checkedAt:new Date(Date.now()-(availability==='stale'?180000:0)).toISOString(),
   slots:availability==='empty'?[]:[{time:'19:30',startTime,service:'Dinner'}]}});
 });
 const search={operation:'search',city:'London',query:''};
 await f.api('outside-student',dining,search,404);
 assert.deepEqual(calls,[]);
 const result=await f.api(a,dining,search);
 assert.equal(result.coverage,'complete');
 const venue=result.venues.find(item=>item.name===name),official=result.venues.find(item=>item.name==='Dishoom Borough');
 assert.ok(venue.token);assert.ok(official.token);
 assert.equal(venue.bookingUrl,undefined);assert.equal(official.bookingUrl,undefined);
 const check={operation:'check',token:venue.token,date,partySize:3,time:'19:30'};
 await f.api(b,dining,check,409);
 await f.api(a,dining,{...check,partySize:0},400);
 assert.equal(calls.length,1);
 const checked=await f.api(a,dining,check);
 assert.equal(checked.kind,'availability');
 assert.equal(checked.requestedTime,'19:30');
 assert.equal(checked.bookingUrl,undefined);
 assert.deepEqual(checked.slots,[{time:'19:30',startTime,service:'Dinner'}]);
 const plan={operation:'review',token:checked.token,slot:startTime};
 await f.api(b,dining,plan,409);
 await f.api(a,dining,{...plan,slot:date+'T19:45:00Z'},409);
 const handoff=await f.api(a,dining,plan);
 assert.equal(handoff.selectedTime,'19:30');assert.equal(handoff.availability,'observed');
 assert.equal(handoff.bookingUrl,location.bookingUrl);
 assert.equal(calls.length,3,'review is a local operation');
 const followUp={operation:'reviewFollowUp',token:handoff.token,date:reminderDate,time:'17:30',timeZone:'UTC'};
 const pending=await f.api(a,dining,followUp),alternate=await f.api(a,dining,{...followUp,time:'18:30'});
 assert.equal(pending.kind,'follow-up-review');assert.equal(pending.title,'Check my booking plan for '+name);
 const day=actor=>f.api(actor,'/api/student-workspace/day?day=tomorrow&zone=UTC');
 assert.deepEqual((await day(a)).commitments,[]);
 const consent={operation:'confirmFollowUp',token:pending.token,approved:true};
 await f.api(b,dining,consent,409);
 const [saved,replayed]=await Promise.all([f.api(a,dining,consent),f.api(a,dining,consent)]);
 assert.equal(saved.kind,'follow-up-saved');assert.deepEqual(replayed,saved);
 assert.deepEqual(await f.api(a,dining,{operation:'followUpStatus',token:pending.token}),saved);
 const existing=await f.api(a,dining,{...consent,token:alternate.token});
 assert.equal(existing.kind,'follow-up-conflict');assert.deepEqual(existing.reminder,saved.reminder);
 const today=await day(a);
 assert.equal(today.commitments.length,1);
 assert.equal(today.reminders.length,1);
 assert.equal(today.reminders[0].telegram,false);
 assert.deepEqual((await day(b)).commitments,[]);
 const direct=await f.api(a,dining,{...check,token:official.token});
 assert.equal(direct.kind,'direct');assert.deepEqual(direct.slots,[]);
 const reviewedDirect=await f.api(a,dining,{operation:'review',token:direct.token,slot:null});
 assert.equal(reviewedDirect.availability,'not-checked');assert.equal(reviewedDirect.bookingUrl,dish);
 const sameVenue=(await f.api(b,dining,search)).venues.find(item=>item.name===name);
 assert.ok(sameVenue?.token);
 const sameSlot=await f.api(b,dining,{...check,token:sameVenue.token});
 const samePlan=await f.api(b,dining,{...plan,token:sameSlot.token});
 const readsBeforePeerApproval=calls.length;
 const sameReminder=await f.api(b,dining,{...followUp,token:samePlan.token});
 const peerSaved=await f.api(b,dining,{...consent,token:sameReminder.token});
 assert.equal(peerSaved.kind,'follow-up-saved');
 assert.notEqual(peerSaved.reminder.id,saved.reminder.id);
 assert.deepEqual(await f.api(b,dining,{operation:'followUpStatus',token:sameReminder.token}),peerSaved);
 assert.equal((await day(b)).reminders[0].id,peerSaved.reminder.id);
 assert.equal((await day(a)).reminders[0].id,saved.reminder.id);
 assert.equal(calls.length,readsBeforePeerApproval);
 // The independent outage and stale-read cases start in the next provider quota window.
 await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',0) WHERE key='monitor-rate:dining' OR key GLOB 'monitor-rate-owner:dining:*'").run();
 directory='outage';
 const fallback=await f.api(b,dining,search);
 assert.equal(fallback.coverage,'unavailable');
 assert.ok(fallback.venues.every(item=>item.source==='restaurant-site'));
 directory='ready';availability='empty';
 const peer=await f.api(b,dining,search);
 const peerCheck={...check,token:peer.venues.find(item=>item.name===name).token};
 const noTimes=await f.api(b,dining,peerCheck);
 assert.equal(noTimes.kind,'availability');assert.deepEqual(noTimes.slots,[]);
 availability='stale';
 await f.api(b,dining,peerCheck,502);
 directory='empty';
 const empty=await f.api(a,dining,{...search,query:'different venue'});
 assert.deepEqual(empty.venues,[]);assert.equal(empty.coverage,'complete');
 assert.deepEqual(f.unexpected,[]);
});

test('compiled restaurant discovery verifies the real public directory and a curated official page',{
 timeout:40_000,skip:process.env.ORON_VERIFY_DINING_LIVE!=='1',
},async t=>{
 const calls=[];
 const f=await openWorker(t,async(req,url)=>{
  assert.equal(req.method,'GET');
  assert.equal(req.headers.get('authorization'),null);
  assert.ok(url.href===dish||url.href===cheeky+'/api/agents/restaurants?city=London&limit=12');
  const read=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(10_000),headers:{Accept:url.href===dish?'text/html':'application/json'}});
  calls.push({url:url.href,status:read.status});
  return read;
 });
 const listing=await f.api(a,dining,{operation:'search',city:'London',query:'Dishoom Borough'});
 assert.notEqual(listing.coverage,'unavailable');
 const result=listing.venues.find(item=>item.source==='restaurant-site'&&item.name==='Dishoom Borough');
 assert.ok(result,JSON.stringify(listing.venues.map(item=>item.name)));
 const date=new Date(Date.now()+86400_000).toISOString().slice(0,10);
 const checked=await f.api(a,dining,{operation:'check',token:result.token,date,partySize:2,time:'17:30'});
 assert.equal(checked.kind,'direct');assert.deepEqual(checked.slots,[]);
 const handoff=await f.api(a,dining,{operation:'review',token:checked.token,slot:null});
 assert.equal(handoff.bookingUrl,dish);assert.equal(handoff.availability,'not-checked');
 assert.deepEqual(calls.map(call=>call.status),[200,200]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student monthly budgets stay distinct across months, currencies, categories and approved revisions',{timeout:35_000},async t=>{
 const f=await openWorker(t,async()=>{throw new Error('Budget controls must stay in this workspace.');});
 const path='/api/student-workspace/spending-ledger/budgets',month='2031-06',next='2031-07';
 const monthly=(actor,period=month,status=200)=>f.api(actor,path+'?month='+period,undefined,status);
 const edit=(actor,overrides={},status=200)=>f.api(actor,path,{operation:'review',month,currency:'GBP',category:'Campus food',limit:'200',buffer:'20',expectedVersion:null,...overrides},status);
 const confirm=(actor,token,status=200)=>f.api(actor,path,{operation:'confirm',approved:true,token},status);
 const receipt=(actor,token,status=200)=>f.api(actor,path,{operation:'status',token},status);
 await monthly(owner,month,404);
 await monthly(a,'2031-13',400);
 assert.deepEqual((await monthly(a)).targets,[]);
 await edit(a,{currency:'JPY',limit:'50.00',buffer:''},400);
 const largerBuffer=await edit(a,{currency:'GBP',limit:'10',buffer:'10.01'});
 assert.equal(largerBuffer.target.bufferMinor,1001);
 await edit(a,{category:'Private\u202e label'},400);
 const candidate=await edit(a),staleEmpty=await edit(a,{category:'campus  FOOD',limit:'220'});
 assert.equal(candidate.action,'save');
 assert.equal(candidate.target.limitMinor,20000);
 assert.equal(candidate.target.bufferMinor,2000);
 assert.deepEqual((await monthly(a)).targets,[]);
 await receipt(b,candidate.token,409);
 await confirm(b,candidate.token,409);
 await f.api(a,path,{operation:'confirm',token:candidate.token,approved:false},400);
 assert.deepEqual(await receipt(a,candidate.token),{kind:'reviewable'});
 const [saved,same]=await Promise.all([confirm(a,candidate.token),confirm(a,candidate.token)]);
 assert.equal(saved.kind,'saved');assert.deepEqual(same,saved);
 assert.deepEqual(await receipt(a,candidate.token),saved);
 assert.deepEqual(await receipt(a,staleEmpty.token),{kind:'changed'});
 assert.deepEqual((await monthly(b)).targets,[]);
 assert.deepEqual((await monthly(a,next)).targets,[]);
 const distinct=await Promise.all([
  edit(a,{currency:'KWD',limit:'2.875',buffer:'0.125'}),
  edit(a,{category:'',limit:'650',buffer:'0.00'}),
  edit(a,{month:next,limit:'210',buffer:''}),
 ]);
 await Promise.all(distinct.map(review=>confirm(a,review.token)));
 assert.deepEqual((await monthly(a)).targets.map(item=>[item.currency,item.category,item.limitMinor,item.bufferMinor]),
  [['GBP','',65000,0],['GBP','Campus food',20000,2000],['KWD','Campus food',2875,125]]);
 assert.deepEqual((await monthly(a,next)).targets.map(item=>item.limitMinor),[21000]);
 const version=saved.target.version;
 const revision=await edit(a,{category:'campus  FOOD',expectedVersion:version,limit:'240'});
 const older=await edit(a,{expectedVersion:version,limit:'300'});
 const revised=await confirm(a,revision.token);
 assert.equal(revised.target.id,saved.target.id);assert.notEqual(revised.target.version,version);
 assert.equal(revised.target.limitMinor,24000);
 assert.deepEqual(await receipt(a,older.token),{kind:'changed'});
 await confirm(a,older.token,409);

 const removal=await f.api(a,path,{operation:'reviewRemove',month,currency:'GBP',category:'Campus food',expectedVersion:revised.target.version});
 assert.equal(removal.action,'remove');
 assert.equal((await monthly(a)).targets.length,3);
 const removed=await confirm(a,removal.token);
 assert.deepEqual(removed,{kind:'removed',id:saved.target.id,month});
 assert.deepEqual(await receipt(a,removal.token),removed);
 assert.deepEqual(await confirm(a,removal.token),removed);
 assert.equal((await monthly(a)).targets.length,2);
 await confirm(a,staleEmpty.token,409);
 const explicit=await edit(a,{limit:'150',buffer:''});
 assert.equal((await confirm(a,explicit.token)).target.limitMinor,15000);

 const scopeData=new TextEncoder().encode(JSON.stringify(['student-journal-v1',owner,a]));
 const digest=Buffer.from(await crypto.subtle.digest('SHA-256',scopeData)).toString('hex');
 const scope='student-journal:'+digest;
 const raw=await f.db.prepare('SELECT value FROM keys WHERE key=?').bind('student-monthly-budget:v1:'+scope).first();
 assert.ok(raw?.value);assert.doesNotMatch(raw.value,/Campus food|2031-06|limitMinor/);
 const prepared=await edit(a,{category:'Travel',limit:'24'});
 await f.db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('student-workspace-access:'+scope,'revoked:'+crypto.randomUUID(),Date.now()).run();
 await monthly(a,month,404);
 await confirm(a,prepared.token,404);
 assert.deepEqual((await monthly(b)).targets,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student expense batch commits the reviewed rows once and retains its receipt through an edit',{timeout:60_000},async t=>{
 const f=await openWorker(t,async()=>{throw new Error('Private CSV import must stay in this workspace.');});
 const ledger='/api/student-workspace/spending-ledger',reviewPath=ledger+'/import-batch-review',confirmPath=ledger+'/import-batch-confirm';
 const digest='8'.repeat(64);
 const expense=(row,amount,currency='GBP')=>({row,fields:{date:'2031-06-04',amount,currency,category:'Field trip'}});
 const selected=[expense(3,'7.50'),expense(8,'7.50'),expense(11,'2.875','KWD')];
 const review=await f.api(a,reviewPath,{digest,rows:selected});
 assert.deepEqual(review.entries.map(({row,fields})=>[row,fields.amountMinor,fields.currency]),[[3,750,'GBP'],[8,750,'GBP'],[11,2875,'KWD']]);
 assert.deepEqual((await f.api(a,ledger)).entries,[]);
 const overlapping=await f.api(a,reviewPath,{digest,rows:[selected[0],expense(12,'4.25')]});
 const approve=token=>({confirmed:true,token});
 await f.api(b,confirmPath,approve(review.token),409);
 const [committed,replayed]=await Promise.all([f.api(a,confirmPath,approve(review.token)),f.api(a,confirmPath,approve(review.token))]);
 assert.deepEqual(replayed,committed);
 assert.equal(committed.entries.length,3);
 assert.equal(new Set(committed.entries.map(entry=>entry.id)).size,3);
 await f.api(a,confirmPath,approve(overlapping.token),409);
 const first=committed.entries.find(entry=>entry.source.row===3);
 const correction=await f.api(a,ledger+'/review',{operation:'edit',id:first.id,expectedVersion:first.version,fields:{...selected[0].fields,category:'Materials',kind:'expense',basis:'recorded'}});
 const edited=await f.api(a,ledger+'/confirm',approve(correction.token));
 assert.deepEqual(await f.api(a,confirmPath,approve(review.token)),edited);
 assert.equal(edited.entries.find(entry=>entry.id===first.id).category,'Materials');
 assert.deepEqual(edited.entries.map(entry=>entry.source.row).sort((x,y)=>x-y),[3,8,11]);
 assert.deepEqual((await f.api(b,ledger)).entries,[]);

 const scopeHash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['student-journal-v1',owner,a])));
 const scope='student-journal:'+Buffer.from(scopeHash).toString('hex');
 const raw=await f.db.prepare('SELECT value FROM keys WHERE key=?').bind('private-manual-ledger:v1:'+scope).first();
 assert.ok(raw?.value);assert.doesNotMatch(raw.value,/Field trip|Materials|2031-06-04|amountMinor/);
 const pending=await f.api(a,reviewPath,{digest,rows:[expense(16,'12.50'),expense(18,'3.25')]});
 await f.db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('student-workspace-access:'+scope,'revoked:'+crypto.randomUUID(),Date.now()).run();
 await f.api(a,confirmPath,approve(pending.token),404);
 assert.equal((await f.db.prepare('SELECT value FROM keys WHERE key=?').bind('private-manual-ledger:v1:'+scope).first()).value,raw.value);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled grocery recipe preview preserves ingredients and leaves the basket untouched',{timeout:30_000},async t=>{
 const path='/blogs/recipes/carlin-pea-pearl-barley-and-tomato-stew',url=grocer+path;
 const reads=[];
 let deny=false,revokeOnRead=false;
 const f=await openWorker(t,async(req,target)=>{
  assert.equal(req.method,'GET');
  assert.equal(target.origin,grocer);
  assert.equal(target.search,'');
  assert.equal(req.headers.get('authorization'),null);
  assert.equal(req.headers.get('cookie'),null);
  reads.push(target.pathname);
  if(target.pathname==='/robots.txt')return new Response('User-agent: *\n'+(deny?'Disallow: /blogs/recipes/':'Disallow:')+'\n',{headers:{'content-type':'text/plain'}});
  assert.equal(target.pathname,path);
  if(revokeOnRead){
   const scopeData=new TextEncoder().encode(JSON.stringify(['student-journal-v1',owner,a]));
   const digest=Buffer.from(await crypto.subtle.digest('SHA-256',scopeData)).toString('hex');
   await f.db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('student-workspace-access:student-journal:'+digest,'revoked:'+crypto.randomUUID(),Date.now()).run();
  }
  return new Response('<!doctype html><html><head><link rel="canonical" href="'+url+'"></head><body><main><h1 class="headline">Carlin Pea &amp; Tomato Stew</h1><div class="article_content"><table><tbody><tr><td><h4>Ingredients</h4><ul><li>500g <a href="/products/black-badger-carlin-peas-non-organic">Carlin Peas</a></li><li>75g Jumbo Oats or Rolled Oats</li><li>250g Pearl Barley</li><li>1 tbsp Olive Oil</li></ul></td></tr></tbody></table><h4>Method</h4><ol><li>Cook the peas.</li></ol></div></main></body></html>',{headers:{'content-type':'text/html'}});
 });
 const preview={operation:'previewRecipe',url};
 await f.api('outside-student',grocery,preview,404);
 await f.api(a,grocery,{...preview,url:'https://other.invalid'+path},400);
 await f.api(a,grocery,{...preview,consent:true},400);
 assert.deepEqual(reads,[]);
 const recipe=await f.api(a,grocery,{...preview,url:url+'?utm_source=private#ingredients'});
 assert.deepEqual(recipe,{
  source:{title:'Carlin Pea & Tomato Stew',url},
  matched:[{ingredient:'500g Carlin Peas',product:'carlin'}],
  unmatched:['75g Jumbo Oats or Rolled Oats','250g Pearl Barley','1 tbsp Olive Oil'],
 });
 const own=await f.api(a,grocery);
 assert.equal(own.version,null);assert.equal(own.review,null);
 assert.equal((await f.api(b,grocery)).review,null);
 assert.deepEqual(reads,['/robots.txt',path]);
 deny=true;
 await f.api(a,grocery,preview,403);
 assert.deepEqual(reads,['/robots.txt',path,'/robots.txt']);
 deny=false;revokeOnRead=true;
 await f.api(a,grocery,preview,404);
 assert.equal(await f.db.prepare("SELECT COUNT(*) AS n FROM keys WHERE key LIKE 'student-grocery:%'").first('n'),0);
 assert.deepEqual(reads,['/robots.txt',path,'/robots.txt','/robots.txt',path]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled grocery recipe preview reads a real Hodmedod’s article without fetching prices',{
 skip:process.env.ORON_RECIPE_LIVE!=='1',timeout:30_000,
},async t=>{
 const path='/blogs/recipes/carlin-pea-pearl-barley-and-tomato-stew',url=grocer+path,reads=[];
 const f=await openWorker(t,async(req,destination)=>{
  assert.equal(req.method,'GET');
  assert.equal(destination.origin,grocer);
  assert.ok(['/robots.txt',path].includes(destination.pathname));
  assert.equal(destination.search,'');
  assert.equal(req.headers.get('authorization'),null);
  assert.equal(req.headers.get('cookie'),null);
  reads.push(destination.pathname);
  return fetch(destination.href,{redirect:'manual',credentials:'omit',headers:{'User-Agent':'OronWatch',Accept:req.headers.get('accept')??'*/*'},signal:AbortSignal.timeout(8000)});
 });
 const result=await f.api(a,grocery,{operation:'previewRecipe',url});
 assert.equal(result.source.url,url);
 assert.match(result.source.title,/Carlin Pea/);
 assert.ok(result.matched.some(line=>line.product==='carlin'&&/500\s*g/i.test(line.ingredient)));
 assert.ok(result.unmatched.some(line=>/Pearl Barley/i.test(line)));
 assert.deepEqual(reads,['/robots.txt',path]);
 assert.equal((await f.api(a,grocery)).review,null);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled ride handoff keeps a rider-reported outcome private across web and paired Telegram',{timeout:30_000},async t=>{
 const selections=[],telegramCalls=[];
 const f=await openWorker(t,async(req,url)=>{
  if(url.hostname==='api.openai.com'){
   const body=await req.json();
   if(body.text?.format?.name==='personal_memory_facts')return Response.json({},{status:503});
   const input=JSON.parse(body.input);
   const prompts={
    'The owner requested or answered an explicit ride handoff review.':'prepare_ride_handoff',
    'The owner asks for the current status of their private ride handoff.':'read_ride_handoff_outcome',
    'The owner explicitly reports the result of their private ride handoff. The report and its identifier stay local.':'record_ride_handoff_outcome',
   };
   const selection=prompts[input.message];
   assert.ok(selection,'The model gets a neutral task without the route, outcome or ID');
   assert.deepEqual(input.recentTurns,[]);
   assert.ok(body.tools.some(tool=>tool.name===selection));
   selections.push(selection);
   return Response.json({output:[{type:'function_call',name:selection,arguments:'{}'}]});
  }
  if(url.hostname==='api.telegram.org'){
   const method=url.pathname.split('/').at(-1);
   if(method==='getWebhookInfo')return Response.json({ok:true,result:{url:webhook}});
   telegramCalls.push({method,...await req.json()});
   return Response.json({ok:true,result:{message_id:43000+telegramCalls.length}});
  }
 });
 const room=await f.api(owner,'/api/conversations',{},201);
 await f.db.prepare('INSERT INTO keys VALUES(?,?,?)')
  .bind('default-conversation:'+owner,room.id,Date.now()).run();
 const send=(message,requestId=crypto.randomUUID())=>f.api(owner,'/api/chat',{conversationId:room.id,message,requestId});
 const draft=await send('Get an Uber from London Euston station to London Paddington station');
 assert.deepEqual(draft.reply.sources,[]);
 const prepared=await send('Prepare Uber link');
 assert.equal(new URL(prepared.reply.sources[0].url).origin,'https://m.uber.com');
 const id=JSON.stringify(prepared.reply.sections).match(/Handoff ID · ([a-f0-9]{16})/)?.[1];
 assert.ok(id);
 const status=()=>send('Check my last ride handoff');
 assert.match((await status()).reply.summary,/no outcome has been reported/i);
 const forwarded=f.update(901,{text:'Ride outcome '+id+': booked',forward_date:1});
 await f.hook(forwarded);
 assert.match((await status()).reply.summary,/no outcome has been reported/i);

 const report=f.update(901,{text:'Ride outcome '+id+': unsure'});
 await f.hook(report);
 const sent=()=>telegramCalls.filter(call=>call.method==='sendMessage'&&/Uber Activity/i.test(call.text||''));
 assert.equal(sent().length,1);
 await f.hook(report);
 assert.equal(sent().length,1);
 const unsure=await status();
 assert.match(unsure.reply.summary,/unsure/i);
 assert.match(unsure.reply.summary,/check Uber Activity/i);
 assert.deepEqual(unsure.reply.sources,[]);

 const key=crypto.randomUUID();
 const booked=await send('Ride outcome '+id+': booked',key);
 assert.match(booked.reply.summary,/(?:saved your report|you reported).*booked/i);
 assert.match(booked.reply.summary,/Uber has not confirmed/i);
 assert.deepEqual(booked.reply.sources,[]);
 assert.equal((await send('Ride outcome '+id+': booked',key)).id,booked.id);
 assert.match((await status()).reply.summary,/you reported.*booked/i);
 const persisted=await f.db.prepare("SELECT json_extract(data,'$.rideOutcome.status') AS status FROM records WHERE owner=? AND kind='message' AND json_extract(data,'$.rideOutcome.id')=? ORDER BY created_at").bind(owner,id).all();
 assert.deepEqual(persisted.results.map(row=>row.status),['awaiting_report','unsure','booked']);
 assert.deepEqual(selections,[
  'prepare_ride_handoff','prepare_ride_handoff',
  'read_ride_handoff_outcome','read_ride_handoff_outcome',
  'record_ride_handoff_outcome','read_ride_handoff_outcome',
  'record_ride_handoff_outcome','read_ride_handoff_outcome',
 ]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled Telegram routes attachment requests before reading image evidence or mutating a review',{timeout:30_000},async t=>{
 const photoBytes=new Uint8Array([255,216,255,224,0,1,2,3]);
 const bookingScope='The owner supplied an attachment for a provider booking. Explain the attachment booking limit and ask for the provider link.';
 const book='Book this workshop', schedule='Add this to my calendar', prepare='Prepare calendar draft', cancel='Cancel calendar draft';
 const calls=[],selections=[],extractions=[],writes=[],reads=[];
 const events='/calendar/v3/calendars/primary/events';
 const date=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
 const fixtureEvent={title:'Fixture workshop',start:date+'T09:00:00Z',end:date+'T10:00:00Z',timeZone:'UTC',allDay:false,
  location:'Room 2',sourceIndexes:[0],clarification:null,offersBooking:false};
 let clarify=true;
 const wire=await openWorker(t,async(req,url)=>{
  if(url.hostname==='api.openai.com'){
   const body=await req.json();
   if(body.text?.format?.name==='oron_attachment_event'){
    extractions.push(body.input[0].content);
    return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(fixtureEvent)}]}]});
   }
   if(body.text?.format?.name==='personal_memory_facts')return Response.json({},{status:503});
   const input=JSON.parse(body.input),text=input.message,tools=body.tools.map(tool=>tool.name).sort();
   selections.push({text,tools,input});
   assert.ok([bookingScope,schedule,prepare,cancel].includes(text));
   const tool=text===bookingScope?'explain_attachment_booking_limit':'review_sourced_calendar_event';
   assert.deepEqual(tools,['clarify_request',tool]);
   if(text!==schedule){assert.deepEqual(input.attachments,[]);assert.deepEqual(input.recentTurns,[]);}
   const ask=text===prepare&&clarify;
   if(ask)clarify=false;
   return Response.json({output:[{type:'function_call',name:ask?'clarify_request':tool,arguments:ask?'{"question":"Do you want to prepare this draft?"}':'{}'}]});
  }
  if(url.hostname==='api.telegram.org'){
   if(url.pathname.startsWith('/file/'))return new Response(photoBytes);
   const method=url.pathname.split('/').at(-1);
   if(method==='getFile'){
    const {file_id}=await req.json();
    return Response.json({ok:true,result:{file_id,file_unique_id:'unique_'+file_id,file_size:photoBytes.length,file_path:'photos/'+file_id+'.jpg'}});
   }
   calls.push({method,...await req.json()});
   return Response.json({ok:true,result:{message_id:43200+calls.length}});
  }
  if(url.hostname==='gmail.googleapis.com'&&url.pathname==='/gmail/v1/users/me/profile')return Response.json({emailAddress:'fixture@example.invalid'});
  if(url.hostname==='www.googleapis.com'){
   if(url.pathname===events&&req.method==='POST'){
    writes.push(await req.json());
    return Response.json({id:writes[0].id});
   }
   if(writes.length&&url.pathname===events+'/'+writes[0].id){
    reads.push(url.pathname);
    return Response.json({...writes[0],status:'confirmed',htmlLink:'https://calendar.google.com/event?eid='+writes[0].id});
   }
   if(url.pathname.endsWith('/freeBusy'))return Response.json({calendars:{primary:{busy:[]}}});
   if(url.pathname.includes('/calendar/v3/'))return Response.json({items:[]});
  }
 });
 const enc=new TextEncoder(),iv=crypto.getRandomValues(new Uint8Array(12));
 const key=await crypto.subtle.importKey('raw',Buffer.alloc(32,28),{name:'AES-GCM'},false,['encrypt']);
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(owner)},key,enc.encode('synthetic-calendar-credential'));
 const googleAccessToken=Buffer.from(iv).toString('base64')+'.'+Buffer.from(cipher).toString('base64');
 await wire.db.prepare('UPDATE keys SET value=? WHERE key=?').bind(JSON.stringify({
  telegramTransport:'webhook',telegramWebhookUrl:webhook,telegramChatId:'901',telegramUserId:'901',timeZone:'UTC',
  quietHours:{start:'00:00',end:'00:00'},googleAccessToken,googleExpires:Date.now()+3600000,googleConnectionId:'fixture-media',
  googleScopes:['https://www.googleapis.com/auth/calendar.events','https://www.googleapis.com/auth/calendar.events.readonly'],
 }),'settings:'+owner).run();
 const say=text=>wire.hook(wire.update(901,{text}));
 const photo=(file_id,caption)=>{
  const update=wire.update(901,{caption,photo:[{file_id,file_unique_id:'unique_'+file_id,width:10,height:10,file_size:photoBytes.length}]});
  delete update.message.text;
  return update;
 };
 const last=()=>calls.findLast(item=>item.method==='sendMessage')?.text??'';
 const actions=async()=>((await wire.db.prepare("SELECT data FROM records WHERE kind='action'").all()).results??[]).map(row=>JSON.parse(row.data));
 await wire.hook(photo('booking',book));
 assert.match(last(),/nothing was booked/);
 assert.deepEqual([extractions.length,(await actions()).length,writes.length],[0,0,0]);
 await wire.hook(photo('event',schedule));
 assert.match(last(),/Check the event details from your upload/);
 const image=extractions[0].find(item=>item.type==='input_image');
 assert.equal(image.image_url,'data:image/jpeg;base64,'+Buffer.from(photoBytes).toString('base64'));
 await say(prepare);
 assert.equal(last(),'Do you want to prepare this draft?');
 assert.equal((await actions()).length,0);
 await say(prepare);
 assert.equal((await actions())[0]?.status,'draft');
 assert.equal(extractions.length,1);
 assert.equal(writes.length,0);
 const card=calls.findLast(item=>item.method==='editMessageReplyMarkup');
 assert.equal(card?.reply_markup.inline_keyboard[0][0].text,'Approve & run');
 const approval={update_id:43309,callback_query:{id:'fixture-media-approval',from:{id:901},message:{message_id:card.message_id,
  chat:{id:901,type:'private'}},data:card.reply_markup.inline_keyboard[0][0].callback_data}};
 await wire.hook(approval);
 await wire.hook(approval);
 assert.deepEqual([writes.length,reads.length,(await actions())[0].receipt.verified],[1,1,true]);
 assert.equal(last(),'Added to your calendar');
 assert.deepEqual(selections.map(x=>x.text),[bookingScope,schedule,prepare,prepare]);
 assert.deepEqual(wire.unexpected,[]);
});

for(const mode of ['complete','stop','reopen','recover-task']){
test(mode==='stop'?'compiled Telegram stops a named web plan and keeps its verified Calendar receipt'
 :mode==='reopen'?'compiled Telegram reopens an expired readback for an active named plan'
 :mode==='recover-task'?'compiled Telegram recovers the exact approved Task after a lost response and a changed default list'
 :'compiled Telegram closes a separately saved commitment after both steps of a named web plan',{timeout:30_000},async t=>{
 const title='Fixture project handoff', task='Fixture review slides';
 const commitmentTitle='Deliver the fixture project', mailId='fixture-project-confirmation';
 const link='Mark my commitment “'+commitmentTitle+'” done once the plan “'+title+'” is verified.';
 const partialLink=link.replace(title,'Fixture project');
 const openCommitment='Open the approval for my commitment “'+commitmentTitle+'”';
 const commitmentStatus='What’s the status of my commitment “'+commitmentTitle+'”? Include exact sources.';
 const date=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
 const request='First create a private, no-guests Calendar event called “'+title+'” on '+date+' from 7 to 7:15 pm UTC. Then draft a Google Task called “'+task+'” in my default list.';
 const reopen='Reopen the status check for my plan “'+title+'”';
 const show='Show the next approval for my plan “'+title+'”';
 const status='Did my plan “'+title+'” finish? Include exact sources.';
 const stop='Stop the plan “'+title+'”';
 const latest='Show the next approval for my latest plan';
 const partial='Show the next approval for my plan “Fixture project”';
 const paths={calendar:'/calendar/v3/calendars/primary/events',tasks:'/tasks/v1/lists/fixture-default/tasks'};
 const router=(name,args)=>Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});
 const structured=value=>Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 const writes=[],reads=[],calls=[];
 let planned=0;
 const wire=await openWorker(t,async (req,url)=>{
  if(url.hostname==='api.openai.com'){
   const body=await req.json();
   if(body.text?.format?.name==='oron_workflow_plan'){
    planned++;
    return structured({status:'plan',question:null,unsupported:[],family:'research-and-capture',objective:'Review the handoff and Task',slots:[],steps:[
     {id:'details',module:'request.calendar_event',version:1,dependsOn:[],inputs:[],required:true},
     {id:'event',module:'action.calendar',version:1,dependsOn:['details'],required:true,
      inputs:['title','start','end','timeZone','description','location','visibility'].map(field=>({name:field,source:'step',value:null,slot:null,fromStep:'details',field}))},
     {id:'task',module:'action.task',version:1,dependsOn:['event'],required:true,
      inputs:[{name:'title',source:'literal',value:task,slot:null,fromStep:null,field:null}]},
    ]});
   }
   if(body.text?.format?.name==='personal_memory_facts')return Response.json({error:{message:'fixture skipped learning'}},{status:503});
   const msg=JSON.parse(body.input).message;
   if(body.tools.some(tool=>tool.name==='stop_reviewed_workflow')){
    assert.doesNotMatch(body.input,new RegExp(title));
    return router('stop_reviewed_workflow',{});
   }
   if(msg===request)return router('plan_reviewed_workflow',{actions:[
    {kind:'calendar',instruction:'create a private, no-guests Calendar event called'},
    {kind:'task',instruction:'draft a Google Task called'},
   ]});
   if(msg===link||msg===partialLink){
    assert.ok(body.tools.some(tool=>tool.name==='track_commitment_outcome'));
    return router('track_commitment_outcome',{operation:'link',commitmentTitle,planTitle:msg===link?title:'Fixture project'});
   }
   if(msg===openCommitment||msg===commitmentStatus)
    return router('read_owner_commitments',{operation:msg===openCommitment?'named_review':'named_status',position:null,title:commitmentTitle});
   assert.ok([show,status,latest,partial,reopen].includes(msg),msg);
   assert.ok(body.tools.some(tool=>tool.name==='read_workflow_progress'));
   return router('read_workflow_progress',{operation:msg===status?'status':'review',
    target:msg===latest?'latest':'named',title:msg===latest?null:msg===partial?'Fixture project':title});
  }
  if(url.hostname==='api.telegram.org'){
   const method=url.pathname.split('/').at(-1);
   if(method==='getWebhookInfo')return Response.json({ok:true,result:{url:webhook}});
   calls.push({method,...await req.json()});
   return Response.json({ok:true,result:{message_id:45000+calls.length}});
  }
  if(url.hostname==='gmail.googleapis.com'&&url.pathname==='/gmail/v1/users/me/profile')
   return Response.json({emailAddress:'fixture@example.invalid'});
  if(url.hostname==='www.googleapis.com'){
   if(url.pathname===paths.calendar&&req.method==='POST'){
    writes.push({kind:'calendar',data:await req.json()});
    if(mode==='reopen')return new Response(null,{status:503});
    return Response.json({id:writes[0].data.id});
   }
   if(writes.length&&url.pathname===paths.calendar+'/'+writes[0].data.id){
    reads.push('calendar');
    return Response.json({...writes[0].data,status:'confirmed',htmlLink:'https://calendar.google.com/event?eid='+writes[0].data.id});
   }
   if(url.pathname.endsWith('/freeBusy'))return Response.json({calendars:{primary:{busy:[]}}});
   if(url.pathname.includes('/calendar/v3/'))return Response.json({items:[]});
  }
  if(url.hostname==='tasks.googleapis.com'){
   if(url.pathname==='/tasks/v1/users/@me/lists')return Response.json({items:[{id:'fixture-default',title:'My Tasks'}]});
   if(url.pathname==='/tasks/v1/users/@me/lists/%40default'){
    const changed=mode==='recover-task'&&writes.some(write=>write.kind==='tasks');
    return Response.json({id:changed?'replacement-list':'fixture-default',title:'My Tasks'});
   }
   if(url.pathname==='/tasks/v1/users/@me/lists/fixture-default')return Response.json({id:'fixture-default',title:'My Tasks'});
   if(url.pathname===paths.tasks&&req.method==='POST'){
    writes.push({kind:'tasks',data:await req.json()});
    return mode==='recover-task'?new Response(null,{status:503}):Response.json({id:'verified-task'});
   }
   if(url.pathname===paths.tasks&&req.method==='GET'&&mode==='recover-task'){
    reads.push('task-list');
    return Response.json({items:[{...writes[1].data,id:'verified-task'}]});
   }
   if(url.pathname===paths.tasks+'/verified-task'){
    reads.push('tasks');
    return Response.json({...writes[1].data,id:'verified-task',webViewLink:'https://tasks.google.com/task/verified-task'});
   }
  }
 });
 const enc=new TextEncoder(),iv=crypto.getRandomValues(new Uint8Array(12));
 const key=await crypto.subtle.importKey('raw',Buffer.alloc(32,28),{name:'AES-GCM'},false,['encrypt']);
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(owner)},key,enc.encode('synthetic-plan-credential'));
 const googleAccessToken=Buffer.from(iv).toString('base64')+'.'+Buffer.from(cipher).toString('base64');
 const fingerprint=Buffer.from(await crypto.subtle.digest('SHA-256',
  enc.encode(['oron-workflow-connection',owner,'googleAccessToken',googleAccessToken].join(String.fromCharCode(0))))).toString('hex');
 await wire.db.prepare('UPDATE keys SET value=? WHERE key=?').bind(JSON.stringify({
  telegramTransport:'webhook',telegramWebhookUrl:webhook,telegramChatId:'901',telegramUserId:'901',timeZone:'UTC',
  quietHours:{start:'00:00',end:'00:00'},googleAccessToken,googleExpires:Date.now()+3600000,
  googleConnectionId:'fixture-plan-account',googleScopes:['https://www.googleapis.com/auth/calendar.events','https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/tasks','https://www.googleapis.com/auth/gmail.readonly'],
 }),'settings:'+owner).run();
 const parent='fixture-plan-origin',dest='fixture-plan-telegram',commitmentOrigin='fixture-commitment-origin',now=Date.now();
 const put=(id,kind,data)=>wire.db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),now,now).run();
 for(const id of [parent,dest,commitmentOrigin])await put(id,'conversation',{title:id,messageCount:0});
 await put('fixture-plan-commitment-confirmation','message',{conversationId:commitmentOrigin,role:'assistant',content:{summary:'Commitment saved'},commitmentId:'fixture-plan-commitment'});
 await put('fixture-plan-commitment','followup',{title:commitmentTitle,status:'active',commitment:{confirmationMessageId:'fixture-plan-commitment-confirmation',conversationId:commitmentOrigin,timeZone:'UTC',
  gmailSource:{id:mailId,title:'Fixture project confirmation',witness:'synthetic-reviewed-witness',
   connection:{provider:'google',field:'googleAccessToken',fingerprint}}}});
 await wire.db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('default-conversation:'+owner,dest,now).run();
 const web=await wire.api(owner,'/api/chat',{conversationId:parent,message:request});
 assert.equal(web.actionIds?.length,1,JSON.stringify(web.reply));
 const approvals=()=>calls.filter(c=>c.method==='editMessageReplyMarkup'&&c.reply_markup.inline_keyboard[0][0].text==='Approve & run');
 const say=text=>wire.hook(wire.update(901,{text}));
 const last=()=>calls.findLast(c=>c.method==='sendMessage');
 await say(latest);
 assert.match(last()?.text??'',/in this chat/);
 await say(partial);
 assert.match(last()?.text??'',/exact name/);
 assert.equal(approvals().length,0);
 await say(show);
 assert.equal(approvals().length,1,JSON.stringify(last()?.text));
 assert.equal(writes.length,0);
 const saved=async()=>JSON.parse((await wire.db.prepare("SELECT data FROM records WHERE id='fixture-plan-commitment'").first()).data);
 await say(partialLink);
 assert.equal((await saved()).commitment.completionPlan,undefined);
 const linkUpdate=wire.update(901,{text:link});
 await wire.hook(linkUpdate);
 await wire.hook(linkUpdate);
 const binding=(await saved()).commitment.completionPlan;
 assert.ok(binding,JSON.stringify(last()?.text));
 assert.equal(binding.planScope.conversationId,parent);
 assert.equal(binding.instructionConversationId,dest);
 assert.deepEqual(binding.evidenceMessageIds,['fixture-plan-commitment-confirmation']);
 assert.deepEqual(new Set(binding.planScope.messageIds),new Set([web.id,web.userId]));
 assert.match(last()?.text??'',/verified the whole plan/);
 const tap=(card,updateId)=>({update_id:updateId,callback_query:{id:String(updateId),from:{id:901},
  message:{message_id:card.message_id,chat:{id:901,type:'private'}},data:card.reply_markup.inline_keyboard[0][0].callback_data}});
 await say(openCommitment);
 assert.equal(approvals().length,2,JSON.stringify(last()?.text));
 const acknowledgement=await wire.db.prepare('SELECT * FROM records WHERE id=?').bind(binding.instructionMessageId).first();
 const stale=tap(approvals().at(-1),45999);
 await wire.db.prepare('DELETE FROM records WHERE id=?').bind(acknowledgement.id).run();
 await wire.hook(stale);
 assert.equal(writes.length,0,'the linked review cannot execute after the acknowledgement is removed');
 await wire.db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(acknowledgement.id,acknowledgement.owner,acknowledgement.kind,
  acknowledgement.data,acknowledgement.created_at,acknowledgement.updated_at).run();
 await say(openCommitment);
 assert.equal(approvals().length,3,JSON.stringify(last()?.text));
 for(const [index,updateId] of [[0,46001],[1,46002]]){
  const card=approvals()[2+index];
  assert.ok(card,'each verified step opens a separate approval');
  const callback=tap(card,updateId);
  await wire.hook(callback);
  await wire.hook(callback);
  assert.equal(writes.length,index+1,'only the approved step writes once');
  if(mode==='recover-task'&&index===1){
   assert.equal((await saved()).status,'active');
   assert.deepEqual(reads,['calendar'],'a lost write is still unverified');
   const check=calls.findLast(c=>c.method==='editMessageReplyMarkup'&&c.reply_markup.inline_keyboard[0][0].text==='Check status');
   assert.ok(check);
   const statusTap=tap(check,46007);
   await wire.hook(statusTap);
   await wire.hook(statusTap);
   assert.equal(writes.length,2);
  }
  assert.equal((await saved()).status,index===0?'active':'completed','the first receipt cannot settle the commitment');
  if(mode==='reopen'&&index===0){
   const checks=()=>calls.filter(c=>c.method==='editMessageReplyMarkup'&&c.reply_markup.inline_keyboard[0][0].text==='Check status');
   const expired=checks().at(-1);
   assert.ok(expired);
   const key='telegram-action-challenge:'+tap(expired,46004).callback_query.data.slice(3);
   const expiredRow=await wire.db.prepare("UPDATE keys SET value=json_set(value,'$.expiresAt',?) WHERE key=?")
    .bind(Date.now()-1000,key).run();
   assert.equal(expiredRow.meta.changes,1);
   await wire.hook(tap(expired,46004));
   assert.deepEqual(reads,[]);
   await say(reopen);
   const fresh=checks().at(-1);
   assert.ok(fresh&&fresh.message_id!==expired.message_id);
   assert.deepEqual(reads,[]);
   const check=tap(fresh,46005);
   await wire.hook(check);
   await wire.hook(check);
   assert.deepEqual(reads,['calendar']);
   assert.equal(writes.length,1);
   assert.equal(approvals().length,4,'readback opens the existing next approval');
  }
  if(mode==='stop'&&index===0){
   const previousCard=approvals()[3];
   assert.ok(previousCard,'the plan presented the next draft after the Calendar receipt');
   const stopUpdate=wire.update(901,{text:stop});
   await wire.hook(stopUpdate);
   await wire.hook(stopUpdate);
   assert.match(last()?.text??'',/Stopped the remaining steps/);
   await wire.hook(tap(previousCard,46003));
   const run=await wire.db.prepare("SELECT id,data FROM records WHERE kind='workflow-run'").first();
   assert.equal(JSON.parse(run.data).status,'cancelled');
   const rows=(await wire.db.prepare("SELECT data FROM records WHERE kind='action' ORDER BY created_at,id").all()).results.map(row=>JSON.parse(row.data));
   assert.equal(rows.find(action=>action.payload.kind==='task').status,'cancelled');
   assert.equal(rows.find(action=>action.payload.kind==='calendar').receipt.verified,true);
   assert.deepEqual([writes.map(x=>x.kind),reads],[['calendar'],['calendar']]);
   assert.equal((await saved()).status,'active');
   await say(status);
   assert.match(last()?.text??'',/plan was cancelled/i);
   assert.deepEqual(last().entities.filter(e=>e.type==='text_link').map(e=>e.url),[
    'https://calendar.google.com/event?eid='+writes[0].data.id,
   ]);
   assert.deepEqual(wire.unexpected,[]);
   return;
  }
 }
 assert.deepEqual(reads,mode==='recover-task'?['calendar','task-list','tasks']:['calendar','tasks']);
 await say(status);
 assert.match(last()?.text??'',/verified each action/);
 assert.deepEqual(last().entities.filter(e=>e.type==='text_link').map(e=>e.url),[
  'https://calendar.google.com/event?eid='+writes[0].data.id,'https://tasks.google.com/task/verified-task',
 ]);
 await say(commitmentStatus);
 assert.match(last()?.text??'',/verified the linked plan/);
 assert.deepEqual(new Set(last().entities.filter(e=>e.type==='text_link').map(e=>e.url)),new Set([
  'https://calendar.google.com/event?eid='+writes[0].data.id,'https://tasks.google.com/task/verified-task','https://mail.google.com/mail/u/0/#all/'+mailId,
 ]));
 assert.equal(planned,1);
 assert.deepEqual(wire.unexpected,[]);
});
}

for(const recover of [false,true])
test(recover?'compiled scheduler recovers a reviewed Calendar receipt across private chats'
 :'compiled Telegram action can finish a commitment saved in a separate private chat',{timeout:30_000},async t=>{
 const eventsPath='/calendar/v3/calendars/primary/events',mailId='synthetic-gmail-source';
 const router=(name,args)=>Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});
 const task='Send the fixture workshop slides',title='Workshop handoff',date=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
 const booking='Add the Calendar event “'+title+'” on '+date+' from 7 pm to 7:15 pm UTC.';
 const link='Mark my commitment “'+task+'” done once the Calendar event “'+title+'” is verified as added.';
 const calls=[],writes=[],receipts=[],routes=[];
 let receiptAvailable=!recover;
 const wire=await openWorker(t,async (request,url)=>{
  if(url.origin==='https://api.openai.com'){
   const body=await request.json(),msg=JSON.parse(body.input).message;
   routes.push(msg);
   if(msg===booking)return router('prepare_calendar_booking',{request:booking,contextMode:'new_event',title,date,startTime:'19:00',endTime:'19:15',durationMinutes:null,timeZone:'UTC',location:null,description:null,colour:null,meet:null,noTitle:null,venueSearchQuery:null});
   if(msg===link)return router('track_commitment_outcome',{operation:'link',commitmentTitle:task,calendarEventTitle:title,planTitle:null});
   return router('read_owner_commitments',{operation:msg.startsWith('Open')?'named_review':'named_status',position:null,title:task});
  }
  if(url.origin==='https://api.telegram.org'){
   const method=url.pathname.split('/').at(-1);
   if(method==='getWebhookInfo')return Response.json({ok:true,result:{url:webhook}});
   calls.push({method,...await request.json()});
   return Response.json({ok:true,result:{message_id:44000+calls.length}});
  }
  if(url.hostname==='www.googleapis.com'){
   if(url.pathname===eventsPath&&request.method==='POST'){
    writes.push(await request.json());
    return Response.json({id:writes[0].id});
   }
   if(writes.length&&url.pathname===eventsPath+'/'+writes[0].id){
    receipts.push(url.pathname);
    if(!receiptAvailable)return new Response(null,{status:503});
    return Response.json({...writes[0],status:'confirmed',htmlLink:'https://calendar.google.com/event?eid='+writes[0].id});
   }
   if(url.pathname.endsWith('/freeBusy'))return Response.json({calendars:{primary:{busy:[]}}});
   if(url.pathname.includes('/calendar/v3/'))return Response.json({items:[]});
  }
  if(url.hostname==='gmail.googleapis.com'){
   assert.equal(request.method,'GET');
   if(url.pathname.endsWith('/profile'))return Response.json({emailAddress:'fixture@example.invalid'});
   if(url.pathname==='/gmail/v1/users/me/messages')return Response.json({messages:[]});
  }
  if(url.hostname==='tasks.googleapis.com')return Response.json({items:[]});
 });
 const enc=new TextEncoder(),iv=crypto.getRandomValues(new Uint8Array(12));
 const key=await crypto.subtle.importKey('raw',Buffer.alloc(32,28),{name:'AES-GCM'},false,['encrypt']);
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(owner)},key,enc.encode('synthetic-calendar-credential'));
 const googleAccessToken=Buffer.from(iv).toString('base64')+'.'+Buffer.from(cipher).toString('base64');
 const connectionFingerprint=Buffer.from(await crypto.subtle.digest('SHA-256',
  enc.encode(['oron-workflow-connection',owner,'googleAccessToken',googleAccessToken].join(String.fromCharCode(0))))).toString('hex');
 await wire.db.prepare('UPDATE keys SET value=? WHERE key=?').bind(JSON.stringify({
  telegramTransport:'webhook',telegramWebhookUrl:webhook,telegramChatId:'901',telegramUserId:'901',timeZone:'UTC',
  quietHours:{start:'00:00',end:'00:00'},googleAccessToken,
  googleConnectionId:'fixture-calendar-cross-chat',googleExpires:Date.now()+3600000,
  googleScopes:['https://www.googleapis.com/auth/calendar.events','https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/gmail.readonly'],
 }),'settings:'+owner).run();
 const now=Date.now()-5000,origin='cross-from-web',dest='cross-telegram';
 const put=(id,kind,data)=>wire.db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),now,now).run();
 await wire.db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('default-conversation:'+owner,dest,now).run();
 await put(origin,'conversation',{title:'Private commitment',messageCount:1});
 await put(dest,'conversation',{title:'Telegram',messageCount:0});
 await put('origin-confirmation','message',{conversationId:origin,role:'assistant',content:{summary:'Commitment saved'},commitmentId:'fixture-commitment'});
 await put('fixture-commitment','followup',{title:task,status:'active',commitment:{confirmationMessageId:'origin-confirmation',conversationId:origin,timeZone:'UTC',
  gmailSource:{id:mailId,title:'Fixture Gmail source',witness:'fixture-committed-witness',
   connection:{provider:'google',field:'googleAccessToken',fingerprint:connectionFingerprint}}}});
 const commitment=async()=>JSON.parse((await wire.db.prepare("SELECT data FROM records WHERE owner=? AND id='fixture-commitment'").bind(owner).first()).data);
 await wire.hook(wire.update(901,{text:booking}));
 await wire.hook(wire.update(901,{text:link}));
 assert.equal(writes.length,0);
 const binding=(await commitment()).commitment.completionPlan;
 assert.equal(binding.actionScope.conversationId,dest);
 assert.deepEqual(binding.actionScope.commitmentMessageIds,['origin-confirmation']);
 assert.equal(binding.instructionConversationId,dest);
 await wire.hook(wire.update(901,{text:'Open the approval for “'+task+'”'}));
 const card=calls.findLast(item=>item.method==='editMessageReplyMarkup');
 assert.equal(card?.reply_markup.inline_keyboard[0][0].text,'Approve & run');
 const approval={update_id:49009,callback_query:{id:'cross-approval',from:{id:901},message:{message_id:card.message_id,chat:{id:901,type:'private'}},data:card.reply_markup.inline_keyboard[0][0].callback_data}};
 if(recover){
  const savedAction=await wire.db.prepare("SELECT id,data FROM records WHERE owner=? AND kind='action'").bind(owner).first();
  const accepted=await wire.api(owner,'/api/actions/'+savedAction.id+'/confirm',{revision:JSON.parse(savedAction.data).revision});
  assert.equal(accepted.status,'unknown');
  assert.deepEqual([writes.length,receipts.length,(await commitment()).status],[1,1,'active']);
  await wire.tick();
  assert.deepEqual([writes.length,receipts.length,(await commitment()).status],[1,1,'active']);
  await wire.db.prepare("UPDATE records SET data=json_set(data,'$.executionStartedAt',?) WHERE id=?")
   .bind(Date.now()-16*60_000,savedAction.id).run();
  receiptAvailable=true;
  await wire.tick();
  await wire.tick();
  assert.deepEqual([writes.length,receipts.length],[1,2]);
  assert.equal(calls.filter(item=>item.method==='sendMessage'&&item.text==='Booked').length,1);
 }else{
  await wire.hook(approval);
  await wire.hook(approval);
  assert.deepEqual([writes.length,receipts.length],[1,1]);
 }
 assert.equal((await commitment()).status,'completed');
 await wire.hook(wire.update(901,{text:'How’s “'+task+'” going? Cite the source'}));
 const notice=calls.findLast(item=>item.method==='sendMessage');
 assert.match(notice.text,/verified/);
 assert.deepEqual(new Set(notice.entities.filter(e=>e.type==='text_link').map(e=>e.url)),
  new Set(['https://mail.google.com/mail/u/0/#all/'+mailId,'https://calendar.google.com/event?eid='+writes[0].id]));
 assert.equal((await wire.db.prepare("SELECT count(*) AS n FROM records WHERE kind='commitment-proof'").first()).n,0);
 assert.equal(routes.length,4);
 assert.deepEqual(wire.unexpected,[]);
});

test('compiled dining isolates identical reviewed follow-ups in two student workspaces',{timeout:25_000},async t=>{
 const reads=[];
 const f=await openWorker(t,async(req,url)=>{
  assert.equal(req.method,'GET');
  assert.equal(req.headers.get('authorization'),null);
  reads.push(url.href);
  if(url.href===dish)return new Response('<title>Indian Restaurant Borough | London Bridge | Dishoom</title>',{headers:{'content-type':'text/html'}});
  assert.equal(url.origin,cheeky);
  assert.equal(url.pathname,'/api/agents/restaurants');
  return Response.json({data:{restaurants:[],nextCursor:null}});
 });
 const date=new Date(Date.now()+2*86400_000).toISOString().slice(0,10);
 const reminderDate=new Date(Date.now()+86400_000).toISOString().slice(0,10);
 const handoff=async(actor,time)=>{
  const search=await f.api(actor,dining,{operation:'search',city:'London',query:'Dishoom'});
  const venue=search.venues.find(item=>item.id==='dishoom-borough');
  assert.ok(venue);
  const checked=await f.api(actor,dining,{operation:'check',token:venue.token,date,partySize:3,time});
  const plan=await f.api(actor,dining,{operation:'review',token:checked.token,slot:null});
  assert.equal(plan.kind,'handoff');
  assert.equal(plan.bookingUrl,dish);
  return plan.token;
 };
 const review=(actor,token,time='17:30',status=200)=>f.api(actor,dining,{operation:'reviewFollowUp',token,date:reminderDate,time,timeZone:'UTC'},status);
 const confirm=(actor,token,status=200)=>f.api(actor,dining,{operation:'confirmFollowUp',token,approved:true},status);
 const receipt=(actor,token,status=200)=>f.api(actor,dining,{operation:'followUpStatus',token},status);
 const day='/api/student-workspace/day';
 const [handoffA,handoffB]=await Promise.all([handoff(a,'19:30'),handoff(b,'19:30')]);
 const [reviewA,reviewB]=await Promise.all([review(a,handoffA),review(b,handoffB)]);
 assert.equal(reviewA.nextDueAt,reviewB.nextDueAt);
 await receipt(b,reviewA.token,409);
 await confirm(a,reviewB.token,409);
 const savedA=await confirm(a,reviewA.token);
 const savedB=await confirm(b,reviewB.token);
 assert.equal(savedA.kind,'follow-up-saved');
 assert.equal(savedB.kind,'follow-up-saved');
 assert.notEqual(savedA.reminder.id,savedB.reminder.id);
 for(const [actor,plan,pending,saved] of [[a,handoffA,reviewA,savedA],[b,handoffB,reviewB,savedB]]){
  assert.deepEqual(await receipt(actor,pending.token),saved);
  assert.deepEqual(await confirm(actor,pending.token),saved);
  await review(actor,plan,'18:30',409);
  const current=await f.api(actor,day+'?day=tomorrow&zone=UTC');
  assert.deepEqual(current.commitments.map(item=>item.id),[saved.reminder.id]);
 }
 const rows=await f.db.prepare("SELECT id,owner FROM records WHERE kind='student-study-goal' ORDER BY owner").all();
 assert.equal(new Set(rows.results.map(row=>row.owner)).size,2);
 assert.equal(rows.results.length,2);
 const access='/api/student-workspace-access';
 const revoked=await f.api(owner,access,{actor:a,active:false,generation:null});
 await receipt(a,reviewA.token,404);
 assert.deepEqual(await receipt(b,reviewB.token),savedB);
 await f.api(owner,access,{actor:a,active:true,generation:revoked.participants.find(item=>item.actor===a).generation});
 await receipt(a,reviewA.token,409);
 await review(a,await handoff(a,'19:30'),'17:30',409);
 assert.deepEqual((await f.api(a,day+'?day=tomorrow&zone=UTC')).commitments.map(item=>item.id),[savedA.reminder.id]);
 assert.equal(reads.length,6);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled dining preserves legacy receipts, upgrades pending reviews and respects both tombstone aliases',{timeout:25_000},async t=>{
 const f=await openWorker(t,async()=>{throw new Error('A saved review cannot contact a provider');});
 const sha=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
 const scope=actor=>'student-journal:'+sha(['student-journal-v1',owner,actor]);
 const seal=(value,aad)=>{
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.alloc(32,28),iv);
  cipher.setAAD(Buffer.from(aad));
  const body=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final(),cipher.getAuthTag()]);
  return iv.toString('base64')+'.'+body.toString('base64');
 };
 const date=new Date(Date.now()+2*86400_000).toISOString().slice(0,10);
 const expiry=Date.now()+120_000,time='17:30',timeZone='UTC',nextDueAt=Date.parse(date+'T'+time+':00Z');
 const name='Dishoom Borough',title='Check my booking plan for '+name;
 const planId='student-dining-follow-up:'+sha(['restaurant-site','dishoom-borough',date,3,'19:30']);
 const diningSeal=(actor,value)=>seal(value,JSON.stringify(['student-dining-v1',scope(actor),null]));
 function legacyReview(actor){
  const fields={title,nextStep:title,timeZone,tone:'gentle',schedule:{type:'once',date,time}};
  const studyToken=seal({workspaceOnly:true,id:planId,fields,commitment:{person:null},nextDueAt,generation:null,expires:expiry},scope(actor)+':study-goal:review');
  const data={kind:'follow-up',id:planId,studyToken,nextDueAt,expires:expiry};
  return {studyToken,data,token:diningSeal(actor,data),handoff:diningSeal(actor,{kind:'handoff',id:planId,name,expires:expiry})};
 }
 const goals='/api/student-workspace/study-goals',day='/api/student-workspace/day';
 const [oldA,oldB]=[legacyReview(a),legacyReview(b)];
 const oldGoal=await f.api(a,goals,{operation:'confirm',token:oldA.studyToken});
 assert.equal(oldGoal.id,planId);
 const confirm=(actor,token,status=200)=>f.api(actor,dining,{operation:'confirmFollowUp',token,approved:true},status);
 const receipt=(actor,token,status=200)=>f.api(actor,dining,{operation:'followUpStatus',token},status);
 const review=(actor,token,status=200)=>f.api(actor,dining,{operation:'reviewFollowUp',token,date,time,timeZone},status);
 assert.equal((await confirm(a,oldA.token)).reminder.id,planId);
 assert.equal((await receipt(a,oldA.token)).reminder.id,planId);
 await review(a,oldA.handoff,409);
 await receipt(b,oldA.token,409);
 const scopedB='student-dining-follow-up:v2:'+sha([scope(b),planId]);
 const clientDestination={signedId:planId,id:scopedB,nextDueAt};
 await f.api(b,goals,{operation:'confirm',token:oldB.studyToken,destination:clientDestination},409);
 assert.deepEqual((await f.api(b,goals)).goals,[],'the generic route cannot submit a destination override');
 const mismatched=diningSeal(b,{...oldB.data,nextDueAt:nextDueAt+60_000});
 await confirm(b,mismatched,409);
 assert.deepEqual((await f.api(b,goals)).goals,[]);
 assert.equal((await receipt(b,oldB.token)).kind,'follow-up-reviewable');
 const modernB=await review(b,oldB.handoff);
 const confirmed=await Promise.all([confirm(b,oldB.token),confirm(b,modernB.token),confirm(b,oldB.token)]);
 for(const result of confirmed){
  assert.equal(result.kind,'follow-up-saved');
  assert.deepEqual(result.reminder,{id:scopedB,title,nextDueAt});
 }
 assert.deepEqual(await receipt(b,modernB.token),await receipt(b,oldB.token));
 const erase=async(actor,id)=>{
  const current=(await f.api(actor,goals)).goals.find(item=>item.id===id);
  assert.ok(current);
  const pending=await f.api(actor,day,{operation:'review-commitment-change',action:'forget',id,version:current.version});
  await f.api(actor,day,{operation:'confirm-commitment-change',id:pending.id,version:pending.version,review:pending.review,token:pending.token});
 };
 await erase(a,planId);
 await review(a,oldA.handoff,409);
 await receipt(a,oldA.token,409);
 await confirm(a,oldA.token,409);
 assert.equal((await receipt(b,oldB.token)).reminder.id,scopedB);
 await erase(b,scopedB);
 await review(b,oldB.handoff,409);
 await receipt(b,oldB.token,409);
 await confirm(b,modernB.token,409);
 const pending=await f.db.prepare("SELECT id,kind FROM records WHERE id IN (?,?) ORDER BY id").bind(planId,scopedB).all();
 assert.deepEqual(pending.results,[{id:planId,kind:'student-study-goal-removed'},{id:scopedB,kind:'student-study-goal-removed'}]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled invited notice turns just one selected row into one reviewed workspace commitment',{timeout:35_000},async t=>{
 const f=await openWorker(t,async()=>undefined);
 const actor='notice-owner',peer='notice-peer';
 const route='/api/student-workspace/calendar-capture',day='/api/student-workspace/day?day=tomorrow&zone=UTC';
 for(const who of [actor,peer]){
  const invite=await f.api(owner,'/api/student-invitations',{operation:'create',email:who+'@example.invalid'});
  await f.api(who,'/api/student-workspace/invitation',{operation:'accept',code:invite.code,consentVersion:'student-workspace-consent-v1'});
 }
 const bytes=await readFile(new URL('./fixtures/student-capture/event-rows.xlsx',import.meta.url));
 const form=new FormData();
 form.set('consent','inspect-workbook');
 form.set('file',new File([bytes],'coursework.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
 const inspection=await f.api(actor,route,form);
 const selected=await f.api(actor,route,{operation:'selectRow',token:inspection.rows[2].token});
 assert.equal(selected.commitmentDraft.task,'Materials seminar');
 const fields={...selected.commitmentDraft,task:'Email Maya my slides',person:'Maya',personState:'named',
  date:new Date(Date.now()+86_400_000).toISOString().slice(0,10),time:'14:00',timeZone:'UTC'};
 const review=await f.api(actor,route,{operation:'reviewNoticeCommitment',token:selected.token,fields});
 assert.deepEqual(review.source,{name:'coursework.xlsx',fingerprint:createHash('sha256').update(bytes).digest('hex'),sheet:'London',row:3});
 assert.deepEqual((await f.api(actor,day)).commitments,[]);
 const confirm={operation:'confirmNoticeCommitment',token:review.token,approved:true};
 await f.api(peer,route,confirm,409);
 const saved=await f.api(actor,route,confirm);
 assert.equal(saved.phase,'saved');
 await f.api(actor,route,{operation:'cancelNoticeCommitment',token:review.token},409);
 assert.deepEqual(await f.api(actor,route,confirm),saved);
 const items=(await f.api(actor,day)).commitments;
 assert.equal(items.length,1);assert.equal(items[0].id,saved.id);
 assert.deepEqual(items[0].noticeSource,review.source);assert.deepEqual(items[0].fields,fields);
 assert.deepEqual((await f.api(peer,day)).commitments,[]);
 const chat=await f.api(actor,'/api/student-workspace/chat',{operation:'send',text:'What do I owe Maya?',timeZone:'UTC',requestId:crypto.randomUUID()});
 assert.deepEqual(chat.messages,[]);assert.equal(chat.openCommitments.items[0].id,saved.id);
 assert.doesNotMatch(JSON.stringify(chat),/coursework\.xlsx|fingerprint|noticeSource/);
 assert.deepEqual(f.unexpected,[]);
});
