import test from 'node:test';
import assert from 'node:assert/strict';
import {googleFixture} from './student-google-calendar-fixture.ts';
const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
const {studentDeliveryBinding}=await import('../lib/oron/student-telegram.ts');
const {saveSettings}=await import('../lib/oron/store.ts');
const {studentTelegramCalendarChat}=await import('../lib/oron/student-telegram-calendar.ts');
const a='student-a',b='student-b',sub='100000000000000101';
async function setup(t:{after:(fn:()=>void)=>void}){
 const f=googleFixture();t.after(f.close);f.allowGoals([a,b]);
 const url='https://student-fixture.chatgpt.site/api/telegram/webhook',token='123456:fixture_token_abcdefghijklmnopqrstuvwxyz';
 Object.assign(f.config,{STUDENT_TELEGRAM_PARTICIPANTS:'["student-a","student-b"]',TELEGRAM_WEBHOOK_URL:url,TELEGRAM_WEBHOOK_SECRET:'fixture-webhook-secret-signed',TELEGRAM_BOT_TOKEN:token});
 await saveSettings('private-owner',{telegramChatId:'901',telegramUserId:'901',telegramTransport:'webhook',telegramWebhookUrl:url});
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),tag=Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('');
 async function linked(actor:string,id:string){
  const access=await studentWorkspace(actor);assert.equal(access.mode,'student');if(access.mode!=='student')throw Error();
  const p={state:'linked',actor,generation:access.grant.generation,version:crypto.randomUUID(),botId:'123456',botTag:tag,chatId:id,userId:id};
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('student-telegram-binding:'+access.grant.scope,JSON.stringify(p),Date.now());
  const binding=await studentDeliveryBinding(access.grant);assert.ok(binding);return {grant:access.grant,binding};
 }
 const first=await linked(a,'101'),second=await linked(b,'202');const read=await f.connect(a,sub);
 return {...f,first,second,read};
}

test('direct consent gates one private Google day read and its final send witness',async t=>{
 const f=await setup(t);const say=(who:typeof f.first,id:number,text:string,forwarded=false)=>studentTelegramCalendarChat(who.grant,who.binding,id,text,forwarded);
 const before=f.calls.filter(c=>c.path.endsWith('/events')).length;
 assert.equal(await say(f.first,1,'tomorrow'),null);
 const p=await say(f.first,2,'my Google Calendar tomorrow in UTC');assert.ok(p);assert.match(p.text,/tomorrow.*UTC/);assert.match(p.text,/reads your primary calendar/);assert.equal(f.calls.filter(c=>c.path.endsWith('/events')).length,before);
 const code=/confirm calendar day ([a-f0-9]{8})/.exec(p.text)?.[1];assert.ok(code);assert.equal(await p.beforeSend?.(),true);
 assert.match((await say(f.second,3,'confirm calendar day '+code))!.text,/unavailable/);
 assert.match((await say(f.first,3,'confirm calendar day '+code,true))!.text,/directly/);
 const answer=await say(f.first,4,'confirm calendar day '+code);assert.ok(answer);assert.match(answer.text,/Seminar/);assert.match(answer.text,/partial list/);assert.doesNotMatch(answer.text,/Cancelled|private detail/);assert.equal(await answer.beforeSend?.(),true);
 const delayed=await say(f.first,3,'my Google Calendar today in UTC');assert.match(delayed!.text,/unavailable/);assert.equal(await answer.beforeSend?.(),true);
 assert.match((await say(f.first,5,'confirm calendar day '+code))!.text,/unavailable/);
 assert.equal(f.calls.filter(c=>c.path.endsWith('/events')).length,before+1);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-telegram-calendar-day:*'").all()),/Seminar|100000000000000101/);
 await f.op(a,{operation:'disconnect',version:f.read.version});assert.equal(await answer.beforeSend?.(),false);
});

