import assert from 'node:assert/strict';
import {readFile,readdir,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';
import {hoopsfixChild,hoopsfixParent,hoopsfixQuote,hoopsfixXL} from './hoopsfix-watch-fixture.mjs';
import {farePayload,stations as fareStations} from './student-tube-fare-fixture.mjs';
import {youtubePushAtom,youtubePushAtomEntry,youtubePushChallengeRequest,youtubePushSubscribeRequest,youtubePushUploadRequest} from './youtube-websub-fixture.ts';
import {createService,readConfig,STUDENT_TOPIC_WATCH_PATH,TICK_PATH,tickHeaders} from '../../scheduler-service/index.mjs';

// Run from site/ after npm run build. The bot and its recipients exist only in this fixture.
const origin='https://public-watch-fixture.chatgpt.site';
const webhook=origin+'/api/telegram/webhook';
const owner='fixture-owner',a='student-a',b='student-b';
const roster=JSON.stringify([a,b]);
const bot='123456:fixture_token_abcdefghijklmnopqrstuvwxyz';
const telegramSecret='public-reader-fixture-telegram-webhook';
const schedulerSecret='public-reader-fixture-signed-scheduler';
const watchPath='/api/student-workspace/watches';
const discoveryPath='/api/student-workspace/watch-sources';
const telegramPath='/api/student-workspace/telegram';
const watchKind='student-public-page-watch';
const wordpressBase='https://public-api.wordpress.com/rest/v1.1/sites/';
const postHome='https://terrytao.wordpress.com/';
const concertFeed='https://www.vortexjazz.co.uk/events/?ical=1';
const hopeHome='https://hopeandanchor.info/';
const hopeFeed=hopeHome+'api/v1/events?status=all&limit=100';
const postsIdentity=wordpressBase+'terrytao.wordpress.com?fields=ID,name,URL';
const postsFeed=wordpressBase+'817149/posts/?number=20&order_by=date&order=DESC&fields=ID,site_ID,title,date,URL,status,type,password,excerpt';
const youtubeChannel='UCsooa4yRKGN_zEE8iknghZA';
const youtubeHub='https://pubsubhubbub.appspot.com/';
const youtubeApiKey='synthetic-youtube-provider-fixture';
const techCrunchFeed='https://techcrunch.com/feed/';
const govRobots='https://www.gov.uk/robots.txt';
const apprenticeshipFeed='https://www.gov.uk/search/news-and-communications.atom?topic=aaeb7f58-d410-4c42-8775-05b0bdeceeea';
const swishPriceEndpoint='https://swishbasketball.co.uk/api/2026-10/graphql.json';

function post(id,published){
 return {ID:id,site_ID:817149,title:'Mathematics post '+id,date:new Date(published).toISOString(),
  URL:postHome+'2026/11/28/example-'+id+'/',status:'publish',type:'post',password:'',excerpt:''};
}
function venue(ids,observed,start){
 const stamp=value=>new Date(value).toISOString().slice(0,19).replace(/[-:]/g,'');
 const events=ids.flatMap(id=>['BEGIN:VEVENT','DTSTART;TZID=UTC+0:'+stamp(start),'DTSTAMP:'+stamp(observed),
  'CREATED:'+stamp(observed-1000),'LAST-MODIFIED:'+stamp(observed),'UID:'+id+'-1780060000-1780063600@www.vortexjazz.co.uk',
  'SUMMARY:Vortex concert '+id,'URL:https://www.vortexjazz.co.uk/event/concert-'+id+'/','LOCATION:11 Gillett Square, London, N16 8AZ','END:VEVENT']);
 return new Response(['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Vortex Jazz Club - ECPv4.1.3//NONSGML v1.0//EN',
  'X-WR-CALNAME:Vortex Jazz Club',...events,'END:VCALENDAR'].join('\r\n'),{headers:{'content-type':'text/calendar; charset=UTF-8'}});
}
async function openWorker(t,sources,addresses=[concertFeed,postsIdentity,postsFeed],openAI,topicWatches=false,videoApiKey,pushHub){
 const compiled=join(process.cwd(),'dist','server');
 const config=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[config.main,...(await readdir(compiled,{recursive:true})).filter(n=>n!==config.main&&/\.m?js$/.test(n))]
  .map(n=>({type:'ESModule',path:join(compiled,n)}));
 const sends=[],unexpected=[];
 const worker=new Miniflare({
  modules,modulesRoot:compiled,compatibilityFlags:config.compatibility_flags,compatibilityDate:config.compatibility_date,
  d1Databases:['DB'],log:new Log(LogLevel.WARN),
  bindings:{SITE_OWNER_PRIVATE:'true',TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,41).toString('base64'),
   STUDENT_JOURNAL_PARTICIPANTS:roster,STUDENT_STUDY_GOAL_PARTICIPANTS:roster,STUDENT_TELEGRAM_PARTICIPANTS:roster,STUDENT_PUBLIC_WATCH_PARTICIPANTS:roster,STUDENT_BUS_ARRIVALS_PARTICIPANTS:roster,
   STUDENT_TUBE_STATUS_PARTICIPANTS:roster,STUDENT_TUBE_TIMETABLE_PARTICIPANTS:roster,
   TELEGRAM_BOT_TOKEN:bot,TELEGRAM_WEBHOOK_URL:webhook,TELEGRAM_WEBHOOK_SECRET:telegramSecret,
   SCHEDULER_SECRET:schedulerSecret,SERVICE_TICKS_ENABLED:'true',...(openAI?{OPENAI_API_KEY:'synthetic-search-provider-key'}:{}),
   ...(pushHub?{SITE_ORIGIN:origin}:{}),...(topicWatches?{STUDENT_TOPIC_WATCHES_ENABLED:'true'}:{}),...(videoApiKey?{YOUTUBE_DATA_API_KEY:videoApiKey}:{})},
  async outboundService(request){
   const url=new URL(request.url);
   if(openAI&&url.href==='https://api.openai.com/v1/responses'){
    assert.equal(request.method,'POST');
    assert.equal(request.headers.get('authorization'),'Bearer synthetic-search-provider-key');
    return openAI(await request.json());
   }
   if(url.origin==='https://api.telegram.org'){
    const name=url.pathname.split('/').at(-1);
    assert.ok(url.pathname.startsWith('/bot'+bot+'/'));
    if(name==='getMe')return Response.json({ok:true,result:{id:123456,is_bot:true,username:'PublicFixtureBot'}});
    if(name==='getWebhookInfo')return Response.json({ok:true,result:{url:webhook}});
    if(name==='sendMessage'){
     const {chat_id,text}=await request.json(),messageId=101+sends.length;sends.push({chatId:String(chat_id),text,messageId});
     return Response.json({ok:true,result:{chat:{type:'private',id:Number(chat_id)},message_id:messageId}});
    }
    throw new Error('Unexpected fixture Telegram method');
   }
   assert.equal(request.headers.has('authorization'),false);
   assert.equal(request.headers.has('cookie'),false);
   if(pushHub&&url.href===youtubeHub){
    assert.equal(request.method,'POST');
    return pushHub(youtubePushSubscribeRequest(await request.text()));
   }
   assert.equal(request.method,url.href===swishPriceEndpoint?'POST':'GET');
   if(!addresses.includes(url.href)){
    unexpected.push(url.origin+url.pathname);
    throw new Error('Unexpected or redirected provider request');
   }
   return sources(url.href,request);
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
  const res=await worker.dispatchFetch(origin+path,{method:input?'POST':'GET',
   headers:{origin,'content-type':'application/json','oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.test'},
   ...(input?{body:JSON.stringify(input)}:{})});
  if(path===discoveryPath)assert.match(res.headers.get('cache-control')??'',/no-store/i);
  const body=await res.json();
  assert.equal(res.status,status,JSON.stringify(body));
  return body;
 }
 async function link(actor,chatId){
  const {version}=await api(actor,telegramPath);
  const pending=await api(actor,telegramPath,{operation:'start',consent:true,version});
  const token=new URL(pending.url).searchParams.get('start');
  const hook=await worker.dispatchFetch(webhook,{method:'POST',headers:{'content-type':'application/json',
   'X-Telegram-Bot-Api-Secret-Token':telegramSecret},
   body:JSON.stringify({update_id:41000+chatId,message:{date:Math.floor(Date.now()/1000),message_id:41000+chatId,
    from:{id:chatId,is_bot:false},chat:{id:chatId,type:'private'},text:'/start '+token}})});
  assert.equal(hook.status,200,await hook.text());
  const review=await api(actor,telegramPath);
  assert.equal(review.status,'review');
  assert.equal((await api(actor,telegramPath,{operation:'confirm',version:review.version})).status,'linked');
  const path='/api/student-workspace/notification-preferences';
  const preferences=await api(actor,path);
  const future=new Date(Date.now()+6*3600_000),end=new Date(future.getTime()+3600_000);
  await api(actor,path,{version:preferences.version,grantVersion:preferences.grantVersion,timeZone:'UTC',
   quietHours:{start:future.toISOString().slice(11,16),end:end.toISOString().slice(11,16)}});
 }
 async function save(actor,source,telegram=false,url){
  const review=await api(actor,watchPath,{operation:'review',source,hours:1,telegram,...(url?{url}:{})});
  return api(actor,watchPath,{operation:'confirm',token:review.token});
 }
 async function message(chatId,id,text,extras={}){
  const count=sends.length;
  const response=await worker.dispatchFetch(webhook,{method:'POST',headers:{'content-type':'application/json',
   'x-telegram-bot-api-secret-token':telegramSecret},body:JSON.stringify({update_id:id,message:{
    date:Math.floor(Date.now()/1000),message_id:id,from:{id:chatId,is_bot:false},chat:{id:chatId,type:'private'},text,...extras,
   }})});
  assert.equal(response.status,200,await response.text());
  const reply=sends.slice(count);
  assert.ok(reply.length<=1);
  if(reply.length)assert.equal(reply[0].chatId,String(chatId));
  return reply[0]?.text??'';
 }
 async function result(actor){return (await api(actor,watchPath)).watches[0];}
 return {worker,db,sends,unexpected,api,link,save,result,message};
}

test('compiled Worker admits a dynamically consented student to an explicitly reviewed public watch and delivers a change once',{timeout:45_000},async t=>{
 const invited='watch-invited-student',invitePath='/api/student-invitations',acceptPath='/api/student-workspace/invitation';
 let phase=0;
 const firstStart=Date.now()+8*86_400_000;
 const f=await openWorker(t,async address=>{
  assert.equal(address,concertFeed);
  return venue(phase===0?[1]:[1,2],Date.now(),firstStart);
 },[concertFeed]);
 await f.api(invited,watchPath,undefined,404);
 const invitation=await f.api(owner,invitePath,{operation:'create',email:invited+'@example.test'});
 assert.match(invitation.code,/^[a-f0-9]{48}$/);
 const accepted=await f.api(invited,acceptPath,{operation:'accept',code:invitation.code,consentVersion:'student-workspace-consent-v1'});
 assert.equal(accepted.status,'accepted');
 assert.deepEqual((await f.api(invited,watchPath)).watches,[],'acceptance does not create a watch');
 await f.link(invited,303);
 const beforeSends=f.sends.length;
 const review=await f.api(invited,watchPath,{operation:'review',source:'vortex-concerts',hours:1,telegram:true});
 assert.equal(review.source,'vortex-concerts');
 assert.deepEqual((await f.api(invited,watchPath)).watches,[],'a review remains pending until explicitly confirmed');
 const saved=await f.api(invited,watchPath,{operation:'confirm',token:review.token});
 assert.equal(saved.status,'active');
 assert.equal(saved.outcome,'Awaiting first check');
 assert.deepEqual((await f.api(a,watchPath)).watches,[]);
 assert.deepEqual((await f.api(b,watchPath)).watches,[]);

 async function wake(label){
  const current=await f.result(invited);
  const due=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
   .bind(Date.now()-1000,watchKind,current.id).run();
  assert.equal(due.meta.changes,1);
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
  const response=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',headers:tickHeaders(schedulerSecret,Date.now(),{automationId:label}),body:'{}'});
  assert.equal(response.status,200,await response.text());
  return f.result(invited);
 }

 const baseline=await wake('dynamic-invite-watch-baseline');
 assert.equal(baseline.outcome,'Baseline saved');
 assert.equal(f.sends.length,beforeSends,'the first public check is silent');
 await delay(1100);
 phase=1;
 const changed=await wake('dynamic-invite-watch-change');
 assert.match(changed.outcome,/New Vortex/);
 assert.equal(f.sends.length,beforeSends+1);
 assert.equal(f.sends.at(-1).chatId,'303');
 assert.match(f.sends.at(-1).text,/Vortex concert 2/);
 const repeated=await wake('dynamic-invite-watch-repeat');
 assert.equal(repeated.outcome,'No change');
 assert.equal(f.sends.length,beforeSends+1,'a repeated due check does not send a duplicate alert');
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student can confirm a new next step from the exact signed Telegram check-in',{timeout:32_000},async t=>{
 const f=await openWorker(t,()=>{throw new Error('No publisher request expected.');},[]);
 const path='/api/student-workspace/study-goals';
 await f.link(a,101);await f.link(b,202);
 const time=new Date(Date.now()+60*60_000).toISOString().slice(11,16);
 const review=await f.api(a,path,{operation:'review',title:'Algebra notes',nextStep:'Read one chapter',
  tone:'gentle',timeZone:'UTC',schedule:{type:'daily',time}});
 const created=await f.api(a,path,{operation:'confirm',token:review.token});
 const enabled=await f.api(a,path,{operation:'enableTelegram',id:created.id,version:created.version});
 const at=Date.now(),older=at-2000;
 const ready=await f.db.prepare("UPDATE records SET data=json_set(data,'$.telegram.dueAt',?,'$.telegram.readyAt',?) WHERE kind='student-study-goal' AND id=?")
  .bind(older,older,enabled.id).run();
 assert.equal(ready.meta.changes,1);
 const wake=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',headers:tickHeaders(schedulerSecret,at,{automationId:'fixture-next-step'}),body:'{}'});
 assert.equal(wake.status,200,await wake.text());
 const [before]=(await f.api(a,path)).goals;
 const alert=f.sends.at(-1);
 assert.equal(alert.chatId,'101');assert.equal(alert.messageId,before.telegram.latest.messageId);
 assert.match(alert.text,/change my next step to/);
 const parent=chat=>({reply_to_message:{chat:{id:chat,type:'private'},from:{id:123456,is_bot:true},message_id:alert.messageId}});
 const draft=await f.message(101,58201,'change my next step to Read two pages',parent(101));
 assert.match(draft,/Current step · Read one chapter\nNew step · Read two pages/);
 const code=draft.match(/confirm next step [a-f0-9]{8}/)?.[0];assert.ok(code);
 assert.deepEqual((await f.api(a,path)).goals,[before]);
 assert.match(await f.message(202,58202,code,parent(202)),/does not match a current check-in/);
 assert.deepEqual((await f.api(b,path)).goals,[]);
 assert.match(await f.message(101,58203,code,parent(101)),/^Saved your new next step/);
 await f.message(101,58203,code,parent(101));
 const [saved]=(await f.api(a,path)).goals;
 assert.notEqual(saved.version,before.version);
 assert.deepEqual(saved,{...before,version:saved.version,nextStep:'Read two pages'});
 assert.equal(f.sends.filter(x=>x.text.startsWith('Saved your new next step')).length,1);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled unattended agenda sends only one opted-in private commitment count',{timeout:70_000},async t=>{
 const f=await openWorker(t,()=>{throw new Error('The local agenda must not read a provider.');},[]);
 await f.link(a,101);await f.link(b,202);
 const agenda='/api/student-workspace/daily-agenda',day='/api/student-workspace/day';
 const tomorrow=new Date();tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
 const target=tomorrow.toISOString().slice(0,10);
 const timeZone='UTC';
 for(const [actor,task] of [[a,'Confidential student A task'],[b,'Confidential student B task']]){
  const captured=await f.api(actor,day,{text:'Capture a commitment: '+task,timeZone});
  assert.equal(captured.stage,'pending');
  const reviewed=await f.api(actor,day,{operation:'review-commitment',version:captured.version,
   fields:{task,person:'Fixture Person',personState:'named',date:target,time:'18:00',timeZone,followUp:{date:target,time:'12:00',timeZone}}});
  assert.equal(reviewed.stage,'review');
  assert.equal((await f.api(actor,day,{text:'confirm reminder',version:reviewed.version})).stage,'saved');
 }
 const nominal=new Date(Date.now()+5*60_000).toISOString().slice(11,16);
 const settings={operation:'review',version:null,day:'tomorrow',time:nominal,timeZone};
 const review=await f.api(a,agenda,{...settings,includeCommitments:true});
 assert.equal(review.includeCommitments,true);
 assert.doesNotMatch(review.sample,/Confidential|Fixture Person/);
 await f.api(b,agenda,{operation:'confirm',token:review.token},409);
 const right=await f.api(b,agenda,settings);
 assert.doesNotMatch(right.sample,/commitment/);
 await f.api(a,agenda,{operation:'confirm',token:review.token});
 await f.api(b,agenda,{operation:'confirm',token:right.token});
 const due=Date.now()-50;
 const advanced=await f.db.prepare("UPDATE records SET data=json_set(data,'$.telegram.dueAt',?,'$.telegram.readyAt',?) WHERE kind='student-daily-agenda'").bind(due,due).run();
 assert.equal(advanced.meta.changes,2);
 const before=f.sends.length,observations=[];
 const dir=await mkdtemp(join(tmpdir(),'oron-agenda-commitment-worker-'));
 const cfg=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_AUTOMATION_ID:'fixture-commitment-agenda',ORON_STATE_FILE:join(dir,'state.json'),ORON_TICK_INTERVAL_MS:'15000'});
 assert.deepEqual(cfg.problems,[]);
 let fault;
 const service=createService(cfg,{log(){},async fetchImpl(url,request){
  try{
   const at=Date.now();
   const response=await f.worker.dispatchFetch(url,request);
   assert.equal(response.status,200);
   const left=await f.api(a,agenda),right=await f.api(b,agenda);
   observations.push({at,left:left.latest,right:right.latest,sends:f.sends.length-before});
   return response;
  }catch(error){fault=error;throw error;}
 }});
 try{
  await service.start();
  const deadline=Date.now()+50_000;
  while(service.health().ticks<2&&Date.now()<deadline&&!fault)await delay(100);
 }finally{await service.stop();}
 if(fault)throw fault;
 assert.equal(service.health().failures,0);
 assert.deepEqual(observations.map(value=>[value.left?.status,value.right?.status,value.sends]),[['sent','empty',1],['sent','empty',1]]);
 assert.ok(observations[1].at-observations[0].at>=14_000);
 assert.equal(observations[0].left.commitmentStatus,'checked');
 assert.ok(Number.isFinite(observations[0].left.commitmentCheckedAt));
 assert.equal(observations[0].right.commitmentStatus,undefined);
 assert.deepEqual(f.sends.slice(before).map(({chatId,text})=>[chatId,text]),[['101',target+' · 0 reminders · 0 study goals · 1 open commitment']]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled scheduler uses a revised shoe price target and delivers one actual crossing',{timeout:110_000},async t=>{
 const home='https://swishbasketball.co.uk/products/nike-fixture',url=home+'?variant=12345';
 let amount='80.00',reads=0;
 const f=await openWorker(t,async(_address,request)=>{
  const {variables}=await request.json();
  assert.equal(variables.id,'gid://shopify/ProductVariant/12345');
  assert.equal(request.headers.get('cookie'),null);
  reads++;
  return Response.json({data:{localization:{country:{isoCode:'GB'}},node:{__typename:'ProductVariant',
   id:variables.id,selectedOptions:[{name:'UK Shoe Size',value:'9'}],availableForSale:true,currentlyNotInStock:false,
   price:{amount,currencyCode:'GBP'},product:{id:'gid://shopify/Product/4321',handle:'nike-fixture',
    title:'Nike Fixture Basketball Shoe',onlineStoreUrl:home,productType:'Footwear - Mens'}}}},
   {headers:{date:new Date().toUTCString()}});
 },[swishPriceEndpoint]);
 await f.link(a,101);
 await f.link(b,202);
 const initial=await f.api(a,watchPath,{operation:'review',source:'retail-price',url,size:'9',
  target:'50.00',currency:'GBP',region:'GB',hours:1,telegram:true});
 await f.api(a,watchPath,{operation:'confirm',token:initial.token});
 const watch=await f.result(a),start=f.sends.length;
 const settings={operation:'reviewSchedule',id:watch.id,hours:1,target:'85.00'};
 const due=async()=>{
  const result=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
   .bind(Date.now()-1,watchKind,watch.id).run();
  assert.equal(result.meta.changes,1);
 };
 const outcomes=[];
 const dir=await mkdtemp(join(tmpdir(),'oron-price-target-worker-'));
 const config=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_AUTOMATION_ID:'fixture-price-target',ORON_STATE_FILE:join(dir,'state.json'),ORON_TICK_INTERVAL_MS:'15000'});
 assert.deepEqual(config.problems,[]);
 let failure;
 const service=createService(config,{log(){},async fetchImpl(href,request){
  try{
   const response=await f.worker.dispatchFetch(href,request);
   assert.equal(response.status,200);
   const current=await f.result(a);
   outcomes.push({version:current.version,outcome:current.outcome,alerts:f.sends.length-start,at:Date.now()});
   if(outcomes.length===1){
    assert.match(current.outcome,/Baseline saved/);
    const priorReads=reads;
    const edit=await f.api(a,watchPath,{...settings,version:current.version});
    assert.equal(edit.before.targetPence,5000);
    assert.equal(edit.after.targetPence,8500);
    const confirmation={operation:'confirmSchedule',confirmed:true,token:edit.token};
    await f.api(b,watchPath,confirmation,409);
    const result=await f.api(a,watchPath,confirmation);
    assert.equal(result.id,watch.id);
    assert.equal(result.terms.targetPence,8500);
    assert.equal(result.terms.productId,watch.terms.productId);
    assert.equal(result.terms.size,'9');
    assert.equal(reads,priorReads);
    await due();
   }else if(outcomes.length===2){
    assert.equal(outcomes[1].alerts,0);
    assert.match(current.outcome,/No change/);
    amount='95.00';
    await due();
   }else if(outcomes.length===3){
    assert.equal(outcomes[2].alerts,0);
    amount='70.00';
    await due();
   }else if(outcomes.length===4){
    assert.equal(outcomes[3].alerts,1);
    await due();
   }
   return response;
  }catch(error){failure=error;throw error;}
 }});
 try{
  await due();
  await service.start();
  const deadline=Date.now()+90_000;
  while(service.health().ticks<5&&Date.now()<deadline&&!failure)await delay(100);
 }finally{await service.stop();}
 if(failure)throw failure;
 assert.equal(service.health().failures,0);
 assert.deepEqual(outcomes.map(row=>row.alerts),[0,0,0,1,1]);
 assert.ok(outcomes[4].at-outcomes[0].at>=56_000);
 assert.deepEqual(f.sends.slice(start).map(row=>row.chatId),['101']);
 assert.match(f.sends[start].text,/£95.00 to £70.00 GBP · target £85.00/);
 assert.equal(await f.result(b),undefined);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled unattended Hoopsfix watch checks one approved clothing size and alerts once',{timeout:85_000},async t=>{
 let pence='4000';
 const reads=[];
 const f=await openWorker(t,(url,request)=>{
  assert.equal(request.method,'GET');
  reads.push(url);
  return hoopsfixQuote(url,Date.now(),{pence});
 },[hoopsfixParent,hoopsfixChild]);
 await f.link(a,101);
 await f.link(b,202);
 const input={operation:'review',source:'retail-price',url:hoopsfixXL,size:'XL',target:'35.00',region:'GB',currency:'GBP',hours:1,telegram:true};
 const review=await f.api(a,watchPath,input);
 assert.equal(review.terms.productId,'503');
 assert.equal(review.terms.variantId,'508');
 assert.deepEqual(reads,[hoopsfixParent,hoopsfixChild]);
 await f.api(b,watchPath,{operation:'confirm',token:review.token},409);
 await f.api(a,watchPath,{operation:'confirm',token:review.token});
 const watch=await f.result(a),start=f.sends.length;
 const due=()=>f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
  .bind(Date.now()-1,watchKind,watch.id).run();
 // The saved watch checks hourly. Keep the fixture's compressed wakes out of its setup minute.
 await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
 await due();
 const config=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_AUTOMATION_ID:'fixture-hoopsfix',ORON_STATE_FILE:join(await mkdtemp(join(tmpdir(),'oron-hoopsfix-')),'state.json'),ORON_TICK_INTERVAL_MS:'15000'});
 assert.deepEqual(config.problems,[]);
 const outcomes=[];
 let fault;
 const service=createService(config,{log(){},async fetchImpl(href,request){
  try{
   const response=await f.worker.dispatchFetch(href,request);
   assert.equal(response.status,200);
   outcomes.push({at:Date.now(),alerts:f.sends.length-start,outcome:(await f.result(a)).outcome});
   if(outcomes.length<3){pence='3200';await due();}
   return response;
  }catch(error){fault=error;throw error;}
 }});
 try{
  await service.start();
  const deadline=Date.now()+65_000;
  while(service.health().ticks<3&&Date.now()<deadline&&!fault)await delay(100);
 }finally{await service.stop();}
 if(fault)throw fault;
 assert.equal(service.health().failures,0);
 assert.deepEqual(outcomes.map(row=>row.alerts),[0,1,1]);
 assert.ok(outcomes[2].at-outcomes[0].at>=28_000);
 assert.equal(outcomes[0].outcome,'Baseline saved');
 assert.equal(outcomes[1].outcome,'Price crossed your target');
 assert.equal(outcomes[2].outcome,'No change');
 assert.deepEqual(f.sends.slice(start).map(row=>row.chatId),['101']);
 assert.match(f.sends[start].text,/Hoopsfix UK price watch/);
 assert.match(f.sends[start].text,/UK size XL.*£40.00 to £32.00 GBP/);
 assert.match(f.sends[start].text,/attribute_pa_size=xl/);
 assert.equal(await f.result(b),undefined);
 assert.deepEqual(reads,[hoopsfixParent,hoopsfixChild,hoopsfixChild,hoopsfixChild,hoopsfixChild]);
 assert.deepEqual(f.unexpected,[]);
});

