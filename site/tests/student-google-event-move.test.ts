import assert from 'node:assert/strict';
import test from 'node:test';
import {patchStudentEventMove,readStudentEventMove,type StudentEventMove} from '../lib/oron/student-google-event-move.ts';

const id='Abc123xyz';
const etag='"rev-1"';
const move:StudentEventMove={etag,previous:{start:'2027-02-10T10:00:00Z',end:'2027-02-10T11:00:00Z',zone:'Europe/London'}};
const next={start:'2027-02-11T10:00:00Z',end:'2027-02-11T11:00:00Z',zone:'Europe/London'};
const event={id,etag,status:'confirmed',eventType:'default',start:{dateTime:move.previous.start,timeZone:move.previous.zone},end:{dateTime:move.previous.end,timeZone:move.previous.zone},summary:'Private study'};

function intercept(handler:(url:URL,init?:RequestInit)=>Response|Promise<Response>){
 const original=globalThis.fetch,calls:{url:URL;init?:RequestInit}[]=[];
 globalThis.fetch=async(input,init)=>{const url=new URL(input instanceof Request?input.url:String(input));calls.push({url,init});return handler(url,init);};
 return {calls,restore:()=>{globalThis.fetch=original;}};
}

test('GET verifies one exact primary-calendar event and returns the strong resource ETag',async t=>{
 const hook=intercept(url=>{
  assert.equal(url.href,'https://www.googleapis.com/calendar/v3/calendars/primary/events/'+id+'?fields=id%2Cetag%2CeventType%2Cstatus%2Csummary%2Clocation%2Cstart%2Cend%2Cvisibility%2Creminders%2CextendedProperties%2Fprivate%2Cattendees%2Crecurrence%2Cattachments%2CconferenceData');
  return Response.json(event);
 });t.after(hook.restore);
 let verified:unknown;
 const result=await readStudentEventMove('fixture-access',id,raw=>{verified=raw;return true;});
 assert.equal(result,etag);assert.deepEqual(verified,event);assert.equal(hook.calls.length,1);
 const call=hook.calls[0]!;assert.equal(call.init?.method,'GET');assert.equal((call.init?.headers as Record<string,string>).Authorization,'Bearer fixture-access');
 assert.equal(call.init?.redirect,'manual');assert.equal(call.init?.cache,'no-store');assert.ok(call.init?.signal instanceof AbortSignal);
});

test('GET refuses unsafe IDs, redirects, weak or inconsistent ETags, oversized and mismatched events',async t=>{
 const invalidId=intercept(()=>Response.json(event,{headers:{etag}}));t.after(invalidId.restore);
 await assert.rejects(()=>readStudentEventMove('fixture-access','abc/../private',()=>true),/verified/);
 assert.equal(invalidId.calls.length,0);
 for(const response of [
  new Response(null,{status:302,headers:{location:'https://attacker.example/event'}}),
  Response.json(event,{headers:{etag:'W/'+etag}}),
  Response.json({...event,id:'another'}, {headers:{etag}}),
  Response.json({...event,etag:'"other"'},{headers:{etag}}),
  new Response('x'.repeat(64_001),{headers:{etag,'content-length':'64001'}}),
 ]){
  const attempt=intercept(()=>response);
  await assert.rejects(()=>readStudentEventMove('fixture-access',id,()=>true),/Google Calendar/);
  assert.equal(attempt.calls.length,1);attempt.restore();
 }
 const invalid=intercept(()=>Response.json(event,{headers:{etag}}));
 await assert.rejects(()=>readStudentEventMove('fixture-access',id,()=>false),/verified/);invalid.restore();
});

test('PATCH sends only reviewed times with If-Match and sendUpdates=none',async t=>{
 const hook=intercept(url=>{
  assert.equal(url.origin,'https://www.googleapis.com');assert.equal(url.pathname,`/calendar/v3/calendars/primary/events/${id}`);
  assert.equal(url.searchParams.get('sendUpdates'),'none');assert.equal(url.searchParams.get('fields'),'id,etag,start,end');
  return new Response(null,{status:204});
 });t.after(hook.restore);
 assert.equal(await patchStudentEventMove('fixture-access',id,move,next),'accepted');assert.equal(hook.calls.length,1);
 const call=hook.calls[0]!;assert.equal(call.init?.method,'PATCH');
 const headers=call.init?.headers as Record<string,string>;assert.equal(headers.Authorization,'Bearer fixture-access');assert.equal(headers['If-Match'],etag);
 assert.deepEqual(JSON.parse(String(call.init?.body)),{start:{dateTime:next.start,timeZone:next.zone},end:{dateTime:next.end,timeZone:next.zone}});
 assert.equal(call.init?.redirect,'manual');assert.equal(call.init?.cache,'no-store');assert.ok(call.init?.signal instanceof AbortSignal);
});

test('PATCH distinguishes stale and documented refusals from uncertain outcomes without retrying',async()=>{
 for(const [status,expected,body] of [
  [412,'refused',null],[403,'refused',{error:{code:403}}],[429,'refused',{error:{code:429}}],
  [403,'uncertain',null],[408,'uncertain',null],[503,'uncertain',null],[302,'uncertain',null],
 ] as const){
  const hook=intercept(()=>new Response(body?JSON.stringify(body):null,{status,headers:status===302?{location:'https://attacker.example/'}:body?{'content-type':'application/json'}:undefined}));
  assert.equal(await patchStudentEventMove('fixture-access',id,move,next),expected);assert.equal(hook.calls.length,1);hook.restore();
 }
 const lost=intercept(()=>{throw new TypeError('connection lost');});
 assert.equal(await patchStudentEventMove('fixture-access',id,move,next),'uncertain');assert.equal(lost.calls.length,1);lost.restore();
 const invalid=intercept(()=>new Response(null,{status:204}));
 assert.equal(await patchStudentEventMove('fixture-access','bad/id',move,next),'refused');assert.equal(invalid.calls.length,0);
 assert.equal(await patchStudentEventMove('fixture-access',id,{...move,etag:'W/'+etag},next),'refused');assert.equal(invalid.calls.length,0);
});
