import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from '../../site/tests/student-telegram-fixture.ts';
import {createService,readConfig,TICK_PATH} from '../index.mjs';

test('real timer and signed HTTP observe two quiet-hour page changes and one simulated morning alert over five ticks',{timeout:110_000},async t=>{
 const loopbackFetch=globalThis.fetch,realClock=Date.now;
 const f=await studentTelegramFixture();t.after(f.close);
 const base=Date.parse('2026-11-25T21:10:00Z'),started=realClock();
 let timeOffset=0;
 Date.now=()=>base+timeOffset+realClock()-started;t.after(()=>{Date.now=realClock;});
 const actor='watch-invitee',page='https://www.gov.uk/student-finance',secret='student-public-watch-timer-fixture-secret';
 Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true',STUDENT_PUBLIC_WATCH_PARTICIPANTS:'[]',STUDENT_TELEGRAM_PARTICIPANTS:'[]',STUDENT_STUDY_GOAL_PARTICIPANTS:'[]'});
 assert.deepEqual(JSON.parse(env.STUDENT_PUBLIC_WATCH_PARTICIPANTS),[]);
 assert.deepEqual(JSON.parse(env.STUDENT_TELEGRAM_PARTICIPANTS),[]);
 const invitation=await f.request('private-owner','/api/student-invitations','POST',{operation:'create',email:actor+'@example.test'});
 assert.equal(invitation.status,200,await invitation.clone().text());
 const {code}=await invitation.json();
 const accepted=await f.request(actor,'/api/student-workspace/invitation','POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
 assert.equal(accepted.status,200,await accepted.clone().text());
 const telegram=globalThis.fetch;
 let content='Initial publication',pageReads=0;
 globalThis.fetch=async(target,init)=>{
  if(String(target).startsWith('https://api.telegram.org/'))return telegram(target,init);
  assert.equal(init?.redirect,'manual');
  if(String(target)==='https://www.gov.uk/robots.txt')return new Response('User-agent: *\nAllow: /',{headers:{'Content-Type':'text/plain'}});
  assert.equal(String(target),page);pageReads++;
  return new Response('<main>'+content+'</main>',{headers:{'Content-Type':'text/html'}});
 };
 const channel=await f.channel(actor);
 assert.equal(channel.status,200,JSON.stringify(channel.data));
 const start=await f.channel(actor,{operation:'start',consent:true,version:channel.data.version});
 assert.equal(start.status,200,JSON.stringify(start.data));
 const token=new URL(start.data.url).searchParams.get('start');assert.ok(token);
 await f.hook(f.update(101,'/start '+token));
 const account=await f.channel(actor);
 assert.equal(account.status,200,JSON.stringify(account.data));assert.equal(account.data.status,'review');
 const linked=await f.channel(actor,{operation:'confirm',version:account.data.version});
 assert.equal(linked.status,200,JSON.stringify(linked.data));assert.equal(linked.data.status,'linked');
 async function api(input){
  const response=await f.request(actor,'/api/student-workspace/watches',input?'POST':'GET',input);
  assert.equal(response.status,200);return response.json();
 }
 const review=await api({operation:'review',url:page,hours:1,telegram:true});
 await api({operation:'confirm',token:review.token});assert.equal(pageReads,0);
 const {POST}=await import('../../site/app/api/[...path]/route.ts');
 const observations=[],arrivals=[];
 const server=createServer(async(req,res)=>{
  try{
   assert.equal(req.url,TICK_PATH);assert.equal(req.method,'POST');arrivals.push(realClock());
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const response=await POST(new Request('http://127.0.0.1'+req.url,{method:'POST',headers:req.headers,body:Buffer.concat(chunks)}));
   const {watches}=await api();observations.push({response:response.status,outcome:watches[0].outcome,alert:watches[0].alert,sends:f.sends.length});
   if(observations.length===1)content='First quiet revision';
   if(observations.length===2){
    const watch=watches[0],readsBefore=pageReads;
    const schedule=await api({operation:'reviewSchedule',id:watch.id,version:watch.version,hours:6});
    const updated=await api({operation:'confirmSchedule',token:schedule.token,confirmed:true});
    assert.equal(updated.id,watch.id);assert.equal(updated.nextAt,watch.nextAt);
    assert.equal(updated.pending.count,1);assert.equal(updated.hours,6);assert.equal(pageReads,readsBefore);
    content='Second quiet revision';
   }
   // Advance the app's monitoring clock, while preserving the real service timer and HTTP path.
   timeOffset+=observations.length===3?8*3600_000:3600_000;
   res.writeHead(response.status,{'content-type':'application/json'}).end(await response.text());
  }catch(error){res.writeHead(500).end();throw error;}
 });
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 const directory=await mkdtemp(join(tmpdir(),'oron-student-watch-timer-'));
 const cfg=readConfig({ENABLED:'true',ORON_ALLOW_HTTP_FIXTURE:'true',ORON_SITE_URL:'http://127.0.0.1:'+server.address().port,
  ORON_SCHEDULER_SECRET:secret,ORON_AUTOMATION_ID:'student-public-watch-fixture',ORON_STATE_FILE:join(directory,'state.json'),ORON_TICK_INTERVAL_MS:'15000'});
 assert.deepEqual(cfg.problems,[]);
 const service=createService(cfg,{fetchImpl:loopbackFetch,log(){}});
 try{
  await service.start();
  const deadline=realClock()+100_000;
  while(service.health().ticks<5&&realClock()<deadline)await delay(150);
 }finally{await service.stop();await new Promise(resolve=>server.close(resolve));}
 assert.equal(service.health().failures,0);
 assert.deepEqual(observations.map(x=>[x.response,x.outcome,x.sends]),[[200,'Baseline saved',0],[200,'Visible text changed',0],[200,'Visible text changed',0],[200,'No change',1],[200,'No change',1]]);
 assert.ok(arrivals[4]-arrivals[0]>=59_000);assert.equal(pageReads,4); // The fifth tick is before the newly reviewed six-hour interval.
 assert.equal(observations[2].alert,'Waiting for quiet hours to end');assert.match(f.sends[0].text,/2 times/);assert.match(observations[3].alert,/Sent · Telegram message/);assert.deepEqual(f.sends.map(s=>s.chatId),['101']);assert.ok(f.sends[0].text.includes(page));
});
