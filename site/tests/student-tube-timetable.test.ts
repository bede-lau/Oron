import assert from 'node:assert/strict';
import test from 'node:test';
import {updateStudentAccess} from '../lib/oron/student-workspace.ts';
import {tubeFixture,selection,from,to,ordinaryCalendar,providerTimetable,tubePath} from './student-tube-fixture.ts';
import type {TimetableResult} from '../lib/oron/tube-timetable-menu.ts';

function setup(t:import('node:test').TestContext){
  const f=tubeFixture();t.after(f.close);t.mock.method(Date,'now',()=>Date.parse('2026-11-26T12:00:00Z'));
  return f;
}
test('private web explicitly selects an exact supported direct route; absent grants and invalid inputs cause zero public reads',async t=>{
  const f=setup(t);assert.equal((await f.landing('student-a')).props.tube,false);f.enroll('student-a');
  assert.equal((await f.landing('student-a')).props.tube,true);assert.equal((await f.landing('student-b')).props.tube,false);
  const access='/api/student-workspace-access';
  assert.equal((await f.request('student-a',access)).status,403);
  const roster=await (await f.request('private-owner',access)).json() as {participants:{actor:string;tubeTimetable:boolean}[]};
  assert.deepEqual(roster.participants.map(({actor,tubeTimetable})=>({actor,tubeTimetable})),[
    {actor:'student-a',tubeTimetable:true},{actor:'student-b',tubeTimetable:false},
  ]);
  for(const user of ['student-b','private-owner','outsider',null])assert.ok([401,404].includes((await f.post(user)).status));
  assert.equal((await f.request('student-a',tubePath)).status,405);
  for(const change of [{consent:false},{line:'central'},{from:'Waterloo'},{from:'HUBWAT'},{to:from},{to:'940GZZLUGPK'},{from:'https://example.test'},{date:'2026-11-31'},{date:'2026-11-25'},{date:'2026-12-04'},{date:'2026-11-26',time:'10:00'},{time:'24:12'},{time:'04:59'},{actor:'student-b'}]){
    assert.equal((await f.post('student-a',{...selection,...change})).status,400,JSON.stringify(change));
  }
  assert.equal((await f.request('student-a',tubePath,'POST',selection,'https://other.example')).status,403);
  assert.deepEqual(f.calls,[]);
});
test('paired students can request successive routes and separate patterns without saving locations',async t=>{
  const f=setup(t);f.enroll('student-a','student-b');
  const a=await f.post('student-a');assert.equal(a.headers.get('cache-control'),'no-store');
  const result=await a.json() as TimetableResult;
  assert.deepEqual(result.rows,[{depart:'09:02',arrive:'09:12'},{depart:'09:05',arrive:'09:15'}]);
  assert.equal(result.pattern,'Monday - Friday');assert.equal(result.checkedAt,Date.now());
  assert.deepEqual(f.calls,['https://www.gov.uk/bank-holidays.json','https://api.tfl.gov.uk/Line/bakerloo/Timetable/'+from+'/to/'+to]);
  assert.equal(result.source,f.calls[1]);
  const b=await(await f.post('student-b',{...selection,from:to,to:from,line:'jubilee',when:'arrive'})).json() as TimetableResult;
  assert.equal(b.pattern,'Friday');assert.deepEqual(b.rows,[{depart:'08:51',arrive:'09:00'}]);assert.ok(b.source!.endsWith(to+'/to/'+from));
  for(const [date,pattern] of [['2026-11-28','Saturday (also Good Friday)'],['2026-11-29','Sunday'],['2026-12-01','Monday - Thursday']]){
    const d=await(await f.post('student-a',{...selection,line:'jubilee',date})).json() as TimetableResult;assert.equal(d.pattern,pattern);
  }
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM records').get()!.n,0);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM keys WHERE value LIKE ?').get('%940GZZ%')!.n,0);
});
test('calendar coverage, holidays, published identity, direction, pattern and source outage fail closed',async t=>{
  const f=setup(t);f.enroll('student-a');
  const run=async(change:object={})=>(await(await f.post('student-a',{...selection,...change})).json()) as TimetableResult;
  assert.deepEqual((await run({date:'2026-11-30'})).rows,[]);assert.equal(f.calls.length,1);
  f.provider(()=>Response.json({'england-and-wales':{division:'scotland',events:[]}}));assert.match((await run()).message,/ordinary service pattern/);assert.equal(f.calls.length,2);
  f.provider(()=>new Response(null,{status:503}));assert.match((await run()).message,/holiday calendar is unavailable/);
  for(const mutate of [(v:ReturnType<typeof providerTimetable>)=>{v.lineId='jubilee';},(v:ReturnType<typeof providerTimetable>)=>{v.direction='inbound';},(v:ReturnType<typeof providerTimetable>)=>{v.timetable.departureStopId=to;},(v:ReturnType<typeof providerTimetable>)=>{v.stops[1].name='Other';},(v:ReturnType<typeof providerTimetable>)=>{v.timetable.routes[0].schedules[0].name='Holiday special';}]){
    const data=providerTimetable();mutate(data);f.provider(url=>Response.json(url.hostname==='www.gov.uk'?ordinaryCalendar:data));
    const r=await run();assert.equal(r.rows.length,0);assert.match(r.message,/did not verify/);
  }
  f.provider(url=>url.hostname==='www.gov.uk'?Response.json(ordinaryCalendar):new Response(null,{status:429}));assert.match((await run()).message,/timetable is unavailable/);
  t.mock.method(Date,'now',()=>Date.parse('2026-12-23T12:00:00Z'));
  const before=f.calls.length;assert.match((await run({date:'2026-12-24'})).message,/Holiday service/);assert.equal(f.calls.length,before);
});
test('an absent holiday year stops at the government calendar; duplicate exact destination offsets cannot substantiate a train',async t=>{
  const f=setup(t);f.enroll('student-a');
  f.provider(()=>Response.json({'england-and-wales':{division:'england-and-wales',events:[{date:'2025-12-25'},{date:'2027-01-01'}]}}));
  const missing=await f.post('student-a');assert.equal(missing.status,200);
  const result=await missing.json() as TimetableResult;
  assert.deepEqual(result.rows,[]);assert.equal(result.source,undefined);assert.match(result.message,/TfL Journey Planner/);
  assert.deepEqual(f.calls,['https://www.gov.uk/bank-holidays.json']);
  const timetable=providerTimetable();timetable.timetable.routes[0].stationIntervals[1].intervals.push({stopId:to,timeToArrival:15});
  f.provider(url=>Response.json(url.hostname==='www.gov.uk'?ordinaryCalendar:timetable));
  const ambiguous=await(await f.post('student-a')).json() as TimetableResult;
  assert.deepEqual(ambiguous.rows,[]);assert.match(ambiguous.message,/did not verify/);
});
test('London date rollover and both daytime DST transition dates select the right service day, with near-midnight rows excluded',async t=>{
  const f=setup(t);f.enroll('student-a');
  for(const [at,date] of [['2026-03-28T23:59:00Z','2026-03-29'],['2026-10-24T23:30:00Z','2026-10-25']]){
    t.mock.method(Date,'now',()=>Date.parse(at));
    const response=await f.post('student-a',{...selection,date});
    const result=await response.json() as TimetableResult;
    assert.equal(response.status,200);assert.equal(result.pattern,'Sunday');
    assert.ok(result.rows.length);assert.ok(result.rows.every(r=>r.depart.startsWith('09:')));
    if(date==='2026-10-25')assert.equal((await f.post('student-a',{...selection,date:'2026-10-24',time:'23:59'})).status,400);
    const late=await(await f.post('student-a',{...selection,date,time:'23:00'})).json() as TimetableResult;
    assert.deepEqual(late.rows,[]);
  }
});
test('revoking or restoring the workspace while a source is responding suppresses the old response and further reads',async t=>{
  const f=setup(t);f.enroll('student-a','student-b');
  f.provider(async()=>{assert.ok(await updateStudentAccess('private-owner','student-a',false,null));return Response.json(ordinaryCalendar);});
  assert.equal((await f.post('student-a')).status,404);assert.equal(f.calls.length,1);
  f.provider(async url=>{
    if(url.hostname==='www.gov.uk')return Response.json(ordinaryCalendar);
    assert.ok(await updateStudentAccess('private-owner','student-b',false,null));
    const row=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-workspace-access:*' ORDER BY rowid DESC LIMIT 1").get()!;
    assert.ok(await updateStudentAccess('private-owner','student-b',true,String(row.value)));
    return Response.json(providerTimetable());
  });
  const response=await f.post('student-b');assert.equal(response.status,404);assert.doesNotMatch(await response.text(),/940GZZ|09:12/);
});

