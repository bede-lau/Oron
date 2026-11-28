import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateVortex,readVortex,vortexFeed,vortexLookup,vortexMatches,vortexQuery} from '../lib/oron/vortex-events.ts';
import {parseSpecialWatchRequest} from '../lib/oron/special-watch-requests.ts';
import {calendarStamp,venueCalendar,venueEvent,venueResponse} from './vortex-calendar-fixture.ts';

const now=Date.parse('2026-11-25T12:00:00Z'),start=now+2*86400000;
const row=venueEvent(123,'Alice Smith Quartet',start,now-86400000,now-180000);
const snapshot=(rows:string[])=>readVortex(async()=>venueResponse(rows),now);
test('venue and artist commands preserve qualifiers and decline unsupported websites, budgets or dates',()=>{
  assert.deepEqual(vortexLookup("What's on at Vortex Jazz Club?"),{artist:null});
  assert.deepEqual(vortexLookup('Show me gigs featuring Alice Smith at Vortex Jazz Club'),{artist:'Alice Smith'});
  assert.deepEqual(parseSpecialWatchRequest('Watch events at Vortex Jazz Club for Alice Smith hourly'),{condition:'publisher_feed',feedId:'venue:vortex-london',query:'Alice Smith',intervalMinutes:60});
  assert.equal(parseSpecialWatchRequest('Watch events at Vortex Jazz Club under £10 hourly')?.condition,'topic_watch');
  assert.equal(vortexQuery('events at Vortex Jazz Club in Bristol'),null);
  assert.equal(vortexLookup('Watch events at Vortex Jazz Club'),null);
});

test('source profile verifies exact address, canonical origin, independent links, dates and freshness',async()=>{
  const result=await readVortex(async(input,init)=>{assert.equal(input,vortexFeed);assert.equal(init?.redirect,'manual');return venueResponse([row.replace('Alice Smith','Alice\r\n  Smith')]);},now);
  assert.equal(result.items[0].title,'Alice Smith Quartet');assert.equal(result.items[0].url,'https://www.vortexjazz.co.uk/event/event-123/');
  assert.match(result.items[0].summary,/2026-11-27 12:00.*11 Gillett Square/);
  assert.equal(vortexMatches(result.items[0],'Al'),false);assert.equal(vortexMatches(result.items[0],'Alice Smith'),true);
  for(const bad of [row.replace('11 Gillett Square','Other address'),row.replace('https://www.vortexjazz.co.uk/','https://elsewhere.test/'),
    row.replace('TZID=UTC+0','TZID=Unknown'),row.replace('SUMMARY:','RRULE:FREQ=WEEKLY\r\nSUMMARY:'),venueEvent(124,'Old event',now-1000,now-86400000,now)])assert.equal((await snapshot([bad])).items.length,0);
  for(const bad of [row.replace('DTSTAMP:20261125','DTSTAMP:20261025'),row.replace('SUMMARY:','SUMMARY:Duplicate\r\nSUMMARY:')])await assert.rejects(snapshot([bad]));
  await assert.rejects(snapshot([row,row]),/ambiguous/);
  await assert.rejects(readVortex(async()=>new Response('<html/>'),now),/unavailable/);
  await assert.rejects(readVortex(async()=>new Response(venueCalendar([row]).replace('END:VEVENT',''),{headers:{'content-type':'text/calendar'}}),now),/incomplete/);
});

test('summer club clock ambiguity cannot produce a past-concert or retrospective announcement',async()=>{
  const summer=Date.parse('2027-07-03T18:30:00Z');
  const recentlyEnded=venueEvent(123,'Alice Smith Quartet',summer+30*60000,summer-7*86400000,summer);
  const ambiguous=venueEvent(124,'Alice Smith Trio',summer+7*86400000,summer-10*60000,summer);
  const unambiguous=venueEvent(125,'Alice Smith Duo',summer+7*86400000,summer-10*60000,summer);
  const current=await readVortex(async()=>venueResponse([recentlyEnded,ambiguous,unambiguous]),summer);
  assert.deepEqual(current.items.map(i=>i.title).sort(),['Alice Smith Duo','Alice Smith Trio']);
  assert.deepEqual(evaluateVortex([],current.items,null,summer-20*60000,summer).fresh,[]);
  assert.equal(evaluateVortex([],current.items,null,summer-2*3600000,summer).fresh.length,2);
});

test('rolling window, unchanged and absent events stay quiet; genuine changes retain listing identity and exact title scope',async()=>{
  const original=(await snapshot([row])).items[0],setup=now-3600000;
  const run=async(previous:string[],rows:string[])=>evaluateVortex(previous,(await snapshot(rows)).items,'Alice Smith',setup,now);
  const baseline=[original.id];
  const historical=venueEvent(124,'Alice Smith Trio',start,setup-86400000,now);
  const unrelated=venueEvent(125,'Alicia Smith',start,setup+60000,now);
  const newRow=venueEvent(126,'Alice Smith Live',start,setup+60000,now);
  const newItems=await run(baseline,[row,historical,unrelated,newRow]);assert.deepEqual(newItems.fresh.map(i=>i.title),['New listing · Alice Smith Live']);
  assert.deepEqual((await run(newItems.baseline,[])).baseline,newItems.baseline);
  const changed=venueEvent(123,'Alice Smith Quartet',start+3600000,setup-86400000,now-120000);
  const move=await run(newItems.baseline,[changed]);assert.match(move.fresh[0].title,/Time changed from 2026-11-27 12:00/);
  assert.match(move.fresh[0].summary,/2026-11-27 13:00/);assert.equal((await run(move.baseline,[changed])).fresh.length,0);
  assert.equal((await run(move.baseline,[row])).fresh.length,0);
  const revised=(event:string,at:number)=>event.replace(/LAST-MODIFIED:\d{8}T\d{6}/,'LAST-MODIFIED:'+calendarStamp(at));
  const cancelled=revised(changed,now-60000).replace('END:VEVENT','STATUS:CANCELLED\r\nEND:VEVENT');
  const cancel=await run(move.baseline,[cancelled]);assert.match(cancel.fresh[0].title,/^Cancelled · Alice/);
  assert.equal((await run(cancel.baseline,[changed])).fresh.length,0);
  const confirmed=revised(changed,now).replace('END:VEVENT','STATUS:CONFIRMED\r\nEND:VEVENT');
  assert.match((await run(cancel.baseline,[confirmed])).fresh[0].title,/Reconfirmed/);
  const titleCancelled=revised(changed,now-60000).replace('SUMMARY:Alice','SUMMARY:[CANCELLED] Alice');
  assert.match((await run(move.baseline,[titleCancelled])).fresh[0].title,/^Cancelled/);
});