const tubeArrivalsPath='/api/student-workspace/tube-arrivals',tflRoot='https://api.tfl.gov.uk';
const tubeSearchUrl=query=>tflRoot+'/StopPoint/Search/'+encodeURIComponent(query)+'?modes=tube&maxResults=8&includeHubs=false';
const tubePredictionUrl=id=>tflRoot+'/StopPoint/'+id+'/Arrivals';

test('compiled Tube fare lookup preserves exact terminal, fare bands and route restrictions',{timeout:35_000},async t=>{
 const route='/api/student-workspace/tube-fares';
 const from=tubeSearchUrl('Walthamstow Central'),to=tubeSearchUrl('Heathrow');
 const source=tflRoot+'/StopPoint/'+fareStations.from.id+'/FareTo/'+fareStations.terminals[2].id;
 const reads=[];
 let missing=false;
 const f=await openWorker(t,async address=>{
  reads.push(address);
  if(address===from)return Response.json({matches:[fareStations.from]});
  if(address===to)return Response.json({matches:[...fareStations.terminals,{id:'HUBH13',name:'Heathrow hub',modes:['tube']}]});
  return Response.json(missing?[]:farePayload());
 },[from,to,source]);
 await f.api(owner,route,{operation:'search',query:'Heathrow'},404);
 const departure=(await f.api(a,route,{operation:'search',query:'Walthamstow Central'})).stations[0];
 const arrivals=(await f.api(a,route,{operation:'search',query:'Heathrow'})).stations;
 assert.deepEqual(arrivals.map(station=>station.name),fareStations.terminals.map(station=>station.name));
 const travelDate=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
 const request={operation:'quote',fromToken:departure.token,toToken:arrivals[2].token,travelDate};
 await f.api(b,route,request,409);
 assert.deepEqual(reads,[from,to], 'peer selection obtains no fare read');
 const quote=await f.api(a,route,request);
 assert.equal(quote.source,source);
 assert.equal(quote.to.name,fareStations.terminals[2].name);
 assert.deepEqual(quote.routes.map(({name,contactlessOnly,fares})=>({name,contactlessOnly,bands:fares.map(({period,pricePence})=>[period,pricePence])})),[
  {name:'Default Route',contactlessOnly:false,bands:[['anytime',543]]},
  {name:'Alternative Route',contactlessOnly:true,bands:[['peak',321],['off-peak',234]]},
 ]);
 missing=true;
 assert.deepEqual((await f.api(a,route,request)).routes,[]);
 assert.deepEqual(reads,[from,to,source,source]);
 assert.deepEqual(f.sends,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled Tube arrivals accepts one scoped station and drops expired cached predictions',{timeout:35_000},async t=>{
 const stationId='940GZZLUBNK',source=tubePredictionUrl(stationId),search=tubeSearchUrl('Bank');
 const reads=[],reportedAt=Date.now()-30_000,expectedAt=Date.now()+240_000;
 let expiredOnly=false;
 const entry={id:'fixture-central-1',modeName:'tube',naptanId:stationId,lineId:'central',lineName:'Central',destinationName:'Epping',
  platformName:'Eastbound - Platform 5',timestamp:new Date(reportedAt).toISOString(),expectedArrival:new Date(expectedAt).toISOString(),timeToLive:new Date(expectedAt).toISOString()};
 const expired={...entry,id:'fixture-expired',timeToLive:new Date(Date.now()-1000).toISOString()};
 const f=await openWorker(t,async address=>{
  reads.push(address);
  if(address===search)return Response.json({matches:[
   {id:'HUBBAN',name:'Bank',modes:['tube','bus']},
   {id:stationId,name:'Bank Underground Station',modes:['tube']},
   {id:'940GZZDLBNK',name:'Bank DLR Station',modes:['dlr']},
  ]});
  return Response.json(expiredOnly?[expired]:[entry,{...entry},{...entry,id:'fixture-wrong-stop',naptanId:'940GZZLUEMB'},expired]);
 },[search,source]);
 await f.api('outside-roster',tubeArrivalsPath,{operation:'search',query:'Bank'},404);
 assert.deepEqual(reads,[]);
 const {stations}=await f.api(a,tubeArrivalsPath,{operation:'search',query:'Bank'});
 assert.deepEqual(stations.map(station=>station.name),['Bank Underground Station']);
 const input={operation:'arrivals',token:stations[0].token};
 await f.api(b,tubeArrivalsPath,input,409);
 assert.deepEqual(reads,[search]);
 const arrival=await f.api(a,tubeArrivalsPath,input);
 assert.equal(arrival.station.name,'Bank Underground Station');
 assert.equal(arrival.source,source);
 assert.ok(arrival.checkedAt>reportedAt);
 assert.deepEqual(arrival.arrivals,[{line:'Central',destination:'Epping',platform:'Eastbound - Platform 5',reportedAt,expectedAt}]);
 expiredOnly=true;
 const refreshed=await f.api(a,tubeArrivalsPath,input);
 assert.equal(refreshed.source,source);
 assert.deepEqual(refreshed.arrivals,[]);
 assert.deepEqual(reads,[search,source,source]);
 assert.deepEqual(f.sends,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled Tube arrivals reads an exact station and the real official TfL predictions',{
 timeout:30_000,skip:process.env.ORON_VERIFY_TUBE_ARRIVALS_LIVE!=='1',
},async t=>{
 const query='Westminster Underground Station',source=tubePredictionUrl('940GZZLUWSM');
 const search=tubeSearchUrl(query),reads=[];
 const f=await openWorker(t,async(address)=>{
  reads.push(address);
  const response=await fetch(address,{redirect:'manual',headers:{Accept:'application/json'},signal:AbortSignal.timeout(8_000)});
  assert.equal(response.status,200);
  return new Response(response.body,{headers:{'content-type':response.headers.get('content-type')??''}});
 },[search,source]);
 const {stations}=await f.api(a,tubeArrivalsPath,{operation:'search',query});
 const station=stations.find(item=>item.name===query);
 assert.ok(station,'TfL must return the exact Westminster Underground stop');
 const result=await f.api(a,tubeArrivalsPath,{operation:'arrivals',token:station.token});
 assert.equal(result.station.name,query);
 assert.equal(result.source,source);
 assert.ok(result.arrivals.length<=6&&result.arrivals.every(item=>item.expectedAt>=result.checkedAt));
 assert.deepEqual(reads,[search,source]);
 assert.deepEqual(f.unexpected,[]);
 assert.deepEqual(f.sends,[]);
});

test('compiled cycle hire makes one scoped exact read and keeps the reported and checked times distinct',{timeout:45_000},async t=>{
 const path='/api/student-workspace/cycle-hire',root='https://api.tfl.gov.uk';
 const dock={id:'BikePoints_154',commonName:'Waterloo Station 3, Waterloo'},search=root+'/BikePoint/Search?query=Waterloo',detail=root+'/BikePoint/'+dock.id;
 const reads=[],reported=Date.now()-54*60_000,modified=new Date(reported).toISOString();
 let locked=false,redirect=false;
 const f=await openWorker(t,async address=>{
  reads.push(address);
  if(address===search)return Response.json([dock,{id:'BikePoints_113',commonName:'A separate dock'}]);
  if(redirect)return new Response(null,{status:302,headers:{location:'https://redirect.invalid/dock'}});
  const properties={Installed:'true',Locked:String(locked),NbBikes:'0',NbEmptyDocks:'31',NbDocks:'35'};
  return Response.json({...dock,additionalProperties:Object.entries(properties).map(([key,value])=>({key,value,modified}))});
 },[search,detail]);
 await f.api('outside-roster',path,{operation:'search',query:'Waterloo'},404);
 assert.deepEqual(reads,[]);
 const found=await f.api(a,path,{operation:'search',query:'Waterloo'});
 assert.deepEqual(found.docks.map(item=>item.name),[dock.commonName,'A separate dock']);
 const input={operation:'availability',token:found.docks[0].token};
 await f.api(b,path,input,409);
 const result=await f.api(a,path,input);
 assert.equal(result.state,'reported');assert.equal(result.name,dock.commonName);assert.equal(result.source,detail);
 assert.equal(result.reportedAt,reported);assert.ok(result.checkedAt>reported);
 assert.deepEqual([result.bikes,result.freeDocks],[0,31]);
 locked=true;const closed=await f.api(a,path,input);
 assert.equal(closed.state,'closed');assert.equal(closed.bikes,undefined);assert.equal(closed.freeDocks,undefined);
 redirect=true;await f.api(a,path,input,503);
 assert.deepEqual(reads,[search,detail,detail,detail]);
 assert.deepEqual(f.unexpected,[]);assert.deepEqual(f.sends,[]);
});

test('compiled official concert selection saves one exact private reminder and refuses a changed listing',{timeout:45_000},async t=>{
 const path='/api/student-workspace/vortex-reminders';
 const goalPath='/api/student-workspace/study-goals';
 const now=Date.now(),start=now+3*86_400_000;
 const date=new Date(now+2*86_400_000).toISOString().slice(0,10),time='12:00';
 let reads=0,mode='listed';
 const f=await openWorker(t,async url=>{
  assert.equal(url,concertFeed);reads++;
  if(mode==='redirect')return new Response(null,{status:302,headers:{Location:'https://unexpected.example.test/calendar'}});
  const source=venue([101,102],now,mode==='moved'?start+3600_000:start);
  if(mode!=='cancelled')return source;
  return new Response((await source.text()).replace(/SUMMARY:Vortex concert 102\r\n/,'STATUS:CANCELLED\r\nSUMMARY:Vortex concert 102\r\n'),
   {headers:{'content-type':'text/calendar; charset=UTF-8'}});
 },[concertFeed]);
 const eventList=await f.api(a,path,{operation:'list'});
 assert.deepEqual(eventList.events.map(x=>x.title),['Vortex concert 101','Vortex concert 102']);
 assert.ok(Number.isFinite(eventList.checkedAt));
 assert.equal(reads,1);
 const [first,second]=eventList.events;
 assert.equal(first.url,'https://www.vortexjazz.co.uk/event/concert-101/');
 assert.match(first.listedStart,/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
 assert.equal(first.duration,undefined);
 const review=await f.api(a,path,{operation:'review',id:first.id,date,time});
 assert.deepEqual(review.event,first);
 assert.deepEqual([review.date,review.time],[date,time]);
 assert.equal((await f.api(a,goalPath)).goals.length,0);
 const beforeInvalid=reads;
 await f.api(b,path,{operation:'confirm',token:review.token},409);
 await f.api(a,goalPath,{operation:'confirm',token:review.token},409);
 assert.equal(reads,beforeInvalid);
 const same={operation:'confirm',token:review.token};
 const saves=await Promise.all([f.api(a,path,same),f.api(a,path,same)]);
 for(const saved of saves){
  assert.equal(saved.saved,true);
  assert.deepEqual(saved.event,first);
 }
 const checked=reads;
 mode='redirect';
 assert.equal((await f.api(a,path,same)).saved,true);
 assert.equal(reads,checked);
 assert.equal((await f.api(b,goalPath)).goals.length,0);
 const goals=(await f.api(a,goalPath)).goals;
 assert.equal(goals.length,1);
 assert.deepEqual(goals[0].schedule,{type:'once',date,time});
 assert.equal(goals[0].timeZone,'Europe/London');
 assert.match(goals[0].title,/Vortex concert 101/);
 assert.equal(goals[0].telegram?.enabled??false,false);
 mode='listed';
 const later=await f.api(b,path,{operation:'review',id:second.id,date,time});
 mode='moved';
 await f.api(b,path,{operation:'confirm',token:later.token},409);
 mode='cancelled';
 await f.api(b,path,{operation:'confirm',token:later.token},409);
 assert.deepEqual((await f.api(b,path,{operation:'list'})).events.map(x=>x.title),['Vortex concert 101']);
 assert.equal((await f.api(b,goalPath)).goals.length,0);
 const own=await f.api(b,path,{operation:'review',id:first.id,date,time:'12:30'});
 assert.equal((await f.api(b,path,{operation:'confirm',token:own.token})).saved,true);
 const secondGoals=(await f.api(b,goalPath)).goals;
 assert.equal(secondGoals.length,1);
 assert.notEqual(secondGoals[0].id,goals[0].id);
 assert.equal(secondGoals[0].schedule.time,'12:30');
 assert.equal((await f.api(a,goalPath)).goals.length,1);
 assert.deepEqual(f.sends,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled venue reminder lists current events directly from the official calendar',{
 timeout:30_000,skip:process.env.ORON_VERIFY_VENUE_REMINDER_LIVE!=='1',
},async t=>{
 const path='/api/student-workspace/vortex-reminders';
 const source=[];
 const f=await openWorker(t,async address=>{
  assert.equal(address,concertFeed);
  const response=await fetch(address,{redirect:'manual',signal:AbortSignal.timeout(9_000)});
  assert.equal(response.status,200);
  source.push(await response.clone().text());
  return response;
 },[concertFeed]);
 const listed=await f.api(a,path,{operation:'list'});
 assert.equal(source.length,1);
 assert.ok(listed.events.length>0&&listed.events.length<=50);
 const first=listed.events[0],officialEvent=source[0].split('BEGIN:VEVENT').find(block=>block.includes('URL:'+first.url));
 assert.ok(officialEvent);
 const sourceTime=/DTSTART;TZID=UTC\+0:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})\d{2}/.exec(officialEvent);
 assert.ok(sourceTime);
 const [,year,month,day,hour,minute]=sourceTime;
 assert.equal(first.listedStart,year+'-'+month+'-'+day+' '+hour+':'+minute);
 assert.deepEqual((await f.api(a,'/api/student-workspace/study-goals')).goals,[]);
 assert.deepEqual(f.sends,[]);
});

test('compiled topic discovery starts an exact reviewed watch only after explicit confirmation',{timeout:20_000},async t=>{
 const query='GOV.UK undergraduate student finance overview';
 const gov='https://www.gov.uk/student-finance';
 const tracked=gov+'?utm_source=fixture';
 const news='https://www.bbc.co.uk/news/education';
 const local='https://127.0.0.1/private';
 const fake='https://www.gov.uk/unlisted-fixture';
 const requests=[];
 const f=await openWorker(t,()=>{throw new Error('Discovery and setup should not fetch any candidate URL.');},[],body=>{
  requests.push(body);
  assert.equal(body.store,false);
  assert.ok(body.max_tool_calls<=6&&body.max_output_tokens<=1600);
  assert.equal(body.tools[0].type,'web_search');
  assert.match(JSON.stringify(body.input),/GOV\.UK undergraduate student finance overview/);
  assert.doesNotMatch(JSON.stringify(body.input),/student-a|fixture-owner/);
  const annotations=[
   [tracked,'Student finance for undergraduates'],[gov,'Repeat overview'],
   [news,'Public education news'],[local,'Private address'],[fake,'Unlisted source'],
  ].map(([url,title])=>({type:'url_citation',url,title}));
  return Response.json({status:'completed',output:[
   {type:'web_search_call',action:{sources:[gov,tracked,news,local].map(url=>({url}))}},
   {type:'message',content:[{type:'output_text',text:'Provider-only candidate summary',annotations}]},
  ]});
 });
 const found=await f.api(a,discoveryPath,{query,consent:'search-public'});
 assert.deepEqual(found.results.map(({url,watchable})=>[url,watchable]),[[gov,true],[news,false]]);
 assert.ok(Number.isFinite(Date.parse(found.checkedAt)));
 assert.equal(typeof found.partial,'boolean');
 assert.equal(requests.length,1);
 assert.doesNotMatch(JSON.stringify(found),/Provider-only candidate summary|Unlisted source|Private address|utm_source/);
 assert.deepEqual((await f.api(b,watchPath)).watches,[]);
 assert.deepEqual((await f.api(a,watchPath)).watches,[]);
 const review=await f.api(a,watchPath,{operation:'review',url:found.results[0].url,hours:6,telegram:false});
 assert.equal(review.url,gov);
 assert.deepEqual((await f.api(a,watchPath)).watches,[]);
 await f.api(b,watchPath,{operation:'confirm',token:review.token},409);
 const saved=await f.api(a,watchPath,{operation:'confirm',token:review.token});
 assert.equal(saved.url,gov);
 assert.equal(saved.outcome,'Awaiting first check');
 assert.deepEqual((await f.api(b,watchPath)).watches,[]);
 assert.equal(f.sends.length,0);
 assert.deepEqual(f.unexpected,[]);
 const rows=await f.db.prepare('SELECT kind,data FROM records').all();
 assert.equal(rows.results.length,1);
 assert.equal(rows.results[0].kind,watchKind);
 assert.doesNotMatch(JSON.stringify(rows.results),/undergraduate student finance overview|Public education news/);
});

test('student discovery deduplicates the verified GOV.UK overview alias without rewriting distinct pages',{timeout:20_000},async t=>{
 const gov='https://www.gov.uk/student-finance',alias=gov+'/overview',apply=gov+'/apply';
 const urls=[alias+'?utm_source=search',gov,apply,gov+'/overview?edition=2','https://www.gov.wales/student-finance/overview'];
 const f=await openWorker(t,()=>{throw new Error('Discovery must not fetch candidate pages.');},[],()=>Response.json({
  status:'completed',output:[
   {type:'web_search_call',action:{sources:urls.map(url=>({url}))}},
   {type:'message',content:[{type:'output_text',text:'Official pages',annotations:urls.map((url,i)=>({type:'url_citation',url,title:'Guide '+i}))}]},
  ],
 }));
 const found=await f.api(a,discoveryPath,{query:'Student finance overview',consent:'search-public'});
 assert.deepEqual(found.results.map(({url,title,watchable})=>[url,title,watchable]),[
  [gov,'Guide 0',true],[apply,'Guide 2',true],[urls[3],'Guide 3',false],[urls[4],'Guide 4',true],
 ]);
 assert.deepEqual(f.unexpected,[]);
 assert.deepEqual(f.sends,[]);
});

test('compiled student topic discovery uses real OpenAI and verifies a GOV.UK baseline',{
 timeout:45_000,skip:process.env.ORON_VERIFY_STUDENT_TOPIC_LIVE!=='1',
},async t=>{
 const key=process.env.OPENAI_API_KEY;
 assert.ok(key,'An existing OpenAI credential is required for this opt-in probe');
 const govt='https://www.gov.uk/student-finance',robots='https://www.gov.uk/robots.txt';
 const query='Find the official GOV.UK undergraduate Student Finance overview for England titled Student finance for undergraduates. Return the overview link, not the separate application instructions page.';
 const calls=[],overview=govt+'/overview';
 let canonicalVerified=false;
 const f=await openWorker(t,async address=>{
  calls.push(new URL(address).pathname);
  const response=await fetch(address,{redirect:'manual',signal:AbortSignal.timeout(12_000)});
  if(String(address)!==robots){
   const html=await response.clone().text();
   canonicalVerified=response.status===200&&html.includes('<link rel="canonical" href="'+govt+'">');
  }
  return response;
 },[govt,overview,robots],body=>{
  assert.equal(body.store,false);
  assert.match(JSON.stringify(body.input),/Student finance for undergraduates/);
  return fetch('https://api.openai.com/v1/responses',{
   method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},
   body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(27_000),
  });
 });
 const found=await f.api(a,discoveryPath,{query,consent:'search-public'});
 const source=found.results.find(item=>[govt,overview].includes(item.url)&&item.watchable);
 const govPaths=found.results.map(item=>new URL(item.url)).filter(url=>url.origin==='https://www.gov.uk').map(url=>url.pathname);
 assert.ok(source,'The search must cite the GOV.UK undergraduate overview. GOV.UK paths: '+JSON.stringify(govPaths));
 assert.deepEqual(calls,[]);
 const review=await f.api(a,watchPath,{operation:'review',url:source.url,hours:6,telegram:false});
 const watch=await f.api(a,watchPath,{operation:'confirm',token:review.token});
 const check=await f.api(a,watchPath,{operation:'checkNow',id:watch.id,version:watch.version,requestId:crypto.randomUUID()});
 assert.equal(check.watch.outcome,'Baseline saved');
 assert.deepEqual(calls,['/robots.txt',new URL(source.url).pathname]);
 assert.ok(canonicalVerified,'The exact page read must declare the canonical undergraduate overview URL');
 assert.deepEqual(await f.api(b,watchPath),{watches:[]});
 assert.deepEqual(f.sends,[]);
});

test('private Telegram topic reviews lead to one unattended cited alert per opted-in student',{timeout:30_000},async t=>{
 const topic='free pop-ups in London';
 const date=new Date(Date.now()+5*86_400_000).toISOString().slice(0,10);
 let items=['alpha'],modelCalls=0;
 const canonical=id=>'https://www.gov.uk/news/market-pop-up-'+id;
 const f=await openWorker(t,()=>{throw new Error('The scheduler may only use citation evidence for this search.');},[],body=>{
  modelCalls++;
  assert.equal(body.input,topic);
  assert.equal(body.store,false);
  assert.ok(body.max_tool_calls<=6&&body.max_output_tokens<=1600);
  const matches=items.map(id=>({
   sourceUrl:canonical(id),title:'Market pop-up '+id,summary:'Free admission to a London pop-up.',
   publishedAt:null,updatedAt:null,eventDate:{value:date,evidenceText:'Event date '+date},
   location:{value:'London',evidenceText:'London'},
   price:{value:{amount:0,currency:'unknown',unit:'one_time'},evidenceText:'Free admission'},
   availability:null,variant:null,unknowns:[],conflictingFacts:false,
  }));
  return Response.json({status:'completed',output:[
   {type:'web_search_call',action:{sources:items.map(id=>({url:canonical(id)}))}},
   {type:'message',content:[{type:'output_text',text:JSON.stringify({items:matches})}]},
  ]});
 },true);
 await f.link(a,101);
 await f.link(b,202);
 const {message}=f;
 const command='watch public topic: '+topic+' every 1 hour and alert me here';
 const cutoff=new Date(Date.now()+6*86_400_000).toISOString().slice(0,10);
 const first=await message(101,48001,command+' through '+cutoff+' Europe/London');
 const codeA=/confirm watch ([a-f0-9]{8})/i.exec(first)?.[1];
 assert.ok(codeA,'Student A should get a topic review with its confirmation code');
 assert.ok(first.includes(topic)&&first.includes(cutoff));
 assert.match(first,/every 1 hour/i);
 assert.match(first,/private chat/i);
 assert.deepEqual((await f.api(a,watchPath)).watches,[]);
 const copied=await message(202,48002,'confirm watch '+codeA);
 assert.match(copied,/review.*unavailable/i);
 const forwarded=await message(202,48003,command,{forward_origin:{type:'hidden_user',date:Math.floor(Date.now()/1000),sender_user_name:'Fixture sender'}});
 assert.doesNotMatch(forwarded,/confirm watch [a-f0-9]{8}/i);
 assert.deepEqual((await f.api(b,watchPath)).watches,[]);
 const second=await message(202,48004,command);
 const codeB=/confirm watch ([a-f0-9]{8})/i.exec(second)?.[1];
 assert.ok(codeB,'Student B should get a separate topic review');
 assert.notEqual(codeA,codeB);
 assert.deepEqual((await f.api(b,watchPath)).watches,[]);
 const confirmed=await message(101,48005,'confirm watch '+codeA);
 assert.ok(confirmed.includes(topic));
 assert.equal(await message(101,48005,'confirm watch '+codeA),'');
 await message(202,48006,'confirm watch '+codeB);
 const ids=[];
 for(const actor of [a,b]){
  const watches=(await f.api(actor,watchPath)).watches;
  assert.equal(watches.length,1);
  assert.equal(watches[0].query,topic);
  assert.equal(watches[0].telegram,true);
  ids.push(watches[0].id);
 }
 const before=f.sends.length;
 assert.equal(modelCalls,0);
 assert.notEqual(ids[0],ids[1]);
 const directory=await mkdtemp(join(tmpdir(),'oron-topic-timers-'));
 const config=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_STUDENT_TOPIC_WATCH_WORKER:'true',ORON_STATE_FILE:join(directory,'state.json'),ORON_AUTOMATION_ID:'fixture-topic-timers'});
 assert.deepEqual(config.problems,[]);
 // Compress an hour of fixture due times and the real service's timer interval. Never invoke either sender manually.
 config.interval=250;
 const wakes=[];
 let fault,regularTicks=0;
 const service=createService(config,{log(){},async fetchImpl(url,request){
  try{
   const path=new URL(url).pathname;
   const response=await f.worker.dispatchFetch(url,request);
   assert.equal(response.status,200);
   if(path===TICK_PATH){regularTicks++;return response;}
   assert.equal(path,STUDENT_TOPIC_WATCH_PATH);
   const payload=await response.clone().json();
   wakes.push({checked:payload.checked,changes:payload.changes,sent:f.sends.length-before});
   if(wakes.length===2||wakes.length===4){
    if(wakes.length===2)items=['alpha','beta'];
    for(const id of ids)await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE id=? AND kind=?")
     .bind(Date.now(),id,watchKind).run();
    await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:search' OR key GLOB 'monitor-rate-owner:search:*'").run();
   }
   return response;
  }catch(error){fault=error;throw error;}
 }});
 try{
  await service.start();
  const deadline=Date.now()+14_000;
  while((service.health().studentTopicWatchRuns<6||regularTicks===0)&&!fault&&Date.now()<deadline)await delay(70);
 }finally{await service.stop();}
 if(fault)throw fault;
 assert.ok(regularTicks>0);
 assert.equal(service.health().failures,0);
 assert.equal(service.health().studentTopicWatchFailures,0);
 assert.deepEqual(wakes.slice(0,6).map(w=>w.checked),[1,1,1,1,1,1]);
 assert.deepEqual(wakes.slice(0,6).map(w=>w.changes),[0,0,1,1,0,0]);
 assert.deepEqual(wakes.slice(0,6).map(w=>w.sent),[0,0,1,2,2,2]);
 assert.equal(modelCalls,6);
 const alerts=f.sends.slice(before);
 assert.deepEqual(alerts.map(item=>item.chatId).sort(),['101','202']);
 for(const alert of alerts){assert.match(alert.text,/Market pop-up beta/);assert.ok(alert.text.includes(canonical('beta')));assert.doesNotMatch(alert.text,/pop-up alpha/);}
 for(const [index,actor] of [a,b].entries()){
  const rows=(await f.api(actor,watchPath)).watches;
  assert.deepEqual(rows.map(row=>row.id),[ids[index]]);
 }
 const alertA=alerts.find(item=>item.chatId==='101');
 const replyTo=(chatId,messageId)=>({reply_to_message:{message_id:messageId,from:{id:123456,is_bot:true},chat:{id:chatId,type:'private'}}});
 const parent=replyTo(101,alertA.messageId);
 assert.match(alertA.text,/pause watch/i);
 await message(202,48007,'pause watch',replyTo(202,alertA.messageId));
 await message(101,48008,'pause watch',{...parent,forward_date:Math.floor(Date.now()/1000)});
 assert.equal((await f.result(a)).status,'active');
 assert.equal((await f.result(b)).status,'active');
 assert.match(await message(101,48009,'pause watch',parent),/paused/i);
 assert.equal(await message(101,48009,'pause watch',parent),'');
 assert.equal((await f.result(a)).status,'paused');
 assert.equal((await f.result(a)).nextAt,null);

 const beforeFollowup=f.sends.length,watchesBefore=modelCalls;
 items=['alpha','beta','gamma'];
 await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE id=? AND kind=?").bind(Date.now(),ids[1],watchKind).run();
 await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:search' OR key GLOB 'monitor-rate-owner:search:*'").run();
 const followup=createService({...config,stateFile:join(directory,'followup.json')},{log(){},fetchImpl:(url,request)=>f.worker.dispatchFetch(url,request)});
 try{
  await followup.start();
  const deadline=Date.now()+9500;
  while(followup.health().studentTopicWatchRuns<2&&Date.now()<deadline)await delay(50);
 }finally{await followup.stop();}
 assert.ok(followup.health().studentTopicWatchRuns>=2);
 assert.equal(followup.health().studentTopicWatchFailures,0);
 assert.equal(modelCalls,watchesBefore+1);
 const extra=f.sends.slice(beforeFollowup);
 assert.deepEqual(extra.map(item=>item.chatId),['202']);
 assert.match(extra[0].text,/Market pop-up gamma/i);
 assert.equal((await f.result(a)).status,'paused');
 assert.equal((await f.result(b)).status,'active');
 assert.match(await message(101,48010,'resume watch',parent),/fresh baseline/i);
 assert.equal((await f.result(a)).outcome,'Awaiting new baseline');
 assert.match(await message(101,48011,'snooze watch for 24 hours',parent),/24 hours/i);
 assert.equal((await f.result(a)).status,'snoozed');
 const olderB=alerts.find(item=>item.chatId==='202');
 await message(202,48012,'stop watch',replyTo(202,olderB.messageId));
 assert.equal((await f.result(b)).status,'active');
 assert.match(await message(202,48013,'stop watch',replyTo(202,extra[0].messageId)),/stopped/i);
 assert.equal((await f.result(b)).status,'stopped');
 assert.equal((await f.result(b)).nextAt,null);
 const rows=await f.db.prepare('SELECT data FROM records WHERE kind=?').bind(watchKind).all();
 assert.doesNotMatch(JSON.stringify(rows.results),/free pop-ups in London|Market pop-up beta/);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled recurring topic timer sets a silent baseline with real structured search',{
 timeout:45_000,skip:process.env.ORON_VERIFY_STUDENT_TOPIC_WORKER_LIVE!=='1',
},async t=>{
 const key=process.env.OPENAI_API_KEY;
 assert.ok(key,'An existing OpenAI credential is required for this opt-in probe');
 const query='GOV.UK Student Loans Company historical release titled Full-time undergraduate student finance applications now open for 2026 to 2027 (23 March 2026)';
 const expected='https://www.gov.uk/government/news/full-time-undergraduate-student-finance-applications-now-open-for-2026-to-2027';
 let calls=0;
 let providerStatus='unavailable',consultedExact=false;
 const f=await openWorker(t,()=>{throw new Error('Only the real public search provider should be contacted.');},[],async body=>{
  calls++;
  assert.equal(body.input,query);
  assert.equal(body.store,false);
  const response=await fetch('https://api.openai.com/v1/responses',{
   method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},
   body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(19_000),
  });
  const data=await response.clone().json();
  providerStatus=String(data.status??response.status);
  consultedExact=(data.output??[]).some(item=>(item.action?.sources??[]).some(source=>source.url?.split(/[?#]/,1)[0]===expected));
  return response;
 },true);
 const review=await f.api(a,watchPath,{operation:'review',source:'public-topic',query,hours:24,telegram:false});
 await f.api(a,watchPath,{operation:'confirm',token:review.token});
 const directory=await mkdtemp(join(tmpdir(),'oron-topic-live-timer-'));
 const config=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_STUDENT_TOPIC_WATCH_WORKER:'true',ORON_STATE_FILE:join(directory,'state.json')});
 assert.deepEqual(config.problems,[]);
 config.interval=250;
 const service=createService(config,{log(){},fetchImpl:(url,request)=>f.worker.dispatchFetch(url,request)});
 try{
  await service.start();
  const deadline=Date.now()+28_000;
  while(!service.health().studentTopicWatchRuns&&Date.now()<deadline)await delay(75);
 }finally{await service.stop();}
 assert.equal(service.health().studentTopicWatchLastStatus,'ok');
 const watch=await f.result(a);
 assert.equal(watch.outcome,'Baseline saved',JSON.stringify({outcome:watch.outcome,reason:watch.failureReason,providerStatus,consultedExact}));
 assert.equal(consultedExact,true,'The real provider should consult the independently known GOV.UK release');
 assert.ok(watch.verifiedAt);
 assert.equal(calls,1);
 assert.deepEqual(f.sends,[]);
});

