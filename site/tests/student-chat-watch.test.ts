import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {ChatWatchReview,StudentWatchView} from '../lib/oron/student-public-watch.ts';

const {tickStudentWatches}=await import('../lib/oron/student-public-watch.ts');
const chat='/api/student-workspace/chat',watches='/api/student-workspace/watches',access='/api/student-workspace-access';
const a='student-a',b='student-b',owner='private-owner',pageUrl='https://www.gov.uk/student-finance';
type Chat={messages:{id:string;role:'user'|'assistant';text:string}[];review:null|{id:string;stage:string;expiresAt:number;fields:unknown};watchReview?:ChatWatchReview};

async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify([a,b])});
 let now=Date.parse('2027-01-01T10:00:00Z'),page='Initial student finance guidance';t.mock.method(Date,'now',()=>now);
 const original=globalThis.fetch,reads:string[]=[];
 globalThis.fetch=async(target,init)=>{
  const url=String(target);if(url.startsWith('https://api.telegram.org/'))return original(target,init);
  reads.push(url);assert.equal(init?.redirect,'manual');
  if(url==='https://www.gov.uk/robots.txt')return new Response('User-agent: *\nAllow: /',{headers:{'Content-Type':'text/plain'}});
  if(url===pageUrl)return new Response('<main>'+page+'</main>',{headers:{'Content-Type':'text/html'}});
  throw new Error('Unexpected external request '+url);
 };
 t.after(()=>{globalThis.fetch=original;});
 const post=async(actor:string,text:string,status=200)=>{const response=await f.request(actor,chat,'POST',{operation:'send',requestId:crypto.randomUUID(),text,timeZone:'Europe/London'});assert.equal(response.status,status,await response.clone().text());return response;};
 const watch=async(actor:string,body:object)=>{const response=await f.request(actor,watches,'POST',body);return {status:response.status,data:await response.json() as StudentWatchView};};
 const list=async(actor:string)=>(await (await f.request(actor,watches)).json() as {watches:StudentWatchView[]}).watches;
 return {...f,post,watch,list,reads,tick:()=>tickStudentWatches(owner,now),advance:(ms:number)=>{now+=ms;},page:(next:string)=>{page=next;}};
}

function reviewed(result:Chat){assert.ok(result.watchReview,'a recognized watch request returns the standard watch review in a transient chat field');return result.watchReview;}

test('student chat turns explicit supported watch prompts into unpersisted standard reviews without disturbing a task draft',async t=>{
 const f=await setup(t);
 const draftResponse=await f.post(a,'Capture a commitment: Finish the reading by 2030-06-17 at 16:00 Europe/London.');
 const draft=await draftResponse.json() as Chat;assert.equal(draft.review?.stage,'draft');
 const stored=JSON.stringify(f.sqlite.prepare("SELECT key,value FROM keys WHERE key GLOB 'student-web-chat:*'").all());
 const publicPage=reviewed(await (await f.post(a,'Keep an eye on https://www.gov.uk/student-finance every 6 hours through 2027-01-02 Europe/London')).json() as Chat);
 assert.equal(publicPage.url,pageUrl);assert.equal(publicPage.hours,6);assert.equal(publicPage.telegram,false);assert.equal(publicPage.chatSuffix,null);assert.deepEqual(publicPage.end,{date:'2027-01-02',zone:'Europe/London',at:Date.parse('2027-01-03T00:00:00Z')});assert.equal('channel'in publicPage,false);
 const pageEnvelope=await (await f.post(a,'Watch Google News for Blackpink London daily')).json() as Chat;
 const googleNews=reviewed(pageEnvelope);assert.equal(googleNews.source,'google-news');assert.equal(googleNews.query,'Blackpink London');assert.equal(googleNews.hours,24);assert.equal(googleNews.telegram,false);assert.equal('channel'in googleNews,false);
 const techCrunch=reviewed(await (await f.post(a,'Monitor TechCrunch every hour')).json() as Chat);
 assert.equal(techCrunch.source,'techcrunch-news');assert.equal(techCrunch.hours,1);assert.equal(techCrunch.telegram,false);
 assert.deepEqual(pageEnvelope.messages,draft.messages);assert.deepEqual(pageEnvelope.review,draft.review,'watch review preserves the independent draft');
 assert.equal(JSON.stringify(f.sqlite.prepare("SELECT key,value FROM keys WHERE key GLOB 'student-web-chat:*'").all()),stored,'requests, watch details, and approval tokens stay out of chat history');
 assert.deepEqual(f.reads,[],'review preparation does not fetch a page or call a model');
});

