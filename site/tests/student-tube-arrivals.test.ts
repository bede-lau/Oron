import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const endpoint='/api/student-workspace/tube-arrivals';
const source='https://api.tfl.gov.uk';
const bank='940GZZLUBNK';
type Reply={stations:{name:string;token:string}[];station:{name:string};arrivals:{line:string;destination:string;platform:string|null;expectedAt:number;reportedAt:number}[];checkedAt:number;source:string};
function setup(t:TestContext){
 const f=studentFixture();t.after(f.close);
 let now=Date.parse('2026-12-01T02:00:00Z'),mode='good',beforeRead=async()=>{};
 Object.assign(env,{STUDENT_TUBE_STATUS_PARTICIPANTS:'[]'});
 const calls:URL[]=[];
 t.mock.method(Date,'now',()=>now);
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input)),headers=new Headers(init?.headers);calls.push(url);
  assert.equal(url.origin,source);assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');
  assert.equal(init?.credentials,'omit');assert.equal(init?.cache,'no-store');
  assert.equal(headers.has('Authorization'),false);assert.equal(headers.has('Cookie'),false);
  await beforeRead();
  if(mode==='redirect')return new Response(null,{status:302,headers:{Location:'https://other.example/'} });
  if(mode==='down')return new Response(null,{status:503});
  if(mode==='html')return new Response('<html>invalid</html>',{headers:{'content-type':'text/html'} });
  if(mode==='shape')return Response.json({madeUp:true});
  if(mode==='large')return new Response('x'.repeat(512_001),{headers:{'content-type':'application/json'} });
  if(url.pathname.startsWith('/StopPoint/Search/')){
   assert.equal(url.pathname,'/StopPoint/Search/Bank');
   assert.equal(url.search,'?modes=tube&maxResults=8&includeHubs=false');
   return Response.json({matches:[
    {id:bank,name:'Bank Underground Station',modes:['tube']},
    {id:'940GZZLUWSM',name:'Westminster Underground Station',modes:['tube']},
    {id:'HUBBAN',name:'Bank',modes:['tube']},
    {id:bank,name:'Duplicate Bank result',modes:['tube']},
    {id:'490012345A',name:'Bus fixture',modes:['bus']},
   ]});
  }
  assert.equal(url.pathname,'/StopPoint/'+bank+'/Arrivals');
  if(mode==='empty')return Response.json([]);
  const iso=(ms:number)=>new Date(ms).toISOString();
  const prediction=(minutes:number,changes:Record<string,unknown>={})=>({
   id:'prediction-'+minutes,naptanId:bank,modeName:'tube',lineName:'Northern',destinationName:'Morden Underground Station',
   platformName:'Platform 1',expectedArrival:iso(now+minutes*60_000),timestamp:iso(now-20_000),
   timeToLive:iso(now+minutes*60_000+30_000),towards:'Morden',vehicleId:'train-'+minutes,timeToStation:minutes*60,...changes,
  });
  const predictions=[
   prediction(1),prediction(2,{destinationName:'null',towards:'Morden',platformName:'Platform Unknown'}),prediction(3),prediction(3),
   prediction(4),prediction(5),prediction(6),prediction(7),prediction(8),
   prediction(9,{timeToLive:iso(now-1)}),prediction(10,{timeToLive:'not-a-date'}),
   prediction(11,{timestamp:iso(now-6*60_000)}),prediction(12,{timestamp:iso(now+60_000)}),
   prediction(-1),prediction(100),prediction(13,{naptanId:'940GZZLUWSM'}),prediction(14,{modeName:'bus'}),prediction(15,{lineName:''}),
  ];
  return Response.json(mode==='invalidOnly'?predictions.slice(9):predictions);
 });
 const allow=(ids:string[])=>Object.assign(env,{STUDENT_TUBE_STATUS_PARTICIPANTS:JSON.stringify(ids)});
 const request=async(actor:string|null,body:object,status=200,origin?:string)=>{
  const response=await f.request(actor,endpoint,'POST',body,origin),result=await response.json() as Partial<Reply>;
  assert.equal(response.status,status,JSON.stringify(result));return result;
 };
 return {...f,allow,request,calls,now:()=>now,advance:(delta:number)=>{now+=delta;},mode:(value:string)=>{mode=value;},beforeRead:(fn:typeof beforeRead)=>{beforeRead=fn;}};
}

