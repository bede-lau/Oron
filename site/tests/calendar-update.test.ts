import assert from 'node:assert/strict';
import test from 'node:test';
import {isCalendarUpdateRequest,prepareCalendarUpdate} from '../lib/oron/calendar-update.ts';

const event={id:'event-kassandra',summary:'Bede <> Kassandra',status:'confirmed',etag:'"v1"',updated:'2026-10-20T10:00:00Z',start:{dateTime:'2026-10-23T18:00:00.000Z',timeZone:'Europe/London'},end:{dateTime:'2026-10-23T19:30:00.000Z',timeZone:'Europe/London'},location:''};
const response=(value:unknown)=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
const request='Can you change my dinner time with Cassandra to 5:30pm, then edit its location to Yakiniku';
const options={token:async()=> 'token',now:()=>Date.parse('2026-10-20T09:00:00Z')};

test('recognizes a named existing-event edit without stealing a bare continuation',()=>{
 assert.equal(isCalendarUpdateRequest(request),true);
 assert.equal(isCalendarUpdateRequest('What time is dinner with Kassandra?'),false);
 assert.equal(isCalendarUpdateRequest('Change the end time to 3pm.'),false,'a pending create-event continuation must keep its original route');
});

test('resolves Kassandra spelling from a complete list, preserves duration, and drafts without mutation',async()=>{
 const calls:{url:URL;init:RequestInit}[]=[];
 const fetcher=async(input:RequestInfo|URL,init:RequestInit={})=>{const url=new URL(String(input));calls.push({url,init});return url.pathname.endsWith('/events')?response({items:[event],timeZone:'Europe/London'}):response(event);};
 const prepared=await prepareCalendarUpdate('owner',request,{fetcher:fetcher as typeof fetch,...options});
 assert.equal(prepared.clarification,null);assert.equal(prepared.payload?.kind,'calendar-update');
 if(prepared.payload){assert.equal(prepared.payload.start,'2026-10-23T16:30:00.000Z');assert.equal(prepared.payload.end,'2026-10-23T18:00:00.000Z');assert.equal(prepared.payload.location,'Yakiniku');assert.equal(prepared.payload.previous.location,'');}
 assert.equal(calls.length,2);assert.ok(calls.every(call=>!call.init.method||call.init.method==='GET'));
});

test('checks every bounded page before refusing an ambiguous local fuzzy match',async()=>{
 const duplicate={...event,id:'event-kassandra-2',summary:'Dinner with Kassandra'};let page=0;
 const fetcher=async()=>response(page++===0?{items:[event],timeZone:'Europe/London',nextPageToken:'next'}:{items:[duplicate],timeZone:'Europe/London'});
 const prepared=await prepareCalendarUpdate('owner','Move dinner with Kassandra to 5:30pm',{fetcher:fetcher as typeof fetch,...options});
 assert.equal(prepared.payload,null);assert.match(prepared.clarification||'',/couple events/i);
});

test('does not turn a dinner request into a conflicting call with the same person',async()=>{
 const call={...event,summary:'Call with Kassandra'};
 const fetcher=async(input:RequestInfo|URL)=>new URL(String(input)).pathname.endsWith('/events')?response({items:[call],timeZone:'Europe/London'}):response(call);
 const prepared=await prepareCalendarUpdate('owner','Change my dinner with Kassandra to 5:30pm',{fetcher:fetcher as typeof fetch,...options});
 assert.equal(prepared.payload,null);assert.equal(prepared.clarification,'I found a call with Kassandra, is that the event you mean');
});

test('refuses repeating events and a timed event with no verified time zone',async()=>{
 const recurring={...event,recurringEventId:'series'};
 const recurringFetch=async(input:RequestInfo|URL)=>new URL(String(input)).pathname.endsWith('/events')?response({items:[recurring],timeZone:'Europe/London'}):response(recurring);
 const recurringResult=await prepareCalendarUpdate('owner','Move dinner with Kassandra to 5:30pm',{fetcher:recurringFetch as typeof fetch,...options});
 assert.match(recurringResult.clarification||'',/repeating event/i);
 const noZone={...event,start:{dateTime:event.start.dateTime},end:{dateTime:event.end.dateTime}};
 const noZoneFetch=async(input:RequestInfo|URL)=>new URL(String(input)).pathname.endsWith('/events')?response({items:[noZone]}):response(noZone);
 const zoneResult=await prepareCalendarUpdate('owner','Move dinner with Kassandra to 5:30pm',{fetcher:noZoneFetch as typeof fetch,...options});
 assert.match(zoneResult.clarification||'',/time zone/i);
});

test('uses the verified primary-calendar time zone when the event does not repeat it',async()=>{
 const sydney={...event,start:{dateTime:'2026-10-23T08:00:00.000Z'},end:{dateTime:'2026-10-23T09:30:00.000Z'}};
 const fetcher=async(input:RequestInfo|URL)=>new URL(String(input)).pathname.endsWith('/events')?response({items:[sydney],timeZone:'Australia/Sydney'}):response(sydney);
 const prepared=await prepareCalendarUpdate('owner','Move dinner with Kassandra to 5:30pm',{fetcher:fetcher as typeof fetch,...options});
 assert.equal(prepared.payload?.timeZone,'Australia/Sydney');
 assert.equal(prepared.payload?.start,'2026-10-23T06:30:00.000Z');
 assert.equal(prepared.payload?.end,'2026-10-23T08:00:00.000Z');
});

test('refuses a draft when the bounded event search cannot be completed',async()=>{
 const fetcher=async()=>response({items:[event],nextPageToken:'next'});
 await assert.rejects(prepareCalendarUpdate('owner','Move dinner with Kassandra to 5:30pm',{fetcher:fetcher as typeof fetch,...options}),/incomplete/);
});
