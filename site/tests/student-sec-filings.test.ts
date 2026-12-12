import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {readFilings,type SecIssuer} from '../lib/oron/sec-filings.ts';
import {studentWorkspaceScope,updateStudentAccess} from '../lib/oron/student-workspace.ts';
import {studentFixture} from './student-workspace-fixture.ts';

const kind=async(response:Response)=>(await response.json() as {kind:string}).kind;
const path='/api/student-workspace/sec-filings', contact='operator-fixture@example.invalid';
const tickers={AAPL:'0000320193',MSFT:'0000789019'};
const browse=(issuer:SecIssuer)=>'https://www.sec.gov/edgar/browse/?CIK='+tickers[issuer]+'&owner=exclude';
const endpoint=(issuer:SecIssuer)=>'https://data.sec.gov/submissions/CIK'+tickers[issuer]+'.json';
const accession=(issuer:SecIssuer,n:number)=>tickers[issuer]+'-26-'+String(n).padStart(6,'0');
const acceptance=(n:number)=>'2026-11-'+String(n).padStart(2,'0')+'T17:00:00Z';
function filings(issuer:SecIssuer,days=[1],forms=days.map(()=>'10-Q')){
  return {cik:Number(tickers[issuer]),tickers:[issuer],name:'private fixture extra field',filings:{recent:{
    form:forms,filingDate:days.map(n=>acceptance(n).slice(0,10)),acceptanceDateTime:days.map(acceptance),accessionNumber:days.map(n=>accession(issuer,n)),
    primaryDocument:days.map(()=>'https://untrusted.example.invalid/')
  }}};
}
function setup(t:TestContext){
  const f=studentFixture(),cfg=env as unknown as Record<string,unknown>;
  t.after(f.close);
  let now=Date.parse('2026-11-27T12:00:00Z');
  t.mock.method(Date,'now',()=>now);
  cfg.SEC_CONTACT_EMAIL=contact;
  cfg.STUDENT_SEC_FILINGS_PARTICIPANTS='["student-a","student-b"]';
  let handler:typeof fetch=()=>{throw Error('Unexpected synthetic provider request');};
  const calls:{url:string;init?:RequestInit}[]=[];
  t.mock.method(globalThis,'fetch',(input:RequestInfo|URL,init?:RequestInit)=>{
    calls.push({url:String(input),init});return handler(input,init);
  });
  const post=(actor:string|null='student-a',issuer:SecIssuer='AAPL')=>f.request(actor,path,'POST',{issuer});
  return {...f,cfg,calls,post,respond:(fn:typeof fetch)=>{handler=fn;},advance:(ms:number)=>{now+=ms;}};
}

test('only an explicitly enrolled student can request an exact public issuer; missing contact hands off without traffic',async t=>{
  const f=setup(t);
  f.cfg.STUDENT_SEC_FILINGS_PARTICIPANTS='["student-a","private-owner","outside"]';
  for(const actor of ['student-b','private-owner','outside'])assert.equal((await f.post(actor)).status,404);
  assert.equal((await f.post(null)).status,401);
  assert.equal((await f.request('student-a',path,'POST',{issuer:'AAPL'},'https://other.example')).status,403);
  assert.equal((await f.request('student-a',path)).status,405);
  for(const value of [{},{issuer:'Apple'},{issuer:320193},{issuer:'aapl'},{issuer:'MSFT',actor:'student-b'},{issuer:'AAPL',url:endpoint('MSFT')}])
    assert.equal((await f.request('student-a',path,'POST',value)).status,400);
  for(const value of [undefined,'invalid','bad\r\nHeader: injected']){
    f.cfg.SEC_CONTACT_EMAIL=value;
    const response=await f.post();
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{kind:'unavailable',reason:'configuration',issuer:'AAPL',sourceUrl:browse('AAPL')});
  }
  delete f.cfg.STUDENT_SEC_FILINGS_PARTICIPANTS;
  assert.equal((await f.post()).status,404);
  assert.equal(f.calls.length,0);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key LIKE 'provider:sec%'").get()?.n,0);
});

