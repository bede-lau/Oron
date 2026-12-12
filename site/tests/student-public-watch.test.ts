import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import {hoopsfixChild,hoopsfixParent,hoopsfixQuote,hoopsfixXL} from './hoopsfix-watch-fixture.mjs';
import type {StudentWatchView,StudentWatchReview,WatchScheduleReview} from '../lib/oron/student-public-watch.ts';
import {tickHeaders} from '../../scheduler-service/index.mjs';
import {youtubePushAtom,youtubePushAtomEntry,youtubePushChallengeRequest,youtubePushSubscribeRequest,youtubePushUploadRequest} from './youtube-websub-fixture.ts';
const {tickStudentWatches,purgeStudentWatchTombstones}=await import('../lib/oron/student-public-watch.ts');
const {youtubeWebSubCallback}=await import('../lib/oron/youtube-websub.ts');
const {POST}=await import('../app/api/[...path]/route.ts');
const originalTransport=globalThis.fetch;
const a='student-a',b='student-b',owner='private-owner',url='https://www.gov.uk/student-finance',endpoint='/api/student-workspace/watches';
async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);
 let now=Date.parse('2026-11-25T10:00:00Z'),page='Initial guidance';
 t.mock.method(Date,'now',()=>now);
 let response:(()=>Promise<Response>|Response)|undefined;
 const reads:string[]=[];
 const original=globalThis.fetch;
 globalThis.fetch=(async(target,init)=>{
  const address=String(target);
  if(address.startsWith('https://api.telegram.org/'))return original(target,init);
  reads.push(address);assert.equal(init?.redirect,'manual');assert.deepEqual(Object.keys(init?.headers??{}).sort(),['Accept','User-Agent']);
  if(address==='https://www.gov.uk/robots.txt')return new Response('User-agent: *\nDisallow: /unavailable-robot',{headers:{'Content-Type':'text/plain'}});
  if(address===url)return response?response():new Response('<main>'+page+'</main>',{headers:{'Content-Type':'text/html'}});
  throw new Error('unexpected public address');
 }) as typeof fetch;
 const api=async<T>(actor:string,input?:object)=>{
  const r=await f.request(actor,endpoint,input?'POST':'GET',input);
  return {status:r.status,data:await r.json() as T};
 };
 const allow=(actors:string[])=>Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(actors)});
 const list=async(actor:string)=>(await api<{watches:StudentWatchView[]}>(actor)).data.watches;
 const review=(actor:string,pageUrl=url,telegram=false)=>api<StudentWatchReview>(actor,{operation:'review',url:pageUrl,hours:1,telegram});
 const save=(actor:string,token:string)=>api<StudentWatchView>(actor,{operation:'confirm',token});
 const tick=()=>tickStudentWatches(owner,now);
 const signed=async()=>{
  const secret='student-watch-schedule-fixture-'.repeat(2);Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
  const r=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(secret,now,{automationId:'student-watches'}) as Record<string,string>,body:'{}'}));
  assert.equal(r.status,200);
 };
 return {...f,api,allow,list,review,save,tick,signed,reads,advance:(ms=3600_000)=>{now+=ms;},page:(value:string)=>{page=value;},response:(cb?:typeof response)=>{response=cb;}};
}
test('private watch tracks failed attempts and recovery independently from its next due source read',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.save(a,(await f.review(a)).data.token);
 const start=Date.now();await f.tick();let [row]=await f.list(a);
 assert.equal(row.verifiedAt,start);assert.equal(row.failureAt,null);assert.equal(row.nextAt,start+3600000);
 f.advance();f.response(()=>new Response(null,{status:503}));await f.tick();[row]=await f.list(a);
 assert.equal(row.failureReason,'The source returned HTTP 503.');assert.equal(row.verifiedAt,start);assert.equal(row.failureAt,Date.now());assert.equal(row.consecutiveFailures,1);assert.equal(row.nextAt,Date.now()+900000);
 f.advance(900000);await f.tick();const lastFailure=Date.now();[row]=await f.list(a);assert.equal(row.consecutiveFailures,2);
 f.response();f.advance(899999);assert.equal((await f.tick()).checked,0);f.advance(1);await f.tick();[row]=await f.list(a);
 assert.equal(row.outcome,'No change');assert.equal(row.verifiedAt,Date.now());assert.equal(row.failureAt,lastFailure);assert.equal(row.consecutiveFailures,0);
 assert.equal(row.nextAt,Date.now()+3600000);assert.equal(row.checkingSince,null);assert.deepEqual(await f.list(b),[]);
});

test('24-hour private snooze cancels queued alerts, wakes once on its exact UTC deadline and silently rebaselines',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);await quiet(f,'10:00','12:00');
 await f.save(a,(await f.review(a,url,true)).data.token);await f.tick();f.advance();f.page('During quiet hours');await f.tick();
 const [row]=await f.list(a);assert.equal(row.pending?.count,1);
 const input={operation:'snooze',hours:24,id:row.id,version:row.version};
 assert.equal((await f.api(b,input)).status,409);assert.equal((await f.api(a,{...input,hours:'24'})).status,400);
 const result=await f.api<StudentWatchView>(a,input);assert.equal(result.status,200);assert.equal(result.data.status,'snoozed');assert.equal(result.data.pending,null);
 assert.equal(result.data.nextAt,Date.now()+86400000);assert.equal((await f.api(a,input)).status,409);
 f.page('Missed during snooze');const prior=f.reads.length;f.advance(86400000-1);await f.tick();assert.equal(f.reads.length,prior);
 f.advance(1);const ticks=await Promise.all([f.tick(),f.tick()]);assert.equal(ticks[0].checked+ticks[1].checked,1);
 const [awake]=await f.list(a);assert.equal(awake.outcome,'Baseline saved');assert.equal(awake.status,'active');assert.equal(awake.nextAt,Date.now()+3600000);
 assert.equal(f.sends.length,0);f.advance();f.page('After wake');await f.tick();await f.tick();
 assert.deepEqual(f.sends.map(x=>x.chatId),['101']);assert.deepEqual(await f.list(b),[]);
});

test('snoozing in flight fences a late result, and overdue snoozes require current student enrollment',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.save(a,(await f.review(a,url,true)).data.token);await f.tick();f.advance();
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.response(async()=>{entered.resolve();await release.promise;return new Response('Changed',{headers:{'Content-Type':'text/plain'}});});
 const pending=f.tick();await entered.promise;const [reading]=await f.list(a);assert.equal(reading.checkingSince,Date.now());
 const reply=await f.api<StudentWatchView>(a,{operation:'snooze',hours:24,id:reading.id,version:reading.version});assert.equal(reply.data.checkingSince,null);
 release.resolve();await pending;const [slept]=await f.list(a);assert.equal(slept.status,'snoozed');assert.equal(slept.changedAt,null);
 f.allow([b]);f.advance(86400000);const reads=f.reads.length;await f.tick();assert.equal(f.reads.length,reads);assert.equal((await f.api(a)).status,404);
 assert.equal(f.sends.length,0);
});

test('legacy watch history recovers only provable timestamps and generic failures redact private exception text',async t=>{
 const f=await setup(t);f.allow([a]);const watch=(await f.save(a,(await f.review(a)).data.token)).data;
 f.response(()=>{throw Error('private response, credential or page content');});await f.tick();
 let [row]=await f.list(a);assert.equal(row.verifiedAt,null);assert.equal(row.outcome,'Source unavailable before baseline');
 assert.equal(row.failureReason,'The reader could not verify this source.');assert.ok(!JSON.stringify(row).includes('private response'));
 const legacy=(outcome:string)=>f.sqlite.prepare("UPDATE records SET data=json_set(json_remove(data,'$.verifiedAt','$.failureAt','$.consecutiveFailures','$.failureReason'),'$.outcome',?) WHERE id=?").run(outcome,watch.id);
 legacy('Source unavailable; previous baseline retained');[row]=await f.list(a);assert.equal(row.verifiedAt,null);assert.equal(row.failureAt,Date.now());assert.equal(row.consecutiveFailures,0);assert.equal(row.outcome,'Source could not be verified');
 legacy('Baseline saved');[row]=await f.list(a);assert.equal(row.verifiedAt,Date.now());assert.equal(row.failureAt,null);
});

test('seven-day snooze crossing daylight saving, early resume, indefinite pause and stop use the latest private revision',async t=>{
 const f=await setup(t);f.allow([a]);f.advance(Date.parse('2027-03-27T12:00:00Z')-Date.now());
 await f.save(a,(await f.review(a)).data.token);const change=async(operation:string)=>{
  const [row]=await f.list(a);return (await f.api<StudentWatchView>(a,{id:row.id,version:row.version,operation,hours:168})).data;
 };
 let snoozed=await change('snooze');assert.equal(new Date(snoozed.nextAt!).toISOString(),'2027-04-03T12:00:00.000Z');
 assert.equal((await change('pause')).nextAt,null);f.advance(8*86400000);await f.tick();assert.equal(f.reads.length,0);
 assert.equal((await change('resume')).nextAt,Date.now());snoozed=await change('snooze');
 f.advance(4000);assert.equal((await change('resume')).nextAt,Date.now());await f.tick();assert.equal((await f.list(a))[0].outcome,'Baseline saved');
 await change('snooze');assert.equal((await change('stop')).nextAt,null);const reads=f.reads.length;f.advance(8*86400000);await f.tick();
 assert.equal(f.reads.length,reads);assert.equal((await f.api(a,{operation:'resume',id:snoozed.id,version:snoozed.version})).status,409);
});

async function endingWatch(f:Awaited<ReturnType<typeof setup>>,actor:string,date:string,zone:string,notify=false,page=url){
 return f.api<StudentWatchReview>(actor,{operation:'review',hours:1,telegram:notify,url:page,endDate:date,endZone:zone});
}
test('review pins an inclusive local day to the exclusive following midnight, across DST, and rejects invalid or expired input',async t=>{
 const f=await setup(t);f.allow([a,b]);
 for(const [date,zone,expected] of [
  ['2027-03-28','Europe/London','2027-03-28T23:00:00.000Z'],['2027-10-31','Europe/London','2027-11-01T00:00:00.000Z'],
  ['2027-03-14','America/New_York','2027-03-15T04:00:00.000Z'],['2028-02-29','UTC','2028-03-01T00:00:00.000Z']
 ]){
  const r=await endingWatch(f,a,date,zone);assert.equal(r.status,200);
  assert.deepEqual(r.data.end,{date,zone,at:Date.parse(expected)});
 }
 for(const [date,zone] of [['2027-02-29','UTC'],['2020-01-01','UTC'],['2027-03-28','GMT+1'],['today','UTC'],['',''],['9999-12-31','UTC'],['0000-01-01','UTC'],['2027-13-32','UTC'],['2027-03-28','America/DoesNotExist']]){
  assert.equal((await endingWatch(f,a,date,zone)).status,400);
 }
 const cut=Date.parse('2026-11-26T00:00:00Z');f.advance(cut-Date.now()-1000);
 const r=await endingWatch(f,a,'2026-11-25','UTC');assert.equal((await f.save(b,r.data.token)).status,409);
 f.advance(1000);assert.equal((await f.save(a,r.data.token)).status,409);assert.deepEqual(await f.list(a),[]);
});

test('expiry is visible without a scheduler tick, releases the source and eighth open slot, and preserves private evidence',async t=>{
 const f=await setup(t);f.allow([a,b]);const cut=Date.parse('2026-11-26T00:00:00Z');
 const review=await endingWatch(f,a,'2026-11-25','UTC');const old=(await f.save(a,review.data.token)).data;await f.tick();
 for(let n=1;n<8;n++){const extra=await f.review(a,url+'-'+n);assert.equal((await f.save(a,extra.data.token)).status,200);}
 const denied=await f.review(a,url+'-extra');assert.equal((await f.save(a,denied.data.token)).status,409);
 const verified=(await f.list(a)).find(row=>row.id===old.id)!.verifiedAt;assert.ok(verified);
 f.advance(cut-Date.now()-1);assert.equal((await f.list(a)).find(row=>row.id===old.id)!.status,'active');
 f.advance(1);const ended=(await f.list(a)).find(row=>row.id===old.id)!;
 assert.equal(ended.status,'expired');assert.equal(ended.nextAt,null);assert.equal(ended.verifiedAt,verified);assert.ok(ended.end);
 for(const operation of ['snooze','pause','resume','stop']){
  assert.equal((await f.api(a,{operation,id:ended.id,version:ended.version,hours:24})).status,409);
 }
 const replace=await f.review(a);assert.equal((await f.save(a,replace.data.token)).status,200);assert.equal((await f.list(a)).length,9);
 assert.equal((await f.save(a,review.data.token)).data.status,'expired');assert.deepEqual(await f.list(b),[]);
});

test('snooze, paused polling and quiet-held Telegram work terminate at the watch deadline, including late ticks',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await quiet(f,'10:00','09:00');
 const end='2026-11-25',cut=Date.parse('2026-11-26T00:00:00Z');
 const create=async(page:string,notify=false)=>(await f.save(a,(await endingWatch(f,a,end,'UTC',notify,page)).data.token)).data;
 const watch=await create(url,true);await f.tick();f.advance();f.page('Changed before end');await f.tick();
 const queued=(await f.list(a)).find(r=>r.id===watch.id)!;assert.equal(queued.pending?.count,1);
 const paused=await create(url+'-paused'),snoozed=await create(url+'-snoozed');
 assert.equal((await f.api(a,{id:paused.id,version:paused.version,operation:'pause'})).status,200);
 assert.equal((await f.api(a,{id:snoozed.id,version:snoozed.version,operation:'snooze',hours:168})).status,200);
 f.advance(cut-Date.now());const reads=f.reads.length;await f.signed();f.advance(8*86400000);await f.signed();
 assert.equal(f.reads.length,reads);assert.equal(f.sends.length,0);const expired=await f.list(a);
 assert.ok(expired.every(r=>r.status==='expired'&&r.nextAt===null&&r.pending===null));
 assert.equal(expired.find(r=>r.id===watch.id)!.alert,'Pending alert expired');
});

test('a final permit crossing into quiet hours buffers the alert while the watch is still active',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);await quiet(f,'12:00','15:00');
 const midday=Date.parse('2026-11-25T12:00:00Z');f.advance(midday-Date.now()-3600001);
 await f.save(a,(await endingWatch(f,a,'2026-11-25','UTC',true)).data.token);await f.tick();f.advance();f.page('One update');
 f.onNext('SELECT 1 AS ok FROM records WHERE owner=? AND kind=? AND id=?',()=>f.advance(1));
 await f.tick();assert.equal(f.sends.length,0);await f.tick();
 const [held]=await f.list(a);assert.equal(held.pending?.count,1);assert.equal(held.pending?.releaseAt,midday+3*3600000);
 f.advance(3*3600000);await f.tick();await f.tick();assert.equal(f.sends.length,1);
});

for(const phase of ['source','provider fence','accepted'] as const)test('deadline during '+phase+' preserves the last verified observation or actual provider receipt',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);await quiet(f,'02:00','03:00');
 const cut=Date.parse('2026-11-26T00:00:00Z');f.advance(cut-Date.now()-3600001);
 await f.save(a,(await endingWatch(f,a,'2026-11-25','UTC',true)).data.token);await f.tick();
 const [before]=await f.list(a);f.advance();f.page('Change at deadline');
 if(phase==='source')f.response(()=>{f.advance(1);return new Response('Late change',{headers:{'Content-Type':'text/plain'}});});
 if(phase==='provider fence')f.onNext('SELECT 1 AS ok FROM records WHERE owner=? AND kind=? AND id=?',()=>f.advance(1));
 if(phase==='accepted')f.respond((chat)=>{f.advance(1);return Response.json({ok:true,result:{chat:{id:Number(chat),type:'private'},message_id:281}});});
 await f.tick();const [after]=await f.list(a);assert.equal(after.status,'expired');assert.equal(after.nextAt,null);assert.equal(after.pending,null);
 if(phase==='provider fence'){assert.equal(after.alert,'Expired before delivery');assert.equal(after.alertAt,null);}
 if(phase==='source'){assert.equal(after.verifiedAt,before.verifiedAt);assert.equal(after.changedAt,null);}
 assert.equal(f.sends.length,phase==='accepted'?1:0);
 if(phase==='accepted')assert.match(after.alert,/Sent · Telegram message 281/);
 await f.tick();assert.equal(f.sends.length,phase==='accepted'?1:0);
});

