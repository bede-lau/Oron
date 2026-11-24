import test from 'node:test';
import assert from 'node:assert/strict';
import {describeOutsideEvent,evidenceQueries,parseIcsEvents,parseEventText,parseEmailEvidence,cleanSubjectTitle,titlesAgree,titlesOverlap,venuesAgree,findExistingInvite,eventIdentity,formatInterval,readEmailEvidence} from '../lib/oron/calendar-evidence.ts';
import {parseBookingRequest} from '../lib/oron/calendar-booking.ts';

// Friday 30 Oct 2026 22:11 Europe/London (GMT), the moment of the live report.
const NOW=Date.UTC(2026,9,30,22,11);
const ZONE='Europe/London';
const anchor={date:'2026-11-01',timeZone:ZONE,now:NOW};
const LIVE='I think I just got accepted for codex hack for sunday, can you add it to my calendar';
const ICS='BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:devday-ldn-2026@luma\r\nSUMMARY:DevDay Community Hackathon: London\r\nDTSTART;TZID=Europe/London:20261101T090000\r\nDTEND;TZID=Europe/London:20261101T193000\r\nLOCATION:Hoxton Docks\\, 55 Laburnum St\\, London E2 8BD\r\nEND:VEVENT\r\nEND:VCALENDAR';
const START=Date.UTC(2026,10,1,9,0),END=Date.UTC(2026,10,1,19,30);

test('named outside events are recognised and personal bookings are not',()=>{
 assert.deepEqual(describeOutsideEvent(LIVE),{name:'codex hack',terms:['codex','hack'],quoted:false});
 assert.equal(describeOutsideEvent('book dinner friday at 7pm'),null);
 assert.equal(describeOutsideEvent('Can you book that slot as "Bede <> Kassandra" at 7pm friday'),null,'a quoted title alone is a personal booking, not an outside event');
 assert.equal(describeOutsideEvent('add the "AI Builders Summit" I got accepted to on sunday')?.quoted,true);
 assert.deepEqual(describeOutsideEvent('add the DevDay hackathon on Sunday to my calendar')?.terms,['devday','hackathon']);
 assert.deepEqual(describeOutsideEvent('can you put the AI summit in my calendar for tomorrow 9am')?.name,'AI summit');
 assert.equal(describeOutsideEvent('schedule a meeting with Kass on Friday'),null);
});

test('Gmail queries are typed, bounded and expanded, never a rewrite of the message',()=>{
 const queries=evidenceQueries(describeOutsideEvent(LIVE)!);
 assert.deepEqual(queries,['codex (hack OR hackathon) newer_than:120d','(codex OR hack OR hackathon) newer_than:120d']);
 for(const query of queries){assert.ok(query.length<=200);assert.ok(!/\r|\n/.test(query));assert.ok(!/in:(?:anywhere|spam|trash)/.test(query));}
 assert.equal(evidenceQueries({name:'Bede <> Kassandra',terms:['bede','kassandra'],quoted:true})[0],'"Bede <> Kassandra" newer_than:120d');
});

test('ICS parsing handles TZID, UTC, all-day, DURATION, escapes and cancellations',()=>{
 const [event]=parseIcsEvents(ICS,ZONE);
 assert.deepEqual(event,{uid:'devday-ldn-2026@luma',title:'DevDay Community Hackathon: London',location:'Hoxton Docks, 55 Laburnum St, London E2 8BD',start:START,end:END,allDay:false,date:'2026-11-01',timeZone:ZONE,cancelled:false});
 const utc=parseIcsEvents('BEGIN:VEVENT\nUID:u\nSUMMARY:Remote\nDTSTART:20261101T090000Z\nDURATION:PT2H30M\nEND:VEVENT',ZONE)[0];
 assert.equal(utc.start,START);assert.equal(utc.end,START+150*60_000);
 const allDay=parseIcsEvents('BEGIN:VEVENT\nSUMMARY:Fair\nDTSTART;VALUE=DATE:20261101\nEND:VEVENT',ZONE)[0];
 assert.equal(allDay.allDay,true);assert.equal(allDay.date,'2026-11-01');assert.equal(allDay.end,allDay.start!+86_400_000);
 const folded=parseIcsEvents('BEGIN:VEVENT\nSUMMARY:Long\n  title here\nSTATUS:CANCELLED\nDTSTART:20261101T090000Z\nEND:VEVENT',ZONE)[0];
 assert.equal(folded.title,'Long title here');assert.equal(folded.cancelled,true);
 assert.deepEqual(parseIcsEvents('not a calendar',ZONE),[]);
});

