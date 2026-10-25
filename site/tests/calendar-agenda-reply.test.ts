import test from 'node:test';
import assert from 'node:assert/strict';
import {formatCalendarAgendaReply} from '../lib/oron/calendar-agenda-reply.ts';
import type {AgendaEvent} from '../lib/oron/calendar-agenda.ts';
import {ASSISTANT_REPLY_LIMITS} from '../lib/oron/format.ts';

const base=(id:string,title:string,start:string,extra:Partial<AgendaEvent>={}):AgendaEvent=>({
 id,calendarId:'primary',title,start:Date.parse(start),end:Date.parse(start)+30*60_000,allDay:false,
 location:null,url:`https://calendar.google.com/calendar/event?eid=${id}`,...extra,
});
const options=(events:AgendaEvent[],message='What is on my calendar Monday?',range=false,asksEventTime=false)=>({
 events,date:'2026-10-26',...(range?{endDate:'2026-10-31'}:{}),label:range?'Mon 26 Oct–Sat 31 Oct':'Mon 26 Oct',timeZone:'Europe/London',message,today:'2026-10-25',
 asksEventTime,
 clockLabel:(instant:number,zone:string)=>new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'numeric',minute:'2-digit'}).format(instant).replace(':00',''),
 dayLabel:(date:string)=>new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short'}).format(new Date(`${date}T12:00:00Z`)),
});

test('agenda rows put the full title first, followed by time and optional full location',()=>{
 const longTitle='A planning session with an exact title '.repeat(12).trim();
 const longLocation='Room 204, 12 Example Street, London, Greater London, United Kingdom, EC1A 1AA';
 const result=formatCalendarAgendaReply(options([base('one',longTitle,'2026-10-26T09:00:00Z',{location:longLocation})]));
 assert.equal(result.summary,'I found one event.');
 assert.deepEqual(result.sections,[{title:'Mon 26 Oct',items:[`${longTitle}\n9–9:30\n${longLocation}`]}]);
});

test('range reads group timed and all-day events under owner-local day headings',()=>{
 const result=formatCalendarAgendaReply(options([
  base('a','Planning','2026-10-26T13:00:00Z',{location:'Room 3'}),
  {id:'b',calendarId:'primary',title:'Offsite',start:null,end:null,allDay:true,day:'2026-10-28',location:null,url:'https://calendar.google.com/calendar/event?eid=b'},
 ],'What is on my calendar this week?',true));
 assert.deepEqual(result.sections,[
  {title:'Mon 26 Oct',items:['Planning\n13–13:30\nRoom 3']},
  {title:'Wed 28 Oct',items:['Offsite\nall day']},
 ]);
});

test('a direct time follow-up is short and exact without a robotic acknowledgement',()=>{
 const result=formatCalendarAgendaReply(options([base('one','Team standup','2026-10-26T09:00:00Z')],'What time does the standup start?',false,true));
 assert.equal(result.summary,'Team standup starts at 9');
 assert.deepEqual(result.sections,[]);
});

test('an empty agenda has a direct response and no fabricated section',()=>{
 const result=formatCalendarAgendaReply(options([]));
 assert.equal(result.summary,'No events found.');
 assert.deepEqual(result.sections,[]);
});

test('the word “when” in an initial agenda request does not filter out all-day events',()=>{
 const allDay:AgendaEvent={id:'holiday',calendarId:'primary',title:'Bank holiday',start:null,end:null,allDay:true,day:'2026-10-26',location:null,url:'https://calendar.google.com/calendar/event?eid=holiday'};
 const result=formatCalendarAgendaReply(options([allDay],'When is my calendar free on Monday?'));
 assert.deepEqual(result.sections,[{title:'Mon 26 Oct',items:['Bank holiday\nall day']}]);
});

test('more than 100 events on a day are partitioned with no hidden events',()=>{
 const events=Array.from({length:205},(_,index)=>base(String(index),`Event ${index}`,`2026-10-26T08:00:00Z`));
 const result=formatCalendarAgendaReply(options(events));
 assert.equal(result.limited,undefined);
 assert.deepEqual(result.sections.map(section=>section.items.length),[100,100,5]);
 assert.equal(result.sections[0].title,'Mon 26 Oct');
 assert.equal(result.sections[1].title,'Mon 26 Oct · continued 2');
 assert.equal(result.sections[2].title,'Mon 26 Oct · continued 3');
 assert.equal(result.sections.flatMap(section=>section.items).length,events.length);
});

test('section and item hard bounds fail closed without claiming a complete agenda',()=>{
 const overManyDays=Array.from({length:33},(_,index)=>base(String(index),`Event ${index}`,new Date(Date.UTC(2026,9,26+index,8)).toISOString()));
 const limitedBySections=formatCalendarAgendaReply(options(overManyDays,'Show my calendar for this month',true));
 assert.equal(limitedBySections.limited,true);
 assert.match(limitedBySections.summary,/Which day or week/);
 assert.deepEqual(limitedBySections.sections,[]);
 const tooLong=base('long','x'.repeat(ASSISTANT_REPLY_LIMITS.item),'2026-10-26T08:00:00Z');
 const limitedByItem=formatCalendarAgendaReply(options([tooLong]));
 assert.equal(limitedByItem.limited,true);
 assert.deepEqual(limitedByItem.sections,[]);
});

test('aggregate display overflow asks for a smaller scope rather than dropping facts',()=>{
 const events=Array.from({length:10},(_,index)=>base(String(index),'A'.repeat(7_500),`2026-10-26T08:00:00Z`));
 const result=formatCalendarAgendaReply(options(events));
 assert.equal(result.limited,true);
 assert.deepEqual(result.sections,[]);
});

test('events spanning midnight retain actual local dates and times in the time row',()=>{
 const overnight=base('overnight','Night shift','2026-10-26T23:30:00Z',{end:Date.parse('2026-10-27T01:00:00Z')});
 const config={...options([overnight],'Show my calendar Tuesday'),date:'2026-10-27',label:'Tue 27 Oct'};
 const result=formatCalendarAgendaReply(config);
 assert.deepEqual(result.sections,[{title:'Tue 27 Oct',items:['Night shift\nMon 26 Oct 23:30–Tue 27 Oct 1']}]);
});

test('a London event crossing the DST fallback keeps its local day grouping and clocks',()=>{
 const acrossFallback=base('dst','Overnight cover','2026-10-24T22:30:00Z',{end:Date.parse('2026-10-25T01:30:00Z')});
 const config={...options([acrossFallback],'Show my calendar Sunday'),date:'2026-10-25',label:'Sun 25 Oct'};
 const result=formatCalendarAgendaReply(config);
 assert.deepEqual(result.sections,[{title:'Sun 25 Oct',items:['Overnight cover\nSat 24 Oct 23:30–Sun 25 Oct 1:30']}]);
});