test('compiled Worker watches the selected WordPress blog and Vortex, keeps baselines on redirects and sends once each on unattended recovery',{timeout:135_000},async t=>{
 let phase=0,arrival=0;
 const sourceCalls=[],checks=[],initial=Date.now()-86_400_000;
 const blogHome='https://studio-notes.wordpress.com/',siteId=517722,blogTitle='Studio notes';
 const blogIdentity=postsIdentity.replace('terrytao.wordpress.com','studio-notes.wordpress.com');
 const blogFeed=postsFeed.replace('817149',String(siteId));
 const blogPost=(id,published)=>{const item=post(id,published);return {...item,site_ID:siteId,URL:item.URL.replace(postHome,blogHome)};};
 const f=await openWorker(t,async address=>{
  sourceCalls.push({phase,address});
  if(phase===1)return new Response(null,{
   status:302,headers:{location:'https://fixture-redirect.invalid/','content-type':'application/json'}});
  if(address===concertFeed)return venue(phase>=2?[1,2]:[1],Date.now(),initial+8*86_400_000);
  if(address===blogIdentity)return Response.json({ID:siteId,name:blogTitle,URL:blogHome});
  return Response.json({posts:phase>=2?[blogPost(2,arrival),blogPost(1,initial)]:[blogPost(1,initial)]});
 },[concertFeed,blogIdentity,blogFeed]);
 await f.link(a,101);
 await f.link(b,202);
 const concert=await f.save(a,'vortex-concerts',true);
 const review=await f.api(b,watchPath,{operation:'review',source:'wordpress-posts',url:blogHome+'feed/',hours:1,telegram:true});
 assert.equal(review.url,blogHome);
 assert.deepEqual(review.blog,{siteId,title:blogTitle});
 await f.api(a,watchPath,{operation:'confirm',token:review.token},409);
 const blog=await f.api(b,watchPath,{operation:'confirm',token:review.token});
 assert.deepEqual(blog.blog,review.blog);
 await f.api(b,watchPath,{operation:'checkNow',id:concert.id,version:concert.version,requestId:crypto.randomUUID()},409);
 assert.deepEqual(sourceCalls.splice(0).map(x=>x.address),[blogIdentity,blogFeed]);
 const beforeSends=f.sends.length;
 const dir=await mkdtemp(join(tmpdir(),'oron-public-reader-workerd-'));
 const cfg=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_AUTOMATION_ID:'fixture-public-readers',ORON_STATE_FILE:join(dir,'state.json'),ORON_TICK_INTERVAL_MS:'15000'});
 assert.deepEqual(cfg.problems,[]);
 let fault;
 const service=createService(cfg,{log(){},async fetchImpl(url,request){
  const observed=Date.now();
  try{
   const response=await f.worker.dispatchFetch(url,request);
   assert.equal(response.status,200);
   const [first,second]=await Promise.all([f.result(a),f.result(b)]);
   const baselines=await f.db.prepare("SELECT id,json_extract(data,'$.baseline') AS baseline FROM records WHERE kind=? ORDER BY id").bind(watchKind).all();
   checks.push({observed,outcomes:[first.outcome,second.outcome],verified:[first.verifiedAt,second.verifiedAt],
    baselines:baselines.results,sends:f.sends.length-beforeSends});
   phase++;
   if(phase===2)arrival=Date.now();
   // Simulate the reviewed hourly cadence in the fixture DB while the signed service uses its real timer.
   if(phase<4){
    for(const watch of [first,second]){
     const advanced=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?,'$.version',?) WHERE kind=? AND id=? AND json_extract(data,'$.version')=?")
      .bind(Date.now(),crypto.randomUUID(),watchKind,watch.id,watch.version).run();
     assert.equal(advanced.meta.changes,1);
    }
    // An hour also advances the publisher's minute rate bucket. Each wake still uses the real limiter.
    await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
   }
   return response;
  }catch(e){fault=e;throw e;}
 }});
 try{
  await service.start();
  const deadline=Date.now()+115_000;
  while(service.health().ticks<4&&Date.now()<deadline&&!fault)await delay(100);
 }finally{await service.stop();}
 if(fault)throw fault;
 assert.equal(service.health().failures,0);
 assert.equal(checks.length,4);
 assert.ok(checks[3].observed-checks[0].observed>=44_000);
 assert.deepEqual(checks[0].outcomes,['Baseline saved','Baseline saved']);
 assert.ok(checks[1].outcomes.every(value=>/previous baseline retained/.test(value)));
 assert.deepEqual(checks[1].verified,checks[0].verified);
 assert.deepEqual(checks[1].baselines,checks[0].baselines);
 assert.deepEqual(checks[2].outcomes,['New Vortex listings','New blog posts']);
 assert.deepEqual(checks[3].outcomes,['No change','No change']);
 assert.deepEqual(checks.map(x=>x.sends),[0,0,2,2]);
 const delivered=f.sends.slice(beforeSends);
 assert.deepEqual(delivered.map(x=>x.chatId).sort(),['101','202']);
 assert.match(delivered.find(x=>x.chatId==='101').text,/Vortex concert 2.*\nhttps:\/\/www\.vortexjazz\.co\.uk\/event\/concert-2\//);
 assert.match(delivered.find(x=>x.chatId==='202').text,/Mathematics post 2.*\nhttps:\/\/studio-notes\.wordpress\.com\//);
 assert.deepEqual(f.unexpected,[],'the fixture observed no attempt to follow a redirect');
 assert.deepEqual(sourceCalls.filter(x=>x.phase===1).map(x=>x.address).sort(),[concertFeed,blogIdentity].sort());
});