test('email text evidence covers Luma, Eventbrite, Google invitation and plain acceptance formats',()=>{
 const luma=parseEventText("You're in! DevDay Community Hackathon: London","Hi Bede, you've been accepted.\n\nSunday, November 1\n9:00 AM - 7:30 PM GMT\n\nLocation\nHoxton Docks\n55 Laburnum St, London E2 8BD",anchor);
 assert.deepEqual(luma,{title:'DevDay Community Hackathon: London',date:'2026-11-01',start:'09:00',end:'19:30',zone:ZONE,location:'Hoxton Docks'});
 const eventbrite=parseEventText('Your tickets for DevDay Community Hackathon: London','Date and time\nSun, 1 Nov 2026 09:00 - 19:30 GMT\nLocation\nHoxton Docks, 55 Laburnum Street, London E2 8BD\nOrder confirmed',anchor);
 assert.equal(eventbrite?.title,'DevDay Community Hackathon: London');assert.equal(eventbrite?.start,'09:00');assert.equal(eventbrite?.end,'19:30');assert.equal(eventbrite?.location,'Hoxton Docks, 55 Laburnum Street, London E2 8BD');
 const invitation=parseEventText('Invitation: DevDay Community Hackathon: London @ Sun 1 Nov 2026 09:00 - 19:30 (GMT) (bede@example.com)','When\nSunday 1 Nov 2026 09:00 – 19:30 (GMT)\nWhere\nHoxton Docks, 55 Laburnum St, London E2 8BD',anchor);
 assert.equal(invitation?.title,'DevDay Community Hackathon: London');assert.equal(invitation?.end,'19:30');assert.equal(invitation?.location,'Hoxton Docks, 55 Laburnum St, London E2 8BD');
 const plain=parseEventText('Codex Hackathon acceptance','Congratulations! You have been accepted to the Codex Hackathon.\nThe event takes place on 1st November from 9am to 7:30pm at Hoxton Docks (55 Laburnum St, London E2 8BD).',anchor);
 assert.deepEqual(plain,{title:'Codex Hackathon',date:'2026-11-01',start:'09:00',end:'19:30',zone:null,location:'Hoxton Docks (55 Laburnum St, London E2 8BD)'});
 assert.equal(parseEventText('Confirmed: Demo Day','Your spot is confirmed. Sat 7 Nov, 1 - 3pm, Venue: The Shard',{date:'2026-11-07',timeZone:ZONE,now:NOW})?.start,'13:00');
 // The anchored date is a hard constraint: another day, another Sunday, a bare weekday or another year is not evidence.
 assert.equal(parseEventText('Accepted: Other Hack','See you Saturday 7 November, 10am - 4pm',anchor),null);
 assert.equal(parseEventText('Accepted: Other Hack','See you Sunday 8 November, 10am - 4pm',anchor),null,'the wrong Sunday is never mapped onto the anchored one');
 assert.equal(parseEventText('Accepted: Other Hack','See you on Sunday, 10am - 4pm',anchor),null,'a bare weekday is not a date');
 assert.equal(parseEventText('Accepted: Old Hack','It took place on 1 November 2025, 10am - 4pm',anchor),null,'a different explicit year is a different date');
 assert.equal(parseEventText('Accepted: Hack','Sunday 1 November 2026, 10am - 4pm',anchor)?.start,'10:00');
 assert.equal(cleanSubjectTitle("Re: Fwd: You're in! DevDay Community Hackathon: London - Luma"),'DevDay Community Hackathon: London');
});