test('two enrolled sessions see verified issuers and the five newest supported filings, empty separately from outage',async t=>{
  const f=setup(t),days=[2,22,1,16,7,18,5,24],forms=['10-Q','10-K/A','8-K','10-Q/A','8-K/A','8-K','10-K','4'];
  f.respond(async url=>Response.json(String(url)===endpoint('AAPL')?filings('AAPL',days,forms):filings('MSFT',[20],['4'])));
  const response=await f.post();
  assert.equal(response.headers.get('cache-control'),'no-store');
  const expected=[22,18,16,7,5].map(n=>({form:forms[days.indexOf(n)],filedDate:acceptance(n).slice(0,10),
    url:'https://www.sec.gov/Archives/edgar/data/320193/'+accession('AAPL',n).replaceAll('-','')+'/'+accession('AAPL',n)+'-index.htm'}));
  assert.deepEqual(await response.json(),{kind:'available',issuer:'AAPL',checkedAt:Date.now(),items:expected,sourceUrl:endpoint('AAPL')});
  assert.deepEqual(await (await f.post('student-b','MSFT')).json(),{kind:'available',issuer:'MSFT',checkedAt:Date.now(),items:[],sourceUrl:endpoint('MSFT')});
  f.respond(async()=>new Response(null,{status:503}));
  assert.deepEqual(await (await f.post('student-b','MSFT')).json(),{kind:'unavailable',issuer:'MSFT',reason:'provider',sourceUrl:browse('MSFT')});
  assert.deepEqual(f.calls.map(c=>c.url),[endpoint('AAPL'),endpoint('MSFT'),endpoint('MSFT')]);
  for(const {init} of f.calls){
    assert.equal(init?.credentials,'omit');assert.equal(init?.redirect,'manual');assert.equal(init?.body,undefined);
    assert.deepEqual(Object.fromEntries(new Headers(init?.headers)),{accept:'application/json','user-agent':'Oron filing reader '+contact});
  }
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM records').get()?.n,0);
});

test('invalid issuer, malformed forms, unsafe accessions, malformed filed dates or unbounded bodies cannot become verified empty',async t=>{
  const f=setup(t);
  const data=filings('AAPL'),recent=data.filings.recent;
  const withRecent=(patch:Record<string,unknown>)=>({...data,filings:{recent:{...recent,...patch}}});
  const invalid=[
    {...data,cik:['320193']},{...data,cik:789019},{...data,tickers:['MSFT']},withRecent({form:[null]}),withRecent({form:['']}),
    withRecent({form:['8-K','10-Q']}),withRecent({accessionNumber:['../../../bad']}),withRecent({filingDate:['2026-02-30']}),withRecent({filingDate:undefined}),withRecent({filingDate:[]}),
    withRecent({filingDate:['2026-11-28']}),withRecent({filingDate:['2026-11-21T12:00:00Z']}),
    filings('AAPL',[1,1])
  ];
  for(const make of [...invalid.map(data=>()=>Response.json(data)),()=>new Response('text'),()=>new Response('{}',{headers:{'content-type':'application/json','content-length':'2000001'}})]){
    f.advance(1000);f.respond(async()=>make());
    assert.deepEqual(await (await f.post()).json(),{kind:'unavailable',issuer:'AAPL',reason:'provider',sourceUrl:browse('AAPL')});
  }
  assert.equal(f.calls.length,invalid.length+2);
});

test('Apple shifted submissions clock cannot be presented as acceptance or determine a same-day sample',async t=>{
  const f=setup(t);
  const data=filings('AAPL',[20,19,18,17,16,15,14]),rows=data.filings.recent;
  rows.filingDate=rows.form.map(()=>'2026-07-31');
  rows.acceptanceDateTime=rows.form.map((_,i)=>i===0?'2026-07-31T14:01:02.000Z':'2026-07-31T23:59:59.000Z');
  // The last row carries a later filed date and an earlier submissions clock.
  rows.filingDate[6]='2026-08-03';rows.acceptanceDateTime[6]='2026-07-30T12:00:00Z';
  const check=async()=>{
    const result=await (await f.post()).json() as {items:{url:string;filedDate:string}[];checkedAt:number};
    const expected=[14,20,19,18,17].map(n=>({form:'10-Q',filedDate:n===14?'2026-08-03':'2026-07-31',
      url:'https://www.sec.gov/Archives/edgar/data/320193/'+accession('AAPL',n).replaceAll('-','')+'/'+accession('AAPL',n)+'-index.htm'}));
    assert.deepEqual(result.items,expected);assert.equal(result.checkedAt,Date.now());
  };
  f.respond(async()=>Response.json(data));
  await check();
  rows.accessionNumber.reverse();rows.filingDate.reverse();
  // The student projection does not even require the unreliable acceptance column.
  f.respond(async()=>Response.json({...data,filings:{recent:{...rows,acceptanceDateTime:undefined}}}));
  await check();assert.equal(f.calls.length,2);
});

