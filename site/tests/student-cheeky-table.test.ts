import assert from 'node:assert/strict';
import test from 'node:test';
import {HttpError} from '../lib/oron/auth.ts';
import {listCheekyVenues,readCheekyVenue,readCheekyAvailability,type CheekyVenue} from '../lib/oron/student-cheeky-table.ts';

const slug='coco-lounge';
const venue:CheekyVenue={id:slug,name:'The Coco Lounge',city:'Mansfield',address:'20 Market Place, Mansfield',timeZone:'Europe/London',sourceUrl:`https://cheekytable.com/${slug}`,bookingUrl:`https://cheekytable.com/${slug}/book`,maxPartySize:6,maxAdvanceDays:90,bookingLeadMinutes:0,notice:'Please arrive on time'};
const rawVenue={slug,name:venue.name,description:'Independent venue',address:venue.address,city:venue.city,phone:null,websiteUrl:'https://cocolounge.example',timezone:venue.timeZone,bookingNotice:venue.notice,maxPartySize:venue.maxPartySize,bookingLeadMinutes:venue.bookingLeadMinutes,maxAdvanceDays:venue.maxAdvanceDays,defaultDuration:90,bookingAvailableFrom:null,bookingAvailableFromTime:null,requirePhoneForOnlineBookings:false,url:venue.sourceUrl,bookingUrl:venue.bookingUrl,availabilityUrl:`https://cheekytable.com/api/agents/restaurants/${slug}/availability`};
const now=Date.parse('2027-06-01T12:00:00Z');
const availability=(overrides:Record<string,unknown>={})=>({restaurant:venue.name,timezone:venue.timeZone,partySize:2,date:'2027-06-02',isOpen:true,shifts:[],services:['Dinner'],slots:[{time:'18:00',startTime:'2027-06-02T17:00:00Z',service:'Dinner'}],checkedAt:new Date(now).toISOString(),bookingUrl:venue.bookingUrl,bookingMode:'human_confirmation_required',notice:'Check the venue’s booking page before you go',...overrides});

function stub(handler:(url:URL,init?:RequestInit)=>Response|Promise<Response>){
 const calls:{url:URL;init?:RequestInit}[]=[];
 const fetcher:typeof fetch=async(input,init)=>{const url=new URL(input instanceof Request?input.url:String(input));calls.push({url,init});return handler(url,init);};
 return {fetcher,calls};
}
async function errorStatus(run:()=>Promise<unknown>,status:number){await assert.rejects(run,error=>error instanceof HttpError&&error.status===status);}

test('directory requests one bounded city page, returns only canonical opted-in venue details and marks partial',async()=>{
 const f=stub(url=>{
  assert.equal(url.origin,'https://cheekytable.com');assert.equal(url.pathname,'/api/agents/restaurants');
  assert.equal(url.searchParams.get('city'),'Mansfield');assert.equal(url.searchParams.get('limit'),'12');assert.equal(url.searchParams.has('after'),false);
  return Response.json({data:{restaurants:[rawVenue,{...rawVenue,slug:'bad.slug'},{...rawVenue,city:'Leeds'}],nextCursor:'next-page'}});
 });
 const result=await listCheekyVenues('Mansfield',f.fetcher);
 assert.deepEqual(result,{venues:[venue],partial:true});assert.equal(f.calls.length,1);
 const init=f.calls[0]!.init!;assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');assert.equal(init.cache,'no-store');assert.equal(init.credentials,'omit');
 assert.deepEqual(Object.keys(init.headers as object),['Accept']);assert.equal('body' in init,false);assert.ok(init.signal instanceof AbortSignal);
});

test('an empty opted-in directory result stays empty and a single-page response is complete',async()=>{
 const f=stub(()=>Response.json({data:{restaurants:[],nextCursor:null}}));
 assert.deepEqual(await listCheekyVenues('Mansfield',f.fetcher),{venues:[],partial:false});
});

test('detail lookup uses one exact safe slug and returns only the public DTO',async()=>{
 const f=stub(url=>{assert.equal(url.href,`https://cheekytable.com/api/agents/restaurants/${slug}`);return Response.json({data:rawVenue});});
 assert.deepEqual(await readCheekyVenue(slug,f.fetcher),venue);assert.equal(f.calls.length,1);
 const bad=stub(()=>{throw new Error('must not call');});await errorStatus(()=>readCheekyVenue('https://evil.example/'+slug,bad.fetcher),404);assert.equal(bad.calls.length,0);
});

test('availability binds exact venue/date/party and validates fresh UTC slots against venue local time',async()=>{
 const f=stub(url=>{
  assert.equal(url.pathname,`/api/agents/restaurants/${slug}/availability`);
  assert.equal(url.searchParams.get('date'),'2027-06-02');assert.equal(url.searchParams.get('partySize'),'2');assert.equal(url.searchParams.has('service'),false);
  return Response.json({data:availability({slots:[
   {time:'18:30',startTime:'2027-06-02T17:30:00Z',service:'Dinner'},
   {time:'18:00',startTime:'2027-06-02T17:00:00Z',service:'Dinner'},
   {time:'18:00',startTime:'2027-06-02T17:00:00Z',service:'Dinner'},
  ]})});
 });
 assert.deepEqual(await readCheekyAvailability(venue,'2027-06-02',2,f.fetcher,now),{
  slots:[{time:'18:00',startTime:'2027-06-02T17:00:00Z',service:'Dinner'},{time:'18:30',startTime:'2027-06-02T17:30:00Z',service:'Dinner'}],
  checkedAt:now,notice:'Check the venue’s booking page before you go',
 });
 assert.equal(f.calls.length,1);
});

