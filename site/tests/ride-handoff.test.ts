import assert from 'node:assert/strict';
import test from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';
import type {AssistantReply} from '../lib/oron/format.ts';
import {rideHandoffTurn,rideOutcomeIntent,rideOutcomeTurn,type RideOutcome} from '../lib/oron/ride-handoff.ts';
const {db}=await import('../lib/oron/store.ts'),{conversationStore}=await import('../lib/oron/conversations.ts');
const owner='private-owner';

test('owner chat reviews and corrects an Uber route locally; only the reviewed places enter the handoff',async t=>{
 const f=studentFixture();t.after(f.close);
 const calls:string[]=[];t.mock.method(globalThis,'fetch',async(target:RequestInfo|URL)=>{calls.push(String(target));throw new Error('unexpected network');});
 const chats=conversationStore(db()),thread=await chats.create(owner);
 const api=(message:string,conversationId=thread.id,actor=owner)=>f.request(actor,'/api/chat','POST',{message,conversationId,requestId:crypto.randomUUID()});
 const ask=async(message:string,id=thread.id)=>{const r=await api(message,id);const json=await r.json() as {reply:AssistantReply};assert.equal(r.status,200,JSON.stringify(json));return json.reply;};
 const draft=await ask('Can you get me an Uber from London Euston station to home?');
 assert.match(draft.summary,/destination/i);assert.deepEqual(draft.sources,[]);
 const review=await ask('Café & Gallery (51.506, -0.131)');
 assert.match(JSON.stringify(review.sections),/London Euston station/);assert.match(JSON.stringify(review.sections),/Café & Gallery/);
 assert.ok(review.sections.some((s:{items:string[]})=>s.items.some(x=>x.includes('Opening the link shares'))));assert.deepEqual(review.sources,[]);
 const other=await chats.create(owner);assert.deepEqual((await ask('Prepare Uber link',other.id)).sources,[]);
 assert.equal((await api('Prepare Uber link',thread.id,'student-a')).status,403);
 const edited=await ask('Change pickup to London Waterloo station');assert.match(JSON.stringify(edited.sections),/51.504269/);
 const final=await ask('Prepare Uber link');const url=new URL(final.sources[0].url);
 assert.equal(url.origin+url.pathname,'https://m.uber.com/looking');assert.deepEqual([...url.searchParams.keys()],['pickup','drop[0]']);
 assert.deepEqual(JSON.parse(url.searchParams.get('pickup')!),{latitude:51.504269,longitude:-0.113356,addressLine1:'London Waterloo station'});
 assert.deepEqual(JSON.parse(url.searchParams.get('drop[0]')!),{latitude:51.506,longitude:-0.131,addressLine1:'Café & Gallery'});
 assert.doesNotMatch(url.href,/Euston|client_id|payment|product_id/);assert.match(url.href,/%26/);
 assert.deepEqual((await ask('Prepare Uber link')).sources,[]);assert.equal(calls.length,0);
 const headers=await chats.get(owner,thread.id);assert.equal(headers?.title,'Ride handoff');assert.equal(headers?.preview,'Private ride handoff');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind IN ('task-capture','action','job','auto-memory')").get()!.n,0);
});

test('manual addresses, sensitive details, ambiguous aliases, expiry and cancellation are explicit',()=>{
 const parse=rideHandoffTurn;
 for(const m of ['Get an Uber Eats order','Find a train home','What does an Uber to town cost?','Book a table in London'])assert.equal(parse(m),null);
 const a=parse('Get a taxi from 8 Example Road, Bristol to 1 Test Road, Bath')!;
 assert.match(JSON.stringify(a.reply.sections),/without sharing these places/);
 assert.equal(parse('Prepare Uber link',a.pending)!.reply.sources[0].url,'https://m.uber.com/looking');
 assert.deepEqual(parse('Cancel ride',a.pending)!.reply.sources,[]);
 assert.deepEqual(parse('Prepare Uber link',a.pending,a.pending!.expires)!.reply.sources,[]);
 assert.equal(parse('Find train times',a.pending),null);
 assert.equal(parse('Tomorrow is my birthday',a.pending),null);
 assert.equal(parse('What is the library timetable?',parse('Get me a taxi')!.pending),null);
 assert.match(parse('Get a ride from Waterloo via Euston to Paddington')!.reply.summary,/one pickup/);
 for(const src of ['home','my school','https://example.test/secret','Smith at user@example.test','7 Road, gate code 1234','Property +44 07700 900123','Bad (91, -0.1)']){
  const r=parse('Get an Uber from '+src+' to London Paddington station')!;
  assert.match(r.reply.summary,/pickup/i);assert.equal(r.pending?.pickup,undefined);assert.equal(r.reply.sources.length,0);
 }
 const same=parse('Get a ride from Station A (10, 20) to Station B (10, 20)')!;assert.match(same.reply.summary,/match/);
 const later=parse('Get an Uber from Euston to Paddington tomorrow')!;assert.equal(later.reply.sources[0].url,'https://m.uber.com/looking');
});