test('chat watch parsing requires an enabled unambiguous source and a linked Telegram destination',async t=>{
 const f=await setup(t);
 Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:'[]'});
 await f.post(a,'Keep an eye on https://www.gov.uk/student-finance every 6 hours',400);
 Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify([a,b])});
 for(const text of ['Monitor Blackpink every hour','Keep an eye on https://www.instagram.com/reel/Qwerty123/ every 6 hours','Watch https://www.gov.uk/student-finance every 3 hours'])await f.post(a,text,400);
 await f.post(a,'Keep an eye on https://www.gov.uk/student-finance every 6 hours and alert me on Telegram',409);
 await f.link(a,101);
 const telegram=reviewed(await (await f.post(a,'Keep an eye on https://www.gov.uk/student-finance every 6 hours and alert me on Telegram')).json() as Chat);
 assert.equal(telegram.telegram,true);assert.equal(telegram.chatSuffix,'101');assert.equal('channel'in telegram,false);assert.equal(f.reads.length,0);
 const revoked=await f.request(owner,access,'POST',{actor:a,active:false,generation:null});assert.equal(revoked.status,200);
 await f.post(a,'Monitor TechCrunch every hour',404);
});

test('a chat-derived watch reuses the normal confirmation, quiet baseline, scope fence, and one-change alert',async t=>{
 const f=await setup(t);await f.link(a,101);
 const chatResult=await (await f.post(a,'Keep an eye on https://www.gov.uk/student-finance every 6 hours and alert me on Telegram')).json() as Chat;
 const review=reviewed(chatResult);
 const denied=await f.watch(b,{operation:'confirm',token:review.token});assert.equal(denied.status,409);
 const saved=await f.watch(a,{operation:'confirm',token:review.token});assert.equal(saved.status,200);assert.equal(saved.data.telegram,true);assert.equal(saved.data.id,review.watchId);
 const replay=await f.watch(a,{operation:'confirm',token:review.token});assert.equal(replay.status,200);assert.equal(replay.data.id,saved.data.id,'an exact approval replay reuses the receipt');
 assert.equal((await f.list(a)).length,1);assert.deepEqual(await f.list(b),[]);
 await f.tick();assert.equal(f.sends.length,0,'the first confirmed read is a quiet baseline');
 f.advance(6*3_600_000);f.page('Updated student finance guidance');await f.tick();assert.equal(f.sends.length,1);assert.equal(f.sends[0].chatId,'101');
 f.advance(6*3_600_000);await f.tick();assert.equal(f.sends.length,1,'an unchanged page cannot replay an alert');
 assert.equal(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-web-chat:*'").all()).includes('student-finance'),false);
});

test('public topics, explicit news and watch boundaries are separate and never silently loosen filters',async t=>{
 const f=await setup(t);
 Object.assign(env,{STUDENT_TOPIC_WATCHES_ENABLED:'false'});
 await f.post(a,'Track BLACKPINK London concerts daily',400);
 Object.assign(env,{STUDENT_TOPIC_WATCHES_ENABLED:'true'});
 const proposed=async(text:string)=>reviewed(await (await f.post(a,text)).json() as Chat);
 const topic=await proposed('Could you keep an eye on BLACKPINK London concerts every six hours and notify me here until 2027-01-04?');
 assert.equal(topic.source,'public-topic');assert.equal(topic.query,'BLACKPINK London concerts');
 assert.equal(topic.hours,6);assert.equal(topic.telegram,false);assert.equal(topic.chatSuffix,null);
 assert.deepEqual(topic.end,{date:'2027-01-04',zone:'Europe/London',at:Date.parse('2027-01-05T00:00:00Z')});
 const news=await proposed('Track news about London gigs daily');
 assert.equal(news.source,'google-news');assert.equal(news.query,'London gigs');assert.equal(news.hours,24);
 const page=await proposed('Watch https://www.gov.uk/student-finance every hour');
 assert.equal(page.hours,1);assert.equal(page.telegram,false);
 const line=await proposed('Watch Northern line status every 15 minutes');
 assert.equal(line.source,'tfl-line');assert.equal(line.hours,.25);
 for(const text of [
  'Watch Google News for student discounts every day and notify me here and alert me on Telegram',
  'Watch Google News for London every 7 hours','Watch public topic: concerts daily every 6 hours',
  'Track London gigs under £25 daily','Track Instagram concerts every hour',
  'Monitor https://www.gov.uk/student-finance?token=private every 6 hours',
  'Monitor https://www.gov.uk/student-finance until 2026-12-31',
  'Watch public topic: student discounts for someone@example.test',
  'Watch Google News for grants and send it to Jess daily',
  'Watch public topic: secret=abc every day','Monitor TechCrunch\nand alert me on Telegram',
 ])await f.post(a,text,400);
 assert.deepEqual(f.reads,[]);assert.deepEqual(await f.list(a),[]);
 f.advance(601_000);
 assert.equal((await f.watch(a,{operation:'confirm',token:page.token})).status,409);
 assert.deepEqual(await f.list(a),[]);
});