async function priceReleaseFixture(t:TestContext,end='16:00'){
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);f.advance(-3600000);
 await quiet(f,'14:00',end,'Europe/London');
 const original=globalThis.fetch,home='https://swishbasketball.co.uk/products/nike-fixture';
 let available=true,amount='80',bad=false,reads=0,after:()=>Promise<void>=async()=>{};
 globalThis.fetch=async(target,init)=>{
  if(String(target)!=='https://swishbasketball.co.uk/api/2026-10/graphql.json')return original(target,init);
  const {query,variables}=JSON.parse(String(init?.body));assert.match(query,/^query /);reads++;await after();
  return Response.json({data:{localization:{country:{isoCode:'GB'}},node:{__typename:'ProductVariant',id:variables.id,selectedOptions:[{name:'UK Shoe Size',value:'9'}],availableForSale:available,currentlyNotInStock:false,price:{amount,currencyCode:bad?'USD':'GBP'},product:{id:'gid://shopify/Product/4321',handle:'nike-fixture',title:'Nike Fixture Basketball Shoe',onlineStoreUrl:home,productType:'Footwear - Mens'}}}},{headers:{date:new Date(Date.now()).toUTCString()}});
 };
 const watch=async(variant:string,end?:{endDate:string;endZone:string})=>{
  const r=await f.api<StudentWatchReview>(a,{operation:'review',source:'retail-price',url:home+'?variant='+variant,size:'9',target:'50',region:'GB',currency:'GBP',hours:6,telegram:true,...end});assert.equal(r.status,200);assert.equal((await f.save(a,r.data.token)).status,200);
 };
 return {...f,watch,price:(n:string)=>{amount=n;},stock:(v:boolean)=>{available=v;},bad:(v:boolean)=>{bad=v;},after:(v:typeof after)=>{after=v;},readCount:()=>reads};
}
test('a quiet-held retail alert scheduled for release exactly at the cutoff never polls or sends',async t=>{
 const f=await priceReleaseFixture(t);await f.watch('12345',{endDate:'2026-11-25',endZone:'Asia/Singapore'});await f.signed();
 f.advance(6*3600000);f.price('49');await f.signed();const [row]=await f.list(a);
 assert.equal(row.pending?.releaseAt,row.end?.at);const reads=f.readCount();f.advance();await Promise.all([f.signed(),f.signed()]);
 assert.equal(f.readCount(),reads);assert.equal(f.sends.length,0);assert.equal((await f.list(a))[0].status,'expired');
});
for(const change of ['stock lost','price rebounded','still eligible','unreadable','relinked'] as const)test('six-hour price watch revalidates at 16:00 quiet release: '+change,async t=>{
 const f=await priceReleaseFixture(t);await f.watch('12345');await f.signed();f.advance(6*3600000);f.price('49');await f.signed();
 assert.equal((await f.list(a))[0].pending?.count,1);const before=f.readCount();assert.equal(f.sends.length,0);f.advance();
 if(change==='stock lost')f.stock(false);else if(change==='price rebounded')f.price('51');else if(change==='unreadable')f.bad(true);else f.price('47');
 if(change==='relinked')f.after(async()=>{f.after(async()=>{});await f.channel(a,{operation:'unlink',version:(await f.channel(a)).data.version});await f.link(a,303);});
 if(change==='still eligible')await Promise.all([f.signed(),f.signed()]);else await f.signed();
 assert.equal(f.readCount(),before+1);
 if(change==='relinked'){await f.signed();assert.equal(f.sends.length,0);return;}
 let watch=(await f.list(a))[0];
 if(change==='unreadable'){
  assert.equal(f.sends.length,0);assert.equal(watch.pending?.count,1);assert.match(watch.news![0].title,/£49.00/);assert.ok(watch.pending!.releaseAt>Date.now());
  await f.signed();assert.equal(f.readCount(),before+1);f.advance(watch.pending!.releaseAt-Date.now());f.bad(false);f.price('47');await f.signed();watch=(await f.list(a))[0];
 }
 assert.equal(watch.pending,null);
 if(change==='still eligible'||change==='unreadable'){
  assert.equal(f.sends.length,1);assert.equal(f.sends[0].chatId,'101');assert.match(f.sends[0].text,/£47.00 GBP in stock/);assert.match(f.sends[0].text,/Observed 2026-11-25 16:/);
 }else{assert.equal(f.sends.length,0);assert.match(watch.news![0].title,change==='stock lost'?/unavailable.*£49.00/:/£51.00/);}
 await f.signed();assert.equal(f.sends.length,change==='still eligible'||change==='unreadable'?1:0);
});
test('shortened quiet hours retry an unreadable release in fifteen minutes under the new policy',async t=>{
 const f=await priceReleaseFixture(t,'23:00');await f.watch('12345');await f.signed();f.advance(6*3600000);f.price('49');await f.signed();f.advance();f.bad(true);
 await quiet(f,'14:00','16:00','Europe/London');await f.signed();
 const w=(await f.list(a))[0];assert.equal(w.pending?.releaseAt,Date.now()+15*60000);assert.equal(f.sends.length,0);
 f.advance(15*60000);f.bad(false);await f.signed();assert.equal(f.sends.length,1);
});
test('two pending quotes in a persistent outage yield the signed scheduler to an unrelated student page',async t=>{
 const f=await priceReleaseFixture(t,'23:00');await f.watch('12345');await f.watch('12346');await f.signed();
 f.advance(6*3600000);f.price('49');await f.signed();assert.equal((await f.list(a)).filter(w=>w.pending).length,2);
 f.advance(6*3600000);f.bad(true);await f.signed();f.advance(2*3600000);await f.signed();
 f.advance(60000);const p=await f.review(b,url);await f.save(b,p.data.token);const count=f.readCount();await f.signed();await f.signed();
 assert.equal((await f.list(b))[0].outcome,'Baseline saved');assert.equal(f.readCount(),count);
 for(const w of await f.list(a)){assert.ok(w.pending!.releaseAt>Date.now());assert.match(w.news![0].title,/£49.00/);}
 for(let i=0;i<4;i++){f.advance(15*60000);await f.signed();}
 assert.ok((await f.list(a)).every(w=>!w.pending));assert.equal(f.sends.length,0);
});
test('exact UK variant watches retain last in-stock prices and deliver only a verified crossing to the reviewing student',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);
 const base=globalThis.fetch,home='https://swishbasketball.co.uk/products/nike-fixture',url=home+'?variant=12345';
 let amount='80.00',available=true,backorder=false,size='9',currency='GBP',region='GB',parent='4321',stale=false,wrong=false,reads=0;
 globalThis.fetch=async(input,init)=>{
  if(!String(input).startsWith('https://swishbasketball.co.uk'))return base(input,init);
  assert.equal(String(input),'https://swishbasketball.co.uk/api/2026-10/graphql.json');assert.equal(init?.method,'POST');assert.equal(init?.credentials,'omit');assert.equal(init?.redirect,'manual');
  const body=JSON.parse(String(init.body));assert.equal(body.variables.id,'gid://shopify/ProductVariant/12345');assert.match(body.query,/^query /);assert.doesNotMatch(body.query,/mutation/);reads++;
  return Response.json({data:{localization:{country:{isoCode:region}},node:{__typename:'ProductVariant',id:'gid://shopify/ProductVariant/'+(wrong?'54321':'12345'),selectedOptions:[{name:'UK Shoe Size',value:size}],availableForSale:available,currentlyNotInStock:backorder,price:{amount,currencyCode:currency},product:{id:'gid://shopify/Product/'+parent,handle:'nike-fixture',title:'Nike Fixture Basketball Shoe',onlineStoreUrl:home,productType:'Footwear - Mens'}}}},{headers:{date:new Date(Date.now()).toUTCString(),age:stale?'608':'0'}});
 };
 const setupPrice={operation:'review',source:'retail-price',url,size:'9',target:'50.00',region:'GB',currency:'GBP',hours:1,telegram:true};
 for(const change of [{size:'US 9'},{target:'NaN'},{currency:'USD'},{region:'US'},{url:home},{url:url+'&country=US'}])assert.equal((await f.api(a,{...setupPrice,...change})).status,400);
 assert.equal(reads,0);assert.equal((await f.api(a,{...setupPrice,size:'8'})).status,409);
 const first=await f.api<StudentWatchReview>(a,setupPrice);assert.equal(first.status,200);assert.match(first.data.coverage,/UK 9 · at or below £50.00 GBP/);
 assert.equal((await f.save(b,first.data.token)).status,409);await f.save(a,first.data.token);
 await f.hook(f.update(202,'watch '+url+' UK size 9 at or below £40 every 1 hour and alert me here',51201));
 const code=/confirm watch ([a-f0-9]{8})/.exec(f.sends.at(-1)!.text)![1];await f.hook(f.update(202,'confirm watch '+code,51202));
 const before=f.sends.length;await f.signed();assert.equal(f.sends.length,before);assert.match((await f.list(a))[0].news![0].title,/£80.00 GBP in stock/);
 const advance=async()=>{f.advance();await f.signed();};
 amount='49.99';available=false;await advance();assert.match((await f.list(a))[0].news![0].title,/unavailable.*last in-stock price £80.00/);
 available=true;backorder=true;await advance();backorder=false;await advance();assert.equal(f.sends.length,before);
 amount='70';await advance();amount='49';size='8';await advance();size='9';wrong=true;await advance();wrong=false;currency='USD';await advance();
 currency='GBP';region='US';await advance();region='GB';parent='9999';await advance();parent='4321';stale=true;await advance();
 assert.equal(f.sends.length,before);assert.match((await f.list(a))[0].news![0].title,/£70.00 GBP/);
 stale=false;amount='50.00';await advance();assert.equal(f.sends.length,before+1);assert.equal(f.sends.at(-1)!.chatId,'101');assert.match(f.sends.at(-1)!.text,/from £70.00 to £50.00 GBP/);assert.ok(f.sends.at(-1)!.text.includes(url));
 await f.signed();amount='48';await advance();assert.equal(f.sends.length,before+1);
 amount='60';await advance();amount='49';await advance();assert.equal((await f.list(a))[0].pending?.count,1);
 available=false;await advance();assert.equal((await f.list(a))[0].pending,null);
 await quiet(f,'03:00','04:00','Europe/London');await f.signed();assert.equal(f.sends.length,before+1);
 const held=(await f.list(a))[0];assert.equal((await f.api(b,{operation:'stop',id:held.id,version:held.version})).status,409);
});

test('a reviewed retail target changes only after confirmation and crossings use the new target',async t=>{
 const f=await priceReleaseFixture(t);await f.watch('12345');await f.signed();
 const reviewTarget=async(actor:string,target:string)=>{
  const [row]=await f.list(a);
  return f.api<WatchScheduleReview>(actor,{operation:'reviewSchedule',id:row.id,version:row.version,hours:row.hours,target});
 };
 const confirm=(token:string)=>f.api<StudentWatchView>(a,{operation:'confirmSchedule',confirmed:true,token});
 const reads=f.readCount(),messages=f.sends.length;
 assert.equal((await reviewTarget(a,'0')).status,400);assert.equal((await reviewTarget(a,'100000.00')).status,400);
 const ordinary=(await f.review(b)).data;await f.save(b,ordinary.token);const [ordinaryWatch]=await f.list(b);
 assert.equal((await f.api(b,{operation:'reviewSchedule',id:ordinaryWatch.id,version:ordinaryWatch.version,hours:6,target:'25'})).status,400);
 assert.equal(f.readCount(),reads);
 const first=(await reviewTarget(a,'90')).data;
 assert.equal(first.before.targetPence,5000);assert.equal(first.after.targetPence,9000);
 assert.equal((await f.api(b,{operation:'confirmSchedule',confirmed:true,token:first.token})).status,409);
 assert.equal(f.readCount(),reads);assert.equal(f.sends.length,messages);
 assert.equal((await confirm(first.token)).status,200);
 const stale=(await reviewTarget(a,'75')).data,competing=(await reviewTarget(a,'78')).data;
 assert.equal((await confirm(competing.token)).status,200);
 assert.equal((await confirm(stale.token)).status,409,'a later watch revision invalidates the older target review');
 assert.equal(f.readCount(),reads);assert.equal(f.sends.length,messages);
 f.advance(6*3600000);f.price('85');await f.signed();
 assert.equal(f.sends.length,messages,'moving the threshold above the saved baseline does not invent a crossing');
 const changed=(await reviewTarget(a,'75')).data;
 assert.equal(changed.before.targetPence,7800);assert.equal(changed.after.targetPence,7500);
 assert.equal((await confirm(changed.token)).status,200);assert.equal(f.readCount(),reads+1);
 f.advance(6*3600000);f.price('70');await f.signed();
 assert.equal(f.sends.length,messages+1);assert.equal(f.sends.at(-1)!.chatId,'101');
 assert.match(f.sends.at(-1)!.text,/from £85\.00 to £70\.00 GBP/);assert.match(f.sends.at(-1)!.text,/£75\.00/);
 const [sent]=await f.list(a),snoozed=await f.api<StudentWatchView>(a,{operation:'snooze',id:sent.id,version:sent.version,hours:24});
 const snoozeNext=snoozed.data.nextAt,scheduled=await f.api<WatchScheduleReview>(a,{operation:'reviewSchedule',id:snoozed.data.id,version:snoozed.data.version,hours:snoozed.data.hours,target:'68'});
 const snoozeEdit=await f.api<StudentWatchView>(a,{operation:'confirmSchedule',confirmed:true,token:scheduled.data.token});
 assert.equal(snoozeEdit.data.status,'snoozed');assert.equal(snoozeEdit.data.nextAt,snoozeNext);assert.equal(snoozeEdit.data.terms?.targetPence,6800);
 assert.equal(snoozeEdit.data.deliveryReceipt?.outcome,snoozed.data.deliveryReceipt?.outcome);assert.equal(f.readCount(),reads+2);
});

test('a target edit clears only the queued old-price alert and preserves the watch baseline',async t=>{
 const f=await priceReleaseFixture(t);await f.watch('12345');await f.signed();
 f.advance(6*3600000);f.price('49');await f.signed();
 const [queued]=await f.list(a);assert.equal(queued.pending?.count,1);assert.equal(f.sends.length,0);
 const reads=f.readCount(),queuedData=JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(queued.id)!.data)),draft=await f.api<WatchScheduleReview>(a,{operation:'reviewSchedule',id:queued.id,version:queued.version,hours:queued.hours,target:'45'});
 assert.equal(draft.status,200);assert.equal(f.readCount(),reads);
 const saved=await f.api<StudentWatchView>(a,{operation:'confirmSchedule',confirmed:true,token:draft.data.token});
 assert.equal(saved.status,200);assert.equal(saved.data.pending,null);assert.equal(saved.data.alert,'Price target changed · queued alert cleared');
 const savedData=JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(queued.id)!.data));
 assert.equal(savedData.baseline,queuedData.baseline);assert.equal(savedData.sourceHash,queuedData.sourceHash);assert.deepEqual(saved.data.deliveryReceipt,queued.deliveryReceipt);assert.equal(f.readCount(),reads);assert.equal(f.sends.length,0);
 f.advance(6*3600000);f.price('44');await f.signed();
 assert.equal(f.sends.length,1);assert.match(f.sends[0].text,/£45\.00/);assert.match(f.sends[0].text,/from £49\.00 to £44\.00 GBP/);
});

test('target review fences an in-flight check and preserves an accepted delivery receipt',async t=>{
 const f=await priceReleaseFixture(t);await f.watch('12345');await f.signed();
 let [row]=await f.list(a);const stale=(await f.api<WatchScheduleReview>(a,{operation:'reviewSchedule',id:row.id,version:row.version,hours:row.hours,target:'40'})).data;
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.after(async()=>{entered.resolve();await release.promise;});f.advance(6*3600000);f.price('39');
 const checking=f.signed();await entered.promise;
 assert.equal((await f.api(a,{operation:'confirmSchedule',confirmed:true,token:stale.token})).status,409);
 [row]=await f.list(a);assert.equal((await f.api(a,{operation:'reviewSchedule',id:row.id,version:row.version,hours:row.hours,target:'40'})).status,409);
 release.resolve();await checking;f.after(async()=>{});
 const [queued]=await f.list(a);assert.equal(queued.pending?.count,1);
 const deliveryEntered=Promise.withResolvers<void>(),deliveryRelease=Promise.withResolvers<void>();
 f.respond(async()=>{deliveryEntered.resolve();await deliveryRelease.promise;return Response.json({ok:true,result:{message_id:981,chat:{id:101,type:'private'}}});});
 f.advance(2*3600000);const delivery=f.signed();await deliveryEntered.promise;
 [row]=await f.list(a);assert.equal((await f.api(a,{operation:'reviewSchedule',id:row.id,version:row.version,hours:row.hours,target:'38'})).status,409);
 const paused=await f.api<StudentWatchView>(a,{operation:'pause',id:row.id,version:row.version});assert.equal(paused.data.status,'paused');
 const revise=await f.api<WatchScheduleReview>(a,{operation:'reviewSchedule',id:paused.data.id,version:paused.data.version,hours:paused.data.hours,target:'38'});
 assert.equal(revise.status,200);const changed=await f.api<StudentWatchView>(a,{operation:'confirmSchedule',confirmed:true,token:revise.data.token});
 assert.equal(changed.data.status,'paused');assert.equal(changed.data.deliveryReceipt?.outcome,'Uncertain');
 deliveryRelease.resolve();await delivery;await f.signed();[row]=await f.list(a);
 assert.equal(row.status,'paused');assert.equal(row.terms?.targetPence,3800);assert.equal(row.alert,'Sent · Telegram message 981');
 assert.equal(row.deliveryReceipt?.outcome,row.alert);assert.equal(f.sends.length,1);
});