test('only an explicit Uber handoff creates a private-label outcome with a random short ID',()=>{
 const request=rideHandoffTurn('Get an Uber from Waterloo station to British Museum',undefined,1000)!;
 assert.equal(request.outcome,undefined);
 const sent=rideHandoffTurn('Prepare Uber link',request.pending,2000)!;
 const outcome=sent.outcome!;
 assert.match(outcome.id,/^[a-f0-9]{16}$/);assert.equal(outcome.pickup,'Waterloo station');assert.equal(outcome.destination,'British Museum');
 assert.equal(outcome.status,'awaiting_report');assert.equal(outcome.updatedAt,2000);
 assert.deepEqual(Object.keys(outcome).sort(),['destination','id','pickup','status','updatedAt']);
 assert.doesNotMatch(JSON.stringify(outcome),/51\.|latitude|longitude|m\.uber\.com/);
 const instructions=sent.reply.sections.find(section=>section.title==='Ride outcome')!.items.join(' ');
 for(const status of ['booked','not booked','unsure'])assert.ok(instructions.includes(`“Ride outcome ${outcome.id}: ${status}”`),status);
 assert.equal(sent.reply.sources[0].url,'https://m.uber.com/looking');
});

test('ride outcome intent accepts only exact explicit report syntax',()=>{
 const id='0123456789abcdef';
 assert.deepEqual(rideOutcomeIntent('Check my last ride handoff'),{kind:'read'});
 assert.deepEqual(rideOutcomeIntent('show my ride status?'),{kind:'read'});
 assert.deepEqual(rideOutcomeIntent(`Ride outcome ${id}: booked`),{kind:'report',id,status:'booked'});
 assert.deepEqual(rideOutcomeIntent(`Ride outcome ${id}: not booked`),{kind:'report',id,status:'not_booked'});
 assert.deepEqual(rideOutcomeIntent(`Ride outcome ${id}: unsure`),{kind:'report',id,status:'unsure'});
 for(const value of [`Ride outcome ${id}: confirmed`,`Ride outcome ${id}: pending`,`Ride outcome ${id.slice(1)}: booked`,`Ride outcome ${id}: booked because Uber said so`,'booked'])assert.equal(rideOutcomeIntent(value),null,value);
});

test('outcome reads, stale reports, idempotent reports and explicit status changes never invent Uber confirmation',()=>{
 const last:RideOutcome={id:'0123456789abcdef',pickup:'Waterloo station',destination:'British Museum',status:'awaiting_report',updatedAt:10};
 const read=rideOutcomeTurn({kind:'read'},last,20);
 assert.equal(read.outcome,undefined);assert.match(read.reply.summary,/No outcome has been reported/);assert.match(JSON.stringify(read.reply.sections),new RegExp(last.id));assert.match(read.reply.summary,/check Uber Activity before requesting again/i);assert.deepEqual(read.reply.sources,[]);

 const missing=rideOutcomeTurn({kind:'read'});assert.equal(missing.outcome,undefined);assert.match(missing.reply.summary,/don’t have a recent Uber handoff/i);
 const stale=rideOutcomeTurn({kind:'report',id:'fedcba9876543210',status:'booked'},last,30);assert.equal(stale.outcome,undefined);assert.match(stale.reply.summary,/not the latest ride handoff/);
 const saved=rideOutcomeTurn({kind:'report',id:last.id,status:'booked'},last,40);assert.deepEqual(saved.outcome,{...last,status:'booked',updatedAt:40});assert.match(saved.reply.summary,/reported.*booked/i);assert.match(saved.reply.summary,/uber.*not confirmed/i);assert.doesNotMatch(saved.reply.summary,/Uber confirmed/i);
 const same=rideOutcomeTurn({kind:'report',id:last.id,status:'booked'},saved.outcome,50);assert.equal(same.outcome,undefined);assert.match(same.reply.summary,/already reported/);
 const bookedRead=rideOutcomeTurn({kind:'read'},saved.outcome,60);assert.equal(bookedRead.outcome,undefined);assert.match(bookedRead.reply.summary,/you reported/i);
 const instructions=bookedRead.reply.sections[0].items.join(' ');
 for(const status of ['booked','not booked','unsure'])assert.ok(instructions.includes(`“Ride outcome ${last.id}: ${status}”`),status);
 const unsure=rideOutcomeTurn({kind:'report',id:last.id,status:'unsure'},last,70);assert.deepEqual(unsure.outcome,{...last,status:'unsure',updatedAt:70});assert.match(unsure.reply.summary,/Check Uber Activity before requesting again/);
 const notBooked=rideOutcomeTurn({kind:'report',id:last.id,status:'not_booked'},last,80);assert.deepEqual(notBooked.outcome,{...last,status:'not_booked',updatedAt:80});
});
