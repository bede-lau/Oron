import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {tickHeaders} from '../../scheduler-service/index.mjs';
import type {StudentWatchReview,StudentWatchView} from '../lib/oron/student-public-watch.ts';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
const {POST}=await import('../app/api/[...path]/route.ts');
const a='student-a',b='student-b',path='/api/student-workspace/watches',provider='https://data.sec.gov/submissions/CIK';
const tickers={AAPL:'0000320193',MSFT:'0000789019'} as const;
type Ticker=keyof typeof tickers;
const index=(symbol:Ticker,n:number)=>tickers[symbol]+'-26-'+String(n).padStart(6,'0');
async function setup(t:TestContext){
  const f=await studentTelegramFixture();t.after(f.close);
  const cfg=env as unknown as Record<string,unknown>,contact='fixture-sec@example.invalid',both=JSON.stringify([a,b]);
  const secret='isolated-sec-watch-scheduler-secret'.repeat(2);
  Object.assign(cfg,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:both,STUDENT_SEC_FILINGS_PARTICIPANTS:both,SEC_CONTACT_EMAIL:contact,SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:secret});
  let now=Date.parse('2026-11-25T10:00:00Z');
  t.mock.method(Date,'now',()=>now);
  const rows:Record<Ticker,number[]>={AAPL:[1],MSFT:[9]},reads:string[]=[];
  const original=globalThis.fetch;
  let upstream:(()=>Response)|undefined;
  globalThis.fetch=async(target,init)=>{
    const address=String(target);
    if(address.startsWith('https://api.telegram.org/'))return original(target,init);
    assert.ok(address===provider+tickers.AAPL+'.json'||address===provider+tickers.MSFT+'.json','unexpected public read');
    const issuer:Ticker=address.includes(tickers.AAPL)?'AAPL':'MSFT';
    assert.equal(init?.credentials,'omit');assert.equal(init?.redirect,'manual');
    assert.deepEqual(Object.fromEntries(new Headers(init?.headers)),{accept:'application/json','user-agent':'Oron filing reader '+String(cfg.SEC_CONTACT_EMAIL)});
    reads.push(issuer);
    return upstream?upstream():Response.json({cik:Number(tickers[issuer]),tickers:[issuer],filings:{recent:{
      accessionNumber:rows[issuer].map(n=>index(issuer,n)),form:rows[issuer].map(()=>'10-Q/A'),filingDate:rows[issuer].map(()=>'2026-11-24')
    }}});
  };
  const api=async<T>(actor:string,body?:object)=>{const r=await f.request(actor,path,body?'POST':'GET',body);return {status:r.status,data:await r.json() as T};};
  const review=(actor:string,issuer:string,telegram=false,hours=1)=>api<StudentWatchReview>(actor,{operation:'review',source:'sec-filings',url:issuer,hours,telegram});
  const save=(actor:string,token:string)=>api<StudentWatchView>(actor,{operation:'confirm',token});
  const create=async(actor:string,issuer:Ticker,telegram=false,hours=1)=>{
    const r=await review(actor,issuer,telegram,hours);assert.equal(r.status,200);
    const created=await save(actor,r.data.token);assert.equal(created.status,200);return created.data;
  };
  const list=async(actor:string)=>(await api<{watches:StudentWatchView[]}>(actor)).data.watches;
  const tick=async()=>{
    const r=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(secret,now,{automationId:'sec-watch-fixture'}) as Record<string,string>,body:'{}'}));
    assert.equal(r.status,200);
  };
  return {...f,cfg,contact,both,rows,reads,review,save,create,api,list,tick,advance:(ms=3_600_000)=>{now+=ms;},upstream:(fn?:()=>Response)=>{upstream=fn;}};
}
test('SEC watch binds the exact issuer, two enrollments, configured contact and private destination at review and save',async t=>{
  const f=await setup(t);
  f.cfg.STUDENT_SEC_FILINGS_PARTICIPANTS=JSON.stringify([a]);
  assert.equal((await f.review(b,'AAPL')).status,404);
  f.cfg.STUDENT_PUBLIC_WATCH_PARTICIPANTS=JSON.stringify([b]);
  assert.equal((await f.review(a,'AAPL')).status,404);
  f.cfg.STUDENT_PUBLIC_WATCH_PARTICIPANTS=f.both;
  assert.equal((await f.review(a,'AAPL',true)).status,409);
  for(const source of ['GOOG','Apple','https://www.sec.gov/edgar/browse/?CIK=0000320193&owner=exclude&x=1'])
    assert.equal((await f.review(a,source)).status,400);
  assert.equal((await f.api(a,{operation:'review',source:'sec-filings',url:'AAPL',issuer:'MSFT',hours:1,telegram:false})).status,400);
  const reviewed=await f.review(a,'AAPL');assert.equal(reviewed.status,200);
  assert.match(reviewed.data.coverage,/latest 50/i);assert.match(reviewed.data.coverage,/filed day/i);
  assert.ok(!JSON.stringify(reviewed.data).match(/[a-f0-9]{64}/));assert.ok(!JSON.stringify(reviewed.data).includes('secBinding'));assert.ok(!JSON.stringify(reviewed.data).includes(f.contact));
  f.cfg.SEC_CONTACT_EMAIL='different@example.invalid';assert.equal((await f.save(a,reviewed.data.token)).status,409);
  delete f.cfg.SEC_CONTACT_EMAIL;assert.equal((await f.review(a,'AAPL')).status,409);
  f.cfg.SEC_CONTACT_EMAIL=f.contact;f.cfg.STUDENT_SEC_FILINGS_PARTICIPANTS=f.both;
  assert.equal((await f.save(b,reviewed.data.token)).status,409);
  const row=await f.save(a,reviewed.data.token);assert.equal(row.status,200);
  assert.equal(row.data.url,'https://www.sec.gov/edgar/browse/?CIK=0000320193&owner=exclude');
  assert.equal((await f.save(a,(await f.review(a,'AAPL')).data.token)).status,409);
  assert.deepEqual(f.reads,[]);assert.deepEqual(await f.list(b),[]);
  assert.ok(!JSON.stringify(f.sqlite.prepare('SELECT data FROM records').all()).includes(f.contact));
});

