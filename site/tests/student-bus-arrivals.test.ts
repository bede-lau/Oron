import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const endpoint='/api/student-workspace/bus-arrivals';
const source='https://api.tfl.gov.uk';
const hub='HUBWAT',cluster='490G000275',physical='490000254W',other='490000254D';
type Stop={name:string;indicator:string;towards:string};
type FixtureReply={places:{name:string;token:string}[];stops:(Stop&{token:string})[];stop:Stop;arrivals:{route:string;destination:string;expectedAt:number}[];source:string};
function platform(id:string,letter:string){
 return {id,commonName:'Waterloo Station / York Road',stopType:'NaptanPublicBusCoachTram',modes:['bus'],stopLetter:letter,additionalProperties:[{key:'Towards',value:'Westminster'}]};
}
function setup(t:TestContext){
 const f=studentFixture();t.after(f.close);
 let now=Date.parse('2026-11-30T07:30:00Z'),mode='good',beforeRead=async()=>{};
 const calls:URL[]=[];
 t.mock.method(Date,'now',()=>now);
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input)),headers=new Headers(init?.headers);
  calls.push(url);
  assert.equal(url.origin,source);assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');
  assert.equal(init?.credentials,'omit');assert.equal(headers.has('Authorization'),false);assert.equal(headers.has('Cookie'),false);
  await beforeRead();
  if(mode==='redirect')return new Response(null,{status:302,headers:{Location:'https://other.example/'}});
  if(mode==='down')return new Response(null,{status:503});
  if(mode==='html')return new Response('<html>invalid</html>',{headers:{'content-type':'text/html'}});
  if(mode==='shape')return Response.json({madeUp:true});
  if(mode==='large')return new Response('x'.repeat(512_001),{headers:{'content-type':'application/json'}});
  if(url.pathname.startsWith('/StopPoint/Search/')){
   assert.equal(url.searchParams.get('modes'),'bus');
   return Response.json({matches:[{id:cluster,name:'Waterloo Station',modes:['bus']},{id:cluster,name:'Duplicate',modes:['bus']},{id:physical,name:'York Road Stop W',modes:['bus']},{id:'..',name:'Path fixture',modes:['bus']},{id:hub,name:'Underground-only fixture',modes:['tube']}]});
  }
  if(url.pathname==='/StopPoint/'+cluster)return Response.json({id:hub,children:[{id:cluster,children:[platform(physical,'W')]},platform(other,'D')]});
  if(url.pathname==='/StopPoint/'+physical)return Response.json(platform(physical,'W'));
  assert.equal(url.pathname,'/StopPoint/'+physical+'/Arrivals');
  if(mode==='empty')return Response.json([]);
  const prediction=(minutes:number,changes:Record<string,unknown>={})=>({naptanId:physical,modeName:'bus',lineName:'139',destinationName:'Waterloo',expectedArrival:new Date(now+minutes*60_000).toISOString(),timestamp:new Date(now-25_000).toISOString(),vehicleId:'fixture-bus-'+minutes,...changes});
  return Response.json([
   prediction(6),prediction(3),prediction(3),prediction(2,{naptanId:other}),prediction(2,{modeName:'tube'}),
   prediction(4,{timestamp:new Date(now-6*60_000).toISOString()}),prediction(-1),prediction(120),
   ...[7,8,9,10,11].map(minutes=>prediction(minutes)),
  ]);
 });
 const allow=(ids:string[])=>Object.assign(env,{STUDENT_BUS_ARRIVALS_PARTICIPANTS:JSON.stringify(ids)});
 const request=async(actor:string|null,body:object,status=200,origin?:string)=>{
  const response=await f.request(actor,endpoint,'POST',body,origin),result=await response.json() as FixtureReply;
  assert.equal(response.status,status,JSON.stringify(result));
  return result;
 };
 return {...f,allow,request,requestAccess:()=>f.request('private-owner','/api/student-workspace-access','POST',{actor:'student-a',active:false,generation:null}),calls,now:()=>now,advance:(delta=61_000)=>{now+=delta;},mode:(value:string)=>{mode=value;},beforeRead:(fn:typeof beforeRead)=>{beforeRead=fn;}};
}

