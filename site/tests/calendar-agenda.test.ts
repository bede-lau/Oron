import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readCalendarAgenda} from '../lib/oron/calendar-agenda.ts';

const token=async()=> 'synthetic-token';
const page=(items:unknown[],nextPageToken?:string)=>Response.json(nextPageToken?{items,nextPageToken}:{items});
const timed=(id:string,summary:string,start:string,end:string,extra:Record<string,unknown>={})=>({id,summary,status:'confirmed',start:{dateTime:start},end:{dateTime:end},...extra});

test('reads a complete one-day agenda with safe fields and canonical provider links',async()=>{
  const urls:URL[]=[];
  const read=await readCalendarAgenda('owner',['primary','team@group.calendar.google.com','primary'],'2026-10-23','Europe/London',{token,fetcher:async(input,init)=>{
    const url=new URL(String(input));urls.push(url);
    assert.equal(init?.redirect,'manual');assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer synthetic-token');
    if(url.pathname.includes('team%40group.calendar.google.com'))return page([{id:'all-day',summary:'Team offsite',status:'confirmed',start:{date:'2026-10-23'},end:{date:'2026-10-24'},location:'HQ'}]);
    if(!url.searchParams.get('pageToken'))return page([timed('dinner','Dinner','2026-10-23T19:00:00+01:00','2026-10-23T20:30:00+01:00',{location:'Soho',htmlLink:'https://calendar.google.com/calendar/event?eid=abc'}),{id:'gone',summary:'Cancelled',status:'cancelled',start:{dateTime:'2026-10-23T12:00:00+01:00'},end:{dateTime:'2026-10-23T13:00:00+01:00'}}],'next');
    assert.equal(url.searchParams.get('pageToken'),'next');return page([timed('late','Call','2026-10-23T21:00:00+01:00','2026-10-23T21:30:00+01:00')]);
  }});
  assert.equal(read.status,'complete');if(read.status!=='complete')return;
  assert.deepEqual(read.calendars,['primary','team@group.calendar.google.com']);
  assert.deepEqual(read.events.map(event=>({title:event.title,allDay:event.allDay,start:event.start&&new Date(event.start).toISOString(),location:event.location,url:event.url})),[
    {title:'Team offsite',allDay:true,start:null,location:'HQ',url:'https://calendar.google.com/calendar/u/0/r/eventedit/all-day'},
    {title:'Dinner',allDay:false,start:'2026-10-23T18:00:00.000Z',location:'Soho',url:'https://calendar.google.com/calendar/event?eid=abc'},
    {title:'Call',allDay:false,start:'2026-10-23T20:00:00.000Z',location:null,url:'https://calendar.google.com/calendar/u/0/r/eventedit/late'},
  ]);
  assert.equal(urls.length,3);for(const url of urls){assert.equal(url.searchParams.get('timeMin'),'2026-10-22T23:00:00.000Z');assert.equal(url.searchParams.get('timeMax'),'2026-10-23T23:00:00.000Z');assert.equal(url.searchParams.get('singleEvents'),'true');assert.equal(url.searchParams.get('orderBy'),'startTime');assert.match(url.searchParams.get('fields')??'',/summary/);}
});

test('fails closed on a bad page, denied access, incomplete pagination, bad date, or connection refresh failure',async()=>{
  const cases:Array<[string,NonNullable<Parameters<typeof readCalendarAgenda>[4]>]>=[
    ['bad page',{token,fetcher:async()=>page([{id:'x',summary:'Missing end',status:'confirmed',start:{dateTime:'2026-10-23T19:00:00Z'}}])}],
    ['denied',{token,fetcher:async()=>new Response(null,{status:403})}],
    ['endless',{token,fetcher:async()=>page([],'more')}],
    ['expired',{token:async()=>{throw new Error('Reconnect Google');},fetcher:async()=>page([])}],
  ];
  for(const [name,options] of cases){const result=await readCalendarAgenda('owner',['primary'],'2026-10-23','Europe/London',options);assert.equal(result.status,'unavailable',name);}
  const invalid=await readCalendarAgenda('owner',['primary'],'2026-02-30','Europe/London',{token,fetcher:async()=>page([])});assert.equal(invalid.status,'unavailable');
});

test('reads neither unknown calendars nor more than the hard bound',async()=>{
  let calls=0;const result=await readCalendarAgenda('owner',[],'2026-10-23','Europe/London',{token,fetcher:async()=>{calls++;return page([]);}});assert.equal(result.status,'unavailable');assert.equal(calls,0);
  const tooMany=await readCalendarAgenda('owner',['primary',...Array.from({length:6},(_,index)=>'cal-'+index)],'2026-10-23','Europe/London',{token,fetcher:async()=>{calls++;return page([]);}});assert.equal(tooMany.status,'unavailable');assert.equal(calls,0);
});