test('compiled TechCrunch watch preserves its baseline through an outage and sends one scoped source alert',{timeout:40_000},async t=>{
 const older=Date.now()-60_000,story='https://techcrunch.com/2026/11/30/fixture-founder/';
 let published=0,mode='baseline',reads=0;
 const item=(label,url,at)=>`<item><guid>${label}</guid><title>${label}</title><link>${url}</link><pubDate>${new Date(at).toUTCString()}</pubDate></item>`;
 const initial=item('Earlier story','https://techcrunch.com/2026/11/30/fixture-earlier/',older);
 const f=await openWorker(t,()=>{
  reads++;
  if(mode==='outage')return new Response(null,{status:302,headers:{location:'https://fixture-redirect.invalid/'}});
  const fresh=mode==='fresh'?item('New student founder story',story+'?utm_medium=rss',published):'';
  return new Response(`<rss version="2.0"><channel><title>TechCrunch</title>${fresh}${initial}</channel></rss>`,{headers:{'content-type':'application/rss+xml'}});
 },[techCrunchFeed]);
 await f.link(a,101);
 const watched=await f.save(a,'techcrunch-news',true);
 assert.equal(watched.url,techCrunchFeed);
 assert.deepEqual(await f.api(b,watchPath),{watches:[]});
 await f.api(b,watchPath,{operation:'checkNow',id:watched.id,version:watched.version,requestId:crypto.randomUUID()},409);
 assert.equal(reads,0);
 const before=f.sends.length;
 async function wake(){
  const current=await f.result(a);
  const setDue=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
   .bind(Date.now()-1000,watchKind,current.id).run();
  assert.equal(setDue.meta.changes,1);
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
  const now=Date.now();
  const response=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',headers:tickHeaders(schedulerSecret,now,{automationId:'techcrunch-fixture'}),body:'{}'});
  assert.equal(response.status,200,await response.text());
  return f.result(a);
 }
 const baseline=await wake();assert.equal(baseline.outcome,'Baseline saved');
 assert.ok(baseline.verifiedAt>older);
 assert.equal(f.sends.length,before);
 mode='outage';const failed=await wake();
 assert.match(failed.outcome,/previous baseline retained/);assert.equal(failed.verifiedAt,baseline.verifiedAt);
 // RSS 2.0 timestamps are second-granular. Use the next second after the baseline even on a fast machine.
 published=Math.floor(baseline.verifiedAt/1000)*1000+1000;
 await delay(Math.max(0,published-Date.now()));
 mode='fresh';const changed=await wake();
 assert.deepEqual(changed.news?.map(({url,title})=>[url,title]),[[story,'New student founder story']]);
 assert.deepEqual(f.sends.slice(before).map(x=>x.chatId),['101']);
 assert.ok(f.sends.at(-1).text.includes(story));
 assert.equal((await wake()).outcome,'No change');
 assert.equal(f.sends.length,before+1);
 assert.equal(reads,4);assert.deepEqual(f.unexpected,[]);
});