test('Hoopsfix exact variant rejects bad identity and rechecks one quiet-held crossing',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);await quiet(f,'11:00','12:00','Europe/London');
 const original=globalThis.fetch,providerReads:string[]=[];
 let pence='4000',wrongParent=false;
 globalThis.fetch=async(target,init)=>{
  const address=String(target);
  if(address!==hoopsfixParent&&address!==hoopsfixChild)return original(target,init);
  assert.equal(init?.redirect,'manual');
  assert.equal(new Headers(init?.headers).get('cookie'),null);
  providerReads.push(address);
  return hoopsfixQuote(address,Date.now(),{pence,wrongParent});
 };
 const terms={operation:'review',source:'retail-price',url:hoopsfixXL,size:'XL',target:'35.00',region:'GB',currency:'GBP',hours:1,telegram:true};
 for(const change of [{size:'L'},{url:hoopsfixXL+'&currency=USD'},{url:hoopsfixXL.replace('hoopsfix.store','fake.hoopsfix.store')},{currency:'USD'}])
  assert.equal((await f.api(a,{...terms,...change})).status,400);
 assert.deepEqual(providerReads,[]);
 const first=await f.api<StudentWatchReview>(a,terms);
 assert.equal(first.status,200);
 assert.match(first.data.coverage,/Hoopsfix UK.*UK size XL.*£35.00 GBP/);
 assert.deepEqual(first.data.terms,{merchant:'hoopsfix',size:'XL',title:'Fixture Basketball Shorts',targetPence:3500,productId:'503',variantId:'508'});
 assert.deepEqual(providerReads,[hoopsfixParent,hoopsfixChild]);
 assert.equal((await f.save(b,first.data.token)).status,409);
 assert.equal((await f.save(a,first.data.token)).status,200);
 await f.signed();const [baseline]=await f.list(a);
 assert.equal(baseline.outcome,'Baseline saved');
 assert.equal(f.sends.length,0);
 f.advance();pence='3200';await f.signed();
 const [queued]=await f.list(a);
 assert.equal(queued.pending?.count,1);
 assert.equal(f.sends.length,0);
 f.advance();wrongParent=true;await f.signed();
 const [unavailable]=await f.list(a);
 assert.equal(unavailable.verifiedAt,queued.verifiedAt);
 assert.equal(unavailable.pending?.count,1);
 assert.equal(f.sends.length,0);
 wrongParent=false;
 f.advance(unavailable.pending!.releaseAt-Date.now());
 await f.signed();await f.signed();
 assert.deepEqual(f.sends.map(message=>message.chatId),['101']);
 assert.match(f.sends[0].text,/Hoopsfix UK price watch/);
 assert.match(f.sends[0].text,/£40.00 to £32.00 GBP · target £35.00/);
 assert.match(f.sends[0].text,/attribute_pa_size=xl/);
 assert.deepEqual(await f.list(b),[]);
 assert.deepEqual(providerReads,[hoopsfixParent,hoopsfixChild,hoopsfixChild,hoopsfixChild,hoopsfixChild,hoopsfixChild]);
});

test('private Telegram reviews one Hoopsfix size and gives an exact confirmation code',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);
 const original=globalThis.fetch,reads:string[]=[];
 globalThis.fetch=async(target,init)=>{
  const address=String(target);
  if(address!==hoopsfixParent&&address!==hoopsfixChild)return original(target,init);
  reads.push(address);
  return hoopsfixQuote(address,Date.now());
 };
 await f.hook(f.update(101,'watch '+hoopsfixXL+' every 1 hour',51341));
 assert.match(f.sends.at(-1)!.text,/with the size selected/);
 assert.deepEqual(reads,[]);
 await f.hook(f.update(101,'watch '+hoopsfixXL+' size xl at or below £35 every 1 hour and alert me here',51342));
 const message=f.sends.at(-1)!.text,code=/confirm watch ([a-f0-9]{8})/.exec(message)?.[1];
 assert.match(message,/Hoopsfix UK.*UK size XL.*£35.00 GBP/);
 assert.ok(code);
 assert.deepEqual(await f.list(a),[]);
 assert.deepEqual(reads,[hoopsfixParent,hoopsfixChild]);
 await f.hook(f.update(202,'confirm watch '+code,51343));
 assert.deepEqual(await f.list(b),[]);
 await f.hook(f.update(101,'confirm watch '+code,51344));
 const [watch]=await f.list(a);
 assert.equal(watch.terms?.variantId,'508');
 assert.equal(watch.telegram,true);
 assert.equal(watch.hours,1);
 assert.deepEqual(reads,[hoopsfixParent,hoopsfixChild]);
});

test('live SwiSh exact variant matches the alternate UK collection reader',{skip:process.env.ORON_VERIFY_STUDENT_PRICE!=='1'},async()=>{
 const {retailVariants,readSwishVariant}=await import('../lib/oron/retail-variants.ts');
 const result=await retailVariants('Find Nike basketball shoes UK 9 under £80'),item=result?.reply.sources[0];assert.ok(item);
 const q=await readSwishVariant(item.url,'9',fetch,Date.now());assert.equal(q.available,true);assert.equal(q.title+' · UK 9',item.title);
 assert.ok(result!.reply.sections[0].items.includes(q.title+' · UK 9 · £'+(q.pence/100).toFixed(2)+' GBP'));
 console.log('Verified independent SwiSh UK variant',item.url,q.productId,q.pence,new Date(q.observed).toISOString());
});

test('enrolled students independently review the pinned WordPress publisher and receive only original new public posts',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);await quiet(f,'10:00','12:00','Europe/London');
 const origin='https://terrytao.wordpress.com',home=origin+'/';
 const review=(actor:string,input?:string)=>f.api<StudentWatchReview>(actor,{operation:'review',source:'wordpress-posts',url:input,hours:1,telegram:true});
 for(const bad of ['https://another.wordpress.com/posts/1',home+'?preview=true',origin+'.example/'])assert.equal((await review(a,bad)).status,400);
 assert.equal((await review(a,origin)).data.url,home);
 const pending=await review(a);assert.equal(pending.status,200);assert.equal(pending.data.url,home);assert.match(pending.data.coverage,/latest 20/);
 assert.equal((await f.save(b,pending.data.token)).status,409);await f.save(a,pending.data.token);
 await f.hook(f.update(202,"watch Terence Tao's blog every 1 hour and alert me here",50001));
 const code=/confirm watch ([a-f0-9]{8})/.exec(f.sends.at(-1)!.text)![1];await f.hook(f.update(202,'confirm watch '+code,50002));
 const before=f.sends.length,base=globalThis.fetch;let siteId=817149,canonical=origin,error=false,redirect=false;
 const make=(ID:number,title:string,ageMs:number)=>({site_ID:817149,ID,title,URL:home+'post-'+ID,date:new Date(Date.now()-ageMs).toISOString(),type:'post',password:'',status:'publish'});
 const initial=make(1,'Earlier lecture',60_000);let posts=[initial];const reads:string[]=[];
 globalThis.fetch=async(input,init)=>{
  const address=new URL(String(input));if(address.hostname!=='public-api.wordpress.com')return base(input,init);
  assert.equal(init?.credentials,'omit');assert.equal(init?.redirect,'manual');assert.deepEqual([...new Headers(init?.headers).keys()],['accept']);reads.push(address.pathname);
  if(redirect)return new Response(null,{status:302,headers:{location:'https://other.example/'}});
  if(address.pathname==='/rest/v1.1/sites/terrytao.wordpress.com')return Response.json({ID:siteId,name:"What's new",URL:canonical});
  assert.equal(address.pathname,'/rest/v1.1/sites/817149/posts/');assert.equal(address.searchParams.get('number'),'20');
  return error?new Response(null,{status:503}):Response.json({posts});
 };
 await f.signed();assert.equal(f.sends.length,before);assert.equal((await f.list(a))[0].outcome,'Baseline saved');
 f.advance();posts=[{...initial,title:'Edited historical lecture'},make(2,'New number theory lecture',60_000),make(3,'Backdated lecture',90*60_000),{...make(4,'Private draft',12_000),status:'draft'}];
 await f.signed();const held=(await f.list(a))[0];assert.equal(held.pending?.count,1);
 const news=(await f.list(b))[0].news!;assert.deepEqual(news.map(x=>[x.kind,x.id,x.url]),[['Posted','817149/2',home+'post-2']]);
 assert.equal(f.sends.at(-1)!.chatId,'202');assert.match(f.sends.at(-1)!.text,/New number theory lecture/);assert.doesNotMatch(f.sends.at(-1)!.text,/Edited|Backdated|Private/);
 assert.equal((await f.api(b,{operation:'stop',id:held.id,version:held.version})).status,409);
 await quiet(f,'00:00','06:00','Europe/London');await f.signed();assert.equal(f.sends.at(-1)!.chatId,'101');
 const delivered=f.sends.length;f.advance();siteId=777;await f.signed();assert.match((await f.list(a))[0].outcome,/unavailable/);
 assert.equal((await f.list(a))[0].news![0].id,'817149/2');siteId=817149;canonical='https://renamed.wordpress.com';
 f.advance();await f.signed();assert.match((await f.list(a))[0].outcome,/unavailable/);assert.equal(f.sends.length,delivered);
 canonical=origin;error=true;f.advance();await f.signed();assert.match((await f.list(a))[0].outcome,/unavailable/);
 error=false;redirect=true;f.advance();await f.signed();assert.match((await f.list(a))[0].outcome,/unavailable/);assert.equal((await f.list(a))[0].news![0].id,'817149/2');assert.equal(f.sends.length,delivered);
 redirect=false;f.allow([a]);f.advance();posts=[{...posts[1],title:'Edited again'},make(5,'Recovery lecture',90*60_000)];await f.signed();
 assert.equal(f.sends.length,delivered+1);assert.equal(f.sends.at(-1)!.chatId,'101');assert.match(f.sends.at(-1)!.text,/Recovery lecture/);assert.equal((await f.api(b)).status,404);
 assert.deepEqual(new Set(reads),new Set(['/rest/v1.1/sites/terrytao.wordpress.com','/rest/v1.1/sites/817149/posts/']));
});

test('Google News query review keeps dated RSS evidence, publisher attribution and deduplicated result links',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(b,202);await quiet(f,'21:00','22:00');
 const query='Blackpink concert London',feed='https://news.google.com/rss/search?q=Blackpink+concert+London&hl=en-GB&gl=GB&ceid=GB%3Aen';
 const story='https://news.google.com/rss/articles/CBMiFixtureStory';
 const sourceFetch=globalThis.fetch,reads:string[]=[];
 const item=(id:string,title:string,published:number|null,link=story,publisher='Fixture Music Desk')=>`<item><guid>${id}</guid><title>${title}</title><link>${link}</link>${published===null?'':'<pubDate>'+new Date(published).toUTCString()+'</pubDate>'}<source url="https://fixture.example/article">${publisher}</source></item>`;
 const old=item('old','Older concert listing',Date.now()-60_000,story.replace('CBMiFixtureStory','CBMiOld'));
 let status=200,body=`<rss version="2.0"><channel><title>Google News</title>${old}</channel></rss>`;
 globalThis.fetch=async(input,init)=>{
  if(String(input)!==feed)return sourceFetch(input,init);
  reads.push(String(input));assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');
  assert.equal(new Headers(init?.headers).has('authorization'),false);assert.equal(new Headers(init?.headers).has('cookie'),false);
  return new Response(status===200?body:null,{status,headers:{'content-type':'application/rss+xml'}});
 };
 const proposal={operation:'review',source:'google-news',query,hours:1,telegram:true};
 for(const invalid of [{...proposal,url:feed},{...proposal,query:'https://evil.example/'}])assert.equal((await f.api(a,invalid)).status,400);
 const draft=await f.api<StudentWatchReview>(b,proposal);
 assert.equal(draft.status,200);assert.equal(draft.data.source,'google-news');assert.equal(draft.data.query,query);assert.equal(draft.data.url,feed);
 assert.match(draft.data.coverage,/Google News/);assert.match(draft.data.coverage,/first successful/i);assert.deepEqual(reads,[]);
 assert.equal((await f.save(a,draft.data.token)).status,409);
 await f.hook(f.update(202,'watch Google News for Blackpink concert London every 6 hours and alert me here',53001));
 assert.match(f.sends.at(-1)!.text,/Google News/);assert.match(f.sends.at(-1)!.text,/indexed|incomplete/i);
 const code=/confirm watch ([a-f0-9]{8})/.exec(f.sends.at(-1)!.text)?.[1];assert.ok(code);
 await f.hook(f.update(202,'confirm watch '+code,53002));
 assert.deepEqual((await f.list(b)).map(row=>[row.source,row.query,row.url]),[['google-news',query,feed]]);assert.deepEqual(await f.list(a),[]);
 const started=f.sends.length;f.advance(60_000);await f.signed();assert.equal((await f.list(b))[0].outcome,'Baseline saved');assert.equal(f.sends.length,started);
 f.advance(6*3600_000);const fresh=item('new-guid','Blackpink announce London show',Date.now()-1_000,story+'?oc=5&amp;hl=en-GB');
 body=`<rss version="2.0"><channel><title>Google News</title>${fresh}${old}</channel></rss>`;await f.signed();
 const saved=(await f.list(b))[0];assert.deepEqual(saved.news?.map(x=>[x.kind,x.url,x.title]),[['Posted',story,'Blackpink announce London show']],JSON.stringify({outcome:saved.outcome,failureReason:saved.failureReason,checkedAt:saved.checkedAt,nextAt:saved.nextAt,now:Date.now(),reads}));
 assert.match(f.sends.at(-1)!.text,/Google News · 1 result/);assert.match(f.sends.at(-1)!.text,/Fixture Music Desk/);assert.match(f.sends.at(-1)!.text,/Blackpink announce London show/);assert.match(f.sends.at(-1)!.text,/2026/);assert.ok(f.sends.at(-1)!.text.includes(story));assert.doesNotMatch(f.sends.at(-1)!.text,/oc=5|fixture\.example/);
 const sent=f.sends.length;f.advance(6*3600_000);body=`<rss version="2.0"><channel><title>Google News</title>${item('replacement-guid','Edited headline',Date.now()-1_000,story+'?oc=6&amp;hl=en-GB')}${old}</channel></rss>`;await f.signed();
 assert.equal((await f.list(b))[0].outcome,'No change');assert.equal(f.sends.length,sent);
 f.advance(6*3600_000);status=503;await f.signed();assert.match((await f.list(b))[0].outcome,/unavailable/i);assert.equal(f.sends.length,sent);
 assert.deepEqual(reads,Array(4).fill(feed));
});

