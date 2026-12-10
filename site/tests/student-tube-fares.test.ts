import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const endpoint='/api/student-workspace/tube-fares';
const accessEndpoint='/api/student-workspace-access';
const tfl='https://api.tfl.gov.uk';
const southWimbledon='940GZZLUSWN';
const stratford='940GZZLUSTD';
const heathrow23='940GZZLUHRC';
const heathrow4='940GZZLUHR4';
const heathrow5='940GZZLUHR5';
const tomorrow='2026-12-11';

type FareTicket={passengerType:string;mode:string;ticketType:{type:string;description:string};ticketTime:{type:string;description:string};cost:string;messages?:unknown[]};
type FareRow={fromStation:string;toStation:string;startDate:string;endDate:string;passengerType:string;contactlessPAYGOnlyFare:boolean;displayName:string;routeDescription:string;ticketsAvailable:FareTicket[];messages?:unknown[];[key:string]:unknown};
type FarePayload=unknown[];

const validTicket=(period:'Peak'|'Off Peak'|'Anytime',cost:string,changes:Partial<FareTicket>={})=>({
 passengerType:'Adult',mode:'tube',ticketType:{type:'Pay as you go',description:'Pay as you go'},
 ticketTime:{type:period,description:period==='Peak'?'Weekday peak':'At all other times including public holidays.'},cost,...changes,
});
function fareRow(from:string,to:string,routeDescription:string,tickets:FareTicket[],changes:Partial<FareRow>={}):FareRow{
 return {fromStation:from,toStation:to,startDate:'2026-11-01T00:00:00Z',endDate:'2027-11-01T00:00:00Z',passengerType:'Adult',contactlessPAYGOnlyFare:false,displayName:routeDescription==='Default route'?'Default Route':'Alternative Route',routeDescription,ticketsAvailable:tickets,...changes};
}
function farePayload(from:string,to:string):FarePayload{
 const defaultRoute='Default route';
 const avoidZoneOne='Avoiding Zone 1 via Clapham North/Clapham High Street and Whitechapel (or Canada Water or Shadwell)';
 const oldFare=fareRow(from,to,defaultRoute,[
  validTicket('Off Peak','3.30'),validTicket('Peak','3.90'),validTicket('Anytime','4.00'),
  validTicket('Anytime','7.00',{ticketType:{type:'CashSingle',description:'Cash single'}}),
  validTicket('Off Peak','2.00',{passengerType:'Railcard'}),
  validTicket('Off Peak','1.50',{mode:'dlr'}),
  validTicket('Early Bird' as 'Anytime','1.00'),
  validTicket('Off Peak','3.1'),
 ]);
 const alternative=fareRow(from,to,avoidZoneOne,[validTicket('Off Peak','2.30'),validTicket('Peak','2.50')]);
 const expired=fareRow(from,to,'Expired route',[validTicket('Off Peak','1.00')],{
  startDate:'2025-11-01T00:00:00Z',endDate:'2026-11-01T00:00:00Z',
 });
 return [
  {header:'Single Fare Finder',index:1,journey:{fromStation:{atcoCode:from,commonName:'Origin Underground Station',fareCategory:'All'},toStation:{atcoCode:to,commonName:'Destination Underground Station',fareCategory:'All'}},rows:[oldFare,expired]},
  {header:'Single Fare Finder',index:2,journey:{fromStation:{atcoCode:from,commonName:'Origin Underground Station',fareCategory:'All'},toStation:{atcoCode:to,commonName:'Destination Underground Station',fareCategory:'All'}},rows:[alternative]},
 ];
}

