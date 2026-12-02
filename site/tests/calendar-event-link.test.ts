import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareLinkedCalendarEvent,readPublicEventSnapshot } from '../lib/oron/calendar-event-link.ts';
import { studentPublicEventUrl } from '../lib/oron/student-public-event-url.ts';

const eventUrl = 'https://www.eventbrite.co.uk/e/ai-in-fpga-design-flows-hype-help-or-transformation-tickets-1999662373990';
const eventJson = {
  '@context': 'https://schema.org',
  '@type': 'Event',
  name: 'AI in FPGA Design Flows - Hype, Help or Transformation?',
  startDate: '2026-11-25T10:00:00+00:00',
  endDate: '2026-11-25T14:30:00+00:00',
  location: { '@type': 'Place', name: 'Siemens Process Systems Engineering Ltd', address: { streetAddress: '26-28 Hammersmith Grove', addressLocality: 'London', postalCode: 'W6 7HA' } },
};
const html = (json: unknown) => `<html><script type="application/ld+json">${JSON.stringify(json)}</script></html>`;
const response = (body: string, headers: Record<string, string> = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const eventRequest = (url = eventUrl) => `Please create a calendar event from this Eventbrite link: ${url}`;

const lumaUrl='https://luma.com/xqp75m8n';
const lumaEvent={...eventJson,url:lumaUrl,eventStatus:'EventScheduled'};
const lumaPage=(event:unknown,visibility='public',extra='')=>`<html><head>${extra}</head><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({props:{pageProps:{initialData:{data:{event:{visibility}}}}}})}</script><script type="application/ld+json">${JSON.stringify(event)}</script></html>`;
const publicRobots=()=>new Response('User-agent: *\nAllow: /',{status:200,headers:{'content-type':'text/plain'}});

test('classifies only exact Eventbrite and canonical Luma public event URLs',()=>{
 assert.deepEqual(studentPublicEventUrl(eventUrl),{url:new URL(eventUrl),provider:'eventbrite',id:'1999662373990'});
 assert.deepEqual(studentPublicEventUrl('https://luma.com/xqp75m8n'),{url:new URL(lumaUrl),provider:'luma',id:'xqp75m8n'});
 assert.deepEqual(studentPublicEventUrl('https://lu.ma/xqp75m8n'),{url:new URL(lumaUrl),provider:'luma',id:'xqp75m8n'});
 for(const input of [
  'http://luma.com/xqp75m8n','https://luma.com/xqp75m8n?utm_source=mail','https://luma.com/xqp75m8n#details',
  'https://luma.com/xqp75m8n/extra','https://luma.com/@host/xqp75m8n','https://luma.com:8443/xqp75m8n',
  'https://luma.com/a/../xqp75m8n','https://luma.com/%2e%2e/xqp75m8n','https://luma.com\\xqp75m8n',
  'https://user:secret@luma.com/xqp75m8n','https://luma.example/xqp75m8n','https://lu.ma/xqp75m8n?token=secret',
 ])assert.equal(studentPublicEventUrl(input),null,input);
});

test('reads one explicitly public Luma Event snapshot and canonicalizes legacy lu.ma without fetching its redirect',async()=>{
 const visited:string[]=[];
 const result=await readPublicEventSnapshot('https://lu.ma/xqp75m8n',async(input,init)=>{
  visited.push(String(input));assert.equal(init?.credentials,'omit');assert.equal(init?.redirect,'manual');
  return String(input)==='https://luma.com/robots.txt'?publicRobots():response(lumaPage(lumaEvent));
 });
 assert.deepEqual(visited,['https://luma.com/robots.txt',lumaUrl]);
 assert.deepEqual(result,{url:lumaUrl,id:'xqp75m8n',provider:'luma',checkedAt:result.checkedAt,title:lumaEvent.name,start:lumaEvent.startDate,end:lumaEvent.endDate,location:'Siemens Process Systems Engineering Ltd, 26-28 Hammersmith Grove, London, W6 7HA'});
});

test('rejects private, unlisted, unmarked, noindex, mismatched and cancelled Luma listings',async()=>{
 for(const [visibility,extra,event] of [
  ['private','',lumaEvent],['unlisted','',lumaEvent],['', '',lumaEvent],['public','<meta name="robots" content="noindex,follow">',lumaEvent],['public','<meta name="robots" content="none">',lumaEvent],
  ['public','',{...lumaEvent,url:'https://luma.com/other-event'}],['public','',{...lumaEvent,eventStatus:'EventCancelled'}],
 ] as const){
  await assert.rejects(readPublicEventSnapshot(lumaUrl,async(input)=>String(input)==='https://luma.com/robots.txt'?publicRobots():response(lumaPage(event,visibility,extra))));
 }
 await assert.rejects(readPublicEventSnapshot(lumaUrl,async(input)=>String(input)==='https://luma.com/robots.txt'?publicRobots():new Response(null,{status:302,headers:{location:'https://evil.example/xqp75m8n'}})));
});

test('rejects noindex X-Robots-Tag variants and does not mistake data-* attributes for HTML directives',async()=>{
 for(const header of ['noindex','none','googlebot: noindex, max-snippet:-1','robots: none']){
  await assert.rejects(readPublicEventSnapshot(lumaUrl,async(input)=>String(input)==='https://luma.com/robots.txt'?publicRobots():response(lumaPage(lumaEvent),{'x-robots-tag':header})));
 }
 const irrelevant=await readPublicEventSnapshot(lumaUrl,async(input)=>String(input)==='https://luma.com/robots.txt'?publicRobots():response(lumaPage(lumaEvent,'public','<meta data-name="robots" data-content="noindex">')));
 assert.equal(irrelevant.provider,'luma');
 await assert.rejects(readPublicEventSnapshot(lumaUrl,async(input)=>String(input)==='https://luma.com/robots.txt'?publicRobots():response(`<script data-id="__NEXT_DATA__" type="application/json">${JSON.stringify({props:{pageProps:{initialData:{data:{event:{visibility:'public'}}}}}})}</script><script type="application/ld+json">${JSON.stringify(lumaEvent)}</script>`)));
 await assert.rejects(readPublicEventSnapshot(lumaUrl,async(input)=>String(input)==='https://luma.com/robots.txt'?publicRobots():response(lumaPage(lumaEvent).replace('type="application/json"','type="text/plain"'))));
});

test('accepts an explicit schema.org EventScheduled URL representation',async()=>{
 const event={...lumaEvent,eventStatus:'https://schema.org/EventScheduled'};
 const result=await readPublicEventSnapshot(lumaUrl,async(input)=>String(input)==='https://luma.com/robots.txt'?publicRobots():response(lumaPage(event)));
 assert.equal(result.provider,'luma');assert.equal(result.url,lumaUrl);
});

test('the reported link-in-description request is not mistaken for a guest invitation',async()=>{
  const signed='https://www.eventbrite.co.uk/mytickets/123/?sig=synthetic';
  for(const calendar of ['calendar','Google Calendar']) {
    const result=await prepareLinkedCalendarEvent(`Add this event with the link in the description to my ${calendar}: ${signed}\nCan you not check it? No guests.`,{fetcher:async input=>response(String(input)===signed?`<a href="${eventUrl}">Event</a>`:html(eventJson))});
    assert.equal(result?.payload?.kind,'calendar');assert.equal(result?.payload?.description,signed);
  }
});

test('reads one public Event JSON-LD event into a normalized calendar payload', async () => {
  let calls = 0;
  const result = await prepareLinkedCalendarEvent(eventRequest(), { fetcher: async (input, init) => {
    calls++;
    assert.equal(String(input), eventUrl);
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.referrerPolicy, 'no-referrer');
    return response(html({ '@graph': [{ '@type': 'Organization', name: 'Host' }, eventJson] }));
  } });
  assert.equal(calls, 1);
  assert.equal(result?.clarification, null);
  assert.deepEqual(result?.payload, {
    kind: 'calendar', calendarId: 'primary', title: eventJson.name,
    start: '2026-11-25T10:00:00.000Z', end: '2026-11-25T14:30:00.000Z',
    timeZone: 'Europe/London', description: eventUrl,
    location: 'Siemens Process Systems Engineering Ltd, 26-28 Hammersmith Grove, London, W6 7HA',
  });
});

