import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const path='/api/student-workspace/cycle-hire',busPath='/api/student-workspace/bus-arrivals';
const origin='https://api.tfl.gov.uk',a='student-a',b='student-b';
const dock={id:'BikePoints_154',commonName:'Waterloo Station 3, Waterloo'};
const report='2026-11-30T09:00:54.960Z';
const search={operation:'search',query:'Waterloo'};
type View={state?:string;docks?:{name:string;token:string}[];name?:string;source?:string;bikes?:number;freeDocks?:number;reportedAt?:number;checkedAt?:number};

function setup(t:TestContext){
 const f=studentFixture();t.after(f.close);
 let now=Date.parse('2026-11-30T09:55:00Z'),mode='',before=async()=>{};
 t.mock.method(Date,'now',()=>now);
 const calls:URL[]=[];
 const properties=()=>Object.entries({Installed:'true',Locked:mode==='closed'?'true':'false',NbBikes:mode==='negative'?'-1':'0',NbEmptyDocks:mode==='capacity'?'36':'31',NbDocks:'35'})
  .map(([key,value])=>({key,value,modified:mode==='future'?new Date(now+60_000).toISOString():mode==='old'?'2026-11-29T00:00:00Z':mode==='mismatch'&&key==='NbDocks'?'2026-11-30T09:00:54.000Z':report}));
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input)),headers=new Headers(init?.headers);
  assert.equal(url.origin,origin);assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');
  assert.equal(init?.credentials,'omit');assert.equal(headers.has('Authorization'),false);assert.equal(headers.has('Cookie'),false);
  calls.push(url);await before();
  if(mode==='redirect')return new Response(null,{status:302,headers:{location:'https://anywhere.example/bikepoints'}});
  if(url.pathname==='/BikePoint/Search'){
   assert.deepEqual([...url.searchParams.entries()],[['query','Waterloo']]);
   return Response.json([{id:'not-a-site',commonName:'Malformed'},dock,dock,{id:'BikePoints_7',commonName:'Adjacent dock'}]);
  }
  if(url.pathname==='/StopPoint/Search/Waterloo')return Response.json({matches:[]});
  assert.equal(url.pathname,'/BikePoint/'+dock.id);
  const additionalProperties=properties();
  if(mode==='duplicate')additionalProperties.push({key:'NbBikes',value:'5',modified:report});
  return Response.json({...dock,commonName:mode==='renamed'?'Another dock':dock.commonName,additionalProperties});
 });
 const request=async(actor:string|null,body:object,status=200,siteOrigin?:string)=>{
  const r=await f.request(actor,path,'POST',body,siteOrigin),value=await r.json() as View;
  assert.equal(r.status,status,JSON.stringify(value));assert.equal(r.headers.get('cache-control'),'no-store');return value;
 };
 const select=async(actor=a)=>(await request(actor,search)).docks![0].token;
 return {...f,calls,request,workspaceRequest:f.request,select,allow:(actors:string[])=>Object.assign(env,{STUDENT_BUS_ARRIVALS_PARTICIPANTS:JSON.stringify(actors)}),
  mode:(value:string)=>{mode=value;},before:(value:typeof before)=>{before=value;},advance:(ms:number)=>{now+=ms;}};
}

test('signed cycle hire selects one exact public dock and shares the bus read budget',async t=>{
 const f=setup(t);
 await f.request(a,search,404);f.allow([a,b]);
 await f.request(null,search,401);await f.request(a,search,403,'https://unrelated.example');
 await f.request(a,{operation:'search',query:'https://example.org/dock'},400);
 await f.request(a,{operation:'availability',token:dock.id},409);
 assert.equal(f.calls.length,0);
 const found=await f.request(a,search);assert.deepEqual(found.docks!.map(x=>x.name),[dock.commonName,'Adjacent dock']);
 const input={operation:'availability',token:found.docks![0].token};
 await f.request(b,input,409);assert.equal(f.calls.length,1);
 f.before(async()=>{f.advance(200);});
 const value=await f.request(a,input);
 assert.deepEqual(value,{state:'reported',name:dock.commonName,source:origin+'/BikePoint/'+dock.id,
  reportedAt:Date.parse(report),checkedAt:Date.now(),bikes:0,freeDocks:31});
 assert.ok(value.checkedAt!>found.checkedAt!);
 f.mode('closed');const closed=await f.request(a,input);
 assert.equal(closed.state,'closed');assert.equal(closed.bikes,undefined);assert.equal(closed.freeDocks,undefined);
 assert.equal((await f.workspaceRequest(a,busPath,'POST',search)).status,200);
 await f.request(a,input,429);assert.equal(f.calls.length,4);
 assert.equal((await f.request(b,search)).docks!.length,2);assert.equal(f.calls.length,5);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM records').get()?.n,0);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT value FROM keys').all()),/Waterloo|BikePoints_154/);
});

test('cycle availability refuses invalid evidence, expired selections, and a grant withdrawn during the read',async t=>{
 const f=setup(t);f.allow([a,b]);
 const input={operation:'availability',token:await f.select()};
 for(const [index,mode] of ['redirect','renamed','duplicate','negative','capacity','mismatch','future','old'].entries()){
  if(index===2||index===6)f.advance(60_000);
  f.mode(mode);const result=await f.request(a,input,503);
  assert.equal(result.name,undefined);assert.equal(result.reportedAt,undefined);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM keys WHERE key='monitor-fetch:provider:tfl'").get()?.n,0);
 }
 f.advance(5*60_000);const reads=f.calls.length;
 await f.request(a,input,409);assert.equal(f.calls.length,reads);
 f.mode('');const fresh=await f.select();
 f.before(async()=>{assert.equal((await f.workspaceRequest('private-owner','/api/student-workspace-access','POST',{actor:a,active:false,generation:null})).status,200);});
 assert.equal((await f.request(a,{operation:'availability',token:fresh},404)).name,undefined);
 assert.equal(f.calls.length,reads+2);
});