function setup(t:TestContext){
 const f=studentFixture();t.after(f.close);
 let now=Date.parse('2026-12-10T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const config=env as unknown as Record<string,unknown>;
 const allow=(...actors:string[])=>Object.assign(config,{STUDENT_TUBE_TIMETABLE_PARTICIPANTS:JSON.stringify(actors)});
 allow('student-a','student-b');
 const calls:URL[]=[];
 const stationMatches:Record<string,{id:string;name:string;modes:string[]}[]>= {
  'South Wimbledon':[{id:southWimbledon,name:'South Wimbledon Underground Station',modes:['tube']}],
  Stratford:[{id:stratford,name:'Stratford Underground Station',modes:['tube']}],
  Heathrow:[
   {id:heathrow23,name:'Heathrow Terminals 2 & 3 Underground Station',modes:['tube']},
   {id:heathrow4,name:'Heathrow Terminal 4 Underground Station',modes:['tube']},
   {id:heathrow5,name:'Heathrow Terminal 5 Underground Station',modes:['tube']},
  ],
 };
 let payload:(from:string,to:string)=>FarePayload=farePayload;
 let afterRead:()=>Promise<void>|void=()=>{};
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input)),headers=new Headers(init?.headers);calls.push(url);
  assert.equal(url.origin,tfl);assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');
  assert.equal(init?.credentials,'omit');assert.equal(init?.cache,'no-store');assert.ok(init?.signal);
  assert.equal(headers.has('Authorization'),false);assert.equal(headers.has('Cookie'),false);
  await afterRead();
  if(url.pathname.startsWith('/StopPoint/Search/')){
   assert.equal(url.search,'?modes=tube&maxResults=8&includeHubs=false');
   const query=decodeURIComponent(url.pathname.slice('/StopPoint/Search/'.length));
   return Response.json({matches:stationMatches[query]??[]});
  }
  const match=/^\/StopPoint\/([^/]+)\/FareTo\/([^/]+)$/.exec(url.pathname);
  assert.ok(match,'FareTo path must be built from the exact sealed station IDs');
  return Response.json(payload(match[1]!,match[2]!));
 });
 const request=async(actor:string|null,body:object,status=200)=>{
  const response=await f.request(actor,endpoint,'POST',body),text=await response.text();
  assert.equal(response.status,status,text);
  let data:Record<string,unknown>={};try{data=JSON.parse(text) as Record<string,unknown>;}catch{}
  return {status:response.status,data,text};
 };
 return {f,calls,allow,request,now:()=>now,advance:(ms:number)=>{now+=ms;},setPayload:(next:typeof payload)=>{payload=next;},afterRead:(fn:typeof afterRead)=>{afterRead=fn;}};
}

test('quotes exact station pairs and exposes only valid adult Tube PAYG fares, including conditional alternatives',async t=>{
 const f=setup(t);
 const origin=await f.request('student-a',{operation:'search',query:'South Wimbledon'});
 const destination=await f.request('student-a',{operation:'search',query:'Stratford'});
 const from=(origin.data.stations as {name:string;token:string}[])[0]!;
 const to=(destination.data.stations as {name:string;token:string}[])[0]!;
 assert.equal(from.name,'South Wimbledon Underground Station');assert.equal(to.name,'Stratford Underground Station');
 assert.notEqual(from.token,southWimbledon,'the UI receives an opaque scoped station token');
 const result=await f.request('student-a',{operation:'quote',fromToken:from.token,toToken:to.token,travelDate:tomorrow});
 assert.deepEqual(result.data.from,{name:from.name});assert.deepEqual(result.data.to,{name:to.name});
 assert.equal(result.data.travelDate,tomorrow);assert.equal(result.data.checkedAt,f.now());
 assert.equal(result.data.source,tfl+'/StopPoint/'+southWimbledon+'/FareTo/'+stratford);
 const routes=result.data.routes as {name:string;description:string;validFrom:string;validUntil:string;contactlessOnly:boolean;fares:{period:string;description:string;pricePence:number}[]}[];
 assert.equal(routes.length,2,'the default and exact alternative route are both retained');
 assert.equal(routes[0]!.description,'Default route');
 assert.deepEqual(routes[0]!.fares.map(({period,pricePence})=>({period,pricePence})),[
  {period:'off-peak',pricePence:330},{period:'peak',pricePence:390},{period:'anytime',pricePence:400},
 ]);
 assert.equal(routes[0]!.validFrom,'2026-11-01');assert.equal(routes[0]!.validUntil,'2027-11-01');
 assert.equal(routes[0]!.contactlessOnly,false);
 assert.equal(routes[1]!.name,'Alternative Route');
 assert.equal(routes[1]!.description,'Avoiding Zone 1 via Clapham North/Clapham High Street and Whitechapel (or Canada Water or Shadwell)');
 assert.deepEqual(routes[1]!.fares.map(({period,pricePence})=>({period,pricePence})),[
  {period:'off-peak',pricePence:230},{period:'peak',pricePence:250},
 ]);
 assert.equal(f.calls.at(-1)?.pathname,'/StopPoint/'+southWimbledon+'/FareTo/'+stratford);
 assert.equal(f.f.sqlite.prepare('SELECT COUNT(*) AS n FROM records').get()?.n,0,'fare lookup does not create a task or saved quote');
});