test('a message becomes evidence only with an anchored event; ICS wins over text and attachment reads are reported honestly',()=>{
 const base={id:'gmail:m1',title:"You're in! DevDay Community Hackathon: London",url:'',content:'Sunday, November 1\n9:00 AM - 7:30 PM GMT'};
 const request={name:'codex hack',terms:['codex','hack'],quoted:false};
 // Contradictory details (ICS 09:00 vs text 10:00), several VEVENTs, METHOD:CANCEL and cancelled text never become a draft.
 assert.equal(readEmailEvidence({...base,content:'Sunday, November 1\n10:00 AM - 6:00 PM GMT',metadata:{messageId:'m1',calendarParts:[ICS]}} as never,anchor).reason,'conflict');
 assert.equal(readEmailEvidence({...base,metadata:{messageId:'m1',calendarParts:[ICS,ICS.replace('devday-ldn-2026@luma','other@luma').replace('SUMMARY:DevDay Community Hackathon: London','SUMMARY:Side quest')]}} as never,anchor).reason,'conflict');
 assert.equal(readEmailEvidence({...base,metadata:{messageId:'m1',calendarParts:[ICS.replace('BEGIN:VCALENDAR','BEGIN:VCALENDAR\r\nMETHOD:CANCEL')]}} as never,anchor).reason,'cancelled');
 assert.equal(readEmailEvidence({...base,title:'Cancelled: DevDay Community Hackathon: London',content:'This event has been cancelled. Sunday, November 1',metadata:{messageId:'m1'}} as never,anchor).reason,'cancelled');
 // Relevance: an unrelated hackathon acceptance never fills the requested booking.
 assert.equal(readEmailEvidence({...base,title:"You're in! Quantum Finance Hackathon",content:'You have been accepted. Sunday, November 1\n9:00 AM - 7:30 PM GMT',metadata:{messageId:'m4'}} as never,anchor,request).reason,'irrelevant');
 assert.equal(readEmailEvidence({...base,content:'You have been accepted to the Codex track.\nSunday, November 1\n9:00 AM - 7:30 PM GMT',metadata:{messageId:'m5'}} as never,anchor,request).reason,'ok');
 assert.equal(cleanSubjectTitle('Registration approved for DevDay Community Hackathon: London'),'DevDay Community Hackathon: London');
 assert.equal(cleanSubjectTitle('Your registration for DevDay Community Hackathon: London is approved'),'DevDay Community Hackathon: London');
 const withIcs=parseEmailEvidence({...base,metadata:{messageId:'m1',from:'Luma <hi@luma.com>',calendarParts:[ICS],attachmentsRead:1}} as never,anchor)!;
 assert.equal(withIcs.start,START);assert.equal(withIcs.end,END);assert.equal(withIcs.uid,'devday-ldn-2026@luma');assert.equal(withIcs.hasIcs,true);assert.equal(withIcs.attachmentsRead,1);
 assert.equal(withIcs.location,'Hoxton Docks, 55 Laburnum St, London E2 8BD');
 const textOnly=parseEmailEvidence({...base,content:'You have been accepted.\nSunday, November 1\n10:00 AM - 6:00 PM GMT',metadata:{messageId:'m2'}} as never,anchor)!;
 assert.equal(textOnly.start,Date.UTC(2026,10,1,10));assert.equal(textOnly.hasIcs,false);assert.equal(textOnly.attachmentsRead,0);assert.equal(textOnly.uid,null);
 assert.equal(parseEmailEvidence({id:'gmail:m3',title:'Weekly newsletter',url:'',content:'Hackathons are fun. Sunday, November 1 is a day.',metadata:{messageId:'m3'}} as never,anchor),null,'no acceptance semantics, no ICS: not evidence');
 assert.equal(parseEmailEvidence({id:'gmail:bad id',title:'x',url:'',content:'',metadata:{messageId:'bad id'}} as never,anchor),null);
});

