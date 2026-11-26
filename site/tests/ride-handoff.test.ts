import assert from 'node:assert/strict';
import test from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';
import type {AssistantReply} from '../lib/oron/format.ts';
import {rideHandoffTurn} from '../lib/oron/ride-handoff.ts';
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