test('compiled student watch deletion clears one queued alert and prevents an old approval from recreating it',{timeout:45_000},async t=>{
 const item=(id,stamp)=>`<item><guid>${id}</guid><title>${id}</title><link>https://techcrunch.com/2026/12/01/${id}/</link><pubDate>${new Date(stamp).toUTCString()}</pubDate></item>`;
 const initial=item('fixture-baseline',Date.now()-60_000);
 let published=0,reads=0;
 const f=await openWorker(t,()=>{
  reads++;
  const fresh=published?item('fixture-new-story',published):'';
  return new Response(`<rss version="2.0"><channel><title>TechCrunch</title>${fresh}${initial}</channel></rss>`,{headers:{'content-type':'application/rss+xml'}});
 },[techCrunchFeed]);
 await f.link(a,101);
 await f.link(b,202);
 const proposal=await f.api(a,watchPath,{operation:'review',source:'techcrunch-news',hours:1,telegram:true});
 const first=await f.api(a,watchPath,{operation:'confirm',token:proposal.token});
 const peer=await f.save(b,'techcrunch-news',true);
 const before=f.sends.length;
 async function wake(ids=[]){
  for(const id of ids)assert.equal((await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
   .bind(Date.now()-1000,watchKind,id).run()).meta.changes,1);
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
  const now=Date.now(),r=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',
   headers:tickHeaders(schedulerSecret,now,{automationId:'watch-removal-fixture'}),body:'{}'});
  assert.equal(r.status,200,await r.text());
 }
 const preferences='/api/student-workspace/notification-preferences';
 async function quiet(enabled){
  const {version,grantVersion}=await f.api(a,preferences),time=Date.now();
  const clock=value=>new Date(value).toISOString().slice(11,16);
  await f.api(a,preferences,{version,grantVersion,timeZone:'UTC',quietHours:
    {start:clock(time+(enabled?-60:60)*60_000),end:clock(time+120*60_000)}});
 }
 await wake();
 const ownBaseline=await f.result(a),peerBaseline=await f.result(b);
 assert.equal(ownBaseline.outcome,'Baseline saved');
 assert.equal(peerBaseline.outcome,'Baseline saved');
 assert.equal(f.sends.length,before);
 await quiet(true);
 published=Math.floor(Math.max(ownBaseline.verifiedAt,peerBaseline.verifiedAt)/1000)*1000+1000;
 await delay(Math.max(0,published-Date.now()));
 await wake([first.id,peer.id]);
 const queued=await f.result(a);
 assert.ok(queued.pending?.count>0);
 assert.deepEqual(f.sends.slice(before).map(send=>send.chatId),['202']);
 const review=await f.api(a,watchPath,{operation:'reviewDelete',id:queued.id,version:queued.version});
 assert.equal(review.watch.id,first.id);
 assert.equal(review.watch.url,techCrunchFeed);
 await f.api(b,watchPath,{operation:'confirmDelete',token:review.token},409);
 assert.equal((await f.result(a)).id,first.id);
 const confirm={operation:'confirmDelete',token:review.token};
 assert.deepEqual(await f.api(a,watchPath,confirm),{status:'deleted',id:first.id});
 assert.deepEqual(await f.api(a,watchPath,confirm),{status:'deleted',id:first.id});
 await f.api(a,watchPath,{operation:'confirm',token:proposal.token},409);
 await f.api(a,watchPath,{operation:'checkNow',id:first.id,version:queued.version,requestId:crypto.randomUUID()},409);
 assert.deepEqual((await f.api(a,watchPath)).watches,[]);
 assert.equal((await f.result(b)).id,peer.id);
 const tomb=await f.db.prepare('SELECT kind,data FROM records WHERE id=?').bind(first.id).first();
 assert.ok(tomb&&tomb.kind!==watchKind);
 const fence=JSON.parse(tomb.data);
 for(const field of ['config','sourceHash','baseline','pending','news','transport','priorReceipts'])assert.equal(fence[field],undefined);
 const seen=reads;
 await quiet(false);
 await wake();
 assert.equal(reads,seen);
 assert.deepEqual(f.sends.slice(before).map(send=>send.chatId),['202']);
 assert.deepEqual(f.unexpected,[]);
});

function youtubeVideoApi(id){
 const params=new URLSearchParams({part:'snippet,status',id,fields:'items(id,snippet(title,channelId,channelTitle),status(privacyStatus))'});
 return 'https://youtube.googleapis.com/youtube/v3/videos?'+params;
}
function youtubeChannelApi(id){
 const params=new URLSearchParams({part:'contentDetails',id,fields:'items(id,contentDetails/relatedPlaylists/uploads)'});
 return 'https://www.googleapis.com/youtube/v3/channels?'+params;
}
function youtubeUploadApi(id){
 const params=new URLSearchParams({part:'snippet,contentDetails,status',playlistId:id,maxResults:'50',fields:'items(snippet(title,channelId,videoOwnerChannelId,resourceId),contentDetails(videoId,videoPublishedAt),status/privacyStatus)'});
 return 'https://www.googleapis.com/youtube/v3/playlistItems?'+params;
}

test('compiled YouTube video review reports a missing Data API connection without a provider read',{timeout:30_000},async t=>{
 const f=await openWorker(t,()=>{throw new Error('No publisher read expected.');},[]);
 const response=await f.api(a,watchPath,{operation:'review',source:'youtube-uploads',hours:1,telegram:false,url:'https://youtu.be/StudyVideo1'},503);
 assert.match(response.error,/connected YouTube Data API/i);
 assert.deepEqual(f.unexpected,[]);assert.deepEqual(f.sends,[]);
});

test('compiled YouTube video review watches its verified channel and sends one unattended upload alert',{timeout:100_000},async t=>{
 const videoId='StudyVideo1',freshId='StudyVideo2';
 const video='https://www.youtube.com/watch?v='+videoId;
 const freshUrl='https://www.youtube.com/watch?v='+freshId;
 const channel='https://www.youtube.com/channel/'+youtubeChannel;
 const playlist='UU'+youtubeChannel.slice(2);
 const videoApi=youtubeVideoApi(videoId),channelApi=youtubeChannelApi(youtubeChannel),uploadApi=youtubeUploadApi(playlist);
 const beforeAt=Date.now()-60_000,calls=[];
 let arrival=0;
 const entry=(id,title,at)=>({snippet:{title,channelId:youtubeChannel,videoOwnerChannelId:youtubeChannel,resourceId:{kind:'youtube#video',videoId:id}},
  contentDetails:{videoId:id,videoPublishedAt:new Date(at).toISOString()},status:{privacyStatus:'public'}});
 const f=await openWorker(t,(address,request)=>{
  calls.push(address);assert.equal(request.headers.has('referer'),false);
  assert.ok(request.headers.get('x-goog-api-key')===youtubeApiKey,'use the server API key only on Google APIs');
  if(address===videoApi)return Response.json({items:[{id:videoId,snippet:{title:'Original study video',channelId:youtubeChannel,channelTitle:'Fixture Study Channel'},status:{privacyStatus:'public'}}]});
  if(address===channelApi)return Response.json({items:[{id:youtubeChannel,contentDetails:{relatedPlaylists:{uploads:playlist}}}]});
  assert.equal(address,uploadApi);
  return Response.json({items:[...(arrival?[entry(freshId,'New study video',arrival)]:[]),entry(videoId,'Original study video',beforeAt)]});
 },[videoApi,channelApi,uploadApi],body=>{
  const name=body.tools?.find(tool=>['prepare_public_watch','confirm_public_watch'].includes(tool.name))?.name;
  assert.ok(name,'the owner chat must select the watch capability explicitly');
  return Response.json({output:[{type:'function_call',name,arguments:'{}'}]});
 },false,youtubeApiKey);
 await f.link(a,101);
 await f.link(b,202);
 const input={operation:'review',source:'youtube-uploads',hours:1,telegram:false,url:'https://youtu.be/'+videoId};
 await f.api(a,watchPath,{...input,hours:2},400);
 assert.match(await f.message(202,62001,'watch '+video+' every 1 hour'),/for new uploads/i);
 assert.match(await f.message(202,62002,'watch '+video+' for new uploads every 1 hour',{forward_date:1}),/type the YouTube watch request/i);
 assert.deepEqual(calls,[]);
 const reviewed=await f.api(a,watchPath,input);
 assert.equal(reviewed.url,channel);
 assert.deepEqual(reviewed.youtubeVideo,{url:video,channelUrl:channel,channelName:'Fixture Study Channel',title:'Original study video',checkedAt:reviewed.youtubeVideo.checkedAt});
 assert.ok(Number.isFinite(reviewed.youtubeVideo.checkedAt));
 await f.api(b,watchPath,{operation:'confirm',token:reviewed.token},409);
 assert.deepEqual(await f.api(a,watchPath),{watches:[]});
 const reply=await f.message(202,62003,'watch '+video+' for new uploads every 1 hour and alert me here');
 assert.match(reply,/future YouTube uploads/i);
 assert.ok(reply.includes(video)&&reply.includes(channel));
 const code=reply.match(/confirm watch ([a-f0-9]{8})/i)?.[1];
 assert.ok(code);
 await f.message(202,62004,'confirm watch '+code);
 const watch=await f.result(b);
 assert.equal(watch.url,channel);assert.equal(watch.status,'active');
 assert.equal(watch.youtubeVideo,undefined);
 assert.deepEqual(calls,[videoApi,videoApi]);
 const before=f.sends.length,observed=[];
 const dir=await mkdtemp(join(tmpdir(),'oron-youtube-upload-worker-'));
 const cfg=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_AUTOMATION_ID:'fixture-youtube-uploads',ORON_STATE_FILE:join(dir,'state.json'),ORON_TICK_INTERVAL_MS:'15000'});
 assert.deepEqual(cfg.problems,[]);
 let fault;
 const service=createService(cfg,{log(){},async fetchImpl(url,request){
  const at=Date.now();
  try{
   const response=await f.worker.dispatchFetch(url,request);
   assert.equal(response.status,200);
   const current=await f.result(b);
   observed.push({at,outcome:current.outcome,sends:f.sends.length-before});
   if(observed.length===1)arrival=Math.max(Date.now(),current.verifiedAt+1);
   if(observed.length<3){
    const next=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
     .bind(Date.now(),watchKind,watch.id).run();
    assert.equal(next.meta.changes,1);
    await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
   }
   return response;
  }catch(e){fault=e;throw e;}
 }});
 try{
  await service.start();
  const deadline=Date.now()+75000;
  while(service.health().ticks<3&&Date.now()<deadline&&!fault)await delay(100);
 }finally{await service.stop();}
 if(fault)throw fault;
 assert.equal(service.health().failures,0);
 assert.deepEqual(observed.map(x=>[x.outcome,x.sends]),[['Baseline saved',0],['New channel uploads',1],['No change',1]]);
 assert.ok(observed[2].at-observed[0].at>=29_000);
 assert.deepEqual(f.sends.slice(before).map(s=>s.chatId),['202']);
 assert.match(f.sends.at(-1).text,/New study video/);assert.ok(f.sends.at(-1).text.includes(freshUrl));
 assert.deepEqual(await f.api(a,watchPath),{watches:[]});
 assert.deepEqual(calls.slice(2),[channelApi,uploadApi,channelApi,uploadApi,channelApi,uploadApi]);
 assert.deepEqual(f.unexpected,[]);

 const room=await f.api(owner,'/api/conversations',{},201);
 const say=message=>f.api(owner,'/api/chat',{conversationId:room.id,message,requestId:crypto.randomUUID()});
 const review=await say('Watch '+video+' for new uploads hourly');
 assert.match(review.reply.summary,/future public uploads from Fixture Study Channel/i);
 assert.deepEqual(review.reply.sources.map(s=>s.url),[channel,video]);
 const ownerWatches=()=>f.db.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='watch'").bind(owner).first();
 assert.equal((await ownerWatches()).count,0);
 assert.deepEqual(calls.slice(8),[videoApi]);
 const confirmed=await say('Confirm watch');
 assert.match(confirmed.reply.summary,/YouTube upload watch saved/i);
 assert.equal((await ownerWatches()).count,1);
 assert.deepEqual(calls.slice(8),[videoApi,channelApi,uploadApi]);
 assert.equal(f.sends.length,before+1);
});

test('compiled keyless YouTube callbacks feed one private alert from the unattended scheduler',{timeout:110_000},async t=>{
 const subscriptions=[],observed=[],videoId='NewPushVid1';
 const f=await openWorker(t,()=>{throw new Error('No polling or Data API request expected.');},[],undefined,false,undefined,subscription=>{
  subscriptions.push(subscription);
  return new Response(null,{status:202});
 });
 await f.link(a,101);
 const watch=await f.save(a,'youtube-uploads',true,youtubeChannel);
 assert.deepEqual(subscriptions,[]);
 const before=f.sends.length;
 const dispatch=async request=>f.worker.dispatchFetch(request.url,{method:request.method,headers:request.headers,
  ...(request.method==='POST'?{body:await request.arrayBuffer()}:{})});
 const dir=await mkdtemp(join(tmpdir(),'oron-youtube-push-worker-'));
 const cfg=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_AUTOMATION_ID:'fixture-keyless-youtube',ORON_STATE_FILE:join(dir,'state.json'),ORON_TICK_INTERVAL_MS:'15000'});
 assert.deepEqual(cfg.problems,[]);
 let fault,notification;
 const service=createService(cfg,{log(){},async fetchImpl(url,request){
  const at=Date.now();
  try{
   const response=await f.worker.dispatchFetch(url,request);
   assert.equal(response.status,200);
   const current=await f.result(a);
   observed.push({at,outcome:current.outcome,sends:f.sends.length-before});
   const subscription=subscriptions[0];
   if(observed.length===1){
    assert.ok(subscription?.secret);
    assert.equal(subscriptions.length,1);
    assert.equal(subscription.topic,'https://www.youtube.com/xml/feeds/videos.xml?channel_id='+youtubeChannel);
    assert.equal(new URL(subscription.callback).origin,origin);
    assert.equal(current.verifiedAt,null);
    const challenge=youtubePushChallengeRequest({...subscription,challenge:'verified-fixture-challenge',leaseSeconds:7200});
    const verification=await dispatch(challenge);
    assert.equal(verification.status,200);
    assert.equal(await verification.text(),'verified-fixture-challenge');
   }
   if(observed.length===2){
    const entry=youtubePushAtomEntry(youtubeChannel,{id:videoId,title:'One signed public upload',published:new Date().toISOString()});
    const xml=youtubePushAtom(youtubeChannel,[entry]);
    notification=()=>youtubePushUploadRequest({callback:subscription.callback,secret:subscription.secret,xml});
    assert.equal((await dispatch(notification())).status,204);
    assert.equal((await dispatch(notification())).status,204);
    assert.equal(f.sends.length,before);
   }
   if(observed.length===3)assert.equal((await dispatch(notification())).status,204);
   if(observed.length<4){
    const due=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
     .bind(Date.now(),watchKind,watch.id).run();
    assert.equal(due.meta.changes,1);
    await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
   }
   return response;
  }catch(error){fault=error;throw error;}
 }});
 try{
  await service.start();
  const deadline=Date.now()+95000;
  while(service.health().ticks<4&&Date.now()<deadline&&!fault)await delay(100);
 }finally{await service.stop();}
 if(fault)throw fault;
 assert.equal(service.health().failures,0);
 assert.deepEqual(observed.slice(1).map(check=>[check.outcome,check.sends]),[['Baseline saved',0],['New channel uploads',1],['No change',1]]);
 assert.ok(observed[3].at-observed[0].at>=44_000);
 assert.deepEqual(f.sends.slice(before).map(message=>message.chatId),['101']);
 assert.match(f.sends.at(-1).text,/One signed public upload/);
 assert.ok(f.sends.at(-1).text.includes('https://www.youtube.com/watch?v='+videoId));
 assert.deepEqual(await f.api(b,watchPath),{watches:[]});
 assert.deepEqual(f.unexpected,[]);
 assert.equal(subscriptions.length,1);
});

test('compiled YouTube video review verifies a real public video and baselines its channel without sending',{
 timeout:45_000,skip:process.env.ORON_VERIFY_YOUTUBE_VIDEO_WATCH_LIVE!=='1'||!process.env.YOUTUBE_DATA_API_KEY,
},async t=>{
 const id='WN5O4vWCa54',channelId='UC_x5XG1OV2P6uZZ5FSM9Ttw';
 const video='https://www.youtube.com/watch?v='+id,channel='https://www.youtube.com/channel/'+channelId;
 const addresses=[youtubeVideoApi(id),youtubeChannelApi(channelId),youtubeUploadApi('UU'+channelId.slice(2))];
 const apiKey=process.env.YOUTUBE_DATA_API_KEY;
 const reads=[];
 const f=await openWorker(t,async (url,request)=>{
  assert.ok(request.headers.get('x-goog-api-key')===apiKey);
  const response=await fetch(url,{redirect:'manual',headers:{'X-Goog-Api-Key':apiKey,Accept:'application/json'},signal:AbortSignal.timeout(12_000)});
  reads.push(url);
  assert.equal(response.status,200);
  return response;
 },addresses,undefined,false,apiKey);
 const review=await f.api(a,watchPath,{operation:'review',source:'youtube-uploads',url:video,hours:1,telegram:false});
 assert.equal(review.youtubeVideo.url,video);
 assert.equal(review.youtubeVideo.channelName,'Google for Developers');
 assert.equal(review.url,channel);
 assert.deepEqual(reads,addresses.slice(0,1));
 const watch=await f.api(a,watchPath,{operation:'confirm',token:review.token});
 const result=await f.api(a,watchPath,{operation:'checkNow',id:watch.id,version:watch.version,requestId:crypto.randomUUID()});
 assert.equal(result.watch.outcome,'Baseline saved');
 assert.deepEqual(reads,addresses);assert.deepEqual(f.sends,[]);
});