test('signed student selects the exact boarding direction and gets only six fresh TfL predictions',async t=>{
 const f=setup(t);
 assert.equal((await f.landing('student-a')).props.busArrivals,false);
 await f.request('student-a',{operation:'search',query:'Waterloo'},404);
 f.allow(['student-a','student-b']);
 assert.equal((await f.landing('student-a')).props.busArrivals,true);
 await f.request('outsider',{operation:'search',query:'Waterloo'},404);
 await f.request(null,{operation:'search',query:'Waterloo'},401);
 await f.request('student-a',{operation:'search',query:'Waterloo'},403,'https://other.example');
 for(const input of [{operation:'search',query:'..'},{operation:'search',query:'https://other.example/'},{operation:'search',query:'Waterloo',extra:true},{operation:'arrivals',token:physical}]){
  await f.request('student-a',input,input.operation==='arrivals'?409:400);
 }
 assert.equal(f.calls.length,0);
 const result=await f.request('student-a',{operation:'search',query:'Waterloo'});
 assert.deepEqual(result.places.map(p=>p.name),['Waterloo Station','York Road Stop W']);
 await f.request('student-b',{operation:'stopOptions',token:result.places[0].token},409);
 await f.request('student-a',{operation:'arrivals',token:result.places[0].token},409);
 const points=await f.request('student-a',{operation:'stopOptions',token:result.places[0].token});
 assert.equal(points.stops.length,1,'the enclosing hub sibling is excluded');
 assert.match(points.stops[0].indicator,/Stop W/);
 assert.equal(points.stops[0].towards,'Westminster');
 const predictions=await f.request('student-a',{operation:'arrivals',token:points.stops[0].token});
 assert.deepEqual(predictions.stop,{name:'Waterloo Station / York Road',indicator:'Stop W',towards:'Westminster'});
 assert.equal(predictions.source,source+'/StopPoint/'+physical+'/Arrivals');
 assert.deepEqual(predictions.arrivals,[3,6,7,8,9,10].map(minutes=>({route:'139',destination:'Waterloo',expectedAt:f.now()+minutes*60_000})));
 f.mode('empty');
 const empty=await f.request('student-a',{operation:'arrivals',token:points.stops[0].token});
 assert.deepEqual(empty.arrivals,[]);
 await f.request('student-a',{operation:'arrivals',token:points.stops[0].token},429);
 const direct=await f.request('student-b',{operation:'search',query:'Waterloo'});
 const exact=await f.request('student-b',{operation:'stopOptions',token:direct.places[1].token});
 assert.equal(exact.stops.length,1,'a direct boarding-point result is actionable without children');
 assert.equal(f.calls.length,6);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM records').get()?.n,0);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT value FROM keys').all()),/Westminster|Waterloo|fixture-bus/);
});

test('invalid provider responses are unavailable and release the shared lease',async t=>{
 const f=setup(t);f.allow(['student-a']);
 for(const mode of ['redirect','down','html','shape','large']){
  f.advance();f.mode(mode);
  const result=await f.request('student-a',{operation:'search',query:'Waterloo'},503);
  assert.equal(result.places,undefined);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM keys WHERE key='monitor-fetch:provider:tfl'").get()?.n,0);
 }
 assert.equal(f.calls.length,5);
});

test('expired selections and access revocation cannot disclose a late prediction',async t=>{
 const f=setup(t);f.allow(['student-a']);
 const first=await f.request('student-a',{operation:'search',query:'Waterloo'});
 f.advance(5*60_000);
 await f.request('student-a',{operation:'stopOptions',token:first.places[0].token},409);
 assert.equal(f.calls.length,1);
 const next=await f.request('student-a',{operation:'search',query:'Waterloo'});
 const options=await f.request('student-a',{operation:'stopOptions',token:next.places[0].token});
 f.advance(5*60_000-1);
 f.beforeRead(async()=>{f.advance(2);});
 await f.request('student-a',{operation:'arrivals',token:options.stops[0].token},409);
 f.beforeRead(async()=>{});
 const renewed=await f.request('student-a',{operation:'search',query:'Waterloo'});
 const renewedStops=await f.request('student-a',{operation:'stopOptions',token:renewed.places[0].token});
 f.beforeRead(async()=>{
  const result=await f.requestAccess();
  assert.equal(result.status,200);
 });
 const result=await f.request('student-a',{operation:'arrivals',token:renewedStops.stops[0].token},404);
 assert.equal(result.arrivals,undefined);
 await f.request('student-a',{operation:'search',query:'Waterloo'},404);
 assert.equal(f.calls.length,7);
});