test('signed student selects an exact Tube station and gets six fresh predictions from a reusable ticket',async t=>{
 const f=setup(t);
 await f.request('student-a',{operation:'search',query:'Bank'},404);
 f.allow(['student-a','student-b']);
 await f.request('outsider',{operation:'search',query:'Bank'},404);
 await f.request(null,{operation:'search',query:'Bank'},401);
 await f.request('student-a',{operation:'search',query:'Bank'},403,'https://other.example');
 for(const body of [
  {operation:'search',query:'..'},
  {operation:'search',query:'https://example.com'},
  {operation:'search',query:'Bank',url:'https://api.tfl.gov.uk'},
  {operation:'arrivals',token:'HUBBAN'},
  {operation:'arrivals',token:'x',extra:true},
 ])await f.request('student-a',body,body.operation==='arrivals'&&body.token==='HUBBAN'?409:400);
 assert.equal(f.calls.length,0);

 const search=await f.request('student-a',{operation:'search',query:'Bank'});
 assert.deepEqual(search.stations?.map(station=>station.name),['Bank Underground Station','Westminster Underground Station']);
 assert.notEqual(search.stations?.[0].token,bank,'the caller receives an opaque scoped ticket, not a raw TfL id');
 const callsAfterSearch=f.calls.length;
 await f.request('student-b',{operation:'arrivals',token:search.stations![0].token},409);
 assert.equal(f.calls.length,callsAfterSearch,'a peer token is rejected before another provider read');

 const result=await f.request('student-a',{operation:'arrivals',token:search.stations![0].token});
 assert.equal(result.station?.name,'Bank Underground Station');
 assert.equal(result.checkedAt,f.now());
 assert.equal(result.source,source+'/StopPoint/'+bank+'/Arrivals');
 assert.deepEqual(result.arrivals?.map(row=>row.expectedAt),[1,2,3,4,5,6].map(minute=>f.now()+minute*60_000));
 assert.equal(result.arrivals?.[1].destination,'Morden','literal null destination falls back to the verified direction');
 assert.equal(result.arrivals?.[1].platform,null,'TfL’s unknown platform label is not shown as a real platform');
 assert.ok(result.arrivals?.every(row=>row.reportedAt===f.now()-20_000));
 assert.equal(f.calls.at(-1)?.pathname,'/StopPoint/'+bank+'/Arrivals','the route is fixed from the sealed station ticket');

 f.advance(1_000);f.mode('empty');
 const empty=await f.request('student-a',{operation:'arrivals',token:search.stations![0].token});
 assert.deepEqual(empty.arrivals,[],'a still-valid read-only ticket can explicitly refresh to an honest empty result');
 assert.equal(f.calls.at(-1)?.pathname,'/StopPoint/'+bank+'/Arrivals');
 assert.equal(f.calls.filter(url=>url.pathname.startsWith('/StopPoint/Search/')).length,1,'refresh does not repeat station search');

 f.advance(5*60_000);
 await f.request('student-a',{operation:'arrivals',token:search.stations![0].token},409);
 assert.equal(f.calls.length,callsAfterSearch+2,'expired selection does not call TfL');
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM records').get()?.n,0,'station searches and predictions are not persisted');
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT value FROM keys').all()),/Bank|Morden|prediction/);
});

test('TfL unavailable, malformed and revoked reads fail closed',async t=>{
 const f=setup(t);f.allow(['student-a']);
 for(const mode of ['redirect','down','html','shape','large']){
  f.advance(61_000);f.mode('good');
  const search=await f.request('student-a',{operation:'search',query:'Bank'});
  f.mode(mode);
  await f.request('student-a',{operation:'arrivals',token:search.stations![0].token},503);
 }
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM keys WHERE key='monitor-fetch:provider:tfl'").get()?.n,0,'shared TfL lease is released after every failed read');

 f.advance(61_000);f.mode('good');
 const search=await f.request('student-a',{operation:'search',query:'Bank'});
 const calls=f.calls.length;
 f.beforeRead(async()=>{f.allow([]);});
 const revoked=await f.request('student-a',{operation:'arrivals',token:search.stations![0].token},404);
 assert.equal(revoked.arrivals,undefined,'access revoked during a read does not return predictions');
 assert.equal(f.calls.length,calls+1);
});

test('arrivals reject expired TTL, stale timestamps, wrong stops and invalid predictions',async t=>{
 const f=setup(t);f.allow(['student-a']);
 const search=await f.request('student-a',{operation:'search',query:'Bank'});
 const result=await f.request('student-a',{operation:'arrivals',token:search.stations![0].token});
 assert.deepEqual(result.arrivals?.map(row=>row.expectedAt),[1,2,3,4,5,6].map(minute=>f.now()+minute*60_000));
 assert.equal(result.arrivals?.length,6,'output is bounded after sorting, validation and duplicate removal');
 f.advance(1_000);f.mode('invalidOnly');
 const invalidOnly=await f.request('student-a',{operation:'arrivals',token:search.stations![0].token});
 assert.deepEqual(invalidOnly.arrivals,[],'expired, stale, wrong-station, wrong-mode and malformed rows are filtered independently of the six-row cap');
});