test('compiled Worker captures silent baselines from the real Vortex and WordPress sources',{
 timeout:45_000,skip:process.env.ORON_VERIFY_PUBLIC_WORKER_LIVE!=='1',
},async t=>{
 const calls=[];
 const f=await openWorker(t,async address=>{
  const response=await fetch(address,{redirect:'manual',signal:AbortSignal.timeout(12_000)});
  calls.push({address,status:response.status});
  assert.equal(response.status,200);
  return response;
 },[concertFeed,postsIdentity,postsFeed]);
 for(const [actor,source,url] of [[a,'vortex-concerts'],[b,'wordpress-posts']]){
  const watch=await f.save(actor,source,false,url);
  const result=await f.api(actor,watchPath,{operation:'checkNow',id:watch.id,version:watch.version,requestId:crypto.randomUUID()});
  assert.equal(result.kind,'checked',JSON.stringify(result.watch));
  assert.equal(result.watch.outcome,'Baseline saved');
  assert.ok(Date.now()-result.watch.verifiedAt<20_000);
 }
 assert.deepEqual(calls.map(c=>c.address),[concertFeed,postsIdentity,postsFeed]);
 assert.deepEqual(f.unexpected,[]);
 assert.deepEqual(f.sends,[]);
});

test('compiled TechCrunch watch seeds a silent baseline from its official RSS feed',{
 timeout:30_000,skip:process.env.ORON_VERIFY_TECHCRUNCH_LIVE!=='1',
},async t=>{
  let reads=0;
  const f=await openWorker(t,async (address,request)=>{
    assert.equal(address,techCrunchFeed);reads++;
    const headers=new Headers();
    for(const key of ['accept','user-agent'])headers.set(key,request.headers.get(key)??'');
    assert.equal(headers.get('user-agent'),'OronWatch');
    assert.match(headers.get('accept'),/application\/rss\+xml/);
    const response=await fetch(address,{redirect:'manual',headers,signal:AbortSignal.timeout(12_000)});
    assert.equal(response.status,200);
    // Node has already decoded the upstream bytes. The relay sends them with their media type.
    return new Response(response.body,{headers:{'content-type':response.headers.get('content-type')??''}});
  },[techCrunchFeed]);
  const watch=await f.save(a,'techcrunch-news',false);
  const result=await f.api(a,watchPath,{operation:'checkNow',id:watch.id,version:watch.version,requestId:crypto.randomUUID()});
  assert.equal(result.kind,'checked',JSON.stringify(result.watch));
  assert.equal(result.watch.outcome,'Baseline saved');
  assert.equal(reads,1);assert.deepEqual(f.sends,[]);assert.deepEqual(f.unexpected,[]);
});

test('Hope & Anchor concert watch sends one unattended alert and drops the cancelled gig',{timeout:100_000},async t=>{
 const title='Blue Room headline show',stopTitle='Blue Room opening act';
 const tomorrow=new Date(Date.now()+36*3_600_000).toISOString().slice(0,10);
 const older=Date.now()-3600_000,requests=[];
 const row=(id,title,status,updated)=>({
  id,title,slug:'fixture-gig-'+id,date:tomorrow,doors_time:'19:30',status,updated_at:new Date(updated).toISOString(),
  web_url:hopeHome+'#event/'+id,api_url:hopeHome+'api/v1/events/'+id,description:'fixture private-looking text outside the alert',
 });
 let phase=0,postedAt=Date.now();
 const f=await openWorker(t,(address,request)=>{
  requests.push([phase,address]);
  assert.equal(request.headers.get('accept'),'application/json');
  const rows=[row(701,'Blue Room earlier listing','upcoming',older)];
  if(phase>0)rows.push(row(702,stopTitle,phase===1?'upcoming':'cancelled',postedAt));
  if(phase>1)rows.push(row(703,title,'upcoming',postedAt));
  if(phase>1)rows.push(row(704,'Other artist','upcoming',postedAt));
  return Response.json({api_version:'1.0',data:rows,pagination:{total:rows.length,count:rows.length,limit:100,offset:0,next:null},
   links:{self:hopeFeed,documentation:hopeHome+'developers/',venue:hopeHome+'api/v1/venue'}},
   {headers:{date:new Date().toUTCString(),'cache-control':'public, max-age=60, s-maxage=300'}});
 },[hopeFeed]);
 await f.link(a,101);await f.link(b,202);
 await f.api(a,watchPath,{operation:'review',source:'hope-anchor-concerts',url:concertFeed,hours:1,telegram:false},400);
 const reply=await f.message(101,58801,'watch new gigs at Hope & Anchor in Islington matching Blue Room every hour and alert me here');
 assert.match(reply,/Hope & Anchor listings matching “Blue Room”/);
 assert.match(reply,/first check is silent/i);
 const code=reply.match(/confirm watch [a-f0-9]{8}/i)?.[0];
 assert.ok(code);
 assert.match(await f.message(202,58802,code),/unavailable/i);
 assert.match(await f.message(101,58803,code),/Watching Hope & Anchor listings matching “Blue Room”/);
 const watch=await f.result(a);
 assert.equal(watch.source,'hope-anchor-concerts');assert.equal(watch.url,hopeHome);assert.equal(watch.hours,1);
 assert.deepEqual(await f.api(b,watchPath),{watches:[]});assert.deepEqual(requests,[]);
 async function quiet(on){
  const path='/api/student-workspace/notification-preferences';
  const {version,grantVersion}=await f.api(a,path),now=Date.now();
  const time=value=>new Date(value).toISOString().slice(11,16);
  await f.api(a,path,{version,grantVersion,timeZone:'UTC',quietHours:{start:time(now+(on?-60:60)*60_000),end:time(now+120*60_000)}});
 }
 await quiet(true);
 const dir=await mkdtemp(join(tmpdir(),'oron-hope-anchor-workerd-'));
 const cfg=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_AUTOMATION_ID:'fixture-hope-anchor-venue',ORON_STATE_FILE:join(dir,'state.json'),ORON_TICK_INTERVAL_MS:'15000'});
 assert.deepEqual(cfg.problems,[]);
 const before=f.sends.length,checks=[];
 let fault;
 const service=createService(cfg,{log(){},async fetchImpl(url,request){
  try{
   const at=Date.now(),response=await f.worker.dispatchFetch(url,request);
   assert.equal(response.status,200);
   const current=await f.result(a);
   checks.push({at,current,sends:f.sends.length-before});
   phase++;
   if(phase===1)postedAt=Date.now();
   if(phase===2)await quiet(false);
   if(phase<4){
    const next=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
     .bind(Date.now(),watchKind,current.id).run();
    assert.equal(next.meta.changes,1);
    await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
   }
   return response;
  }catch(error){fault=error;throw error;}
 }});
 try{
  await service.start();
  const deadline=Date.now()+88_000;
  while(service.health().ticks<4&&Date.now()<deadline&&!fault)await delay(100);
 }finally{await service.stop();}
 if(fault)throw fault;
 assert.equal(service.health().failures,0);assert.equal(checks.length,4);
 assert.ok(checks[3].at-checks[0].at>=44_000);
 assert.equal(checks[0].current.outcome,'Baseline saved');
 assert.equal(checks[1].current.alert,'Waiting for quiet hours to end');
 assert.equal(checks[2].current.outcome,'New Hope & Anchor listings');
 assert.equal(checks[3].current.outcome,'No change');
 assert.deepEqual(checks.map(check=>check.sends),[0,0,1,1]);
 const [alert]=f.sends.slice(before);
 assert.equal(alert.chatId,'101');
 assert.match(alert.text,/Hope & Anchor listings · 1 new listing/);
 assert.match(alert.text,/Blue Room headline show · Doors .* 19:30 \(London\)/);
 assert.ok(alert.text.includes(hopeHome+'#event/703'));
 assert.doesNotMatch(alert.text,/opening act|earlier listing|Other artist|private-looking text/);
 assert.deepEqual(requests,[[0,hopeFeed],[1,hopeFeed],[2,hopeFeed],[3,hopeFeed]]);
 assert.deepEqual(f.unexpected,[]);
 assert.match(await f.message(101,58804,'pause watch',{reply_to_message:{
  message_id:alert.messageId,chat:{id:101,type:'private'},from:{id:123456,is_bot:true},
 }}),/Watch paused/);
 assert.equal((await f.result(a)).status,'paused');
});

test('compiled Hope & Anchor watch reads its official event API and sets a silent baseline',{
 timeout:45_000,skip:process.env.ORON_TEST_LIVE_HOPE_ANCHOR!=='1',
},async t=>{
 const statuses=[];
 const f=await openWorker(t,async address=>{
  const response=await fetch(address,{method:'GET',redirect:'error',signal:AbortSignal.timeout(12_000)});
  statuses.push(response.status);
  return response;
 },[hopeFeed]);
 await f.save(a,'hope-anchor-concerts');
 const tick=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',headers:tickHeaders(schedulerSecret,Date.now(),{automationId:'fixture-hope-anchor-live-read'}),body:'{}'});
 assert.equal(tick.status,200);
 const watch=await f.result(a);
 assert.equal(watch.outcome,'Baseline saved');assert.ok(watch.verifiedAt);
 assert.deepEqual(statuses,[200]);assert.deepEqual(f.sends,[]);assert.deepEqual(f.unexpected,[]);
});

test('compiled GOV.UK apprenticeship watch sends one unattended alert after quiet hours and accepts a bound Telegram reply',{timeout:115_000},async t=>{
 const story='https://www.gov.uk/government/news/fixture-apprenticeship-announcement';
 const entry=(url,title,at)=>`<entry><id>tag:www.gov.uk,2005:${new URL(url).pathname}</id><title>${title}</title><updated>${new Date(at).toISOString()}</updated><link rel="alternate" href="${url}"/><summary>Fixture summary that must never appear in an alert.</summary></entry>`;
 const older=entry('https://www.gov.uk/government/news/fixture-earlier','Earlier announcement',Date.now()-60_000);
 const responses=[];
 let phase=0,freshAt=0;
 const f=await openWorker(t,(address,request)=>{
  responses.push([phase,address]);
  assert.equal(request.headers.get('user-agent'),'OronWatch');
  if(address===govRobots)return new Response('User-agent: *\nAllow: /');
  if(phase===1)return new Response(null,{status:503});
  const fresh=phase>=2?entry(story,'New apprenticeship announcement',freshAt):'';
  return new Response(`<feed xmlns="http://www.w3.org/2005/Atom"><id>fixture-feed</id><title>News and communications</title><updated>${new Date().toISOString()}</updated><link rel="self" href="${apprenticeshipFeed}"/>${fresh}${older}</feed>`,{
   headers:{'content-type':'application/atom+xml'},
  });
 },[govRobots,apprenticeshipFeed]);
 await f.link(a,101);
 await f.link(b,202);
 await f.api(a,watchPath,{operation:'review',source:'govuk-apprenticeships',url:apprenticeshipFeed,hours:1,telegram:true},400);
 const reply=await f.message(101,57901,'watch GOV.UK apprenticeship news every 6 hours and alert me here');
 assert.match(reply,/GOV\.UK apprenticeship news/i);
 assert.match(reply,/first check is silent/i);
 const confirm=reply.match(/confirm watch [a-f0-9]{8}/i)?.[0];
 assert.ok(confirm,'a confirmed opt-in is required');
 assert.match(await f.message(202,57902,confirm),/unavailable/i);
 assert.match(await f.message(101,57903,confirm),/Watching/i);
 const watch=await f.result(a);
 assert.equal(watch.source,'govuk-apprenticeships');
 assert.equal(watch.url,apprenticeshipFeed);
 assert.equal(watch.hours,6);
 assert.deepEqual(await f.api(b,watchPath),{watches:[]});
 assert.deepEqual(responses,[]);
 async function quiet(on){
  const path='/api/student-workspace/notification-preferences';
  const {version,grantVersion}=await f.api(a,path),now=Date.now();
  const time=value=>new Date(value).toISOString().slice(11,16);
  await f.api(a,path,{version,grantVersion,timeZone:'UTC',quietHours:{
   start:time(now+(on?-60:60)*60_000),end:time(now+120*60_000),
  }});
 }
 await quiet(true);
 const before=f.sends.length;
 const dir=await mkdtemp(join(tmpdir(),'oron-apprenticeship-workerd-'));
 const cfg=readConfig({ENABLED:'true',ORON_SITE_URL:origin,ORON_SCHEDULER_SECRET:schedulerSecret,
  ORON_AUTOMATION_ID:'fixture-apprenticeship-news',ORON_STATE_FILE:join(dir,'state.json'),ORON_TICK_INTERVAL_MS:'15000'});
 assert.deepEqual(cfg.problems,[]);
 const checks=[];
 let fault;
 const service=createService(cfg,{log(){},async fetchImpl(url,request){
  try{
   const at=Date.now(),response=await f.worker.dispatchFetch(url,request);
   assert.equal(response.status,200);
   const current=await f.result(a);
   checks.push({at,current,sends:f.sends.length-before});
   phase++;
   if(phase===2)freshAt=Date.now();
   if(phase===3)await quiet(false);
   if(phase<4){
    const next=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
     .bind(Date.now(),watchKind,current.id).run();
    assert.equal(next.meta.changes,1);
    await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
   }
   return response;
  }catch(error){fault=error;throw error;}
 }});
 try{
  await service.start();
  const deadline=Date.now()+96_000;
  while(service.health().ticks<4&&Date.now()<deadline&&!fault)await delay(100);
 }finally{await service.stop();}
 if(fault)throw fault;
 assert.equal(service.health().failures,0);
 assert.equal(checks.length,4);
 assert.ok(checks[3].at-checks[0].at>=44_000);
 assert.equal(checks[0].current.outcome,'Baseline saved');
 assert.match(checks[1].current.outcome,/previous baseline retained/i);
 assert.equal(checks[1].current.failureReason,'GOV.UK returned HTTP 503.');
 assert.equal(checks[1].current.verifiedAt,checks[0].current.verifiedAt);
 assert.equal(checks[2].current.alert,'Waiting for quiet hours to end');
 assert.equal(checks[2].current.outcome,'New GOV.UK announcements');
 assert.deepEqual(checks[2].current.news?.map(({url,title})=>[url,title]),[[story,'New apprenticeship announcement']]);
 assert.equal(checks[3].current.outcome,'No change');
 assert.deepEqual(checks.map(check=>check.sends),[0,0,0,1]);
 const [alert]=f.sends.slice(before);
 assert.equal(alert.chatId,'101');
 assert.match(alert.text,/GOV\.UK apprenticeship news · 1 new announcement\nFeed date .* UTC · New apprenticeship announcement/);
 assert.ok(alert.text.includes(story));
 assert.match(alert.text,/Open Government Licence v3\.0/);
 assert.doesNotMatch(alert.text,/Fixture summary/);
 assert.deepEqual(responses.map(([,address])=>address),[govRobots,apprenticeshipFeed,govRobots,apprenticeshipFeed,govRobots,apprenticeshipFeed,govRobots,apprenticeshipFeed]);
 assert.deepEqual(f.unexpected,[]);
 assert.match(await f.message(101,57905,'pause watch',{reply_to_message:{
  message_id:alert.messageId,chat:{id:101,type:'private'},from:{id:123456,is_bot:true},
 }}),/Watch paused/);
 assert.equal((await f.result(a)).status,'paused');
});

test('compiled GOV.UK apprenticeship watch reads its real filtered Atom feed and saves a silent baseline',{
 timeout:30_000,skip:process.env.ORON_VERIFY_GOV_APPRENTICESHIP_LIVE!=='1',
},async t=>{
 const reads=[];
 const f=await openWorker(t,async(address,request)=>{
  reads.push(address);
  const headers=new Headers();
  for(const key of ['accept','user-agent'])headers.set(key,request.headers.get(key)??'');
  assert.equal(headers.get('user-agent'),'OronWatch');
  const response=await fetch(address,{redirect:'manual',headers,signal:AbortSignal.timeout(12_000)});
  assert.equal(response.status,200);
  return new Response(response.body,{headers:{'content-type':response.headers.get('content-type')??''}});
 },[govRobots,apprenticeshipFeed]);
 const watch=await f.save(a,'govuk-apprenticeships');
 const result=await f.api(a,watchPath,{operation:'checkNow',id:watch.id,version:watch.version,requestId:crypto.randomUUID()});
 assert.equal(result.kind,'checked',JSON.stringify(result.watch));
 assert.equal(result.watch.outcome,'Baseline saved');
 assert.deepEqual(reads,[govRobots,apprenticeshipFeed]);
 assert.deepEqual(f.sends,[]);
 assert.deepEqual(f.unexpected,[]);
});

const footballRoot='https://api.openligadb.de';
const footballTeamsPath='/api/student-workspace/premier-league-teams';
function fixtureFootballSeason(){
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'numeric'}).formatToParts();
 const value=Object.fromEntries(parts.map(part=>[part.type,part.value]));
 return Number(value.year)-(Number(value.month)<7?1:0);
}