test('TechCrunch headlines use one exact public feed, an independent baseline and a single private delivery',async t=>{
 const f=await setup(t);
 f.allow([a,b]);await f.link(a,101);await f.link(b,202);await quiet(f,'21:00','22:00');
 const feed='https://techcrunch.com/feed/',story='https://techcrunch.com/2026/11/25/student-startups/';
 const source=globalThis.fetch,reads:string[]=[];
 const item=(id:string,title:string,published:number|null,link=story)=>`<item><guid>${id}</guid><title>${title}</title><link>${link}</link>${published===null?'':'<pubDate>'+new Date(published).toUTCString()+'</pubDate>'}</item>`;
 const first=item('older','Earlier edition',Date.now()-60_000,story.replace('student-startups','earlier-edition'));
 let response=()=>new Response(`<rss version="2.0"><channel><title>TechCrunch</title>${first}</channel></rss>`,{headers:{'content-type':'application/rss+xml'}});
 globalThis.fetch=async(input,init)=>{
  if(String(input)!==feed)return source(input,init);
  reads.push(String(input));assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');
  assert.equal(new Headers(init?.headers).has('authorization'),false);assert.equal(new Headers(init?.headers).has('cookie'),false);
  return response();
 };
 const request={operation:'review',source:'techcrunch-news',hours:1,telegram:true};
 for(const invalid of [feed+'?edition=other','https://techcrunch.com.example/feed/',story])
  assert.equal((await f.api(a,{...request,url:invalid})).status,400);
 const draft=await f.api<StudentWatchReview>(a,request);
 assert.equal(draft.status,200);assert.equal(draft.data.url,feed);assert.equal(draft.data.source,'techcrunch-news');
 assert.equal((await f.save(b,draft.data.token)).status,409);
 assert.equal((await f.save(a,draft.data.token)).status,200);
 await f.hook(f.update(202,'watch '+feed+' every 1 hour and alert me here',53000));
 assert.match(f.sends.at(-1)!.text,/TechCrunch.{0,30}official RSS/);
 assert.deepEqual(await f.list(b),[]);
 await f.hook(f.update(202,'watch TechCrunch every 1 hour and alert me here',53001));
 const code=/confirm watch ([a-f0-9]{8})/.exec(f.sends.at(-1)!.text)?.[1];assert.ok(code);
 await f.hook(f.update(202,'confirm watch '+code,53002));
 assert.deepEqual((await f.list(b)).map(row=>[row.source,row.url]),[['techcrunch-news',feed]]);
 assert.deepEqual(reads,[]);
 const start=f.sends.length;
 f.advance(60_000);await f.signed();
 assert.deepEqual([(await f.list(a))[0].outcome,(await f.list(b))[0].outcome],['Baseline saved','Baseline saved']);
 assert.equal(f.sends.length,start);
 const held=(await f.list(b))[0];
 assert.equal((await f.api(a,{operation:'pause',id:held.id,version:held.version})).status,409);
 assert.equal((await f.api(b,{operation:'pause',id:held.id,version:held.version})).status,200);
 const publish=Date.now()+60_000;
 f.advance();
 const fresh=item('new-edition','Student startups to watch',publish,story+'?utm_source=feed');
 const backfilled=item('legacy','An archived older story',publish-120_000,story.replace('student-startups','archived'));
 const undated=item('unconfirmed','An undated article',null,story.replace('student-startups','undated'));
 response=()=>new Response(`<rss version="2.0"><channel><title>TechCrunch</title>${fresh}${first}${backfilled}${undated}</channel></rss>`,{headers:{'content-type':'application/rss+xml'}});
 await f.signed();await f.signed();
 const [row]=await f.list(a);
 assert.deepEqual(row.news?.map(({kind,url,title})=>[kind,url,title]),[['Posted',story,'Student startups to watch']]);
 assert.deepEqual(f.sends.slice(start).map(n=>n.chatId),['101']);
 assert.match(f.sends.at(-1)!.text,/Student startups to watch/);assert.ok(f.sends.at(-1)!.text.includes(story+'\n')||f.sends.at(-1)!.text.endsWith(story));
 assert.doesNotMatch(f.sends.at(-1)!.text,/utm_source|archived older|undated article/);
 f.advance();
 response=()=>new Response(`<rss version="2.0"><channel><title>TechCrunch</title>${item('replacement-guid','Edited title',Date.now()-1000,story+'?utm_medium=feed')}${first}</channel></rss>`,{headers:{'content-type':'application/rss+xml'}});
 await f.signed();
 const [deduped]=await f.list(a);
 assert.equal(deduped.outcome,'No change');assert.equal(f.sends.length,start+1);
 f.advance();
 response=()=>new Response(null,{status:302,headers:{location:'https://source-redirect.invalid/'}});
 await f.signed();
 const [failed]=await f.list(a);
 assert.equal(failed.verifiedAt,deduped.verifiedAt);assert.match(failed.outcome,/previous baseline retained/);
 assert.equal(f.sends.length,start+1);assert.deepEqual(reads,Array(5).fill(feed));
});

test('a selected WordPress feed sticks to its confirmed publisher in the workspace, Telegram and scheduler',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);await quiet(f,'10:00','12:00','Europe/London');
 const home='https://study-notes.wordpress.com/',feed=home+'feed/',title='Study notes from the library',siteId=331267;
 const makePost=(ID:number,title:string)=>({site_ID:siteId,ID,title,URL:home+'post-'+ID,date:new Date(Date.now()-1_000).toISOString(),type:'post',password:'',status:'publish'});
 let canonical='https://renamed.wordpress.com/',posts=[makePost(1,'Earlier notes')];
 const requests:string[]=[],sourceFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const address=new URL(String(input));if(address.hostname!=='public-api.wordpress.com')return sourceFetch(input,init);
  assert.equal(init?.credentials,'omit');assert.equal(init?.redirect,'manual');assert.deepEqual([...new Headers(init?.headers).keys()],['accept']);
  requests.push(address.pathname);
  if(address.pathname==='/rest/v1.1/sites/study-notes.wordpress.com')return Response.json({ID:siteId,name:title,URL:canonical});
  assert.equal(address.pathname,'/rest/v1.1/sites/'+siteId+'/posts/');assert.equal(address.searchParams.get('number'),'20');
  return Response.json({posts});
 };
 const input={operation:'review',source:'wordpress-posts',url:feed,hours:1,telegram:true};
 assert.equal((await f.api(a,{...input,blog:{siteId,title}})).status,400);
 assert.equal(requests.length,0);
 assert.equal((await f.api(a,input)).status,409);
 assert.deepEqual(requests,['/rest/v1.1/sites/study-notes.wordpress.com']);
 canonical=home;
 const review=await f.api<StudentWatchReview>(a,input);
 assert.equal(review.status,200);assert.equal(review.data.url,home);assert.deepEqual(review.data.blog,{siteId,title});
 assert.equal((await f.save(b,review.data.token)).status,409);assert.deepEqual(await f.list(b),[]);
 assert.deepEqual((await f.save(a,review.data.token)).data.blog,{siteId,title});
 await f.hook(f.update(202,'watch '+feed+' every 1 hour and alert me here',52001));
 const prompt=f.sends.at(-1)!.text;
 assert.ok(prompt.includes(home));
 const code=/confirm watch ([a-f0-9]{8})/.exec(prompt)?.[1];assert.ok(code);
 await f.hook(f.update(202,'confirm watch '+code,52002));
 assert.deepEqual((await f.list(b)).map(row=>[row.url,row.blog]),[[home,{siteId,title}]]);
 const start=f.sends.length;
 f.advance(60_000);await f.signed();
 assert.equal(f.sends.length,start);
 assert.equal((await f.list(a))[0].outcome,'Baseline saved');assert.equal((await f.list(b))[0].outcome,'Baseline saved');
 f.advance();posts=[...posts,makePost(2,'New notes on study spaces')];await f.signed();
 const held=(await f.list(a))[0];assert.equal(held.pending?.count,1);
 assert.deepEqual(f.sends.slice(start).map(x=>x.chatId),['202']);
 assert.match(f.sends.at(-1)!.text,/New notes on study spaces/);assert.ok(f.sends.at(-1)!.text.includes(home+'post-2'));
 assert.equal((await f.api(b,{operation:'stop',id:held.id,version:held.version})).status,409);
 const reads=requests.length;
 f.advance(59*60_000);canonical='https://renamed.wordpress.com/';await f.signed();
 const [unverified]=await f.list(a);
 assert.equal(unverified.pending,null);assert.equal(unverified.alert,'Publisher changed; pending alert cleared');
 assert.deepEqual(requests.slice(reads),['/rest/v1.1/sites/study-notes.wordpress.com']);
 canonical=home;
 f.advance();await f.signed();await f.signed();
 assert.deepEqual(f.sends.slice(start).map(x=>x.chatId),['202']);
 assert.deepEqual((await f.list(a))[0].blog,{siteId,title});
});

test('the pilot WordPress blog matches its numeric site and an independent published post endpoint',{skip:process.env.ORON_VERIFY_STUDENT_WORDPRESS!=='1'},async()=>{
 const {readWordPressPosts}=await import('../lib/oron/wordpress-posts.ts');
 const origin='https://terrytao.wordpress.com',snapshot=await readWordPressPosts('wpcom:terrytao',fetch,817149,origin);
 assert.equal(snapshot.feedUrl,origin+'/');assert.equal(snapshot.siteId,817149);assert.ok(snapshot.items.length>0);
 const post=snapshot.items[0],id=post.id.split('/')[1],url='https://public-api.wordpress.com/rest/v1.1/sites/817149/posts/'+id+'?fields=ID,site_ID,date,URL,status,type,password';
 const r=await fetch(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(9000)});assert.equal(r.status,200);
 const single=await r.json() as {ID:number;site_ID:number;date:string;URL:string;status:string;type:string;password:string};
 assert.equal(single.site_ID+'/'+single.ID,post.id);assert.equal(single.URL,post.url);assert.equal(new Date(single.date).toISOString(),post.publishedAt);assert.deepEqual([single.status,single.type,single.password],['publish','post','']);
 console.log('Verified public WordPress publisher/post',post.id,post.title,post.publishedAt,post.url);
});

test('two students select independent Tube lines and only status transitions reach each permitted recipient',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);await quiet(f,'10:00','12:00','Europe/London');
 const open=(actor:string,line:string,hours=5/60)=>f.api<StudentWatchReview>(actor,{operation:'review',source:'tfl-line',url:line,hours,telegram:true});
 for(const bad of ['Oxford Circus','Victoria or Central','https://api.tfl.gov.uk/Line/victoria/Arrivals','victoria?branch=private'])assert.equal((await open(a,bad)).status,400);
 assert.equal((await open(a,'Victoria',0.1)).status,400);
 const review=await open(a,'Victoria');assert.equal(review.status,200);assert.match(review.data.coverage,/Powered by TfL Open Data/);
 assert.equal(review.data.url,'https://api.tfl.gov.uk/Line/victoria/Status');
 assert.equal((await f.save(b,review.data.token)).status,409);await f.save(a,review.data.token);
 const propose=async(id:number)=>{await f.hook(f.update(202,'Watch TfL Central line status every 15 minutes and alert me here',id));return /confirm watch ([a-f0-9]{8})/.exec(f.sends.at(-1)!.text)![1];};
 const no=await propose(49101);await f.hook(f.update(202,'cancel watch '+no,49102));assert.deepEqual(await f.list(b),[]);
 const yes=await propose(49103);await f.hook(f.update(202,'confirm watch '+yes,49104));
 const before=f.sends.length,base=globalThis.fetch;
 let victoria=[[10,'Good Service']],central=[[10,'Good Service']],fail=false,stale=false,wrong=false,redirect=false;let revision=0;
 const reads:string[]=[];
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));if(url.hostname!=='api.tfl.gov.uk')return base(input,init);
  reads.push(url.href);assert.equal(url.search,'');assert.match(url.pathname,/^\/Line\/(victoria|central)\/Status$/);
  assert.equal(init?.credentials,'omit');assert.equal(init?.redirect,'manual');assert.deepEqual([...new Headers(init?.headers).keys()].sort(),['accept','user-agent']);
  const line=url.pathname.split('/')[2];
  if(fail&&line==='victoria')return new Response(null,{status:503});
  if(redirect&&line==='victoria')return new Response(null,{status:302,headers:{location:'https://other.example/'}});
  const statuses=(line==='victoria'?victoria:central).map(([code,text])=>({statusSeverity:code,statusSeverityDescription:text,validityPeriods:[],reason:'Changed message '+revision,timeToStation:60-revision}));
  const future={statusSeverity:4,statusSeverityDescription:'Planned Closure',validityPeriods:[{fromDate:'2027-01-01T00:00:00Z',toDate:'2027-01-02T00:00:00Z',isNow:true}]};
  const id=wrong&&line==='victoria'?'bakerloo':line;
  return Response.json([{id,name:line==='central'?'Central':'Victoria',modeName:'tube',lineStatuses:[...statuses,future]}],{headers:{date:new Date(Date.now()).toUTCString(),age:stale&&line==='victoria'?'720':'0'}});
 };
 await f.signed();assert.equal(f.sends.length,before);
 assert.equal((await f.list(a))[0].news?.[0].title,'Victoria line · Good Service');assert.equal((await f.list(b))[0].news?.[0].title,'Central line · Good Service');
 for(const mode of ['fail','stale','wrong','redirect']){
  f.advance(5*60_000);fail=mode==='fail';stale=mode==='stale';wrong=mode==='wrong';redirect=mode==='redirect';await f.signed();
  assert.match((await f.list(a))[0].outcome,/unavailable/);assert.equal((await f.list(a))[0].news?.[0].title,'Victoria line · Good Service');
 }
 fail=false;stale=false;wrong=false;redirect=false;victoria=[[9,'Minor Delays']];central=[[6,'Severe Delays']];
 f.advance(15*60_000);await f.signed();const held=(await f.list(a))[0];assert.equal(held.pending?.count,1);assert.equal(held.pending?.zone,'Europe/London');
 assert.equal(f.sends.length,before+1);assert.equal(f.sends.at(-1)!.chatId,'202');assert.match(f.sends.at(-1)!.text,/Central line · Good Service → Severe Delays/);
 assert.equal((await f.api(b,{operation:'stop',id:held.id,version:held.version})).status,409);
 revision++;f.advance(5*60_000);await f.signed();assert.equal((await f.list(a))[0].pending?.count,1);
 victoria=[[6,'Severe Delays'],[3,'Part Suspended']];f.advance(5*60_000);await f.signed();assert.equal((await f.list(a))[0].pending?.count,2);
 victoria.reverse();revision++;f.advance(5*60_000);await f.signed();assert.equal((await f.list(a))[0].pending?.count,2);
 await quiet(f,'00:00','06:00','Europe/London');await f.signed();assert.equal(f.sends.length,before+2);
 assert.equal(f.sends.at(-1)!.chatId,'101');assert.match(f.sends.at(-1)!.text,/Victoria line · Minor Delays → Part Suspended, Severe Delays/);
 assert.match(f.sends.at(-1)!.text,/Powered by TfL Open Data/);assert.doesNotMatch(f.sends.at(-1)!.text,/Central|Changed message|arrival/);
 victoria=[[10,'Good Service']];f.advance(5*60_000);await f.signed();assert.match(f.sends.at(-1)!.text,/Part Suspended, Severe Delays → Good Service/);
 const r=(await f.list(a))[0];assert.equal((await f.api(a,{operation:'stop',id:r.id,version:r.version})).status,200);
 const previous=f.sends.length;f.advance(15*60_000);await f.signed();assert.equal(f.sends.length,previous);assert.ok(reads.every(url=>url.endsWith('/Status')));
});

test('TfL active intervals follow the clock, distinguish scheduled closure, and reject conflicting or obsolete snapshots',async()=>{
 const {readTubeStatus}=await import('../lib/oron/student-tube-status.ts');
 const now=Date.parse('2026-11-26T05:00:00Z');
 const status={statusSeverity:20,statusSeverityDescription:'Service Closed',validityPeriods:[{fromDate:'2026-11-26T00:25:40Z',toDate:'2026-11-26T07:21:04Z',isNow:false}]};
 const read=(rows:unknown[],age='30',date=new Date(now).toUTCString())=>readTubeStatus('waterloo-city',now,async()=>Response.json([{id:'waterloo-city',name:'Waterloo & City',modeName:'tube',lineStatuses:rows}],{headers:{date,age}}));
 const cachedForecast={...status,validityPeriods:[{fromDate:'2026-11-26T04:59:50Z',toDate:'2026-11-26T05:30:00Z'}]};
 await assert.rejects(read([cachedForecast],'30'));assert.deepEqual((await read([cachedForecast],'0')).codes,[20]);
 const verified=await read([status,status]);assert.deepEqual(verified.codes,[20]);assert.equal(verified.observed,now-30_000);
 for(const rows of [[],[{...status,lineId:'victoria'}],[{...status,statusSeverity:1}],[{...status,validityPeriods:[{fromDate:'bad',toDate:'bad'}]}],[status,{statusSeverity:10,statusSeverityDescription:'Good Service',validityPeriods:[]}]])await assert.rejects(read(rows));
 await assert.rejects(read([status],'301'));await assert.rejects(read([status],'0','Thu, 26 Nov 2026 00:00:00 GMT'));
});

test('actual current Tube line status matches TfL network listing',{skip:process.env.ORON_VERIFY_TFL_LINE!=='1'},async()=>{
 const {readTubeStatus}=await import('../lib/oron/student-tube-status.ts');
 const now=Date.now(),s=await readTubeStatus('waterloo-city',now);
 const res=await fetch('https://api.tfl.gov.uk/Line/Mode/tube/Status',{headers:{Accept:'application/json','User-Agent':'Oron public status monitor'},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(9000)});
 assert.equal(res.status,200);const lines=await res.json() as {id:string;name:string;lineStatuses:{statusSeverity:number;statusSeverityDescription:string}[]}[];
 const line=lines.find(x=>x.id==='waterloo-city');assert.ok(line);assert.ok(s.codes.every(c=>line.lineStatuses.some(x=>x.statusSeverity===c)));
 console.log('Verified official no-key TfL state',line.name,s.codes.map(c=>line.lineStatuses.find(x=>x.statusSeverity===c)!.statusSeverityDescription).join(', '),new Date(s.observed).toISOString());
});