test('applies an explicit follow-up time override in the event timezone', async () => {
  const request = `${eventRequest()}\nChange the end time to 15:00.`;
  const result = await prepareLinkedCalendarEvent(request, { fetcher: async () => response(html({ ...eventJson, timeZone: 'Europe/Paris' })) });
  assert.equal(result?.payload?.kind, 'calendar');
  if (result?.payload?.kind === 'calendar') {
    assert.equal(result.payload.start, '2026-11-25T10:00:00.000Z');
    assert.equal(result.payload.end, '2026-11-25T14:00:00.000Z');
    assert.equal(result.payload.timeZone, 'Europe/Paris');
  }
});

test('an end-time follow-up can fill a missing end when a UK timestamp confirms the London offset', async () => {
  const noEnd = { ...eventJson, endDate: undefined };
  const result = await prepareLinkedCalendarEvent(`${eventRequest()}\nChange the end time to 3pm.`, { fetcher: async () => response(html(noEnd)) });
  assert.equal(result?.payload?.kind, 'calendar');
  if (result?.payload?.kind === 'calendar') {
    assert.equal(result.payload.start, '2026-11-25T10:00:00.000Z');
    assert.equal(result.payload.end, '2026-11-25T15:00:00.000Z');
    assert.equal(result.payload.timeZone, 'Europe/London');
  }
});

