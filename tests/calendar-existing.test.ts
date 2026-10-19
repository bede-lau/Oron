import test from 'node:test';
import assert from 'node:assert/strict';
import {findExistingCalendarEvent} from '../lib/oron/calendar-existing.ts';
import type {ActionPayload} from '../lib/oron/action-types';
const payload:Extract<ActionPayload,{kind:'calendar'}>={kind:'calendar',calendarId:'primary',title:'FPGA event',start:'2026-11-25T10:00:00Z',end:'2026-11-25T14:30:00Z',timeZone:'Europe/London',description:'https://www.eventbrite.co.uk/mytickets/123/?sig=private',location:''};
const event={id:'existing123',summary:payload.title,start:{dateTime:payload.start},end:{dateTime:payload.end},description:'Original ticket',htmlLink:'https://www.google.com/calendar/event?eid=existing123',eventType:'fromGmail'};
const token=async()=>'synthetic-token';

test('finds an exact Gmail-created event with a bounded read and no ticket disclosure',async()=>{
  const result=await findExistingCalendarEvent('owner',payload,{token,fetcher:async(input,init)=>{
    const url=new URL(String(input));assert.equal(url.origin,'https://www.googleapis.com');assert.equal(url.searchParams.get('q'),payload.title);assert.ok(url.searchParams.has('timeMin'));assert.ok(url.searchParams.has('timeMax'));assert.ok(!url.href.includes('sig='));assert.equal(init?.redirect,'manual');assert.equal(init?.method,undefined);
    return Response.json({items:[event]});
  }});
  assert.deepEqual(result,{id:event.id,url:event.htmlLink,description:event.description,eventType:'fromGmail'});
});
test('does not confuse different times, cancelled events, or all-day events',async()=>{
  assert.equal(await findExistingCalendarEvent('owner',payload,{token,fetcher:async()=>Response.json({items:[{...event,end:{dateTime:'2026-11-25T15:00:00Z'}},{...event,status:'cancelled'},{...event,start:{date:'2026-11-25'}}]})}),null);
});
test('checks bounded pagination and rejects ambiguous matching events',async()=>{
  let calls=0;
  await assert.rejects(findExistingCalendarEvent('owner',payload,{token,fetcher:async(input)=>{
    calls++;assert.equal(new URL(String(input)).searchParams.get('pageToken'),calls===1?null:'page2');return Response.json({items:[{...event,id:'event'+calls}],...(calls===1?{nextPageToken:'page2'}:{})});
  }}),/Several matching/);assert.equal(calls,2);
});
test('fails closed on redirects, errors, malformed lists, and incomplete pagination',async()=>{
  for (const response of [()=>new Response(null,{status:302,headers:{location:'http://localhost'}}),()=>new Response(null,{status:403}),()=>Response.json({items:null}),()=>Response.json({items:[],nextPageToken:'more'})]) {
    await assert.rejects(findExistingCalendarEvent('owner',payload,{token,fetcher:async()=>response()}));
  }
});
test('rejects oversized calendar replies and unsafe receipt links',async()=>{
  await assert.rejects(findExistingCalendarEvent('owner',payload,{token,fetcher:async()=>Response.json({items:[],padding:'x'.repeat(256001)})}),/limit/);
  const found=await findExistingCalendarEvent('owner',payload,{token,fetcher:async()=>Response.json({items:[{...event,htmlLink:'https://attacker.example/ticket'}]})});
  assert.equal(found?.url,'https://calendar.google.com/calendar/u/0/r/eventedit/existing123');
});