test('Heathrow search keeps terminal stations distinct and quotes the explicitly selected pair',async t=>{
 const f=setup(t);
 const search=await f.request('student-a',{operation:'search',query:'Heathrow'});
 const stations=search.data.stations as {name:string;token:string}[];
 assert.deepEqual(stations.map(row=>row.name),[
  'Heathrow Terminals 2 & 3 Underground Station','Heathrow Terminal 4 Underground Station','Heathrow Terminal 5 Underground Station',
 ]);
 assert.equal(new Set(stations.map(row=>row.token)).size,3,'ambiguous query returns separate scoped station choices');
 const quote=await f.request('student-a',{operation:'quote',fromToken:stations[2]!.token,toToken:stations[1]!.token,travelDate:tomorrow});
 assert.deepEqual(quote.data.from,{name:stations[2]!.name});assert.deepEqual(quote.data.to,{name:stations[1]!.name});
 assert.equal(f.calls.at(-1)?.pathname,'/StopPoint/'+heathrow5+'/FareTo/'+heathrow4);
});

test('foreign, forged, expired and same-station tokens cannot trigger a fare read',async t=>{
 const f=setup(t);
 const origin=await f.request('student-a',{operation:'search',query:'South Wimbledon'});
 const destination=await f.request('student-a',{operation:'search',query:'Stratford'});
 const from=(origin.data.stations as {token:string}[])[0]!.token;
 const to=(destination.data.stations as {token:string}[])[0]!.token;
 const afterSearch=f.calls.length;
 await f.request('student-b',{operation:'quote',fromToken:from,toToken:to,travelDate:tomorrow},409);
 await f.request('student-a',{operation:'quote',fromToken:from.slice(0,-1)+(from.endsWith('A')?'B':'A'),toToken:to,travelDate:tomorrow},409);
 await f.request('student-a',{operation:'quote',fromToken:from,toToken:from,travelDate:tomorrow},400);
 assert.equal(f.calls.length,afterSearch,'rejected selections do not spend a provider read');
 f.advance(5*60_000);
 await f.request('student-a',{operation:'quote',fromToken:from,toToken:to,travelDate:tomorrow},409);
 assert.equal(f.calls.length,afterSearch,'expired station selections do not call TfL');
});

test('fare rows must match the exact selected station pair and active validity dates',async t=>{
 const f=setup(t);
 const origin=await f.request('student-a',{operation:'search',query:'South Wimbledon'});
 const destination=await f.request('student-a',{operation:'search',query:'Stratford'});
 const from=(origin.data.stations as {token:string}[])[0]!.token;
 const to=(destination.data.stations as {token:string}[])[0]!.token;
 f.setPayload((a,b)=>{
  const data=farePayload(a,b) as {journey:{fromStation:{atcoCode:string};toStation:{atcoCode:string}};rows:FareRow[]}[];
  data[0]!.journey.toStation.atcoCode=heathrow5;
  return data;
 });
 await f.request('student-a',{operation:'quote',fromToken:from,toToken:to,travelDate:tomorrow},503);
 assert.equal(f.calls.at(-1)?.pathname,'/StopPoint/'+southWimbledon+'/FareTo/'+stratford);
});

test('revoking access during FareTo suppresses the provider result',async t=>{
 const f=setup(t);
 const origin=await f.request('student-a',{operation:'search',query:'South Wimbledon'});
 const destination=await f.request('student-a',{operation:'search',query:'Stratford'});
 const from=(origin.data.stations as {token:string}[])[0]!.token;
 const to=(destination.data.stations as {token:string}[])[0]!.token;
 const before=f.calls.length;
 f.afterRead(async()=>{
  f.afterRead(()=>{});
  const revoked=await f.f.request('private-owner',accessEndpoint,'POST',{actor:'student-a',active:false,generation:null});
  assert.equal(revoked.status,200,await revoked.clone().text());
 });
 const result=await f.request('student-a',{operation:'quote',fromToken:from,toToken:to,travelDate:tomorrow},404);
 assert.equal(result.data.routes,undefined);assert.doesNotMatch(result.text,/South Wimbledon|Stratford|3\.30/);
 assert.equal(f.calls.length,before+1,'revocation does not permit a second upstream request');
});