test('fails closed on an override when an unknown non-UK timezone conflicts with the timestamp offset', async () => {
  const url = 'https://www.eventbrite.com/e/example-event-tickets-12345';
  const conflicting = { ...eventJson, startDate: '2026-10-05T10:00:00+00:00', endDate: '2026-10-05T14:30:00+00:00' };
  const result = await prepareLinkedCalendarEvent(`${eventRequest(url)} Change the end to 15:00.`, { fetcher: async () => response(html(conflicting)) });
  assert.equal(result?.payload, null);
  assert.ok(result?.clarification);
});

test('reads signed mytickets link, follows exactly one same-provider public event link, strips derived tracking, and keeps original signed URL in description', async () => {
  const signed = 'https://www.eventbrite.co.uk/mytickets/123456789/?sig=EXACT-private-signature&source=mail';
  const publicEvent = `${eventUrl}?utm_source=mail&aff=share`;
  const visited: string[] = [];
  const result = await prepareLinkedCalendarEvent(eventRequest(signed), { fetcher: async (input) => {
    visited.push(String(input));
    if (visited.length === 1) return response(`<a href="${publicEvent}">View event</a>`);
    return response(html(eventJson));
  } });
  assert.deepEqual(visited, [signed, eventUrl]);
  assert.equal(result?.payload?.kind, 'calendar');
  if (result?.payload?.kind === 'calendar') assert.equal(result.payload.description, signed);
});

test('returns null for non-calendar requests and non-Eventbrite links without fetching', async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return response(html(eventJson)); };
  assert.equal(await prepareLinkedCalendarEvent(`Summarize this ${eventUrl}`, { fetcher }), null);
  assert.equal(await prepareLinkedCalendarEvent(eventRequest('https://evil.example/e/event-tickets-12'), { fetcher }), null);
  assert.equal(calls, 0);
});

test('asks for clarification when multiple Eventbrite event links are supplied', async () => {
  let calls = 0;
  const request = `Please create a calendar event from ${eventUrl} or https://www.eventbrite.co.uk/e/other-event-tickets-45`;
  const result = await prepareLinkedCalendarEvent(request, { fetcher: async () => { calls++; return response(html(eventJson)); } });
  assert.equal(calls, 0);
  assert.equal(result?.payload, null);
  assert.ok(result?.clarification);
});

test('asks for clarification for date, nonprimary calendar, guest, or unsupported time overrides', async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return response(html(eventJson)); };
  for (const request of [
    `${eventRequest()} Add this event but tomorrow.`,
    `${eventRequest()} Put it in my work calendar.`,
    `${eventRequest()} Invite Alex to the event.`,
    `${eventRequest()} Change the end to noon.`,
  ]) {
    const result = await prepareLinkedCalendarEvent(request, { fetcher });
    assert.equal(result?.payload, null, request);
    assert.ok(result?.clarification, request);
  }
  assert.equal(calls, 0);
});