test('manual redirects from either fixed public source fail closed without following the location',async t=>{
 const f=setup(t);f.enroll('student-a');
 f.provider(()=>new Response(null,{status:302,headers:{location:'https://other.example/'}}));
 let r=await (await f.post('student-a')).json() as TimetableResult;
 assert.equal(r.rows.length,0);assert.match(r.message,/holiday calendar is unavailable/);assert.equal(f.calls.length,1);
 f.provider(url=>url.hostname==='www.gov.uk'?Response.json(ordinaryCalendar):new Response(null,{status:302,headers:{location:'https://other.example/'}}));
 r=await (await f.post('student-a')).json() as TimetableResult;
 assert.equal(r.rows.length,0);assert.match(r.message,/timetable is unavailable/);assert.equal(f.calls.length,3);
 assert.ok(f.calls.every(url=>!url.includes('other.example')));
});

test('historical TfL public transport uses Workers-compatible reads for both providers',async t=>{
 const f=setup(t);
 f.enroll('student-a','student-b');
 const calls:{origin:string;method?:string;policy?:RequestRedirect;credentials?:RequestCredentials}[]=[];
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));
  calls.push({origin:url.origin,method:init?.method,policy:init?.redirect,credentials:init?.credentials});
  if(init?.redirect!=='manual')throw TypeError('fixture Worker cannot run this redirect mode');
  if(url.origin==='https://www.gov.uk')return Response.json(ordinaryCalendar);
  assert.equal(url.origin,'https://api.tfl.gov.uk');
  return Response.json(providerTimetable());
 };
 const response=await f.post('student-a');
 assert.deepEqual(calls,[
  {origin:'https://www.gov.uk',method:'GET',policy:'manual',credentials:'omit'},
  {origin:'https://api.tfl.gov.uk',method:'GET',policy:'manual',credentials:'omit'},
 ]);
 assert.equal(response.status,200);
 const result=await response.json() as TimetableResult;
 assert.ok(result.rows.length>0);
 assert.equal(result.source,'https://api.tfl.gov.uk/Line/bakerloo/Timetable/'+from+'/to/'+to);
});
