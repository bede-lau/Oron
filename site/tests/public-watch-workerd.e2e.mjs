import assert from 'node:assert/strict';
import {readFile,readdir,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';
import {createService,readConfig} from '../../scheduler-service/index.mjs';

// Run from site/ after npm run build. The bot and its recipients exist only in this fixture.
const origin='https://public-watch-fixture.chatgpt.site';
const webhook=origin+'/api/telegram/webhook';
const owner='fixture-owner',a='student-a',b='student-b';
const roster=JSON.stringify([a,b]);
const bot='123456:fixture_token_abcdefghijklmnopqrstuvwxyz';
const telegramSecret='public-reader-fixture-telegram-webhook';
const schedulerSecret='public-reader-fixture-signed-scheduler';
const watchPath='/api/student-workspace/watches';
const telegramPath='/api/student-workspace/telegram';
const watchKind='student-public-page-watch';
const wordpressBase='https://public-api.wordpress.com/rest/v1.1/sites/';
const postHome='https://terrytao.wordpress.com/';
const concertFeed='https://www.vortexjazz.co.uk/events/?ical=1';
const postsIdentity=wordpressBase+'terrytao.wordpress.com?fields=ID,name,URL';
const postsFeed=wordpressBase+'817149/posts/?number=20&order_by=date&order=DESC&fields=ID,site_ID,title,date,URL,status,type,password,excerpt';
const youtubeChannel='UCsooa4yRKGN_zEE8iknghZA';
const youtubeFeed='https://www.youtube.com/feeds/videos.xml?channel_id='+youtubeChannel;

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
async function openWorker(t,sources,addresses=[concertFeed,postsIdentity,postsFeed]){
 const compiled=join(process.cwd(),'dist','server');
 const config=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[config.main,...(await readdir(compiled,{recursive:true})).filter(n=>n!==config.main&&/\.m?js$/.test(n))]
  .map(n=>({type:'ESModule',path:join(compiled,n)}));
 const sends=[],unexpected=[];
 const worker=new Miniflare({
  modules,modulesRoot:compiled,compatibilityFlags:config.compatibility_flags,compatibilityDate:config.compatibility_date,
  d1Databases:['DB'],log:new Log(LogLevel.WARN),
  bindings:{SITE_OWNER_PRIVATE:'true',TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,41).toString('base64'),
   STUDENT_JOURNAL_PARTICIPANTS:roster,STUDENT_STUDY_GOAL_PARTICIPANTS:roster,STUDENT_TELEGRAM_PARTICIPANTS:roster,STUDENT_PUBLIC_WATCH_PARTICIPANTS:roster,
   TELEGRAM_BOT_TOKEN:bot,TELEGRAM_WEBHOOK_URL:webhook,TELEGRAM_WEBHOOK_SECRET:telegramSecret,
   SCHEDULER_SECRET:schedulerSecret,SERVICE_TICKS_ENABLED:'true'},
  async outboundService(request){
   const url=new URL(request.url);
   if(url.origin==='https://api.telegram.org'){
    const name=url.pathname.split('/').at(-1);
    assert.ok(url.pathname.startsWith('/bot'+bot+'/'));
    if(name==='getMe')return Response.json({ok:true,result:{id:123456,is_bot:true,username:'PublicFixtureBot'}});
    if(name==='getWebhookInfo')return Response.json({ok:true,result:{url:webhook}});
    if(name==='sendMessage'){
     const {chat_id,text}=await request.json();sends.push({chatId:String(chat_id),text});
     return Response.json({ok:true,result:{chat:{type:'private',id:Number(chat_id)},message_id:100+sends.length}});
    }
    throw new Error('Unexpected fixture Telegram method');
   }
   assert.equal(request.method,'GET');
   assert.equal(request.headers.has('authorization'),false);
   assert.equal(request.headers.has('cookie'),false);
   if(!addresses.includes(url.href)){
    unexpected.push(url.origin+url.pathname);
    throw new Error('Unexpected or redirected provider request');
   }
   return sources(url.href);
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
 async function result(actor){return (await api(actor,watchPath)).watches[0];}
 return {worker,db,sends,unexpected,api,link,save,result};
}

test('compiled Worker retrieves two reviewed public sources, preserves their baseline on a redirect and sends one notice per fixture recipient on unattended recovery',{timeout:135_000},async t=>{
 let phase=0,arrival=0;
 const sourceCalls=[],checks=[],initial=Date.now()-86_400_000;
 const f=await openWorker(t,async address=>{
  sourceCalls.push({phase,address});
  if(phase===1)return new Response(JSON.stringify({title:'Unverified redirect body',ID:817149}),{
   status:302,headers:{location:'https://fixture-redirect.invalid/','content-type':'application/json'}});
  if(address===concertFeed)return venue(phase>=2?[1,2]:[1],Date.now(),initial+8*86_400_000);
  if(address===postsIdentity)return Response.json({ID:817149,name:'What’s new',URL:postHome});
  return Response.json({posts:phase>=2?[post(2,arrival),post(1,initial)]:[post(1,initial)]});
 });
 await f.link(a,101);
 await f.link(b,202);
 const concert=await f.save(a,'vortex-concerts',true);
 await f.save(b,'wordpress-posts',true);
 await f.api(b,watchPath,{operation:'checkNow',id:concert.id,version:concert.version,requestId:crypto.randomUUID()},409);
 assert.equal(sourceCalls.length,0);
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
 assert.match(delivered.find(x=>x.chatId==='202').text,/Mathematics post 2.*\nhttps:\/\/terrytao\.wordpress\.com\//);
 assert.deepEqual(f.unexpected,[],'the fixture observed no attempt to follow a redirect');
 assert.deepEqual(sourceCalls.filter(x=>x.phase===1).map(x=>x.address).sort(),[concertFeed,postsIdentity].sort());
});

test('compiled Worker captures silent baselines from the real Vortex, WordPress and YouTube sources',{
 timeout:45_000,skip:process.env.ORON_VERIFY_PUBLIC_WORKER_LIVE!=='1',
},async t=>{
 const calls=[];
 const f=await openWorker(t,async address=>{
  const response=await fetch(address,{redirect:'manual',signal:AbortSignal.timeout(12_000)});
  calls.push({address,status:response.status});
  assert.equal(response.status,200);
  return response;
 },[concertFeed,postsIdentity,postsFeed,youtubeFeed]);
 for(const [actor,source,url] of [[a,'vortex-concerts'],[b,'wordpress-posts'],[a,'youtube-uploads',youtubeChannel]]){
  const watch=await f.save(actor,source,false,url);
  const result=await f.api(actor,watchPath,{operation:'checkNow',id:watch.id,version:watch.version,requestId:crypto.randomUUID()});
  assert.equal(result.kind,'checked',JSON.stringify(result.watch));
  assert.equal(result.watch.outcome,'Baseline saved');
  assert.ok(Date.now()-result.watch.verifiedAt<20_000);
 }
 assert.deepEqual(calls.map(c=>c.address),[concertFeed,postsIdentity,postsFeed,youtubeFeed]);
 assert.deepEqual(f.unexpected,[]);
 assert.deepEqual(f.sends,[]);
});