test('review expires, cancellation and disconnect during read do not expose calendar content',async t=>{
 const f=await setup(t);let now=Date.now();t.mock.method(Date,'now',()=>now);const say=(id:number,text:string)=>studentTelegramCalendarChat(f.first.grant,f.first.binding,id,text);
 const p=await say(1,"what's on my Google Calendar today");assert.ok(p);const code=/confirm calendar day ([a-f0-9]{8})/.exec(p.text)?.[1];assert.ok(code);
 assert.match((await say(2,'cancel calendar day '+code))!.text,/cancelled/);assert.match((await say(3,'confirm calendar day '+code))!.text,/unavailable/);
 const exp=await say(4,'my Google Calendar tomorrow in UTC');assert.ok(exp);const expired=/confirm calendar day ([a-f0-9]{8})/.exec(exp.text)?.[1];assert.ok(expired);now+=601_000;
 assert.match((await say(5,'confirm calendar day '+expired))!.text,/unavailable/);
 const next=await say(6,'my Google Calendar tomorrow in UTC');assert.ok(next);const fresh=/confirm calendar day ([a-f0-9]{8})/.exec(next.text)?.[1];assert.ok(fresh);
 f.atEvents(async()=>{await f.op(a,{operation:'disconnect',version:f.read.version});});const response=await say(7,'confirm calendar day '+fresh);
 assert.ok(response);assert.doesNotMatch(response.text,/Seminar/);assert.notEqual(await response.beforeSend?.(),true);
});


test('untrusted calendar titles are withheld and a day rollover suppresses the answer',async t=>{
 const f=await setup(t);let now=Date.parse('2027-07-01T23:59:00Z');t.mock.method(Date,'now',()=>now);const say=(id:number,text:string)=>studentTelegramCalendarChat(f.first.grant,f.first.binding,id,text);
 const old=globalThis.fetch;globalThis.fetch=async(input,init)=>{const response=await old(input,init);if(String(input).includes('/calendar/v3/calendars/primary/events')){const data=await response.json() as {items:{summary:string}[]};data.items[0].summary='Meeting @alice with password=fixture';return Response.json(data);}return response;};t.after(()=>{globalThis.fetch=old;});
 const p=await say(1,'my Google Calendar today in UTC');assert.ok(p);const code=/confirm calendar day ([a-f0-9]{8})/.exec(p.text)?.[1];assert.ok(code);
 const answer=await say(2,'confirm calendar day '+code);assert.ok(answer);assert.match(answer.text,/Private event/);assert.doesNotMatch(answer.text,/@alice|password/);
 now+=120_000;assert.equal(await answer.beforeSend?.(),false);
});


test('an empty partial Google page does not claim the day is empty',async t=>{
 const f=await setup(t),old=globalThis.fetch;let many=false;globalThis.fetch=async(input,init)=>{const response=await old(input,init);if(String(input).includes('/calendar/v3/calendars/primary/events')){if(!many)return Response.json({items:[],nextPageToken:'next'});const value=await response.json() as {items:Record<string,unknown>[]};return Response.json({items:Array.from({length:11},(_,i)=>({...value.items[0],summary:'Event '+i})),nextPageToken:'next'});}return response;};t.after(()=>{globalThis.fetch=old;});
 const say=(id:number,text:string)=>studentTelegramCalendarChat(f.first.grant,f.first.binding,id,text);
 const review=await say(1,'my Google Calendar tomorrow in UTC');assert.ok(review);const code=/confirm calendar day ([a-f0-9]{8})/.exec(review.text)?.[1];assert.ok(code);
 const answer=await say(2,'confirm calendar day '+code);assert.ok(answer);assert.match(answer.text,/partial list with no events in this page/);assert.doesNotMatch(answer.text,/No Google Calendar events found/);
 many=true;const second=await say(3,'my Google Calendar tomorrow in UTC');assert.ok(second);const next=/confirm calendar day ([a-f0-9]{8})/.exec(second.text)?.[1];assert.ok(next);const capped=await say(4,'confirm calendar day '+next);assert.ok(capped);assert.match(capped.text,/Google returned a partial list/);assert.match(capped.text,/Showing the first 10 events/);assert.doesNotMatch(capped.text,/Event 10/);
});