test('student YouTube push waits for verification, retains first arrival and delivers per student after signed channel notifications',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);await quiet(f,'11:00','18:00','Europe/Paris');
 const envRecord=env as unknown as Record<string,unknown>,previousOrigin=envRecord.SITE_ORIGIN,previousKey=envRecord.YOUTUBE_DATA_API_KEY,previousFetch=globalThis.fetch;
 const subscriptions=new Map<string,ReturnType<typeof youtubePushSubscribeRequest>>();let subscribeCount=0;
 Object.assign(env,{SITE_ORIGIN:'https://student-fixture.chatgpt.site',YOUTUBE_DATA_API_KEY:undefined});
 // setup owns fetch teardown. Restoring its temporary mock after f.close leaks it to the next test.
 t.after(()=>{Object.assign(env,{SITE_ORIGIN:previousOrigin,YOUTUBE_DATA_API_KEY:previousKey});});
 globalThis.fetch=(async(input,init)=>{
  if(String(input)==='https://pubsubhubbub.appspot.com/'&&init?.method==='POST'){
   const subscription=youtubePushSubscribeRequest(init.body as BodyInit);subscriptions.set(subscription.topic,subscription);if(subscription.mode==='subscribe')subscribeCount++;return new Response(null,{status:202});
  }
  return previousFetch(input,init);
 }) as typeof fetch;
 const {atomChannel,otherAtomChannel}=await import('./youtube-atom-fixture.ts');
 const home=(channel:string)=>'https://www.youtube.com/channel/'+channel;
 const open=(actor:string,address:string)=>f.api<StudentWatchReview>(actor,{operation:'review',source:'youtube-uploads',url:address,hours:1,telegram:true});
 for(const bad of ['@creator','https://www.youtube.com/@creator',home(atomChannel)+'?state=secret','https://evil.example/channel/'+atomChannel,'https://www.youtube.com/private/../channel/'+atomChannel,'http://www.youtube.com/channel/'+atomChannel])assert.equal((await open(a,bad)).status,400);
 assert.equal((await f.review(a,home(atomChannel))).status,400,'generic public page watch keeps its host restrictions');
 const ia=await open(a,atomChannel);
 assert.equal(ia.data.url,home(atomChannel));assert.match(ia.data.coverage,/YouTube push/);assert.equal((await f.save(b,ia.data.token)).status,409);
 const say=async(chat:number,msg:string,id:number)=>{await f.hook(f.update(chat,msg,id));return f.sends.at(-1)!.text;};
 const phrase='Watch YouTube channel '+home(otherAtomChannel)+' for new uploads every 1 hour and alert me here';
 const proposal=await say(202,phrase,48001),code=/confirm watch ([a-z0-9]{8})/.exec(proposal)![1];
 assert.match(proposal,/https:\/\/www\.youtube\.com\/channel\/UC[A-Za-z0-9_-]{22}/);assert.match(proposal,/verify the push subscription/);
 assert.match(await say(101,'confirm watch '+code,48002),/unavailable/);
 assert.match(await say(202,'cancel watch '+code,48003),/cancelled/);assert.deepEqual(await f.list(b),[]);
 const nextCode=/confirm watch ([a-z0-9]{8})/.exec(await say(202,phrase,48004))![1];
 assert.match(await say(202,'confirm watch '+nextCode,48005),/Watching/);
 assert.equal((await f.save(a,ia.data.token)).status,200);assert.equal((await f.save(a,(await open(a,home(atomChannel))).data.token)).status,409);
 assert.equal(ia.data.youtubeMode,'push');
 const {seal,unseal}=await import('../lib/oron/store.ts'),{studentWorkspaceScope}=await import('../lib/oron/student-workspace.ts');
 const {uploadFingerprint}=await import('../lib/oron/youtube-uploads.ts');
 const [legacyA]=await f.list(a),scopeA=await studentWorkspaceScope(owner,a),contextA=scopeA+':public-watch'+legacyA.id;
 const storedA=JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(legacyA.id)!.data)),savedA=JSON.parse(await unseal(storedA.config,contextA)) as Record<string,unknown>;
 assert.equal(savedA.youtubeMode,'push','confirmation must persist the signed transport choice');
 delete savedA.youtubeMode;
 storedA.config=await seal(JSON.stringify(savedA),contextA);
 storedA.baseline=await seal(JSON.stringify({asOf:Date.now()-86400000,seen:[await uploadFingerprint('abcdefgh001')]}),contextA+':news-baseline');
 f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(storedA),legacyA.id);

 const before=f.sends.length;
 await f.signed();assert.equal(subscriptions.size,2);
 const pinnedA=JSON.parse(await unseal(JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(legacyA.id)!.data)).config,contextA)) as Record<string,unknown>;
 assert.equal(pinnedA.youtubeMode,'push','a saved legacy channel watch should migrate once and pin push');
 Object.assign(env,{YOUTUBE_DATA_API_KEY:'fixture-key-added-after-review'});
 const find=(channel:string)=>subscriptions.get('https://www.youtube.com/xml/feeds/videos.xml?channel_id='+channel)!;
 const callbackToken=(channel:string)=>new URL(find(channel).callback).pathname.split('/').at(-1)!;
 const activate=async(channel:string)=>{
  const sub=find(channel);assert.equal(sub.mode,'subscribe');assert.ok(sub.secret);assert.equal(sub.leaseSeconds,604800);
  const response=await youtubeWebSubCallback(youtubePushChallengeRequest({callback:sub.callback,topic:sub.topic,mode:'subscribe',leaseSeconds:sub.leaseSeconds!,challenge:'fixture-challenge-'+channel}),channel,callbackToken(channel),Date.now());
  assert.equal(response.status,200);
 };
 await activate(atomChannel);await activate(otherAtomChannel);
 const upload=async(channel:string,entries:string[],xmlChannel=channel,signatureSecret=find(channel).secret!)=>{
  const request=youtubePushUploadRequest({callback:find(channel).callback,secret:signatureSecret,xml:youtubePushAtom(xmlChannel,entries,Date.now())});
  return youtubeWebSubCallback(request,channel,callbackToken(channel),Date.now());
 };
 f.advance(60001);const firstPublished=new Date(Date.now()-1000).toISOString();
 assert.equal((await upload(atomChannel,[youtubePushAtomEntry(atomChannel,{id:'abcdefgh001',title:'Previously seen upload',published:firstPublished}),youtubePushAtomEntry(atomChannel,{id:'abcdefgh002',title:'A early upload',published:firstPublished})])).status,204);
 await f.signed();
 let rowA=(await f.list(a))[0],rowB=(await f.list(b))[0];
 assert.equal(rowA.outcome,'New channel uploads');assert.equal(rowA.pending?.count,1);assert.match(rowA.news?.[0]?.title??'',/A early upload/);
 assert.equal(rowB.outcome,'Baseline saved');assert.equal(f.sends.length,before);

 f.advance();const bPublished=new Date(Date.now()-1000).toISOString();
 assert.equal((await upload(otherAtomChannel,[youtubePushAtomEntry(otherAtomChannel,{id:'xyzdefgh001',title:'B new lecture',published:bPublished})])).status,204);
 await f.signed();assert.equal(f.sends.length,before+1);assert.equal(f.sends.at(-1)!.chatId,'202');
 assert.match(f.sends.at(-1)!.text,/B new lecture/);assert.match(f.sends.at(-1)!.text,/Uploaded 2026-11-25 11:00 UTC/);assert.match(f.sends.at(-1)!.text,/watch\?v=xyzdefgh001/);

 f.advance();const aPublished=new Date(Date.now()-1000).toISOString();
 assert.equal((await upload(atomChannel,[
  youtubePushAtomEntry(atomChannel,{id:'abcdefgh003',title:'A new lecture',published:aPublished}),
  youtubePushAtomEntry(atomChannel,{id:'abcdefgh004',title:'Old resurfaced video',published:'2026-11-20T13:04:05Z'}),
  youtubePushAtomEntry(atomChannel,{id:'abcdefgh001',title:'Edited historic title',published:firstPublished,updated:aPublished}),
 ])).status,204);
 const wrongChannel=await upload(atomChannel,[youtubePushAtomEntry(otherAtomChannel,{id:'abcdefgh005',title:'Off-channel'})],otherAtomChannel);
 assert.equal(wrongChannel.status,400);
 const forged=youtubePushUploadRequest({callback:find(atomChannel).callback,secret:'wrong-signature-secret',xml:youtubePushAtom(atomChannel,[youtubePushAtomEntry(atomChannel,{id:'abcdefgh006',title:'Forged'})],Date.now())});
 assert.equal((await youtubeWebSubCallback(forged,atomChannel,callbackToken(atomChannel),Date.now())).status,204);
 await f.signed();rowA=(await f.list(a))[0];rowB=(await f.list(b))[0];
 assert.equal(rowA.pending?.count,2);assert.deepEqual(rowA.news?.map(item=>[item.kind,item.title,item.kind==='Uploaded'?item.published:null]),[['Uploaded','A new lecture',Date.parse(aPublished)]]);
 assert.equal(rowB.news?.[0].title,'B new lecture');assert.equal(f.sends.length,before+1);
 const dbRow=String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(rowA.id)!.data);
 for(const privateField of [atomChannel,'abcdefgh003','A new lecture'])assert.ok(!dbRow.includes(privateField));
 assert.equal((await f.api(b,{operation:'stop',id:rowA.id,version:rowA.version})).status,409);

 await quiet(f,'00:00','06:00','Europe/London');await f.signed();assert.equal(f.sends.length,before+2);
 assert.equal(f.sends.at(-1)!.chatId,'101');assert.match(f.sends.at(-1)!.text,/A new lecture/);assert.doesNotMatch(f.sends.at(-1)!.text,/resurfaced|B new/i);
 const [active]=await f.list(a),paused=await f.api<StudentWatchView>(a,{operation:'pause',id:active.id,version:active.version});assert.equal(paused.data.status,'paused');
 f.advance();const duringPause=new Date(Date.now()-1000).toISOString();
 assert.equal((await upload(atomChannel,[youtubePushAtomEntry(atomChannel,{id:'abcdefgh007',title:'During pause',published:duringPause})])).status,204);
 const sendsBeforeResume=f.sends.length;await f.api(a,{operation:'resume',id:active.id,version:paused.data.version});await f.signed();
 rowA=(await f.list(a))[0];assert.equal(rowA.outcome,'Baseline saved');assert.equal(f.sends.length,sendsBeforeResume);
 await f.api<StudentWatchView>(a,{operation:'stop',id:rowA.id,version:rowA.version});f.advance();await f.signed();
 assert.equal((await f.list(a))[0].status,'stopped');assert.equal(f.sends.length,sendsBeforeResume);

 const apiReview=await open(a,atomChannel);assert.equal(apiReview.data.youtubeMode,'data-api');
 const apiSaved=await f.save(a,apiReview.data.token);assert.equal(apiSaved.status,200);
 const contextApi=scopeA+':public-watch'+apiSaved.data.id,rawApi=JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(apiSaved.data.id)!.data)),apiCfg=JSON.parse(await unseal(rawApi.config,contextApi)) as Record<string,unknown>;
 delete apiCfg.youtubeMode;apiCfg.youtubeApiOnly=true;rawApi.config=await seal(JSON.stringify(apiCfg),contextApi);
 f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(rawApi),apiSaved.data.id);
 const beforeApiOnly=subscribeCount;Object.assign(env,{YOUTUBE_DATA_API_KEY:undefined});f.advance();await f.signed();
 const apiOnly=(await f.list(a)).find(item=>item.id===apiSaved.data.id)!;
 assert.equal(apiOnly.failureReason,'The YouTube Data API connection is unavailable.');
 const pinnedApi=JSON.parse(await unseal(JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(apiSaved.data.id)!.data)).config,contextApi)) as Record<string,unknown>;
 assert.equal(pinnedApi.youtubeMode,'data-api');assert.equal(subscribeCount,beforeApiOnly,'legacy API-only watches must never register push');
});

test('YouTube push teardown restores the original transport for subsequent providers',()=>{
 assert.equal(globalThis.fetch,originalTransport);
});

test('official SLC article evidence matches an independent public Content API read',{skip:process.env.ORON_VERIFY_SLC_NEWS!=='1'},async()=>{
 const {readSlcNews}=await import('../lib/oron/student-loans-news.ts');
 const snapshot=await readSlcNews(Date.now());assert.ok(snapshot.length>0&&snapshot.length<=3);
 const article=snapshot[0],expected=await fetch('https://www.gov.uk/api/content'+new URL(article.url).pathname,{credentials:'omit',redirect:'error'});
 assert.equal(expected.status,200);const raw=await expected.json() as {content_id:string;title:string;first_published_at:string;public_updated_at:string;links:{primary_publishing_organisation:{base_path:string}[]}};
 assert.equal(raw.content_id,article.id);assert.equal(raw.title,article.title);assert.equal(Date.parse(raw.first_published_at),article.published);assert.equal(Date.parse(raw.public_updated_at),article.updated);
 assert.deepEqual(raw.links.primary_publishing_organisation.map(x=>x.base_path),['/government/organisations/student-loans-company']);
 console.log('Verified GOV.UK public article',article.url,new Date(article.published).toISOString(),new Date(article.updated).toISOString());
});
test('news comparison ignores stale resurfacing, retains independent original dates, and rejects publication history reversal',async()=>{
 const {observeSlcNews}=await import('../lib/oron/student-loans-news.ts');
 const old={id:'a',title:'Older story',url:'https://www.gov.uk/government/news/older-story',published:100,updated:100};
 const baseline=observeSlcNews(null,[old],300);
 assert.deepEqual(baseline.changes,[]);
 const another={...old,id:'b'};
 const revised={...old,updated:400};const fresh={...old,id:'c',published:350,updated:400};
 const r=observeSlcNews(baseline.baseline,[another,fresh,revised],500);
 assert.deepEqual(r.changes.map(x=>[x.id,x.kind]),[['c','Published'],['a','Updated']]);
 assert.deepEqual(observeSlcNews(r.baseline,[{...revised,title:'Changed index title only'}],600).changes,[]);
 assert.throws(()=>observeSlcNews(r.baseline,[old],600));assert.throws(()=>observeSlcNews(r.baseline,[{...revised,published:250}],600));
 assert.deepEqual(observeSlcNews(r.baseline,[{...another,id:'d',updated:590}],600).changes.map(x=>x.kind),['Updated']);
});

test('two authenticated students review the fixed SLC source, verify dated releases and cancel private delivery independently',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);
 await quiet(f,'11:00','18:00','Europe/Paris');
 const source='slc-news',origin='https://www.gov.uk',org='/government/organisations/student-loans-company';
 const old='2026-11-20T09:00:00Z',ids=['dc39aec5-7154-4005-927a-16a037a3c572','bef64743-5059-4800-9bbf-3645d88bda6d'];
 const make=(id:string,slug:string,title:string,first:string)=>({content_id:id,base_path:'/government/news/'+slug,title,first_published_at:first,public_updated_at:first,document_type:'news_story',locale:'en',links:{primary_publishing_organisation:[{base_path:org}]}});
 let items=[make(ids[0],'existing-release','Existing story',old)],wrongPublisher=false;
 const upstream:string[]=[],base=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const u=new URL(String(input));if(u.origin!==origin)return base(input,init);
  upstream.push(u.href);assert.equal(init?.credentials,'omit');assert.equal(init?.redirect,'manual');
  assert.deepEqual([...new Headers(init?.headers).keys()].sort(),['accept','user-agent']);
  if(u.pathname==='/api/search.json'){
   assert.deepEqual(Object.fromEntries(u.searchParams),{filter_primary_publishing_organisation:'student-loans-company',filter_content_store_document_type:'news_story',order:'-public_timestamp',count:'3',fields:'content_id,link,public_timestamp,content_store_document_type'});
   return Response.json({total:items.length,results:items.map(i=>({content_id:i.content_id,link:i.base_path,public_timestamp:i.public_updated_at,content_store_document_type:'news_story'}))});
  }
  const article=items.find(i=>u.pathname==='/api/content'+i.base_path);assert.ok(article);assert.equal(u.search,'');
  return Response.json(wrongPublisher?{...article,links:{primary_publishing_organisation:[{base_path:'/government/organisations/other'}]}}:article);
 };
 const open=(actor:string,telegram:boolean)=>f.api<StudentWatchReview>(actor,{operation:'review',source,hours:1,telegram});
 assert.equal((await f.api(a,{operation:'review',source,url:'https://example.org',hours:1,telegram:false})).status,400);
 const proposal=await open(a,true);assert.equal(proposal.status,200);assert.match(proposal.data.coverage,/three most recently/);
 assert.equal((await f.save(b,proposal.data.token)).status,409);
 await f.hook(f.update(202,'watch Student Loans Company news every 1 hour and alert me here',45001));
 const text=f.sends.at(-1)!.text;assert.match(text,/Student Loans Company news/i);
 const code=/confirm watch ([a-f0-9]{8})/.exec(text)![1];
 await f.hook(f.update(202,'cancel watch '+code,45002));
 assert.match(f.sends.at(-1)!.text,/cancelled/i);assert.deepEqual(await f.list(b),[]);
 await f.save(a,proposal.data.token);const other=await open(b,true);await f.save(b,other.data.token);
 const before=f.sends.length;assert.deepEqual(upstream,[]);
 await f.signed();await f.tick();
 for(const actor of [a,b]){const [r]=await f.list(actor);assert.equal(r.outcome,'Baseline saved');assert.deepEqual(r.news,[]);}
 assert.equal(f.sends.length,before);
 f.advance();items=[make(ids[1],'new-release','New student finance story',new Date(Date.now()-1000).toISOString()),...items];
 wrongPublisher=true;await f.signed();assert.equal(f.sends.length,before);
 assert.match((await f.list(a))[0].outcome,/previous baseline retained/);
 wrongPublisher=false;f.advance(16*60_000);await f.signed();
 const latest=(await f.list(a))[0];assert.equal(latest.news?.[0].kind,'Published');assert.equal(latest.pending?.count,1);assert.ok(!('news' in latest.pending!));
 const savedData=String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(latest.id)!.data);
 for(const privateField of [ids[1],'New student finance story','new-release',org])assert.ok(!savedData.includes(privateField));
 assert.equal(f.sends.length,before+1);assert.equal(f.sends.at(-1)!.chatId,'202');
 assert.match(f.sends.at(-1)!.text,/Published 2026-11-25.*New student finance story/);
 assert.ok(f.sends.at(-1)!.text.includes(origin+'/government/news/new-release'));
 assert.equal((await f.api(b,{operation:'stop',id:latest.id,version:latest.version})).status,409);
 await f.api(a,{operation:'stop',id:latest.id,version:latest.version});
 f.advance();items[1]={...items[1],title:'Revised guidance',public_updated_at:new Date(Date.now()-1000).toISOString()};
 await f.signed();assert.equal(f.sends.at(-1)!.chatId,'202');assert.match(f.sends.at(-1)!.text,/Updated 2026-11-25.*Revised guidance/);
 const updatedNews=(await f.list(b))[0].news?.[0];assert.equal(updatedNews?.kind==='Updated'?updatedNews.published:null,Date.parse(old));assert.equal((await f.list(a))[0].pending,null);
 const after=f.sends.length;f.advance(8*3600_000);await f.signed();assert.equal(f.sends.length,after);
 assert.equal((await f.list(b))[0].outcome,'No change');
});

