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

test('one event is a day section with a time, exact title, and optional location',()=>{
 const result=formatCalendarAgendaReply(options([base('one','Team standup','2026-10-26T09:00:00Z',{location:'Room 2'})]));
 assert.equal(result.summary,'ok, Mon 26 Oct: 1 event');
 assert.deepEqual(result.sections,[{title:'Mon 26 Oct',items:['9–9:30 · Team standup · Room 2']}]);
});

test('range reads group timed and all-day events under their owner-local day headings',()=>{
 const result=formatCalendarAgendaReply(options([
  base('a','Planning','2026-10-26T13:00:00Z'),
  {id:'b',calendarId:'primary',title:'Offsite',start:null,end:null,allDay:true,day:'2026-10-28',location:null,url:'https://calendar.google.com/calendar/event?eid=b'},
 ],'What is on my calendar this week?',true));
 assert.deepEqual(result.sections,[
  {title:'Mon 26 Oct',items:['13–13:30 · Planning']},
  {title:'Wed 28 Oct',items:['all day · Offsite']},
 ]);
});

test('a direct time follow-up stays a short summary without agenda sections',()=>{
 const result=formatCalendarAgendaReply(options([base('one','Team standup','2026-10-26T09:00:00Z')],'What time does the standup start?',false,true));
 assert.equal(result.summary,'ok, Team standup starts at 9');
 assert.deepEqual(result.sections,[]);
});

test('the word “when” in an initial agenda request does not filter out all-day events',()=>{
 const allDay:AgendaEvent={id:'holiday',calendarId:'primary',title:'Bank holiday',start:null,end:null,allDay:true,day:'2026-10-26',location:null,url:'https://calendar.google.com/calendar/event?eid=holiday'};
 const result=formatCalendarAgendaReply(options([allDay],'When is my calendar free on Monday?'));
 assert.deepEqual(result.sections,[{title:'Mon 26 Oct',items:['all day · Bank holiday']}]);
});

test('overflow reports omitted events and days within the reply limits',()=>{
 const events:AgendaEvent[]=[];
 for(let day=26;day<=30;day++)for(let index=0;index<6;index++)events.push(base(`${day}-${index}`,`Event ${day}-${index}`,`2026-10-${day}T${String(8+index).padStart(2,'0')}:00:00Z`));
 const result=formatCalendarAgendaReply(options(events,'Show my calendar for this week',true));
 assert.equal(result.sections.length,ASSISTANT_REPLY_LIMITS.sections);
 assert.deepEqual(result.sections[0].items.slice(-1),['+ 2 more events']);
 assert.deepEqual(result.sections.at(-1),{title:'More days',items:['2 days · 12 events omitted']});
 for(const section of result.sections){
  assert.ok(section.title.length<=ASSISTANT_REPLY_LIMITS.sectionTitle);
  assert.ok(section.items.length<=ASSISTANT_REPLY_LIMITS.itemsPerSection);
  for(const item of section.items)assert.ok(item.length<=ASSISTANT_REPLY_LIMITS.item);
 }
});

test('exactly five events fit, while a prior all-day date clamps to the requested range start',()=>{
 const five=Array.from({length:5},(_,index)=>base(String(index),`Event ${index}`,`2026-10-26T${String(8+index).padStart(2,'0')}:00:00Z`));
 const result=formatCalendarAgendaReply(options(five,'Show my calendar this week',true));
 assert.deepEqual(result.sections[0].items,['8–8:30 · Event 0','9–9:30 · Event 1','10–10:30 · Event 2','11–11:30 · Event 3','12–12:30 · Event 4']);
 assert.equal(result.sections[0].title,'Mon 26 Oct');
 const allDay:AgendaEvent={id:'multi',calendarId:'primary',title:'Multi-day offsite',start:null,end:null,allDay:true,day:'2026-10-20',location:null,url:'https://calendar.google.com/calendar/event?eid=multi'};
 const clamped=formatCalendarAgendaReply(options([allDay],'Show my calendar this week',true));
 assert.deepEqual(clamped.sections,[{title:'Mon 26 Oct',items:['all day · Multi-day offsite']}]);
});

test('an overnight event that starts before the requested day is grouped under that day with both actual dates',()=>{
 const overnight=base('overnight','Night shift','2026-10-26T23:30:00Z',{end:Date.parse('2026-10-27T01:00:00Z')});
 const config={...options([overnight],'Show my calendar Tuesday'),date:'2026-10-27',label:'Tue 27 Oct'};
 const result=formatCalendarAgendaReply(config);
 assert.deepEqual(result.sections,[{title:'Tue 27 Oct',items:['Mon 26 Oct 23:30–Tue 27 Oct 1 · Night shift']}]);
});

test('a London event crossing midnight on the DST fallback day keeps local dates and actual clock readings',()=>{
 const acrossFallback=base('dst','Overnight cover','2026-10-24T22:30:00Z',{end:Date.parse('2026-10-25T01:30:00Z')});
 const config={...options([acrossFallback],'Show my calendar Sunday'),date:'2026-10-25',label:'Sun 25 Oct'};
 const result=formatCalendarAgendaReply(config);
 assert.deepEqual(result.sections,[{title:'Sun 25 Oct',items:['Sat 24 Oct 23:30–Sun 25 Oct 1:30 · Overnight cover']}]);
});