test('title agreement is conservative',()=>{
 assert.equal(titlesAgree('DevDay Community Hackathon: London','codex hack',['codex','hack']),false,'a missing owner term is never strong agreement');
 assert.equal(titlesOverlap('DevDay Community Hackathon: London',['codex','hack']),true,'one expanded term overlaps: enough to ask');
 assert.equal(titlesOverlap('Dentist',['codex','hack']),false);
 assert.equal(titlesAgree('DevDay Community Hackathon: London','DevDay Community Hackathon London'),true);
 assert.equal(titlesAgree('Dentist','DevDay Hackathon'),false);
 assert.equal(titlesAgree('Hack the planet dinner','codex hack',['codex','hack']),false,'one shared term out of two is not enough');
 assert.equal(titlesAgree('London Hackathon','Paris Hackathon'),false,'one shared token at the same time is a different event');
 assert.equal(titlesAgree('DevDay Community Hackathon: London','DevDay Hackathon London'),false,'a dropped word is a candidate to ask about, never confirmation');
 assert.equal(titlesAgree('London Tech Meetup','London Tech Meetup Afterparty'),false,'containment at the same time and venue is a different event');
 assert.equal(titlesAgree('Registration approved for DevDay Community Hackathon: London','DevDay Community Hackathon: London'),true,'a known confirmation-subject alias is the same title');
});

test('a quoted older confirmation and the attached program do not override a current waitlist notice',()=>{
 const subject='DevDay Community Hackathon: London';
 const metadata={messageId:'m-thread',calendarParts:[ICS]};
 const document={id:'gmail:m-thread',title:subject,url:'',updatedAt:new Date(NOW).toISOString(),metadata};
 const waitlist='You’re on the waitlist for the OpenAI Codex hackathon.\n\nOn Thu, 29 Oct 2026, the organizer wrote:\n> Your registration is confirmed.';
 const request=describeOutsideEvent(LIVE)!;
 const pending=readEmailEvidence({...document,content:waitlist},anchor,request);
 assert.equal(pending.reason,'pending');
 assert.equal(pending.evidence,null);
 const accepted=readEmailEvidence({...document,content:'You are confirmed for the OpenAI Codex hackathon.\n> Your application was received.'},anchor,request);
 assert.equal(accepted.reason,'ok');
});

const existing={id:'evt1',status:'confirmed',summary:'DevDay Community Hackathon: London',start:{dateTime:'2026-11-01T09:00:00Z'},end:{dateTime:'2026-11-01T19:30:00Z'},location:'Hoxton Docks, 55 Laburnum St, London E2 8BD',iCalUID:'devday-ldn-2026@luma',eventType:'fromGmail',htmlLink:'https://www.google.com/calendar/event?eid=evt1'};
const token=async()=>'synthetic-token';
const listing=(items:unknown[])=>async(input:RequestInfo|URL)=>{const url=new URL(String(input));assert.equal(url.origin,'https://www.googleapis.com');assert.ok(url.searchParams.get('fields')?.includes('iCalUID'));return Response.json({items});};