test('signed scheduler silently baselines, detects same-day accessions, retains evidence on outage and isolates private delivery',async t=>{
  const f=await setup(t);await f.link(a,101);
  await f.create(a,'AAPL',true);await f.create(b,'MSFT');await f.tick();
  assert.deepEqual(f.reads.sort(),['AAPL','MSFT']);assert.equal(f.sends.length,0);
  f.rows.AAPL=[2,1];f.rows.MSFT=[10,9];f.advance();await f.tick();
  assert.equal(f.sends.length,1);assert.equal(f.sends[0].chatId,'101');
  assert.match(f.sends[0].text,/^SEC issuer filings · 1 filing new in the feed\n/);
  assert.doesNotMatch(f.sends[0].text,/[a-f0-9]{64}|secBinding/);
  assert.match(f.sends[0].text,/AAPL Form 10-Q\/A · Filed 2026-11-24/);
  assert.match(f.sends[0].text,/www\.sec\.gov\/Archives\/edgar\/data\/320193\/000032019326000002\/0000320193-26-000002-index.htm/);
  assert.doesNotMatch(f.sends[0].text,/MSFT|fixture|UTC|student-|accept/i);
  const before=(await f.list(a))[0];assert.equal(before.news?.[0].id,index('AAPL',2));assert.equal((await f.list(b))[0].news?.[0].id,index('MSFT',10));
  f.advance();f.upstream(()=>new Response(null,{status:503}));await f.tick();
  assert.equal((await f.list(a))[0].verifiedAt,before.verifiedAt);
  f.advance(15*60_000);f.upstream(()=>new Response(null,{status:302,headers:{location:'https://other.example/'}}));await f.tick();
  const redirected=(await f.list(a))[0];assert.equal(redirected.verifiedAt,before.verifiedAt);assert.equal(redirected.news?.[0].id,before.news?.[0].id);assert.equal(f.sends.length,1);
  f.advance(15*60_000);f.upstream();f.rows.AAPL=[1];await f.tick();
  f.advance();f.rows.AAPL=[1,2];await f.tick();await f.tick();assert.equal(f.sends.length,1);
  f.rows.AAPL=[3,2,1];f.advance();await f.tick();assert.equal(f.sends.length,2);
});