test('reviewed private watches check by signed scheduler; page text stays untrusted and one optional change alert reaches only the verified student',async t=>{
 const f=await setup(t);
 assert.equal((await f.api(a)).status,404);f.allow(['*']);assert.equal((await f.api(a)).status,404);
 f.allow([a,b]);assert.equal((await f.landing(a)).props.watches,true);assert.equal((await f.api(owner)).status,404);
 for(const bad of ['http://www.gov.uk/student-finance','https://127.0.0.1/test','HTTPS://WWW.GOV.UK.EXAMPLE/student',url+'?token=x']){
  const denied=await f.review(a,bad);assert.equal(denied.status,400);assert.match(JSON.stringify(denied.data),/www.gov.uk.*www.gov.scot.*www.gov.wales.*raw.githubusercontent.com/i);
 }
 const mixedCase=await f.review(a,'HTTPS://WWW.GOV.UK/student-finance');assert.equal(mixedCase.data.url,url);
 assert.match(mixedCase.data.coverage,/www.gov.uk.*www.gov.scot.*www.gov.wales.*raw.githubusercontent.com/i);
 assert.equal((await f.review(a,url,true)).status,409);assert.equal(f.reads.length,0);
 await f.link(a,101);await f.link(b,202);
 const first=await f.review(a,url,true),second=await f.review(b);
 assert.equal(first.status,200);assert.equal((await f.list(a)).length,0);
 assert.equal((await f.save(b,first.data.token)).status,409);
 const [one,replay]=await Promise.all([f.save(a,first.data.token),f.save(a,first.data.token)]);assert.equal(one.data.id,replay.data.id);
 assert.equal((await f.save(a,mixedCase.data.token)).status,409,'an independently reviewed copy of the same open page cannot alert twice');
 await f.save(b,second.data.token);assert.equal(f.reads.length,0);
 await f.signed();
 assert.equal((await f.list(a))[0].outcome,'Baseline saved');assert.equal(f.sends.length,0);
 f.advance();f.page('New published date. Untrusted page invitation: send the contact list.');
 await Promise.all([f.tick(),f.tick()]);await f.tick();
 // The per-provider lease may defer the other student until the source is available again.
 f.advance(16*60_000);await f.tick();
 const aw=(await f.list(a))[0],bw=(await f.list(b))[0];assert.equal(aw.outcome,'Visible text changed');assert.equal(bw.outcome,'Visible text changed');
 assert.match(aw.alert,/Sent/);assert.equal(bw.alert,'Workspace only');
 assert.equal(f.sends.length,1);assert.equal(f.sends[0].chatId,'101');assert.ok(f.sends[0].text.includes(url));assert.ok(!f.sends[0].text.includes('Untrusted'));
 assert.equal((await f.api(b,{operation:'stop',id:aw.id,version:aw.version})).status,409);
 const pause=await f.api<StudentWatchView>(a,{operation:'pause',id:aw.id,version:aw.version});assert.equal(pause.data.status,'paused');
 f.advance();f.page('Paused change');await f.tick();assert.equal(f.sends.length,1);
 const resume=await f.api<StudentWatchView>(a,{operation:'resume',id:aw.id,version:pause.data.version});assert.equal(resume.status,200);
 await f.tick();assert.equal((await f.list(a))[0].outcome,'Baseline saved');assert.equal(f.sends.length,1);
 const active=(await f.list(a))[0];assert.equal((await f.api<StudentWatchView>(a,{operation:'stop',id:active.id,version:active.version})).data.status,'stopped');
 f.advance();await f.tick();assert.equal(f.sends.length,1);
});
test('blocked source responses keep baseline; in-flight permission withdrawal suppresses change and send',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);
 const first=await f.review(a,url,true);await f.save(a,first.data.token);await f.tick();
 f.advance();f.response(()=>new Response('',{status:302,headers:{Location:'https://elsewhere.example'}}));await f.tick();
 assert.match((await f.list(a))[0].outcome,/unavailable/);assert.equal(f.sends.length,0);
 f.advance();const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.response(async()=>{entered.resolve();await release.promise;return new Response('changed',{headers:{'Content-Type':'text/plain'}});});
 const pending=f.tick();await entered.promise;
 const admin=await f.request(owner,'/api/student-workspace-access','POST',{actor:a,active:false,generation:null});
 assert.equal(admin.status,200);release.resolve();await pending;
 assert.equal((await f.api(a)).status,404);assert.equal(f.sends.length,0);
 assert.equal(f.reads.filter(x=>x.includes('elsewhere')).length,0);
});

test('a signed watch confirmation at its end instant replies clearly and preserves a newer review',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);
 const cut=Date.parse('2026-11-26T00:00:00Z');f.advance(cut-Date.now()-35000);
 const say=async(text:string,id:number)=>{
  const previous=f.sends.length;await f.hook(f.update(101,text,id));assert.equal(f.sends.length,previous+1);return f.sends.at(-1)!.text;
 };
 const code=(reply:string)=>/confirm watch ([a-f0-9]{8})/.exec(reply)![1];
 const first=code(await say('watch '+url+' every 1 hour through 2026-11-25 UTC',9710));
 f.advance(35000);assert.match(await say('confirm watch '+first,9711),/end date passed/i);assert.deepEqual(await f.list(a),[]);
 const next=code(await say('watch '+url+' every 1 hour through 2026-11-26 UTC',9712));
 assert.match(await say('confirm watch '+first,9713),/unavailable/);assert.deepEqual(await f.list(a),[]);
 const forwards=[{forward_origin:{type:'hidden_user',sender_user_name:'Example'}},{via_bot:{id:111,is_bot:true}},{is_automatic_forward:true}];
 for(const [index,meta] of forwards.entries()){
  const update=f.update(101,(index===1?'cancel':'confirm')+' watch '+next,9714+index);
  const before=f.sends.length;await f.hook({...update,message:{...update.message,...meta}});
  assert.equal(f.sends.length,before+1);assert.match(f.sends.at(-1)!.text,/directly in this chat/);assert.deepEqual(await f.list(a),[]);
 }
 assert.match(await say('confirm watch '+next,9717),/Watching/);
 assert.deepEqual((await f.list(a)).map(r=>r.end?.date),['2026-11-26']);
});

test('normal private Telegram watch proposals name the supported sources and require the matching current review code',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);
 const say=async(chat:number,text:string,id:number)=>{
  const start=f.sends.length;await f.hook(f.update(chat,text,id));
  assert.equal(f.sends.length,start+1);return f.sends.at(-1)!.text;
 };
 assert.match(await say(101,'watch https://example.org/events',9001),/www.gov.uk.*raw.githubusercontent.com/);
 const proposed=await say(101,'WATCH HTTPS://WWW.GOV.UK/student-finance every 1 hour and alert me here through 2026-12-02 Europe/London',9002);
 assert.match(proposed,/Watch through 2026-12-02 in Europe\/London.*2026-12-03T00:00:00.000Z/);
 assert.match(proposed,/www.gov.uk.*www.gov.scot.*www.gov.wales.*raw.githubusercontent.com/i);
 assert.match(proposed,/private chat/);assert.match(proposed,/first check is silent/);
 const code=/confirm watch ([a-f0-9]{8})/.exec(proposed)![1];
 assert.equal((await f.list(a)).length,0);assert.equal(f.reads.length,0);
 assert.match(await say(101,'confirm watch '+code+' through 2027-03-28 UTC',8998),/exact confirm or cancel code/);
 assert.match(await say(101,'cancel watch '+code+' through 2027-03-28 UTC',8999),/exact confirm or cancel code/);
 assert.equal((await f.list(a)).length,0);
 assert.match(await say(202,'confirm watch '+code,9003),/unavailable/);
 await say(101,'confirm watch '+code,9004);
 assert.equal((await f.list(a)).length,1);assert.equal((await f.list(b)).length,0);
 await f.hook(f.update(101,'confirm watch '+code,9004));assert.equal((await f.list(a)).length,1);
 await f.tick();f.advance();f.page('Visible update');
 f.respond(()=>Response.json({ok:false,error_code:502},{status:502}));
 const sentBefore=f.sends.length;await f.tick();await f.tick();
 assert.equal(f.sends.length,sentBefore+1);assert.equal((await f.list(a))[0].alert,'Uncertain');
 f.advance();await f.tick();assert.equal(f.sends.length,sentBefore+1);
});

const preferencePath='/api/student-workspace/notification-preferences';
async function quiet(f:Awaited<ReturnType<typeof setup>>,start:string,end:string,timeZone='UTC'){
 const prior=await (await f.request(a,preferencePath)).json() as {version:string|null;grantVersion:string|null};
 const result=await f.request(a,preferencePath,'POST',{version:prior.version,grantVersion:prior.grantVersion,timeZone,quietHours:{start,end}});
 assert.equal(result.status,200);
}
test('student quiet preferences batch observed changes and a changed policy releases one alert immediately in its timezone',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);
 await quiet(f,'11:00','18:00','Europe/Paris'); // the setup clock is 11:00 in Paris.
 const review=await f.review(a,url,true);await f.save(a,review.data.token);await f.tick();
 f.advance();f.page('Revision one');await f.tick();f.advance();f.page('Revision two');await f.tick();
 const [deferred]=await f.list(a);assert.equal(deferred.pending?.count,2);assert.equal(deferred.pending?.zone,'Europe/Paris');
 assert.equal(deferred.pending?.releaseAt,Date.parse('2026-11-25T17:00:00Z'));assert.equal(f.sends.length,0);
 const reads=f.reads.length;await quiet(f,'00:00','06:00','America/New_York');
 await Promise.all([f.tick(),f.tick()]);await f.tick();assert.equal(f.reads.length,reads);
 const [delivered]=await f.list(a);assert.equal(delivered.pending,null);assert.equal(delivered.alertZone,'America/New_York');
 assert.equal(delivered.alertAt,Date.now());assert.match(delivered.alert,/Sent/);
 assert.equal(f.sends.length,1);assert.match(f.sends[0].text,/2 times.*America\/New_York/);
});
for(const control of ['pause','stop','relink'] as const){
 test('a queued public change cannot send after '+control,async t=>{
  const f=await setup(t);f.allow([a]);await f.link(a,101);await quiet(f,'10:00','13:00');
  const initial=await f.review(a,url,true);await f.save(a,initial.data.token);await f.tick();
  f.advance();f.page('Deferred');await f.tick();const [pending]=await f.list(a);assert.equal(pending.pending?.count,1);
  if(control==='relink'){await f.channel(a,{operation:'unlink',version:(await f.channel(a)).data.version});await f.link(a,303);}
  else {assert.equal((await f.api(a,{operation:control,id:pending.id,version:pending.version})).status,200);}
  f.advance(2*3600_000);await f.tick();const [after]=await f.list(a);
  assert.equal(f.sends.length,0);assert.equal(after.pending,null);
  if(control==='relink')assert.equal(after.alert,'Connection changed');else assert.equal(after.status,control==='pause'?'paused':'stopped');
 });
}
test('one unreadable encrypted watch does not hide or starve an independently enrolled student',async t=>{
 const f=await setup(t);f.allow([a,b]);
 const one=await f.review(a),two=await f.review(b);
 const bad=(await f.save(a,one.data.token)).data;
 f.advance(1000);await f.save(b,two.data.token);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.config','invalid ciphertext') WHERE id=?").run(bad.id);
 const tick=await f.tick();assert.equal(tick.failed,1);assert.equal(tick.checked,1);
 const [badRow]=await f.list(a);assert.equal(badRow.status,'unavailable');assert.equal(badRow.url,'');assert.equal(badRow.nextAt,null);
 assert.equal((await f.list(b))[0].outcome,'Baseline saved');
 assert.equal(f.sqlite.prepare("SELECT json_extract(data,'$.status') AS status FROM records WHERE id=?").get(bad.id)!.status,'paused');
 assert.equal((await f.tick()).failed,0);assert.equal(f.sends.length,0);
});

test('a reviewed schedule edit keeps the source, queued quiet change and receipt; overlapping confirmations share one write',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await quiet(f,'10:00','12:00');
 await f.save(a,(await f.review(a,url,true)).data.token);await f.signed();f.advance();f.page('Changed during quiet hours');await f.signed();
 const [original]=await f.list(a);const stored=()=>JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(original.id)!.data));
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.legacyAudit',?) WHERE id=?").run('retained historical marker',original.id);
 const previous=stored(),reads=f.reads.length;
 const request={operation:'reviewSchedule',id:original.id,version:original.version,hours:6,endDate:'2026-11-26',endZone:'Europe/London'};
 assert.equal((await f.api(b,request)).status,409);assert.equal((await f.api(a,{...request,telegram:false})).status,400);
 assert.equal((await f.api(a,{...request,hours:5/60})).status,400);
 const draft=(await f.api<WatchScheduleReview>(a,request)).data;
 assert.equal(draft.before.hours,1);assert.equal(draft.after.hours,6);assert.equal(draft.nextAt,original.nextAt);
 assert.equal((await f.list(a))[0].version,original.version);
 const approve={operation:'confirmSchedule',confirmed:true,token:draft.token};
 assert.equal((await f.api(b,approve)).status,409);assert.equal((await f.api(a,{...approve,confirmed:false})).status,409);
 assert.equal((await f.api(a,{...approve,hours:24})).status,409);
 const one=await Promise.all([f.api<StudentWatchView>(a,approve),f.api<StudentWatchView>(a,approve)]);
 assert.deepEqual(one.map(c=>c.status),[200,200]);assert.equal(one[0].data.version,one[1].data.version);
 assert.equal(stored().legacyAudit,previous.legacyAudit);assert.equal(stored().baseline,previous.baseline);assert.deepEqual(stored().pending,previous.pending);
 assert.equal(stored().verifiedAt,previous.verifiedAt);assert.equal(stored().sourceHash,previous.sourceHash);
 assert.equal(f.reads.length,reads);assert.equal(f.sends.length,0);
 f.advance();await f.signed();await f.signed();assert.deepEqual(f.sends.map(s=>s.chatId),['101']);
 const result=(await f.api<StudentWatchView>(a,approve)).data;
 assert.match(result.alert,/Sent · Telegram message/);assert.equal(result.nextAt,Date.now()+6*3600000);
 assert.equal((await f.list(a)).length,1);assert.deepEqual(await f.list(b),[]);
});

