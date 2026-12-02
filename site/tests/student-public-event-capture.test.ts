import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import type {CapturePreview} from '../lib/oron/student-calendar-capture.ts';
const path='/api/student-workspace/calendar-capture',url='https://www.eventbrite.co.uk/e/rosetta-fair-tickets-123456';
const event={'@context':'https://schema.org','@type':'Festival',name:'Rosetta fair',startDate:'2027-05-01T13:00:00Z',endDate:'2027-05-01T16:00:00Z',url,location:{'@type':'Place',name:'North Hall'}};
test('signed public listing review respects source and access boundaries',async t=>{
 const f=studentFixture(),old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;f.close();});Object.assign(env,{STUDENT_CALENDAR_CAPTURE_PARTICIPANTS:'["student-a","student-b"]'});
 const calls:string[]=[];let markup:unknown=event,robots='User-agent: *\nAllow: /',redirect=false;const alias='https://eventbrite.co.uk/e/rosetta-fair-tickets-123456/';
 globalThis.fetch=(async(input,init)=>{const target=String(input);calls.push(target);assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
  if(target.endsWith('/robots.txt'))return new Response(robots,{headers:{'Content-Type':'text/plain'}});
  assert.ok([url,alias].includes(target));if(redirect)return new Response(null,{status:302,headers:{Location:'https://example.test/'}});
  return new Response('<script type="application/ld+json">'+JSON.stringify(markup)+'</script>',{headers:{'Content-Type':'text/html'}});
 }) as typeof fetch;
 const post=(actor:string|null,body:object)=>f.request(actor,path,'POST',body),body={operation:'readPublicEvent',url,consent:true,timeZone:'UTC'};
 assert.equal((await post(null,body)).status,401);assert.equal((await post('private-owner',body)).status,404);
 for(const invalid of [{...body,consent:false},{...body,url:url+'?sig=secret'},{...body,url:url+'?'},{...body,url:url+'#'},{...body,url:'https://127.0.0.1/e/x-tickets-123'},{...body,timeZone:'Invalid/Zone'}])assert.equal((await post('student-a',invalid)).status,400);
 assert.equal(calls.length,0);
 const response=await post('student-a',body);assert.equal(response.status,200);const result=await response.json() as CapturePreview;
 assert.equal(result.fields?.title,'Rosetta fair');assert.equal(result.fields?.start,'2027-05-01T13:00:00.000Z');assert.equal(result.source.url,url);assert.ok(Number.isFinite(result.source.checkedAt));
 assert.equal((await post('student-b',{operation:'export',approved:true,token:result.token})).status,409);
 assert.equal((await post('student-a',{operation:'export',approved:true,token:result.token})).status,200);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all()),/Rosetta fair|eventbrite|North Hall/);
 markup={...event,url:alias};const aliasResponse=await post('student-a',{...body,url:alias});assert.equal(aliasResponse.status,200);const aliasReview=await aliasResponse.json() as CapturePreview;assert.equal(aliasReview.source.fingerprint,result.source.fingerprint);
 for(const bad of [{...event,eventStatus:'https://schema.org/EventCancelled'},{...event,eventStatus:['https://schema.org/EventScheduled']},{...event,'@type':'EventSeries'},{...event,url:'https://example.test/e/other'},{...event,startDate:'2027-05-01T13:00:00'},[event,{...event,name:'Another event'}]]){markup=bad;assert.notEqual((await post('student-a',body)).status,200);}
 f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.count',0) WHERE key GLOB 'student-calendar-limit:*'").run();
 markup=event;robots='User-agent: *\nCrawl-delay: 0.001\nAllow: /';assert.equal((await post('student-a',body)).status,200);
 robots='User-agent: *\nDisallow: /';assert.notEqual((await post('student-a',body)).status,200);
 robots='User-agent: *\nAllow: /';redirect=true;const beforeRedirect=calls.length;assert.notEqual((await post('student-a',body)).status,200);assert.equal(calls.length,beforeRedirect+2);assert.ok(!calls.includes('https://example.test/'));
});
test('a revoked or superseded in-flight read cannot release a review',async t=>{
 const f=studentFixture(),old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;f.close();});Object.assign(env,{STUDENT_CALENDAR_CAPTURE_PARTICIPANTS:'["student-a"]'});
 const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let hold=true;
 globalThis.fetch=(async(input)=>{if(String(input).endsWith('/robots.txt'))return new Response('User-agent: *\nAllow: /',{headers:{'Content-Type':'text/plain'}});
  if(hold){hold=false;started.resolve();await release.promise;}
  return new Response('<script type="application/ld+json">'+JSON.stringify(event)+'</script>',{headers:{'Content-Type':'text/html'}});
 }) as typeof fetch;
 const body={operation:'readPublicEvent',url,consent:true,timeZone:'UTC'},post=()=>f.request('student-a',path,'POST',body);
 const first=post();await started.promise;const second=await post();assert.equal(second.status,200);release.resolve();assert.equal((await first).status,409);
 const review=await second.json() as CapturePreview;assert.equal((await f.request('private-owner','/api/student-workspace-access','POST',{actor:'student-a',active:false,generation:null})).status,200);
 assert.equal((await f.request('student-a',path,'POST',{operation:'export',approved:true,token:review.token})).status,404);
});

test('revoking a student during the Luma rules read prevents the listing request',async t=>{
 const f=studentFixture(),old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;f.close();});
 Object.assign(env,{STUDENT_CALENDAR_CAPTURE_PARTICIPANTS:'["student-a"]'});
 const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),calls:string[]=[];
 globalThis.fetch=(async input=>{
  const address=String(input);calls.push(address);
  assert.equal(address,'https://luma.com/robots.txt');
  started.resolve();await release.promise;
  return new Response('User-agent: *\nAllow: /',{headers:{'Content-Type':'text/plain'}});
 }) as typeof fetch;
 const pending=f.request('student-a',path,'POST',{operation:'readPublicEvent',url:'https://lu.ma/fixture-workshop',consent:true,timeZone:'UTC'});
 await started.promise;
 const revoke=await f.request('private-owner','/api/student-workspace-access','POST',{actor:'student-a',active:false,generation:null});
 assert.equal(revoke.status,200);
 release.resolve();
 assert.equal((await pending).status,404);
 assert.deepEqual(calls,['https://luma.com/robots.txt']);
});