test('the live duplicate lookup matches identity or exact interval, treats similar/cancelled/declined as non-confirmation and fails closed',async()=>{
 const target={calendarIds:['primary'],date:'2026-11-01',timeZone:ZONE,title:null,terms:['codex','hack'],start:null,end:null,uid:'devday-ldn-2026@luma'};
 const byUid=await findExistingInvite('owner',target,{token,fetcher:listing([existing])});
 assert.equal(byUid.status,'match');if(byUid.status==='match'){assert.equal(byUid.event.level,'identity');assert.equal(byUid.event.url,existing.htmlLink);}
 const exact=await findExistingInvite('owner',{...target,uid:null,title:'DevDay Community Hackathon: London',start:START,end:END},{token,fetcher:listing([{...existing,iCalUID:undefined}])});
 assert.equal(exact.status,'match');if(exact.status==='match')assert.equal(exact.event.level,'exact');
 const similar=await findExistingInvite('owner',{...target,uid:null,title:'DevDay Community Hackathon: London',start:Date.UTC(2026,10,1,10),end:END},{token,fetcher:listing([{...existing,iCalUID:undefined}])});
 assert.equal(similar.status,'ambiguous','a different interval with the same title asks instead of confirming');
 const ignored=await findExistingInvite('owner',{...target},{token,fetcher:listing([{...existing,status:'cancelled'},{...existing,id:'evt2',attendees:[{self:true,responseStatus:'declined'}]},{...existing,id:'evt3',summary:'Dentist',iCalUID:'other'}])});
 assert.equal(ignored.status,'none');
 const overlapOnly=await findExistingInvite('owner',{...target,uid:null},{token,fetcher:listing([{...existing,iCalUID:undefined}])});
 assert.equal(overlapOnly.status,'ambiguous','terms alone ("codex hack" vs the hackathon title) ask, never confirm');
 const venueDiffers=await findExistingInvite('owner',{...target,uid:null,title:'DevDay Community Hackathon: London',start:START,end:END,location:'Kings Place, London'},{token,fetcher:listing([{...existing,iCalUID:undefined}])});
 assert.equal(venueDiffers.status,'ambiguous','same title and time at a different stated venue is a question');
 assert.equal(venuesAgree('Hoxton Docks','Hoxton Docks, 55 Laburnum St, London E2 8BD'),true);
 const uidOtherTime=await findExistingInvite('owner',{...target,start:Date.UTC(2026,10,1,10),end:END,explicitTime:true},{token,fetcher:listing([existing])});
 assert.equal(uidOtherTime.status,'ambiguous','a UID match with an explicitly different owner time is not completion');
 const twoIdentities=await findExistingInvite('owner',target,{token,fetcher:listing([existing,{...existing,id:'evt9'}])});
 assert.equal(twoIdentities.status,'ambiguous');
 for(const response of [()=>new Response(null,{status:403}),()=>Response.json({items:null}),()=>Response.json({items:[],nextPageToken:'more'}),()=>Response.json({items:[],padding:'x'.repeat(256_001)})]){
  const result=await findExistingInvite('owner',target,{token,fetcher:async()=>response()});
  assert.equal(result.status,'unavailable');
 }
});

test('explicit meeting duplicate checks ignore unrelated same-day token overlaps but retain plausible variants',async()=>{
 const start=Date.UTC(2026,10,9,12,30),end=Date.UTC(2026,10,9,12,45);
 const target={calendarIds:['primary'],date:'2026-11-09',timeZone:ZONE,title:'Oron TEST Project review meeting',terms:['Oron','TEST','Project','review','meeting'],start,end,uid:null,location:'https://meet.google.com/xxx-yyyy-zzz',explicitTitle:true,explicitTime:true};
 const unrelated=[
  {...existing,id:'hike',summary:'Hiking with Oron TEST',start:{dateTime:'2026-11-09T12:00:00Z'},end:{dateTime:'2026-11-09T12:15:00Z'},iCalUID:undefined},
  {...existing,id:'solana',summary:'Solana Project',start:{date:'2026-11-08'},end:{date:'2026-11-11'},transparency:'transparent',iCalUID:undefined},
  {...existing,id:'xanthum',summary:'Xanthum Meeting',start:{dateTime:'2026-11-09T00:00:00Z'},end:{dateTime:'2026-11-09T01:00:00Z'},location:'Zoom',iCalUID:undefined},
 ];
 assert.equal((await findExistingInvite('owner',target,{token,fetcher:listing(unrelated)})).status,'none');
 const shifted={...existing,id:'shifted',summary:'Oron TEST Project review meeting - updated',start:{dateTime:'2026-11-09T13:00:00Z'},end:{dateTime:'2026-11-09T13:15:00Z'},iCalUID:undefined};
 assert.equal((await findExistingInvite('owner',target,{token,fetcher:listing([shifted])})).status,'ambiguous','a near-identical meeting at a different time remains a clarification');
 const sameSlotDifferentTitle={...existing,id:'same-slot',summary:'Project discussion',start:{dateTime:'2026-11-09T12:30:00Z'},end:{dateTime:'2026-11-09T12:45:00Z'},iCalUID:undefined};
 assert.equal((await findExistingInvite('owner',target,{token,fetcher:listing([sameSlotDifferentTitle])})).status,'ambiguous','same-slot title overlap remains conservative');
});