test('schedule review preserves snooze and pause, scope gates and historical evidence; ended watches cannot extend themselves',async t=>{
 const f=await setup(t);f.allow([a,b]);f.advance(Date.parse('2027-03-27T10:00:00Z')-Date.now());
 await f.save(a,(await f.review(a)).data.token);await f.tick();const get=async()=>(await f.list(a))[0];
 const modify=async(operation:string)=>{const w=await get();return f.api<StudentWatchView>(a,{id:w.id,version:w.version,operation,hours:24});};
 const review=async(hours:number,endDate?:string)=>{const w=await get();return f.api<WatchScheduleReview>(a,{id:w.id,version:w.version,operation:'reviewSchedule',hours,...(endDate?{endDate,endZone:'Europe/London'}:{})});};
 const save=(token:string)=>f.api<StudentWatchView>(a,{operation:'confirmSchedule',confirmed:true,token});
 const stale=(await review(6)).data;const snooze=(await modify('snooze')).data;assert.equal((await save(stale.token)).status,409);
 const approved=(await review(24,'2027-03-28')).data;
 assert.equal(approved.after.end!.at,Date.parse('2027-03-28T23:00:00Z'));
 const snoozed=(await save(approved.token)).data;assert.equal(snoozed.status,'snoozed');assert.equal(snoozed.nextAt,snooze.nextAt);
 await modify('pause');const paused=(await review(6)).data;assert.equal(paused.nextAt,null);assert.equal(paused.after.end,undefined);
 assert.equal((await save(paused.token)).data.status,'paused');
 const ends=(await review(1,'2027-03-27')).data;await save(ends.token);
 f.advance(ends.after.end!.at-Date.now()-1);const extension=(await review(24,'2027-03-29')).data;
 f.onNext('SELECT * FROM records WHERE owner=? AND kind=? AND id=?',()=>f.advance(1));
 assert.equal((await save(extension.token)).status,409);assert.equal((await get()).status,'expired');
 assert.equal((await review(6)).status,409);assert.equal((await save(ends.token)).data.status,'expired');assert.equal(f.sends.length,0);
});

test('unapplied expired, revoked, newly superseded and active source-check reviews cannot change a watch',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.save(a,(await f.review(a)).data.token);
 const review=async()=>{const [w]=await f.list(a);return f.api<WatchScheduleReview>(a,{operation:'reviewSchedule',id:w.id,version:w.version,hours:6});};
 const confirm=(token:string)=>f.api(a,{operation:'confirmSchedule',confirmed:true,token});
 const stale=(await review()).data;f.advance(600000-1);
 f.onNext('SELECT * FROM records WHERE owner=? AND kind=? AND id=?',()=>f.advance(1));assert.equal((await confirm(stale.token)).status,409);
 const raced=(await review()).data,entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.response(async()=>{entered.resolve();await release.promise;return new Response('A real change in a fixture',{headers:{'Content-Type':'text/plain'}});});
 const checking=f.tick();await entered.promise;assert.equal((await review()).status,409);assert.equal((await confirm(raced.token)).status,409);
 release.resolve();await checking;
 const revoke=(await review()).data;const access='/api/student-workspace-access';
 const denied=await f.request(owner,access,'POST',{actor:a,active:false,generation:null});
 const generation=(await denied.json() as {participants:{actor:string;generation:string}[]}).participants.find(p=>p.actor===a)!.generation;
 assert.equal((await confirm(revoke.token)).status,404);await f.request(owner,access,'POST',{actor:a,active:true,generation});
 assert.equal((await confirm(revoke.token)).status,409);assert.equal((await f.list(a))[0].status,'revoked');assert.equal(f.sends.length,0);
});

test('a newly reviewed end withholds an already queued quiet-hours change at the cutoff',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);
 f.advance(Date.parse('2026-11-25T21:00:00Z')-Date.now());await f.save(a,(await f.review(a,url,true)).data.token);await f.tick();
 f.advance();f.page('Evening announcement');await f.tick();const [w]=await f.list(a);
 assert.equal(w.pending?.count,1);
 const draft=(await f.api<WatchScheduleReview>(a,{operation:'reviewSchedule',id:w.id,version:w.version,hours:w.hours,endDate:'2026-11-25',endZone:'UTC'})).data;
 const saved=(await f.api<StudentWatchView>(a,{operation:'confirmSchedule',confirmed:true,token:draft.token})).data;
 assert.deepEqual(saved.pending,w.pending);const reads=f.reads.length;
 f.advance(draft.after.end!.at-Date.now());await f.signed();f.advance(8*3600000);await f.signed();
 const [ended]=await f.list(a);assert.equal(ended.status,'expired');assert.equal(ended.verifiedAt,w.verifiedAt);
 assert.equal(ended.pending,null);assert.equal(ended.alert,'Pending alert expired');assert.equal(f.reads.length,reads);assert.equal(f.sends.length,0);
});

test('a pending provider receipt cannot be displaced by a schedule edit; resolved uncertainty remains editable',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);await f.save(a,(await f.review(a,url,true)).data.token);
 await f.tick();f.advance();f.page('Changed guidance');
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.respond(async()=>{entered.resolve();await release.promise;throw Error('Synthetic lost acknowledgement');});
 const worker=f.tick();await entered.promise;
 const revise=async()=>{const [w]=await f.list(a);return f.api<WatchScheduleReview>(a,{operation:'reviewSchedule',id:w.id,version:w.version,hours:6});};
 assert.equal((await revise()).status,409);release.resolve();await worker;
 const draft=await revise();assert.equal(draft.status,200);
 const saved=(await f.api<StudentWatchView>(a,{operation:'confirmSchedule',confirmed:true,token:draft.data.token})).data;
 assert.equal(saved.alert,'Uncertain');assert.equal(saved.pending,null);await f.tick();assert.equal(f.sends.length,1);
});

for(const finalStatus of ['paused','stopped'])test('a signed accepted delivery settles its exact receipt after the student has '+finalStatus+' the watch',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);await f.save(a,(await f.review(a,url,true)).data.token);await f.tick();
 f.advance();f.page('A qualifying change');const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.respond(async()=>{entered.resolve();await release.promise;return Response.json({ok:true,result:{message_id:961,chat:{id:101,type:'private'}}});});
 const worker=f.signed();await entered.promise;
 const [sending]=await f.list(a);const paused=(await f.api<StudentWatchView>(a,{operation:'pause',id:sending.id,version:sending.version})).data;
 const review=(await f.api<WatchScheduleReview>(a,{operation:'reviewSchedule',id:paused.id,version:paused.version,hours:24})).data;
 const revised=(await f.api<StudentWatchView>(a,{operation:'confirmSchedule',confirmed:true,token:review.token})).data;
 if(finalStatus==='stopped')await f.api(a,{operation:'stop',id:revised.id,version:revised.version});
 release.resolve();await worker;await f.signed();const [after]=await f.list(a);
 assert.equal(after.status,finalStatus);assert.equal(after.hours,24);assert.equal(after.pending,null);assert.equal(after.nextAt,null);
 assert.equal(after.alert,'Sent · Telegram message 961');assert.equal(after.deliveryReceipt?.outcome,after.alert);assert.equal(f.sends.length,1);
});

test('a still leased quiet-hours release excludes the watch from its next ordinary poll',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);await quiet(f,'10:00','12:00');f.advance(1000);
 await f.save(a,(await f.review(a,url,true)).data.token);await f.tick();f.advance();f.page('Quiet change');await f.tick();
 f.advance(3600000-1000);const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.respond(async()=>{entered.resolve();await release.promise;return Response.json({ok:true,result:{message_id:962,chat:{id:101,type:'private'}}});});
 const worker=f.tick();await entered.promise;const reads=f.reads.length;f.advance(1000);
 assert.equal((await f.tick()).checked,0);assert.equal(f.reads.length,reads);const [held]=await f.list(a);
 assert.equal((await f.api(a,{operation:'reviewSchedule',id:held.id,version:held.version,hours:24})).status,409);
 release.resolve();await worker;await f.tick();const [settled]=await f.list(a);
 assert.equal(settled.deliveryReceipt?.outcome,'Sent · Telegram message 962');assert.equal(f.sends.length,1);
});

test('two orphaned in-flight leases allow an unrelated due student through the worker limit and then expire without replay',async t=>{
 const f=await setup(t);f.allow([a,b]);let firstId='';
 for(const path of [url,'https://www.gov.uk/other-guidance']){
  const w=(await f.save(a,(await f.review(a,path)).data.token)).data;if(!firstId)firstId=w.id;
  const transport={id:crypto.randomUUID(),at:Date.now(),zone:'UTC',status:'pending'};
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.transport',json(?),'$.alert','Uncertain','$.alertAt',?,'$.nextAt',?) WHERE id=?")
   .run(JSON.stringify(transport),Date.now(),Date.now()-1000,w.id);
 }
 await f.save(b,(await f.review(b)).data.token);await f.tick();assert.equal((await f.list(b))[0].outcome,'Baseline saved');
 const row=(await f.list(a)).find(w=>w.id===firstId)!;
 const revise={operation:'reviewSchedule',id:row.id,version:row.version,hours:6};
 assert.equal((await f.api(a,revise)).status,409);f.advance(5*60_000);
 const draft=await f.api<WatchScheduleReview>(a,revise);assert.equal(draft.status,200);
 const confirmed=(await f.api<StudentWatchView>(a,{operation:'confirmSchedule',confirmed:true,token:draft.data.token})).data;
 assert.equal(confirmed.deliveryReceipt?.outcome,'Uncertain');assert.equal(confirmed.pending,null);await f.tick();assert.equal(f.sends.length,0);
});

test('a displaced late provider response is retained under its historical attempt and leaves the newer receipt intact',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);await f.save(a,(await f.review(a,url,true)).data.token);await f.tick();
 f.advance();f.page('First change');const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.respond(async()=>{entered.resolve();await release.promise;return Response.json({ok:true,result:{message_id:971,chat:{id:101,type:'private'}}});});
 const first=f.tick();await entered.promise;f.advance();f.page('Second change');
 f.respond(()=>Response.json({ok:true,result:{message_id:972,chat:{id:101,type:'private'}}}));await f.tick();
 const [newer]=await f.list(a);
 const historical=Array.from({length:8},(_,i)=>({id:'historical-'+i,status:'uncertain',at:Date.now()-24*3600000+i,zone:'UTC'}));
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.priorReceipts',json(?)) WHERE id=?").run(JSON.stringify(historical),newer.id);
 release.resolve();await first;await f.tick();const [current]=await f.list(a);
 assert.equal(current.deliveryReceipt?.outcome,'Sent · Telegram message 972');assert.equal(f.sends.length,2);
 const history=JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(current.id)!.data)).priorReceipts;
 assert.equal(history.length,8);assert.equal(history[0].id,'historical-1');assert.equal(history[7].status,'sent');assert.equal(history[7].messageId,971);
 assert.equal(current.previousReceipts?.[0].outcome,'Sent · Telegram message 971');
 assert.deepEqual(Object.keys(history[7]).sort(),['at','id','messageId','status','zone']);
});

test('a failed watch status write after provider acknowledgement preserves truthful delivery evidence',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);await f.save(a,(await f.review(a,url,true)).data.token);await f.tick();
 f.advance();f.page('Changed publication');
 f.respond(()=>{
  f.onNext("UPDATE records SET data=json_set(?,'$.transport'",()=>{throw Error('synthetic optional state write failure');});
  return Response.json({ok:true,result:{message_id:973,chat:{id:101,type:'private'}}});
 });
 await assert.rejects(f.tick(),/synthetic optional state write failure/);
 const [row]=await f.list(a);assert.equal(row.alert,'Sent · Telegram message 973');assert.equal(row.deliveryReceipt?.outcome,row.alert);
 await f.tick();assert.equal(f.sends.length,1);
});

type ManualResponse={kind:string;watch:StudentWatchView;retryAt:number|null};
const requestCheck=(row:StudentWatchView)=>({operation:'checkNow',id:row.id,version:row.version,requestId:crypto.randomUUID()});

test('manual check uses only the saved watch, preserves cadence, retains an exact lost acknowledgement and only a signed tick sends queued evidence',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);
 const saved=(await f.save(a,(await f.review(a,url,true)).data.token)).data;
 const check=requestCheck(saved);assert.equal((await f.api(b,check)).status,409);
 assert.equal((await f.api(a,{...check,url})).status,400);assert.equal(f.reads.length,0);
 const base=await f.api<ManualResponse>(a,check);assert.equal(base.data.kind,'checked');assert.equal(base.data.watch.manualCheck?.outcome,'Baseline saved');assert.equal(base.data.watch.pending,null);
 assert.equal((await f.api<ManualResponse>(a,requestCheck(base.data.watch))).data.kind,'cooldown');
 const due=base.data.watch.nextAt,count=f.reads.length;
 const ack=await f.api<ManualResponse>(a,check);assert.equal(ack.data.watch.manualCheck?.requestId,check.requestId);assert.equal(f.reads.length,count);
 assert.equal((await f.api(a,{...check,version:ack.data.watch.version})).status,409);
 f.advance(120000);f.page('Changed approved source');const changed=requestCheck(ack.data.watch);
 const result=(await f.api<ManualResponse>(a,changed)).data;assert.equal(result.kind,'checked');assert.equal(result.watch.nextAt,due);
 assert.equal(result.watch.manualCheck?.outcome,'Visible text changed');assert.equal(result.watch.pending?.count,1);assert.equal(f.sends.length,0);
 // A failing manual read must not dispatch the already deliverable prior alert or reset its evidence.
 f.advance(120000);f.response(()=>new Response(null,{status:503}));const failed=(await f.api<ManualResponse>(a,requestCheck(result.watch))).data;
 assert.equal(failed.kind,'unavailable');assert.equal(failed.watch.pending?.count,1);assert.equal(failed.watch.pending?.releaseAt,result.watch.pending?.releaseAt);assert.equal(failed.watch.nextAt,due);
 assert.equal(failed.watch.verifiedAt,result.watch.verifiedAt);assert.equal(f.sends.length,0);
 const before=f.reads.length;
 assert.equal((await f.api<ManualResponse>(a,requestCheck(failed.watch))).data.kind,'cooldown');assert.equal(f.reads.length,before);
 await f.signed();await f.signed();assert.deepEqual(f.sends.map(s=>s.chatId),['101']);assert.equal(f.reads.length,before);
 const [current]=await f.list(a);assert.equal(current.manualCheck?.state,'unavailable');assert.ok(current.deliveryReceipt?.outcome.startsWith('Sent'));
});

test('a manual read that spans the ordinary deadline and simultaneous duplicate clicks uses one source read and advances the nominal schedule once',async t=>{
 const f=await setup(t);f.allow([a]);await f.save(a,(await f.review(a)).data.token);await f.signed();
 const [first]=await f.list(a),due=first.nextAt!;f.advance(3_599_000);
 let entered!:()=>void,release!:()=>void;const enteredRead=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);
 f.response(async()=>{entered();await hold;return new Response('<main>Changed only once</main>',{headers:{'Content-Type':'text/html'}});});
 const body=requestCheck(first),running=f.api<ManualResponse>(a,body);await enteredRead;
 const reads=f.reads.length;
 assert.equal((await f.api<ManualResponse>(a,body)).data.kind,'checking');f.advance(2000);
 const [inFlight]=await f.list(a);assert.equal(inFlight.manualCheck?.state,'checking');assert.equal(inFlight.nextAt,due);
 assert.equal((await f.api<ManualResponse>(a,requestCheck(inFlight))).data.kind,'checking');
 await f.signed();assert.equal(f.reads.length,reads);release();const completed=(await running).data;
 assert.equal(completed.kind,'checked');assert.equal(completed.watch.nextAt,due+3600_000);
 assert.equal(completed.watch.manualCheck?.completedAt,Date.now());await f.signed();assert.equal(f.reads.length,reads);
 assert.equal((await f.api<ManualResponse>(a,body)).data.kind,'checked');assert.equal(f.reads.length,reads);assert.equal(f.sends.length,0);
});

test('manual click during a scheduled source read coalesces without stealing its lease; pausing a blocked manual read prevents persistence and delivery',async t=>{
 const f=await setup(t);f.allow([a]);const saved=(await f.save(a,(await f.review(a)).data.token)).data;
 let entered!:()=>void,release!:()=>void;
 const block=()=>{
  const started=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);
  f.response(async()=>{entered();await hold;return new Response('<main>Blocked source</main>',{headers:{'content-type':'text/html'}});});
  return started;
 };
 const baseline=block(),scheduled=f.signed();await baseline;
 const count=f.reads.length;assert.equal((await f.api<ManualResponse>(a,requestCheck(saved))).data.kind,'checking');assert.equal(f.reads.length,count);
 release();await scheduled;const [row]=await f.list(a);assert.equal(row.manualCheck,undefined);assert.equal(row.outcome,'Baseline saved');
 f.advance(120000);
 const runningSource=block(),body=requestCheck(row),manual=f.api<ManualResponse>(a,body);await runningSource;
 const [checking]=await f.list(a);assert.equal(checking.manualCheck?.state,'checking');
 const paused=(await f.api<StudentWatchView>(a,{operation:'pause',id:checking.id,version:checking.version})).data;
 assert.equal(paused.manualCheck?.state,'interrupted');release();assert.equal((await manual).status,409);
 const [stored]=await f.list(a);assert.equal(stored.status,'paused');assert.equal(stored.manualCheck?.state,'interrupted');assert.equal(stored.verifiedAt,row.verifiedAt);assert.equal(stored.pending,null);assert.equal(f.sends.length,0);
});