for(const phase of ['roster','contact rotation','final permit','observation'] as const)test('SEC '+phase+' prevents old quiet alerts or observations from escaping',async t=>{
  const f=await setup(t);await f.link(a,101);
  const quiet='/api/student-workspace/notification-preferences';
  const prior=await (await f.request(a,quiet)).json() as {version:string|null;grantVersion:string|null};
  assert.equal((await f.request(a,quiet,'POST',{version:prior.version,grantVersion:prior.grantVersion,timeZone:'UTC',quietHours:{start:'09:00',end:'18:00'}})).status,200);
  await f.create(a,'AAPL',true,6);await f.tick();f.advance(6*3600000);f.rows.AAPL=[1,2];
  if(phase==='observation')f.upstream(()=>{f.cfg.SEC_CONTACT_EMAIL='rotated@example.invalid';return Response.json({cik:320193,tickers:['AAPL'],filings:{recent:{form:['10-Q'],filingDate:['2026-11-24'],accessionNumber:[index('AAPL',2)]}}});});
  await f.tick();
  if(phase!=='observation')assert.equal((await f.list(a))[0].pending?.count,1);
  const reads=f.reads.length;
  if(phase==='roster')f.cfg.STUDENT_SEC_FILINGS_PARTICIPANTS=JSON.stringify([b]);
  if(phase==='contact rotation')f.cfg.SEC_CONTACT_EMAIL='rotated@example.invalid';
  if(phase==='final permit')f.onNext('SELECT 1 AS ok FROM records WHERE owner=? AND kind=? AND id=?',()=>{delete f.cfg.SEC_CONTACT_EMAIL;});
  f.advance(2*3600000);await f.tick();
  assert.equal(f.sends.length,0);assert.equal(f.reads.length,reads);
  const masked=(await f.list(a))[0];assert.equal(masked.pending,null);assert.deepEqual(masked.news,[]);assert.equal(masked.status,'paused');
  f.cfg.SEC_CONTACT_EMAIL=f.contact;f.cfg.STUDENT_SEC_FILINGS_PARTICIPANTS=f.both;
  const restored=(await f.list(a))[0];assert.equal(restored.status,'paused');assert.equal(restored.pending,null);
  f.advance(24*3600000);await f.tick();assert.equal(f.sends.length,0);assert.equal(f.reads.length,reads);
});

test('manual SEC checks require live exact contact binding and SEC enrollment before any new source read',async t=>{
 const f=await setup(t);const row=await f.create(a,'AAPL');await f.tick();const [current]=await f.list(a);
 const request={operation:'checkNow',id:row.id,version:current.version,requestId:crypto.randomUUID()};
 const reads=f.reads.length;f.cfg.STUDENT_SEC_FILINGS_PARTICIPANTS=JSON.stringify([b]);
 assert.equal((await f.api(a,request)).status,409);assert.equal(f.reads.length,reads);
 f.cfg.STUDENT_SEC_FILINGS_PARTICIPANTS=f.both;f.cfg.SEC_CONTACT_EMAIL='new-contact@example.invalid';
 assert.equal((await f.api(a,request)).status,409);assert.equal(f.reads.length,reads);assert.equal(f.sends.length,0);
});

test('bounded same-day watch retains stable admission floor past 200 IDs and does not replay dropped or evicted filings',async t=>{
  const f=await setup(t);await f.create(a,'AAPL');
  const batch=(start:number,count:number)=>Array.from({length:count},(_,i)=>start+i);
  f.rows.AAPL=batch(1,55);await f.tick();
  for(const start of [56,106,156,206]){
    f.advance();f.rows.AAPL=batch(start,50);await f.tick();
    assert.equal((await f.list(a))[0].news?.length,50);
  }
  f.advance();f.rows.AAPL=[1,5,6,55,56];await f.tick();assert.equal((await f.list(a))[0].outcome,'No change');
  f.advance();f.rows.AAPL=[256,55,6];await f.tick();assert.deepEqual((await f.list(a))[0].news?.map(n=>n.id),[index('AAPL',256)]);
});