test('identity keys are owner-scoped, prefer the ICS UID, and otherwise bind title, exact interval and calendar',async()=>{
 const byUid=await eventIdentity('owner',{uid:'devday-ldn-2026@luma',title:'x',start:'2026-11-01T09:00:00.000Z',end:'2026-11-01T19:30:00.000Z',calendarId:'primary',calendars:['primary']});
 assert.equal(byUid.source,'ics-uid');assert.equal(byUid.uid,'devday-ldn-2026@luma');
 assert.notEqual((await eventIdentity('other',{uid:'devday-ldn-2026@luma',title:'x',start:'2026-11-01T09:00:00.000Z',end:'2026-11-01T19:30:00.000Z',calendarId:'primary',calendars:[]})).key,byUid.key);
 const a=await eventIdentity('owner',{title:'DevDay  Community Hackathon: London',start:'2026-11-01T09:00:00.000Z',end:'2026-11-01T19:30:00.000Z',calendarId:'primary',calendars:[]});
 const b=await eventIdentity('owner',{title:'devday community hackathon london',start:'2026-11-01T09:00:00+00:00',end:'2026-11-01T19:30:00Z',calendarId:'primary',calendars:[]});
 assert.equal(a.source,'title-interval');assert.equal(a.key,b.key,'normalized title and equal instants share one identity');
 assert.notEqual(a.key,(await eventIdentity('owner',{title:'DevDay Community Hackathon: London',start:'2026-11-01T10:00:00.000Z',end:'2026-11-01T19:30:00.000Z',calendarId:'primary',calendars:[]})).key);
 assert.equal(formatInterval(START,END,ZONE),'Sun 1 Nov, 9am to 7:30pm');
});

test('the original absolute date survives follow-ups answered later, including after the day has passed',()=>{
 const first=parseBookingRequest(LIVE,{now:NOW,timeZone:ZONE,priorTurns:[]});
 assert.equal(first?.kind,'clarify');if(first?.kind!=='clarify')return;
 assert.equal(first.question,'What time on Sun 1 Nov?');assert.equal(first.pending.anchorDate,'2026-11-01');
 const prior=[{role:'user'},{role:'assistant',booking:first.pending}];
 const sameWeek=parseBookingRequest('9am to 7:30pm',{now:NOW+86_400_000,timeZone:ZONE,priorTurns:prior});
 assert.equal(sameWeek?.kind,'clarify');if(sameWeek?.kind==='clarify'){assert.equal(sameWeek.pending.missing,'title');assert.equal(sameWeek.pending.slot?.start,START);assert.equal(sameWeek.pending.slot?.end,END);}
 const afterwards=parseBookingRequest('9am',{now:Date.UTC(2026,10,8,10),timeZone:ZONE,priorTurns:prior});
 assert.equal(afterwards?.kind,'clarify');if(afterwards?.kind==='clarify'){assert.match(afterwards.question,/Sun 1 Nov .*already passed/);assert.equal(afterwards.pending.anchorDate,'2026-11-01','"sunday" is never re-resolved to a later week');}
});