test('fails closed on unsupported Eventbrite paths and network redirects to disallowed hosts without exposing signatures', async () => {
  let calls = 0;
  const unsupported = await prepareLinkedCalendarEvent(eventRequest('https://www.eventbrite.co.uk/mytickets/123456789/?sig=secret'), { fetcher: async () => { calls++; return response(''); } });
  // A signed ticket page is supported; failure is generic and never reflects its secret.
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(unsupported).includes('secret'), false);
  const emptySignature = await prepareLinkedCalendarEvent(eventRequest('https://www.eventbrite.co.uk/mytickets/123456789/?sig=&other=present'), { fetcher: async () => { calls++; return response(''); } });
  assert.equal(calls, 1);
  assert.equal(emptySignature?.payload, null);
  calls = 0;
  const redirecting = await prepareLinkedCalendarEvent(eventRequest(), { fetcher: async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } });
  } });
  assert.equal(calls, 1);
  assert.equal(redirecting?.payload, null);
  assert.equal(JSON.stringify(redirecting).includes('secret'), false);
});

test('rejects ticket pages with multiple event links and rejects cross-provider links', async () => {
  const signed = 'https://www.eventbrite.co.uk/mytickets/123/?sig=secret';
  for (const links of [
    `<a href="${eventUrl}">one</a><a href="https://www.eventbrite.co.uk/e/other-tickets-45">two</a>`,
    '<a href="https://www.eventbrite.com/e/other-tickets-45">different provider</a>',
  ]) {
    let calls = 0;
    const result = await prepareLinkedCalendarEvent(eventRequest(signed), { fetcher: async () => { calls++; return response(links); } });
    assert.equal(calls, 1);
    assert.equal(result?.payload, null);
  }
});

test('malformed numeric HTML entities in ticket links do not throw', async () => {
  const signed = 'https://www.eventbrite.co.uk/mytickets/123/?sig=secret';
  const result = await prepareLinkedCalendarEvent(eventRequest(signed), { fetcher: async (input) => {
    if (String(input) === signed) return response(`<a href="${eventUrl}?x=&#999999999;">Event</a>`);
    return response(html(eventJson));
  } });
  assert.equal(result?.payload?.kind, 'calendar');
});

test('rejects ambiguous, malformed, missing-end, and offset-free event data', async () => {
  const variants = [
    { '@graph': [eventJson, { ...eventJson, name: 'Another event' }] },
    { ...eventJson, startDate: 'not-a-date' },
    { ...eventJson, endDate: undefined },
    { ...eventJson, startDate: '2026-11-25T10:00:00' },
    '{not json',
  ];
  for (const item of variants) {
    const result = await prepareLinkedCalendarEvent(eventRequest(), { fetcher: async () => response(typeof item === 'string' ? `<script type="application/ld+json">${item}</script>` : html(item)) });
    assert.equal(result?.payload, null);
  }
});

test('uses a valid timezone declared by the event and enforces bounded HTML size and request count', async () => {
  const zoned = await prepareLinkedCalendarEvent(eventRequest(), { fetcher: async () => response(html({ ...eventJson, timeZone: 'Europe/Paris' })) });
  assert.equal(zoned?.payload?.kind, 'calendar');
  if (zoned?.payload?.kind === 'calendar') assert.equal(zoned.payload.timeZone, 'Europe/Paris');

  const largeBody = 'x'.repeat(1_500_001);
  const oversized = await prepareLinkedCalendarEvent(eventRequest(), { fetcher: async () => response(largeBody) });
  assert.equal(oversized?.payload, null);

  const signed = 'https://www.eventbrite.co.uk/mytickets/123/?sig=secret';
  let calls = 0;
  const loopingRedirect = await prepareLinkedCalendarEvent(eventRequest(signed), { fetcher: async (input) => {
    calls++;
    return new Response(null, { status: 302, headers: { location: String(input) } });
  } });
  assert.equal(calls, 4);
  assert.equal(loopingRedirect?.payload, null);
});