test('compiled Premier League watch reviews one exact team and alerts once for its full-time score',{timeout:45_000},async t=>{
 const season=fixtureFootballSeason(),round=13,previous=round-1;
 const rosterUrl=footballRoot+'/getavailableteams/pl/'+season,currentUrl=footballRoot+'/getcurrentgroup/pl';
 const markerUrl=group=>footballRoot+'/getlastchangedate/pl/'+season+'/'+group;
 const roundsUrl=group=>footballRoot+'/getmatchdata/pl/'+season+'/'+group;
 const evidence=footballRoot+'/getmatchdata/731300';
 const teamNames=['Chelsea FC','Crystal Palace FC','Aston Villa','Arsenal FC',...Array.from({length:16},(_,i)=>'Fixture Club '+(i+5))];
 const teams=teamNames.map((teamName,i)=>({teamId:2200+i,teamName}));
 const playedAt=new Date(Date.now()-4*3_600_000).toISOString();
 const reads=[];
 let phase='baseline';
 function matches(group){
  return Array.from({length:10},(_,i)=>{
   const finished=group===previous||['final','correction','confirmed'].includes(phase)&&i===0;
   const corrected=phase==='correction'||phase==='confirmed';
   const homeGoals=group===round&&i===0&&corrected?3:2;
   const result=(kind,id,pointsTeam1,pointsTeam2)=>({resultTypeKind:kind,resultTypeID:id,pointsTeam1,pointsTeam2});
   return {matchID:730000+group*100+i,matchDateTimeUTC:playedAt,matchIsFinished:finished,
    leagueName:'Premier League '+season+'/'+(season+1),group:{groupOrderID:group},
    team1:teams[i*2],team2:teams[i*2+1],matchResults:[result('HalfTime',1,1,0),...(finished?[result('After90Minutes',2,homeGoals,1)]:[])]};
  });
 }
 const f=await openWorker(t,address=>{
  reads.push(address);
  if(address===rosterUrl)return Response.json(teams);
  if(address===currentUrl)return Response.json({groupOrderID:round});
  if(address===markerUrl(previous))return Response.json(season+'-11-27T20:13:12.1');
  if(address===markerUrl(round)){
   if(phase==='outage')return new Response(null,{status:503});
   const seconds=phase==='confirmed'?'59':phase==='correction'?'58':phase==='final'?'55':'12';
   return Response.json(season+'-11-28T20:13:'+seconds+'.1');
  }
  if(address===roundsUrl(previous))return Response.json(matches(previous));
  assert.equal(address,roundsUrl(round));
  return Response.json(matches(round));
 },[rosterUrl,currentUrl,markerUrl(previous),markerUrl(round),roundsUrl(previous),roundsUrl(round)]);
 await f.api('outside-student',footballTeamsPath,undefined,404);
 assert.deepEqual(reads,[]);
 const roster=await f.api(a,footballTeamsPath);
 assert.equal(roster.season,season);
 assert.equal(roster.teams.find(t=>t.id===2200)?.name,'Chelsea FC');
 await f.link(a,101);
 await f.link(b,202);
 await f.api(a,watchPath,{operation:'review',source:'premier-league-results',teamId:2200,url:'https://fixture-override.invalid/',hours:1,telegram:true},400);
 const reply=await f.message(101,54501,'watch Premier League results for Chelsea every 1 hour and alert me here');
 const code=/confirm watch ([a-f0-9]{8})/i.exec(reply)?.[1];
 assert.ok(code);
 assert.match(reply,/Review Premier League results for Chelsea FC/);
 assert.deepEqual((await f.api(a,watchPath)).watches,[]);
 assert.match(await f.message(202,54502,'confirm watch '+code),/review.*unavailable/i);
 await f.message(101,54503,'confirm watch '+code);
 const watch=await f.result(a);
 assert.deepEqual(watch.football,{id:2200,name:'Chelsea FC',season});
 const peerReview=await f.api(b,watchPath,{operation:'review',source:'premier-league-results',teamId:2202,hours:1,telegram:true});
 await f.api(a,watchPath,{operation:'confirm',token:peerReview.token},409);
 const peer=await f.api(b,watchPath,{operation:'confirm',token:peerReview.token});
 const before=f.sends.length;
 async function wake(){
  for(const id of [watch.id,peer.id])await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE id=? AND kind=?").bind(Date.now()-1000,id,watchKind).run();
  const now=Date.now(),r=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',
   headers:tickHeaders(schedulerSecret,now,{automationId:'premier-league-fixture'}),body:'{}'});
  assert.equal(r.status,200,await r.text());
 }
 async function expireFootballCache(){
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.expires',0),updated_at=0 WHERE key GLOB 'student-premier-league-public-cache:*'").run();
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:football' OR key GLOB 'monitor-rate-owner:football:*'").run();
 }
 await wake();
 const baseline=await f.result(a);
 assert.equal(baseline.outcome,'Baseline saved');
 assert.equal((await f.result(b)).outcome,'Baseline saved');
 assert.equal(f.sends.length,before);
 phase='outage';await expireFootballCache();await wake();
 assert.equal((await f.result(a)).verifiedAt,baseline.verifiedAt);
 assert.equal(f.sends.length,before);
 phase='final';await expireFootballCache();await wake();
 const observed=await f.result(a);
 assert.equal(observed.outcome,'New Premier League results',JSON.stringify({observed,reads}));
 const match=observed.news?.find(item=>item.url===evidence);
 assert.equal(match?.kind,'FootballFinal');
 assert.deepEqual([match?.home,match?.homeGoals,match?.awayGoals,match?.away],['Chelsea FC',2,1,'Crystal Palace FC']);
 assert.deepEqual(f.sends.slice(before).map(send=>send.chatId),['101']);
 assert.match(f.sends.at(-1).text,/Chelsea FC 2–1 Crystal Palace FC/);
 assert.ok(f.sends.at(-1).text.includes(evidence));
 assert.match(f.sends.at(-1).text,/OpenLigaDB/);
 const rounds=reads.filter(address=>address===roundsUrl(previous)||address===roundsUrl(round)).length;
 await expireFootballCache();await wake();
 assert.equal((await f.result(a)).outcome,'No change');
 assert.equal(f.sends.length,before+1);
 assert.equal(reads.filter(address=>address===roundsUrl(previous)||address===roundsUrl(round)).length,rounds);
 phase='correction';await expireFootballCache();await wake();
 const corrected=(await f.result(a)).news?.find(item=>item.url===evidence);
 assert.equal(corrected?.correction,true);
 assert.equal(corrected.homeGoals,3);
 assert.deepEqual(f.sends.slice(before).map(send=>send.chatId),['101','101']);
 assert.match(f.sends.at(-1).text,/Corrected final.*Chelsea FC 3–1 Crystal Palace FC/);
 phase='confirmed';await expireFootballCache();await wake();
 assert.equal(f.sends.length,before+2);
 assert.equal((await f.result(a)).news?.find(item=>item.url===evidence)?.correction,true);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled Premier League fixture watch rechecks queued changes and alerts only the exact private chat',{timeout:45_000},async t=>{
 const season=fixtureFootballSeason(),round=13,next=14;
 const roster=footballRoot+'/getavailableteams/pl/'+season,current=footballRoot+'/getcurrentgroup/pl';
 const marker=group=>footballRoot+'/getlastchangedate/pl/'+season+'/'+group;
 const matches=group=>footballRoot+'/getmatchdata/pl/'+season+'/'+group;
 const evidence=footballRoot+'/getmatchdata/831300';
 const teams=['Chelsea FC','Crystal Palace FC','Aston Villa','Arsenal FC',...Array.from({length:16},(_,i)=>'Fixture Club '+(i+5))]
  .map((teamName,i)=>({teamId:3200+i,teamName}));
 const kickoff=Date.now()+3*86400_000;
 const moved=kickoff+3*3600_000,restored=kickoff+5*3600_000;
 const reads=[];
 let phase='baseline';
 const f=await openWorker(t,address=>{
  reads.push(address);
  if(address===roster)return Response.json(teams);
  if(address===current)return Response.json({groupOrderID:round});
  if(address===marker(round)&&phase==='outage')return new Response(null,{status:503});
  if(address===marker(round)||address===marker(next)){
   const second=address===marker(next)?'10':({baseline:'10',quietMove:'15',omitted:'20',restored:'25',unchanged:'30'})[phase];
   return Response.json(season+'-11-28T20:13:'+second+'.1');
  }
  const group=address===matches(round)?round:next;
  assert.equal(address,matches(group));
  const base=group===next?kickoff+7*86400_000:kickoff;
  const slots=Array.from({length:10},(_,i)=>({matchID:830000+group*100+i,
   matchDateTimeUTC:new Date(group===round&&i===0?(phase==='quietMove'?moved:phase==='restored'||phase==='unchanged'?restored:base):base).toISOString(),
   leagueName:'Premier League '+season+'/'+(season+1),group:{groupOrderID:group},matchIsFinished:false,
   team1:teams[i*2],team2:teams[i*2+1],matchResults:[]}));
  return Response.json(group===round&&phase==='omitted'?slots.slice(1):slots);
 },[roster,current,marker(round),marker(next),matches(round),matches(next)]);
 await f.link(a,101);await f.link(b,202);
 await f.api(a,watchPath,{operation:'review',source:'premier-league-fixtures',teamId:3200,hours:1,telegram:true},400);
 assert.equal(reads.length,0,'rejected fixture cadence never queries the provider');
 const reply=await f.message(101,54601,'watch Premier League fixtures for Chelsea every 6 hours and alert me here');
 const code=/confirm watch ([a-f0-9]{8})/i.exec(reply)?.[1];
 assert.ok(code,reply);assert.match(reply,/Review Premier League fixtures for Chelsea FC/);
 assert.deepEqual((await f.api(a,watchPath)).watches,[]);
 assert.match(await f.message(202,54602,'confirm watch '+code),/review.*unavailable/i);
 assert.match(await f.message(101,54603,'confirm watch '+code),/Watching Premier League fixtures/i);
 const own=await f.result(a);
 const peerReview=await f.api(b,watchPath,{operation:'review',source:'premier-league-fixtures',teamId:3202,hours:24,telegram:true});
 await f.api(a,watchPath,{operation:'confirm',token:peerReview.token},409);
 const peer=await f.api(b,watchPath,{operation:'confirm',token:peerReview.token});
 const before=f.sends.length;
 async function wake(ids,{pendingOnly=false,fresh=true}={}){
  const now=Date.now();
  for(const id of ids){
   if(pendingOnly)await f.db.prepare("UPDATE records SET data=json_set(data,'$.pending.releaseAt',?) WHERE id=? AND kind=?").bind(now-1000,id,watchKind).run();
   else await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE id=? AND kind=?").bind(now-1000,id,watchKind).run();
  }
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.expires',0),updated_at=0 WHERE key GLOB 'student-premier-league-public-cache:*'").run();
  const age=fresh?6*3600_000+60_000:60_000;
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.snapshot.checkedAt',?) WHERE key=?").bind(now-age,'student-premier-league-fixture-snapshot:'+season).run();
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:football' OR key GLOB 'monitor-rate-owner:football:*'").run();
  const res=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',headers:tickHeaders(schedulerSecret,now,{automationId:'premier-league-kickoff-fixture'}),body:'{}'});
  assert.equal(res.status,200,await res.text());
 }
 async function quiet(on){
  const path='/api/student-workspace/notification-preferences';
  const {version,grantVersion}=await f.api(a,path),time=Date.now();
  const clock=value=>new Date(value).toISOString().slice(11,16);
  await f.api(a,path,{version,grantVersion,timeZone:'UTC',quietHours:{start:clock(time+(on?-60:60)*60_000),end:clock(time+120*60_000)}});
 }
 await wake([own.id,peer.id]);
 const baseline=await f.result(a);
 assert.equal(baseline.outcome,'Baseline saved');
 assert.equal(baseline.news.find(item=>item.url===evidence)?.kickoffAt,kickoff);
 assert.equal((await f.result(b)).outcome,'Baseline saved');
 assert.equal(f.sends.length,before);
 phase='outage';await wake([own.id]);
 assert.equal((await f.result(a)).verifiedAt,baseline.verifiedAt);
 await quiet(true);phase='quietMove';await wake([own.id,peer.id]);
 const waiting=await f.result(a);
 assert.equal(waiting.pending?.count,1);assert.equal(f.sends.length,before);
 assert.equal(waiting.news.find(item=>item.url===evidence)?.previous?.kickoffAt,kickoff);
 await quiet(false);phase='omitted';
 const markerReads=reads.filter(url=>url===marker(round)).length;
 await wake([own.id],{pendingOnly:true,fresh:false});
 assert.ok(reads.filter(url=>url===marker(round)).length>markerReads,'quiet release must request a current marker despite a valid but older fixture cache');
 const omitted=await f.result(a);
 assert.equal(omitted.pending,null);assert.equal(omitted.news.some(item=>item.url===evidence),false);
 assert.equal(f.sends.length,before,'omission never sends an old kickoff or a purported cancellation');
 phase='restored';await wake([own.id,peer.id]);
 assert.deepEqual(f.sends.slice(before).map(item=>item.chatId),['101']);
 const alert=f.sends.at(-1).text;
 assert.match(alert,/Fixture updated.*Chelsea FC v Crystal Palace FC/);
 assert.match(alert,/London.*Was/);
 assert.ok(alert.includes(evidence));assert.match(alert,/OpenLigaDB/);
 phase='unchanged';await wake([own.id,peer.id]);
 assert.equal(f.sends.length,before+1);
 assert.equal(reads.filter(url=>url===matches(next)).length,1,'the unchanged next matchweek is reused across source checks');
 assert.deepEqual(f.unexpected,[]);
});

test('compiled Premier League fixture watch verifies real upcoming kickoff evidence without sending',{
 timeout:45_000,skip:process.env.ORON_VERIFY_PREMIER_LEAGUE_FIXTURES_LIVE!=='1',
},async t=>{
 const season=fixtureFootballSeason(),current=footballRoot+'/getcurrentgroup/pl';
 const roster=footballRoot+'/getavailableteams/pl/'+season,seen=new Map();
 const groupPath=(type,group)=>footballRoot+'/'+type+'/pl/'+season+'/'+group;
 const addresses=[roster,current,...Array.from({length:38},(_,i)=>i+1).flatMap(group=>[groupPath('getlastchangedate',group),groupPath('getmatchdata',group)])];
 const f=await openWorker(t,async(address,request)=>{
  assert.equal(request.method,'GET');
  const response=await fetch(address,{headers:{Accept:'application/json','User-Agent':request.headers.get('user-agent')||'OronWatch'},redirect:'error',credentials:'omit',signal:AbortSignal.timeout(8_000)});
  assert.equal(response.status,200,address);
  const body=await response.json();seen.set(address,body);return Response.json(body);
 },addresses);
 const available=await f.api(a,footballTeamsPath);
 const club=available.teams.find(team=>team.name==='Chelsea FC');assert.ok(club);
 const review=await f.api(a,watchPath,{operation:'review',source:'premier-league-fixtures',teamId:club.id,hours:6,telegram:false});
 const saved=await f.api(a,watchPath,{operation:'confirm',token:review.token});
 const observed=await f.api(a,watchPath,{operation:'checkNow',id:saved.id,version:saved.version,requestId:crypto.randomUUID()});
 assert.equal(observed.watch.outcome,'Baseline saved',JSON.stringify(observed.watch));
 const round=seen.get(current).groupOrderID,groups=round===38?[round]:[round,round+1];
 const expected=groups.flatMap(group=>seen.get(groupPath('getmatchdata',group))).filter(match=>match.matchIsFinished===false&&Date.parse(match.matchDateTimeUTC)>Date.now()&&[match.team1.teamId,match.team2.teamId].includes(club.id));
 assert.ok(expected.length,'the current live fixture window has at least one Chelsea kickoff');
 assert.deepEqual(observed.watch.news.map(item=>[item.url,item.kickoffAt]).sort(),expected.map(match=>[footballRoot+'/getmatchdata/'+match.matchID,Date.parse(match.matchDateTimeUTC)]).sort());
 assert.equal(seen.size,2+groups.length*2);
 assert.deepEqual(f.sends,[]);assert.deepEqual(f.unexpected,[]);
});