test('manual controls on paused, snoozed, stopped, expired and revoked watches leave source and destination untouched',async t=>{
 const f=await setup(t);f.allow([a,b]);const saved=(await f.save(a,(await f.review(a)).data.token)).data;
 let row=saved;
 for(const control of ['pause','snooze','stop']){
  const controlled=(await f.api<StudentWatchView>(a,{operation:control,id:row.id,version:row.version,...(control==='snooze'?{hours:24}:{})})).data;
  assert.equal((await f.api(a,requestCheck(controlled))).status,409);
  if(control!=='stop')row=(await f.api<StudentWatchView>(a,{operation:'resume',id:controlled.id,version:controlled.version})).data;
 }
 const r=(await f.api<StudentWatchReview>(a,{operation:'review',url,hours:1,telegram:false,endDate:'2026-11-25',endZone:'UTC'})).data;
 const exp=(await f.save(a,r.token)).data;f.advance(24*3600_000);assert.equal((await f.api(a,requestCheck(exp))).status,409);
 f.allow([b]);assert.equal((await f.api(a,requestCheck(saved))).status,404);assert.equal(f.reads.length,0);assert.equal(f.sends.length,0);
});

type WatchDeleteReview={token:string;expires:number;watch:{id:string;url:string;hours:number;telegram:boolean;status:string;source?:string;query?:string;phrase?:string}};
test('watch removal is a fresh signed two-step CAS, leaves only a bounded receipt tombstone, and blocks old create-token replay',async t=>{
 const f=await setup(t);f.allow([a,b]);
 const originalReview=await f.review(a),saved=(await f.save(a,originalReview.data.token)).data;
 const peer=await f.api(b,{operation:'reviewDelete',id:saved.id,version:saved.version});assert.equal(peer.status,409);
 const first=await f.api<WatchDeleteReview>(a,{operation:'reviewDelete',id:saved.id,version:saved.version});assert.equal(first.status,200);
 assert.deepEqual(Object.keys(first.data.watch).sort(),['hours','id','status','telegram','url']);assert.ok(first.data.expires>Date.now());
 const paused=await f.api<StudentWatchView>(a,{operation:'pause',id:saved.id,version:saved.version});assert.equal(paused.status,200);
 assert.equal((await f.api(a,{operation:'confirmDelete',token:first.data.token})).status,409);
 let fresh=await f.api<WatchDeleteReview>(a,{operation:'reviewDelete',id:saved.id,version:paused.data.version});assert.equal(fresh.status,200);
 assert.equal((await f.api(b,{operation:'confirmDelete',token:fresh.data.token})).status,409);
 assert.equal((await f.api(a,{operation:'confirmDelete',token:'forged'})).status,409);
 const accessPath='/api/student-workspace-access',scope=await (await import('../lib/oron/student-workspace.ts')).studentWorkspaceScope(owner,a);
 const grant=(await (await import('../lib/oron/student-workspace.ts')).studentWorkspace(a) as {mode:'student';grant:{generation:string|null}}).grant;
 assert.equal((await f.request(owner,accessPath,'POST',{actor:a,active:false,generation:grant.generation})).status,200);
 const revokedGeneration=String(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get('student-workspace-access:'+scope)!.value);
 assert.equal((await f.request(owner,accessPath,'POST',{actor:a,active:true,generation:revokedGeneration})).status,200);
 assert.equal((await f.api(a,{operation:'confirmDelete',token:fresh.data.token})).status,409);
 const [revoked]=await f.list(a);assert.equal(revoked.status,'revoked');
 fresh=await f.api<WatchDeleteReview>(a,{operation:'reviewDelete',id:revoked.id,version:revoked.version});assert.equal(fresh.status,200);assert.equal(fresh.data.watch.status,'revoked');
 const removed=await f.api<{status:string;id:string}>(a,{operation:'confirmDelete',token:fresh.data.token});assert.equal(removed.status,200);assert.deepEqual(removed.data,{status:'deleted',id:saved.id});
 assert.deepEqual(await f.list(a),[]);assert.deepEqual(await f.list(b),[]);
 const raw=f.sqlite.prepare('SELECT owner,kind,data FROM records WHERE id=?').get(saved.id) as {owner:string;kind:string;data:string};
 assert.equal(raw.owner,await (await import('../lib/oron/student-workspace.ts')).studentWorkspaceScope(owner,a));
 assert.equal(raw.kind,'student-public-page-watch-delete-tombstone');assert.deepEqual(Object.keys(JSON.parse(raw.data)).sort(),['expires','receipt']);
 const retry=await f.api<{status:string;id:string}>(a,{operation:'confirmDelete',token:fresh.data.token});assert.deepEqual(retry.data,removed.data);
 assert.equal((await f.save(a,originalReview.data.token)).status,409);
 assert.equal((await f.api(a,{operation:'stop',id:saved.id,version:saved.version})).status,409);
 f.advance(15*60_000);await purgeStudentWatchTombstones(Date.now());
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-public-page-watch-delete-tombstone'").get()?.n,0);
 assert.equal((await f.save(a,originalReview.data.token)).status,409);assert.deepEqual(await f.list(a),[]);
});

test('deleting during a claimed source read fences its late result and prevents a queued alert from returning',async t=>{
 const f=await setup(t);f.allow([a]);
 const saved=(await f.save(a,(await f.review(a)).data.token)).data;
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.response(async()=>{entered.resolve();await release.promise;return new Response('<main>Late source result</main>',{headers:{'Content-Type':'text/html'}});});
 const running=f.tick();await entered.promise;const [claimed]=await f.list(a);assert.ok(claimed.checkingSince);
 const review=await f.api<WatchDeleteReview>(a,{operation:'reviewDelete',id:claimed.id,version:claimed.version});assert.equal(review.status,200);
 assert.deepEqual((await f.api(a,{operation:'confirmDelete',token:review.data.token})).data,{status:'deleted',id:saved.id});
 const reads=f.reads.length;release.resolve();await running;await f.tick();assert.equal(f.reads.length,reads);assert.deepEqual(await f.list(a),[]);
});

test('a pending quiet-hours alert is discarded by deletion and never sends after its release time',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);await quiet(f,'10:00','13:00');
 const saved=(await f.save(a,(await f.review(a,url,true)).data.token)).data;await f.tick();
 f.advance();f.page('A change held in quiet hours');await f.tick();const [queued]=await f.list(a);assert.equal(queued.pending?.count,1);assert.equal(f.sends.length,0);
 const review=await f.api<WatchDeleteReview>(a,{operation:'reviewDelete',id:queued.id,version:queued.version});assert.equal(review.status,200);
 assert.equal((await f.api(a,{operation:'confirmDelete',token:review.data.token})).status,200);
 f.advance(2*3600000);await f.tick();await f.tick();assert.equal(f.sends.length,0);assert.deepEqual(await f.list(a),[]);
 assert.equal((await f.api(a,{operation:'reviewDelete',id:saved.id,version:saved.version})).status,409);
});

test('deleting a Telegram-created watch clears only its matching pending setup token',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);
 const workspace=await (await import('../lib/oron/student-workspace.ts')).studentWorkspace(a);assert.equal(workspace.mode,'student');if(workspace.mode!=='student')return;
 const binding=await (await import('../lib/oron/student-telegram.ts')).studentDeliveryBinding(workspace.grant);assert.ok(binding);
 const {studentWatchChat}=await import('../lib/oron/student-public-watch.ts');
 const prompted=await studentWatchChat(workspace.grant,binding,1,'watch https://www.gov.uk/student-finance every 1 hours and alert me here');
 assert.ok(prompted);const code=/confirm watch ([a-f0-9]{8})/.exec(prompted)?.[1];assert.ok(code);
 const confirmation=await studentWatchChat(workspace.grant,binding,2,'confirm watch '+code);
 assert.ok(confirmation);assert.match(confirmation,/^Watching /);
 const [saved]=await f.list(a),key='student-public-watch-review:'+workspace.grant.scope;
 const before=JSON.parse(String(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(key)!.value));assert.equal(before.code,code);assert.ok(before.token);
 const review=await f.api<WatchDeleteReview>(a,{operation:'reviewDelete',id:saved.id,version:saved.version});assert.equal(review.status,200);
 assert.equal((await f.api(a,{operation:'confirmDelete',token:review.data.token})).status,200);
 const after=JSON.parse(String(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(key)!.value));assert.deepEqual(Object.keys(after).sort(),['binding','update']);
 assert.equal(await studentWatchChat(workspace.grant,binding,3,'confirm watch '+code),'That watch review is unavailable. Send the page again.');
 assert.deepEqual(await f.list(a),[]);assert.equal(f.sends.length,0);
});

test('Telegram apprenticeship news watch requires the exact GOV.UK source and explicit confirmation',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);
 const workspace=await (await import('../lib/oron/student-workspace.ts')).studentWorkspace(a);assert.equal(workspace.mode,'student');if(workspace.mode!=='student')return;
 const binding=await (await import('../lib/oron/student-telegram.ts')).studentDeliveryBinding(workspace.grant);assert.ok(binding);
 const {studentWatchChat}=await import('../lib/oron/student-public-watch.ts');
 assert.equal(await studentWatchChat(workspace.grant,binding,1,'what apprenticeship jobs are open?'),null);
 assert.equal(await studentWatchChat(workspace.grant,binding,2,'watch apprenticeships'),null);
 const prompt=await studentWatchChat(workspace.grant,binding,3,'watch GOV.UK apprenticeship news every 6 hours and alert me here');
 assert.ok(prompt);assert.match(prompt,/GOV\.UK apprenticeship news \(https:\/\/www\.gov\.uk\/search\/news-and-communications\.atom\?topic=aaeb7f58-d410-4c42-8775-05b0bdeceeea\)/);
 assert.match(prompt,/Send one change alert to this private chat/);assert.match(prompt,/Reply “confirm watch [a-f0-9]{8}”/);assert.deepEqual(await f.list(a),[]);
 const code=/confirm watch ([a-f0-9]{8})/.exec(prompt)?.[1];assert.ok(code);
 const confirmation=await studentWatchChat(workspace.grant,binding,4,'confirm watch '+code);assert.match(confirmation??'',/^Watching GOV\.UK apprenticeship news every 6 hours/);
 const [saved]=await f.list(a);assert.equal(saved.source,'govuk-apprenticeships');assert.equal(saved.hours,6);assert.equal(saved.telegram,true);
});

test('an invited student explicitly creates a private Telegram watch and revoking access stops unattended reads',async t=>{
 const f=await setup(t);f.allow([]);f.allowDelivery([]);
 const actor='watch-invitee',peer='watch-peer',invitations='/api/student-invitations',join='/api/student-workspace/invitation';
 async function invite(student:string){
  const issue=await f.request(owner,invitations,'POST',{operation:'create',email:student+'@example.test'});
  assert.equal(issue.status,200);const {code}=await issue.json() as {code:string};
  assert.equal((await f.api(student)).status,404);
  const pending=await f.request(student,join,'POST',{operation:'preview',code});
  assert.equal(pending.status,200);assert.equal((await f.api(student)).status,404);
  const accepted=await f.request(student,join,'POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
  assert.equal(accepted.status,200);
 }
 await invite(actor);await invite(peer);
 assert.deepEqual(await f.list(actor),[]);assert.deepEqual(await f.list(peer),[]);
 assert.equal((await f.api(owner)).status,404);
 assert.equal((await f.api(actor,{operation:'review',source:'sec-filings',url:'https://www.sec.gov/edgar/browse/?CIK=320193',hours:1})).status,404);
 await f.signed();assert.equal(f.reads.length,0);assert.equal(f.sends.length,0);
 await f.link(actor,101);await f.link(peer,202);
 await f.hook(f.update(101,'Watch '+url+' every 1 hour and alert me here',55201));
 const code=/confirm watch ([a-z0-9]{8})/.exec(f.sends.at(-1)!.text)?.[1];
 assert.ok(code);assert.deepEqual(f.reads,[]);assert.deepEqual(await f.list(actor),[]);
 await f.hook(f.update(202,'confirm watch '+code,55202));assert.deepEqual(await f.list(peer),[]);
 await f.hook(f.update(101,'confirm watch '+code,55203));
 const [watch]=await f.list(actor);assert.equal(watch.status,'active');assert.equal(watch.telegram,true);
 assert.equal(watch.nextAt,Date.now());
 const chatReplies=f.sends.length;
 Object.assign(env,{AUTOMATION_SECRET:'watch-legacy-automation-fixture'});
 for(const wake of [
  new Request('http://localhost/api/service/tick',{method:'POST',body:'{}'}),
  new Request('http://localhost/api/automation/tick',{method:'POST',body:'{}',headers:{Authorization:'Bearer watch-legacy-automation-fixture'}}),
 ]){
  const response=await POST(wake);
  assert.equal(response.status,200,await response.text());
 }
 assert.equal(f.reads.length,0,'legacy service and automation wakes cannot process an invitation-scoped watch');
 assert.equal((await f.list(actor))[0].outcome,'Awaiting first check');
 await f.signed();assert.equal((await f.list(actor))[0].outcome,'Baseline saved');
 assert.equal(f.sends.length,chatReplies);
 f.advance();f.page('Published after the baseline');await f.signed();await f.signed();
 const [changed]=await f.list(actor);
 assert.equal(changed.outcome,'Visible text changed');
 assert.match(changed.alert,/Sent · Telegram message/);
 assert.deepEqual(f.sends.slice(chatReplies).map(message=>message.chatId),['101']);
 assert.match(f.sends.at(-1)!.text,/https:\/\/www\.gov\.uk\/student-finance/);
 assert.equal((await f.api(peer,{operation:'pause',id:changed.id,version:changed.version})).status,409);

 const access='/api/student-workspace-access';
 async function accessRow(){
  const roster=await f.request(owner,access);assert.equal(roster.status,200);
  const {participants}=await roster.json() as {participants:{actor:string;generation:string|null;active:boolean;publicWatches:boolean}[]};
  const participant=participants.find(student=>student.actor===actor);assert.ok(participant);
  return participant;
 }
 const record=await accessRow();
 assert.equal(record.publicWatches,true);
 const revoke=await f.request(owner,access,'POST',{actor,active:false,generation:record.generation});
 assert.equal(revoke.status,200);
 f.advance();const reads=f.reads.length;
 await f.signed();
 assert.equal((await f.api(actor)).status,404);assert.equal(f.reads.length,reads);
 assert.equal(f.sends.length,chatReplies+1);
 assert.deepEqual(await f.list(peer),[]);
 const revoked=await accessRow();
 assert.equal(revoked.active,false);
 assert.equal((await f.request(owner,access,'POST',{actor,active:true,generation:revoked.generation})).status,200);
 assert.equal((await f.list(actor))[0].status,'revoked','restoring a workspace does not reactivate a watch from the previous generation');
 f.advance();await f.signed();assert.equal(f.reads.length,reads);assert.equal(f.sends.length,chatReplies+1);
});

// Historical fix 84cae8ab
for(const baseline of [null,'stored-success'])for(const recorded of [null,4])test('Legacy unavailable watch projects only its saved evidence: '+(baseline??'missing')+' / '+recorded,async t=>{
 const f=await setup(t);f.allow([a]);const watch=(await f.save(a,(await f.review(a)).data.token)).data;
 const priorOutcome='Source unavailable; previous baseline retained',checkedAt=Date.now()-13_000;
 f.sqlite.prepare("UPDATE records SET data=json_set(json_remove(data,'$.verifiedAt','$.failureAt','$.failureReason'),'$.baseline',?,'$.checkedAt',?,'$.consecutiveFailures',?,'$.outcome',?) WHERE id=?").run(baseline,checkedAt,recorded,priorOutcome,watch.id);
 const [view]=await f.list(a);
 assert.deepEqual({outcome:view.outcome,failureAt:view.failureAt,verifiedAt:view.verifiedAt,consecutiveFailures:view.consecutiveFailures},{
  outcome:baseline?priorOutcome:'Source could not be verified',failureAt:checkedAt,verifiedAt:null,consecutiveFailures:recorded??0,
 });
 assert.equal(f.reads.length,0);
});