test('admission is atomic with current enrollment; late release across revoke-and-restore is fenced',async t=>{
  const f=setup(t),scope=await studentWorkspaceScope('private-owner','student-a');
  const key='student-workspace-access:'+scope;
  f.onNext('SELECT ?,?,? WHERE 1',()=>{f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run(key,'revoked:'+crypto.randomUUID(),Date.now());});
  assert.equal((await f.post()).status,404);assert.equal(f.calls.length,0);
  const version=()=>f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(key)?.value as string;
  assert.equal(await updateStudentAccess('private-owner','student-a',true,version()),true);
  f.respond(async()=>{
    assert.equal(await updateStudentAccess('private-owner','student-a',false,version()),true);
    assert.equal(await updateStudentAccess('private-owner','student-a',true,version()),true);
    return Response.json(filings('AAPL'));
  });
  const discarded=await f.post();
  assert.equal(discarded.status,404);assert.doesNotMatch(await discarded.text(),/Archives|filedDate|fixture extra/);
  assert.equal(f.calls.length,1);
  f.onNext('SELECT ?,?,? WHERE 1',()=>{f.cfg.STUDENT_SEC_FILINGS_PARTICIPANTS='["student-b"]';});
  assert.equal((await f.post()).status,404);assert.equal(f.calls.length,1);
});

test('student and existing reader share bounded admission, discard late tickets and respect upstream Retry-After',async t=>{
  const f=setup(t);
  f.respond(async url=>Response.json(filings(String(url)===endpoint('MSFT')?'MSFT':'AAPL')));
  f.onNext('SELECT ?,?,? WHERE 1',()=>f.advance(1000));
  assert.equal(await kind(await f.post()),'unavailable');assert.equal(f.calls.length,0);
  await readFilings('sec:MSFT',contact);
  const attempts=await Promise.all(Array.from({length:10},(_,i)=>f.post(i%2?'student-b':'student-a').then(kind)));
  assert.equal(attempts.filter(value=>value==='available').length,3);assert.equal(f.calls.length,4);
  f.advance(1000);
  f.respond(async()=>new Response(null,{status:429,headers:{'Retry-After':'120'}}));
  assert.equal(await kind(await f.post()),'unavailable');assert.equal(f.calls.length,5);
  f.advance(119999);
  await assert.rejects(readFilings('sec:AAPL',contact),/busy/);assert.equal(f.calls.length,5);
  f.advance(1);f.respond(async()=>Response.json(filings('MSFT')));
  assert.equal(await kind(await f.post('student-b','MSFT')),'available');assert.equal(f.calls.length,6);
  f.sqlite.prepare("UPDATE keys SET value='corrupt' WHERE key='provider:sec-filings:admission'").run();
  assert.equal(await kind(await f.post()),'unavailable');assert.equal(f.calls.length,6);
});

test('a redirect cannot poison SEC cooldown or become verified empty',async t=>{
 const f=setup(t);
 f.respond(async()=>new Response('{"filings":{"recent":{}}}',{status:302,headers:{location:'https://other.example/', 'content-type':'application/json','Retry-After':'3600'}}));
 const denied=await (await f.post()).json() as {kind:string};assert.equal(denied.kind,'unavailable');assert.equal(f.calls.length,1);
 const admission=f.sqlite.prepare("SELECT value FROM keys WHERE key='provider:sec-filings:admission'").get();
 assert.equal(JSON.parse(String(admission?.value)).blockedUntil,0);
 f.respond(async()=>Response.json(filings('AAPL')));
 const recovered=await (await f.post()).json() as {kind:string};assert.equal(recovered.kind,'available');assert.equal(f.calls.length,2);
 assert.ok(f.calls.every(call=>call.url===endpoint('AAPL')));
});

test('historical SEC projection sorts by filed date and a stable accession tie across source order',async t=>{
 const f=setup(t);
 for(const [actor,issuer] of [['student-a','AAPL'],['student-b','MSFT']] as const){
  for(const order of [[15,22,23,11,10,17,21],[21,17,10,11,23,22,15]]){
   const official=(n:number)=>n===10?'2026-08-03':'2026-07-31';
   const payload=filings(issuer,order);
   const rows=payload.filings.recent;
   f.respond(async()=>Response.json({...payload,filings:{recent:{...rows,
    filingDate:order.map(official),
    acceptanceDateTime:order.map(n=>n===10?'2026-07-30T00:00:00Z':'2026-07-31T23:59:59.000Z')
   }}}));
   const response=await f.post(actor,issuer);
   assert.equal(response.status,200);
   const result=await response.json() as {items:{url:string;filedDate:string}[]};
   assert.deepEqual(result.items.map(item=>[new URL(item.url).pathname.split('/').at(-1),item.filedDate]),
    [10,23,22,21,17].map(n=>[accession(issuer,n)+'-index.htm',official(n)]),issuer);
  }
 }
 assert.equal(f.calls.length,4);
});