test('compiled Premier League watch reads the real roster and exact rounds without sending',{
 timeout:45_000,skip:process.env.ORON_VERIFY_PREMIER_LEAGUE_LIVE!=='1',
},async t=>{
 const current=footballRoot+'/getcurrentgroup/pl',season=fixtureFootballSeason();
 const latest=await fetch(current,{redirect:'error',signal:AbortSignal.timeout(8_000)});
 assert.equal(latest.status,200);
 const {groupOrderID:round}=await latest.json();
 assert.ok(Number.isInteger(round)&&round>=1&&round<=38);
 const roster=footballRoot+'/getavailableteams/pl/'+season;
 const rounds=round===1?[round]:[round,round-1];
 const schedules=rounds.map(value=>footballRoot+'/getmatchdata/pl/'+season+'/'+value);
 const markers=rounds.map(value=>footballRoot+'/getlastchangedate/pl/'+season+'/'+value);
 const reads=[],roundPayloads=[];
 const f=await openWorker(t,async(address,request)=>{
  reads.push(address);
  const response=await fetch(address,{headers:{accept:request.headers.get('accept')},redirect:'error',signal:AbortSignal.timeout(8_000)});
  assert.equal(response.status,200);
  if(schedules.includes(address))roundPayloads.push(...await response.clone().json());
  return new Response(response.body,{headers:{'content-type':response.headers.get('content-type')}});
 },[roster,current,...schedules,...markers]);
 const teams=await f.api(a,footballTeamsPath);
 assert.equal(teams.season,season);
 assert.equal(teams.teams.length,20);
 const team=teams.teams.find(option=>/^Chelsea\b/i.test(option.name));
 assert.ok(team);
 const review=await f.api(a,watchPath,{operation:'review',source:'premier-league-results',teamId:team.id,hours:6,telegram:false});
 const watch=await f.api(a,watchPath,{operation:'confirm',token:review.token});
 const result=await f.api(a,watchPath,{operation:'checkNow',id:watch.id,version:watch.version,requestId:crypto.randomUUID()});
 assert.equal(result.kind,'checked',JSON.stringify(result.watch));
 assert.equal(result.watch.outcome,'Baseline saved');
 const matches=result.watch.news??[],expected=new Map();
 for(const match of roundPayloads){
  if(match.matchIsFinished!==true||![match.team1.teamId,match.team2.teamId].includes(team.id))continue;
  const score=match.matchResults.find(item=>item.resultTypeKind==='After90Minutes');
  if(score)expected.set(footballRoot+'/getmatchdata/'+match.matchID,[score.pointsTeam1,score.pointsTeam2]);
 }
 assert.equal(matches.length,expected.size);
 for(const match of matches){
  assert.equal(match.kind,'FootballFinal');
  assert.ok(match.home===team.name||match.away===team.name);
  assert.deepEqual([match.homeGoals,match.awayGoals],expected.get(match.url));
 }
 assert.deepEqual(new Set(reads),new Set([roster,current,...schedules,...markers]));
 assert.deepEqual(f.sends,[]);
 assert.deepEqual(f.unexpected,[]);
});

const googleQuery='Blackpink concert London';
const googleFeed='https://news.google.com/rss/search?'+new URLSearchParams({q:googleQuery,hl:'en-GB',gl:'GB',ceid:'GB:en'});

test('compiled Telegram review tracks an exact Google News query and alerts the approved chat once',{timeout:40_000},async t=>{
 const article='https://news.google.com/rss/articles/CBMiRml4dHVyZVN0dWRlbnRTdG9yeQ';
 const earlier='https://news.google.com/rss/articles/CBMiRml4dHVyZUVhcmxpZXJTdG9yeQ';
 const item=(id,title,url,published)=>`<item><guid isPermaLink="false">${id}</guid><title>${title}</title><link>${url}</link><pubDate>${new Date(published).toUTCString()}</pubDate><source url="https://music-desk.example.test/">Fixture Music Desk</source></item>`;
 const initial=item('baseline-story','Earlier concert story',earlier,Date.now()-60_000);
 let mode='baseline',published=0,reads=0;
 const f=await openWorker(t,()=>{
  reads++;
  if(mode==='outage')return new Response(null,{status:302,headers:{location:'https://fixture-news-redirect.invalid/'}});
  const fresh=mode==='fresh'||mode==='reidentified'?item(mode==='fresh'?'current-story':'corrected-id','Different concert headline',article+(mode==='fresh'?'?oc=5':'/?oc=9'),published):'';
  return new Response(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Google News</title>${fresh}${initial}</channel></rss>`,{headers:{'content-type':'application/xml; charset=utf-8'}});
 },[googleFeed]);
 await f.link(a,101);
 await f.link(b,202);
 const receipt=await f.message(101,53001,'watch Google News for '+googleQuery+' every 6 hours and alert me here');
 const code=/confirm watch ([a-f0-9]{8})/i.exec(receipt)?.[1];
 assert.ok(code,'The exact search phrase must start an explicit Google News watch review.');
 assert.match(receipt,/Google News/i);
 assert.ok(receipt.includes(googleQuery));
 assert.equal(reads,0);
 assert.deepEqual((await f.api(a,watchPath)).watches,[]);
 assert.match(await f.message(202,53002,'confirm watch '+code),/review.*unavailable/i);
 await f.message(101,53003,'confirm watch '+code);
 const confirmed=await f.result(a);
 assert.equal(confirmed.source,'google-news');
 assert.equal(confirmed.query,googleQuery);
 assert.deepEqual(await f.api(b,watchPath),{watches:[]});
 assert.equal(reads,0);
 const before=f.sends.length;
 async function wake(){
  const current=await f.result(a);
  const due=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
   .bind(Date.now()-1000,watchKind,current.id).run();
  assert.equal(due.meta.changes,1);
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
  const now=Date.now();
  const response=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',headers:tickHeaders(schedulerSecret,now,{automationId:'google-news-fixture'}),body:'{}'});
  assert.equal(response.status,200,await response.text());
  return f.result(a);
 }
 const baseline=await wake();
 assert.equal(baseline.outcome,'Baseline saved');
 assert.equal(f.sends.length,before);
 mode='outage';
 const failed=await wake();
 assert.match(failed.outcome,/previous baseline retained/);
 assert.equal(failed.verifiedAt,baseline.verifiedAt);
 published=Math.floor(baseline.verifiedAt/1000)*1000+1000;
 await delay(Math.max(0,published-Date.now()));
 mode='fresh';
 const current=await wake();
 assert.deepEqual(current.news?.map(({url,title,published:at})=>[url,title,at]),[[article,'Different concert headline',published]]);
 assert.equal(f.sends.length,before+1);
 const [alert]=f.sends.slice(before);
 assert.equal(alert.chatId,'101');
 assert.match(alert.text,/Fixture Music Desk/);
 assert.ok(alert.text.includes(article));
 assert.doesNotMatch(alert.text,/music-desk\.example\.test/);
 mode='reidentified';
 published=Math.floor(current.verifiedAt/1000)*1000+1000;
 await delay(Math.max(0,published-Date.now()));
 assert.equal((await wake()).outcome,'No change');
 assert.equal(f.sends.length,before+1);
 assert.equal(reads,4);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled Google News watch seeds a silent baseline from the real UK-English RSS search',{
 timeout:30_000,skip:process.env.ORON_VERIFY_GOOGLE_NEWS_LIVE!=='1',
},async t=>{
 let reads=0;
 const f=await openWorker(t,async(address,request)=>{
  assert.equal(address,googleFeed);reads++;
  const headers=new Headers();
  for(const name of ['user-agent','accept'])headers.set(name,request.headers.get(name)??'');
  const response=await fetch(address,{headers,redirect:'manual',signal:AbortSignal.timeout(12_000)});
  assert.equal(response.status,200);
  return new Response(response.body,{headers:{'content-type':response.headers.get('content-type')??''}});
 },[googleFeed]);
 const review=await f.api(a,watchPath,{operation:'review',source:'google-news',query:googleQuery,hours:6,telegram:false});
 const saved=await f.api(a,watchPath,{operation:'confirm',token:review.token});
 const result=await f.api(a,watchPath,{operation:'checkNow',id:saved.id,version:saved.version,requestId:crypto.randomUUID()});
 assert.equal(result.kind,'checked',JSON.stringify(result.watch));
 assert.equal(result.watch.outcome,'Baseline saved');
 assert.equal(reads,1);
 assert.deepEqual(f.sends,[]);
 assert.deepEqual(f.unexpected,[]);
});

const lemmyHome='https://lemmy.world/c/technology';
const lemmyIdentity='https://lemmy.world/api/v3/community?name=technology';
const lemmyFeed='https://lemmy.world/api/v3/post/list?community_id=2478&type_=Local&sort=New&limit=20';

test('compiled Lemmy watch scopes Telegram reviews, holds and revalidates new public posts, and delivers once',{timeout:45_000},async t=>{
 const community={id:2478,name:'technology',title:'Technology',actor_id:lemmyHome,local:true,visibility:'Public',deleted:false,removed:false,hidden:false,nsfw:false};
 let phase='baseline',published=Date.now()-86_400_000;
 const item=(id,time,visibility={})=>({community,post:{id,community_id:community.id,local:true,name:'Technology post '+id,
  published:new Date(time).toISOString(),deleted:false,removed:false,nsfw:false,ap_id:'https://fixture-foreign.test/post/'+id,...visibility}});
 const f=await openWorker(t,address=>{
  if(phase==='offline')return new Response(null,{status:503});
  if(address===lemmyIdentity)return Response.json({community_view:{community}});
  const initial=[item(201,Date.now()-86_400_000)];
  if(phase==='baseline')return Response.json({posts:initial});
  return Response.json({posts:[item(205,published,{local:false}),item(204,published,{nsfw:true}),item(203,published,{removed:phase==='release'}),item(202,published),...initial]});
 },[lemmyIdentity,lemmyFeed]);
 await f.link(a,101);
 await f.link(b,202);
 await f.api(a,watchPath,{operation:'review',source:'lemmy-community',url:lemmyHome+'?next=private',hours:1,telegram:true},400);
 const reply=await f.message(101,55901,'watch '+lemmyHome+' every 6 hours and alert me here');
 const code=/confirm watch ([a-f0-9]{8})/i.exec(reply)?.[1];
 assert.ok(code,reply);
 assert.match(reply,/Review Technology on Lemmy\.World/);
 assert.match(await f.message(202,55902,'confirm watch '+code),/review.*unavailable/i);
 assert.match(await f.message(101,55903,'confirm watch '+code),/Watching Technology on Lemmy\.World every 6 hours/);
 const watch=await f.result(a),originalSends=f.sends.length;
 assert.deepEqual(watch.lemmy,{id:2478,title:'Technology'});
 assert.deepEqual((await f.api(b,watchPath)).watches,[]);
 async function quiet(enabled){
  const path='/api/student-workspace/notification-preferences';
  const {version,grantVersion}=await f.api(a,path),now=Date.now();
  const clock=value=>new Date(value).toISOString().slice(11,16);
  await f.api(a,path,{version,grantVersion,timeZone:'UTC',quietHours:{start:clock(now+(enabled?-60:60)*60_000),end:clock(now+120*60_000)}});
 }
 async function wake(due){
  const at=Date.now();
  if(due)await f.db.prepare("UPDATE records SET data=json_set(data,?,?) WHERE id=? AND kind=?")
   .bind(due==='pending'?'$.pending.releaseAt':'$.nextAt',at-1000,watch.id,watchKind).run();
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:publisher' OR key GLOB 'monitor-rate-owner:publisher:*'").run();
  const response=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',headers:tickHeaders(schedulerSecret,at,{automationId:'lemmy-quiet-fixture'}),body:'{}'});
  assert.equal(response.status,200,await response.text());
 }
 await quiet(true);
 await wake('check');
 const baseline=await f.result(a);
 assert.equal(baseline.outcome,'Baseline saved');
 assert.deepEqual(baseline.news.map(post=>post.id),['201']);
 assert.equal(f.sends.length,originalSends);
 published=Date.now();
 phase='new';
 await wake('check');
 const held=await f.result(a);
 assert.equal(held.pending?.count,2);
 assert.equal(held.alert,'Waiting for quiet hours to end');
 assert.equal(f.sends.length,originalSends);
 phase='offline';
 await quiet(false);
 await wake('pending');
 const outage=await f.result(a);
 assert.equal(outage.verifiedAt,held.verifiedAt);
 assert.equal(outage.failureReason,'Lemmy.World returned HTTP 503.');
 assert.ok(outage.pending?.releaseAt>Date.now());
 assert.equal(f.sends.length,originalSends);
 phase='release';
 await wake('pending');
 await wake();
 assert.equal(f.sends.length,originalSends+1);
 const alert=f.sends.at(-1);
 assert.equal(alert.chatId,'101');
 assert.match(alert.text,/Lemmy\.World · Technology/);
 assert.match(alert.text,/1 new post/);
 assert.match(alert.text,/Technology post 202[^\n]*\nhttps:\/\/lemmy\.world\/post\/202/);
 assert.doesNotMatch(alert.text,/post 201|post 203|post 204|post 205|fixture-foreign/);
 assert.equal((await f.result(a)).deliveryReceipt.outcome,'Sent · Telegram message '+alert.messageId);
 assert.match(await f.message(101,55905,'pause watch',{reply_to_message:{message_id:alert.messageId,chat:{id:101,type:'private'},from:{id:123456,is_bot:true}}}),/Watch paused/);
 assert.equal((await f.result(a)).status,'paused');
 assert.deepEqual(f.unexpected,[]);
});

test('compiled Lemmy watch captures a silent baseline from the real public provider',{
 timeout:45_000,skip:process.env.ORON_VERIFY_LEMMY_WORLD!=='1',
},async t=>{
 const calls=[];
 const f=await openWorker(t,async address=>{
  const response=await fetch(address,{redirect:'manual',signal:AbortSignal.timeout(12_000)});
  calls.push(address);
  assert.equal(response.status,200);
  return response;
 },[lemmyIdentity,lemmyFeed]);
 const watch=await f.save(a,'lemmy-community',false,lemmyHome);
 const result=await f.api(a,watchPath,{operation:'checkNow',id:watch.id,version:watch.version,requestId:crypto.randomUUID()});
 assert.equal(result.kind,'checked',JSON.stringify(result.watch));
 assert.equal(result.watch.outcome,'Baseline saved');
 assert.deepEqual(result.watch.lemmy,{id:2478,title:'Technology'});
 assert.ok(result.watch.news.length>0);
 assert.ok(result.watch.news.every(post=>post.kind==='LemmyPost'&&/^https:\/\/lemmy\.world\/post\/\d+$/.test(post.url)));
 assert.deepEqual(calls,[lemmyIdentity,lemmyIdentity,lemmyFeed]);
 assert.deepEqual(f.unexpected,[]);
 assert.deepEqual(f.sends,[]);
});

test('compiled signed student chat reviews and confirms one private Telegram public watch',{timeout:45_000},async t=>{
 const page='https://www.gov.uk/student-finance',robots='https://www.gov.uk/robots.txt';
 let phase=0;const reads=[],modelCalls=[];
 const f=await openWorker(t,async address=>{
  reads.push(address);
  if(address===robots)return new Response('User-agent: *\nAllow: /',{headers:{'content-type':'text/plain'}});
  if(address===page)return new Response('<main>Student finance guidance '+phase+'</main>',{headers:{'content-type':'text/html'}});
  throw new Error('Unexpected public watch source '+address);
 },[robots,page],async body=>{
  modelCalls.push(body);
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({intent:'conversation',message:'Unexpected model reply.'})}]}]});
 });
 const chat='/api/student-workspace/chat';
 const send=(actor,text)=>f.api(actor,chat,{operation:'send',requestId:crypto.randomUUID(),text,timeZone:'UTC'});
 await f.link(a,101);

 const proposal=await send(a,'Keep an eye on '+page+' every 6 hours and alert me on Telegram');
 assert.deepEqual(proposal.messages,[]);assert.equal(proposal.review,null);
 assert.equal(proposal.watchReview.url,page);assert.equal(proposal.watchReview.hours,6);
 assert.equal(proposal.watchReview.telegram,true);assert.equal(proposal.watchReview.chatSuffix,'101');
 assert.equal(typeof proposal.watchReview.token,'string');assert.ok(proposal.watchReview.token);
 assert.equal(Object.hasOwn(proposal.watchReview,'channel'),false);
 assert.deepEqual(await f.api(a,chat),{messages:[],review:null},'watch prompt and review stay out of durable chat history');
 await f.api(b,watchPath,{operation:'confirm',token:proposal.watchReview.token},409);
 const saved=await f.api(a,watchPath,{operation:'confirm',token:proposal.watchReview.token});
 assert.equal(saved.status,'active');assert.equal(saved.telegram,true);
 assert.deepEqual((await f.api(b,watchPath)).watches,[]);

 async function wake(label){
  const watch=await f.result(a);
  const due=await f.db.prepare("UPDATE records SET data=json_set(data,'$.nextAt',?) WHERE kind=? AND id=?")
   .bind(Date.now()-1,watchKind,watch.id).run();
  assert.equal(due.meta.changes,1);
  await f.db.prepare("UPDATE keys SET value=json_set(value,'$.minute',-1) WHERE key='monitor-rate:gov' OR key GLOB 'monitor-rate-owner:gov:*'").run();
  const tick=await f.worker.dispatchFetch(origin+TICK_PATH,{method:'POST',headers:tickHeaders(schedulerSecret,Date.now(),{automationId:label}),body:'{}'});
  assert.equal(tick.status,200,await tick.text());
  return f.result(a);
 }

 const before=f.sends.length;
 const baseline=await wake('student-chat-watch-baseline');
 assert.equal(baseline.outcome,'Baseline saved');assert.equal(f.sends.length,before,'the first check is silent');
 phase=1;
 const changed=await wake('student-chat-watch-change');
 assert.equal(changed.outcome,'Visible text changed');assert.equal(f.sends.length,before+1);
 assert.equal(f.sends.at(-1).chatId,'101');assert.match(f.sends.at(-1).text,/Visible text changed on your watched page\. https:\/\/www\.gov\.uk\/student-finance/);
 const repeated=await wake('student-chat-watch-repeat');
 assert.equal(repeated.outcome,'No change');assert.equal(f.sends.length,before+1,'a repeated check sends no duplicate alert');
 assert.deepEqual(modelCalls,[]);assert.deepEqual(f.unexpected,[]);
});