test('availability rejects invalid date or party before network and excludes a slot inside the booking lead time',async()=>{
 const shouldNotRun=stub(()=>{throw new Error('must not call');});
 await errorStatus(()=>readCheekyAvailability(venue,'2027-06-31',2,shouldNotRun.fetcher,now),400);
 await errorStatus(()=>readCheekyAvailability(venue,'2027-06-02',7,shouldNotRun.fetcher,now),400);
 await errorStatus(()=>readCheekyAvailability(venue,'2027-09-01',2,shouldNotRun.fetcher,now),400);
 assert.equal(shouldNotRun.calls.length,0);
 const withLead={...venue,bookingLeadMinutes:60};
 const nearNow=Date.parse('2027-06-01T13:00:00Z');
 const f=stub(()=>Response.json({data:availability({date:'2027-06-01',checkedAt:new Date(nearNow).toISOString(),slots:[
  {time:'14:15',startTime:'2027-06-01T13:15:00Z',service:'Lunch'},
  {time:'15:30',startTime:'2027-06-01T14:30:00Z',service:'Dinner'},
 ]})}));
 assert.deepEqual((await readCheekyAvailability(withLead,'2027-06-01',2,f.fetcher,nearNow)).slots,[{time:'15:30',startTime:'2027-06-01T14:30:00Z',service:'Dinner'}]);
});

test('availability fails closed on mismatched bindings, bad local/UTC pairs and stale checks',async()=>{
 const variants=[
  {restaurant:'Another restaurant'},
  {timezone:'UTC'},
  {partySize:3},
  {date:'2027-06-03'},
  {bookingUrl:'https://cheekytable.com/other/book'},
  {checkedAt:new Date(now-120_001).toISOString()},
  {checkedAt:new Date(now+30_001).toISOString()},
  {slots:[{time:'18:00',startTime:'2027-06-02T18:00:00Z',service:'Dinner'}]},
  {isOpen:false,slots:[{time:'18:00',startTime:'2027-06-02T17:00:00Z',service:'Dinner'}]},
 ];
 for(const change of variants){
  const f=stub(()=>Response.json({data:availability(change)}));
  await errorStatus(()=>readCheekyAvailability(venue,'2027-06-02',2,f.fetcher,now),502);assert.equal(f.calls.length,1);
 }
});

test('availability accepts the exact bound provider slug and strips bidi controls from public text',async()=>{
 const f=stub(()=>Response.json({data:availability({restaurant:slug,notice:'Book\u202e online',slots:[
  {time:'18:00',startTime:'2027-06-02T17:00:00Z',service:'Din\u2066ner'},
 ]})}));
 assert.deepEqual(await readCheekyAvailability(venue,'2027-06-02',2,f.fetcher,now),{
  slots:[{time:'18:00',startTime:'2027-06-02T17:00:00Z',service:'Dinner'}],checkedAt:now,notice:'Book online',
 });
});

test('provider input errors stay safe 400s and scoped limiter errors retain their status',async()=>{
 const badInput=stub(()=>new Response(null,{status:400}));
 await errorStatus(()=>listCheekyVenues('Mansfield',badInput.fetcher),400);
 const limited=stub(()=>{throw new HttpError(429,'Internal limiter detail');});
 await assert.rejects(listCheekyVenues('Mansfield',limited.fetcher),error=>error instanceof HttpError&&error.status===429&&error.message==='Internal limiter detail');
 await errorStatus(()=>listCheekyVenues('Mansfield\u202e',limited.fetcher),400);
 assert.equal(limited.calls.length,1);
});

test('404, rate limiting, redirects, malformed payloads and oversized bodies remain errors, never no availability',async()=>{
 for(const [response,status] of [
  [new Response(null,{status:404}),404],
  [new Response(null,{status:429,headers:{'retry-after':'30'}}),429],
  [new Response(null,{status:503}),502],
  [new Response(null,{status:302,headers:{location:'https://attacker.example/'}}),502],
  [new Response('<html>not json</html>',{headers:{'content-type':'text/html'}}),502],
  [new Response('x'.repeat(128_001),{headers:{'content-type':'application/json','content-length':'128001'}}),502],
 ] as const){
  const f=stub(()=>response);
  await errorStatus(()=>listCheekyVenues('Mansfield',f.fetcher),status);assert.equal(f.calls.length,1);
 }
 const badBody=stub(()=>Response.json({data:{restaurants:'not a list',nextCursor:null}}));
 await errorStatus(()=>listCheekyVenues('Mansfield',badBody.fetcher),502);
});
