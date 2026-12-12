import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture} from './student-workspace-fixture.ts';
import {GoogleClient,ProviderApiError} from '../lib/oron/providers.ts';
import {syncSource} from '../lib/oron/sources.ts';
import {saveSettings,seal} from '../lib/oron/store.ts';

type Outcome='unauthorized'|'permission'|'missing'|'quota'|'limited'|'timeout';
function response(outcome:Outcome){
 if(outcome==='timeout')throw new DOMException('Read deadline exceeded','TimeoutError');
 if(outcome==='quota')return Response.json({error:{errors:[{reason:'userRateLimitExceeded'}]}},{status:403});
 const status={permission:403,missing:404,unauthorized:401,limited:429}[outcome];
 return new Response(null,{status,headers:outcome==='limited'?{'Retry-After':'10'}:{}});
}
function gate(){
 let release!:()=>void;
 const promise=new Promise<void>(resolve=>{release=resolve;});
 return {promise,release};
}
function detailWave(){
 const ids=['a','b','c','unstarted'],started:string[]=[],ready=gate();
 const gates=[gate(),gate(),gate()];
 const outcomes:Outcome[]=[];
 const fetcher:typeof fetch=async input=>{
  const url=new URL(String(input));
  if(url.pathname.endsWith('/messages'))return Response.json({messages:ids.map(id=>({id}))});
  const id=url.pathname.split('/').at(-1)!;
  const index=ids.indexOf(id);assert.ok(index>=0&&index<3,'A new detail started after the failure');
  started.push(id);if(started.length===3)ready.release();
  await gates[index].promise;
  return response(outcomes[index]);
 };
 async function finish(...values:Outcome[]){
  await ready.promise;
  for(const [index,value] of values.entries()){
   outcomes[index]=value;gates[index].release();
   await new Promise<void>(resolve=>setImmediate(resolve));
  }
  assert.deepEqual(started,ids.slice(0,3));
 }
 return {fetcher,finish};
}
for(const [first,second,status] of [
 ['unauthorized','timeout',401],['timeout','unauthorized',401],['permission','unauthorized',401],
 ['unauthorized','permission',401],['permission','timeout',403],['timeout','missing',404],
 ['quota','permission',403],['quota','timeout',403],['timeout','limited',429],
] as const){
 test('Gmail drains '+first+' then '+second+' without losing authoritative evidence',async()=>{
  const wave=detailWave(),client=new GoogleClient('fixture',{fetcher:wave.fetcher});
  const read=assert.rejects(client.listGmail('in:inbox',4),error=>{
   assert.ok(error instanceof ProviderApiError);assert.equal(error.status,status);
   if(second==='limited')assert.equal(error.retryAfterSeconds,10);
   if(first==='quota'&&second==='timeout')assert.match(error.message,/rate limit/i);
   if(second==='permission'&&status===403)assert.match(error.message,/denied access/i);
   return true;
  });
  await wave.finish(first,second,'timeout');await read;
 });
}
for(const primary of ['unauthorized','permission','quota'] as const){
 test('saved Gmail source retention follows '+primary+' when another detail times out',async t=>{
  const f=studentFixture();t.after(f.close);const owner='private-owner';
  await saveSettings(owner,{googleConnectionId:'fixture-google',googleAccessToken:await seal('synthetic',owner),googleExpires:Date.now()+3600000});
  const insert=f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
  for(const provider of ['gmail','calendar'])insert.run(provider,owner,'source',JSON.stringify({provider,revision:1,status:'ready',accessStatus:'available',content:'synthetic prior snapshot',selection:{limit:4}}),1,1);
  const prior=globalThis.fetch,wave=detailWave();globalThis.fetch=wave.fetcher;t.after(()=>{globalThis.fetch=prior;});
  const read=assert.rejects(syncSource(owner,'gmail',{automatic:true}),e=>Object(e).status===(primary==='quota'?502:409));
  await wave.finish(primary,'timeout','timeout');await read;
  const row=(id:string)=>JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(id)?.data));
  const gmail=row('gmail'),calendar=row('calendar');
  if(primary==='quota'){
   assert.equal(gmail.status,'stale');assert.equal(gmail.content,'synthetic prior snapshot');assert.equal(gmail.revision,1);
  }else{assert.equal(gmail.status,'revoked');assert.equal(gmail.content,'');}
  assert.equal(calendar.status,primary==='unauthorized'?'revoked':'ready');
 });
}

for (const [outcomes,status] of [
  [['unauthorized','permission','timeout'],401],
  [['permission','unauthorized','limited'],401],
  [['limited','missing','timeout'],404],
] as const) test('Three Gmail details retain strongest evidence in order ' + outcomes.join('/'),async ()=>{
 const wave=detailWave(), client=new GoogleClient('synthetic',{fetcher:wave.fetcher});
 const done=assert.rejects(client.listGmail('in:inbox',4),error=>{
  assert.ok(error instanceof ProviderApiError);
  assert.equal(error.status,status);
  return true;
 });
 await wave.finish(...outcomes);
 await done;
});
