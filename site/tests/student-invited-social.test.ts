import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const owner='private-owner',webStudent='social-web-invitee',telegramStudent='social-telegram-invitee';
const invitations='/api/student-invitations',acceptance='/api/student-workspace/invitation';
const webPath='/api/student-workspace/social-read',access='/api/student-workspace-access';
const instagram='https://www.instagram.com/reel/AbCd1234/';
const now=Date.parse('2027-05-05T12:00:00Z');

test('invited social reads require separate channel opt-ins and review, then read once in the private scope',async t=>{
 t.mock.method(Date,'now',()=>now);
 const f=await studentTelegramFixture(),cfg=env as unknown as Record<string,unknown>;
 const telegramFetch=globalThis.fetch,providerCalls:{path:string;body:unknown}[]=[];
 Object.assign(cfg,{ORON_SOCIAL_SERVICE_URL:'https://social-fixture.up.railway.app',ORON_SOCIAL_SERVICE_TOKEN:'fixture-only',OPENAI_API_KEY:'fixture-only'});
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.hostname==='api.telegram.org')return telegramFetch(input,init);
  providerCalls.push({path:url.pathname,body:init?.body?JSON.parse(String(init.body)):null});
  if(url.pathname==='/v1/read')return Response.json({titleOnly:true,caption:'Synthetic lecture title',author:'Synthetic author'});
  if(url.pathname==='/v1/audio/transcriptions')return Response.json({text:'Synthetic speech'});
  throw new Error('Unexpected model/provider request '+url.href);
 }) as typeof fetch;
 t.after(f.close);
 f.allow([]);f.allowGoals([]);f.allowDelivery([]);
 Object.assign(cfg,{
  STUDENT_JOURNAL_PARTICIPANTS:'[]',STUDENT_STUDY_GOAL_PARTICIPANTS:'[]',
  STUDENT_TELEGRAM_PARTICIPANTS:JSON.stringify([webStudent,telegramStudent]),
  STUDENT_WEB_SOCIAL_READ_PARTICIPANTS:'[]',STUDENT_SOCIAL_READ_PARTICIPANTS:'[]',
 });
 const call=async<T=Record<string,unknown>>(actor:string|null,path:string,body?:object,status=200)=>{
  const response=await f.request(actor,path,body?'POST':'GET',body),text=await response.clone().text();
  assert.equal(response.status,status,`${body?'POST':'GET'} ${path}: ${text}`);
  return {response,data:(text?JSON.parse(text):{}) as T};
 };
 const invite=async(actor:string)=>{
  const issued=await call<{code:string}>(owner,invitations,{operation:'create',email:actor+'@example.test'});
  await call(actor,acceptance,{operation:'accept',code:issued.data.code,consentVersion:'student-workspace-consent-v1'});
 };
 const web=async<T=Record<string,unknown>>(actor:string,body:object,status=200)=>call<T>(actor,webPath,body,status);
 const send=async(chatId:number,text:string)=>{
  await f.hook(f.update(chatId,text));return f.sends.at(-1)?.text??'';
 };
 const proposalCode=(text:string)=>{const code=/confirm read ([a-f0-9]{8})/.exec(text)?.[1];assert.ok(code,text);return code;};

 await web(webStudent,{operation:'review',message:'What is shown in '+instagram},404);
 await invite(webStudent);await invite(telegramStudent);
 assert.equal((await web(webStudent,{operation:'review',message:'What is shown in '+instagram},404)).response.status,404,
  'workspace acceptance alone does not opt into web social reading');
 await f.link(webStudent,101);await f.link(telegramStudent,202);
 assert.equal(providerCalls.length,0);
 assert.equal(f.sends.length,0,'invitation acceptance and Telegram pairing send no social-read message');

 // Web and Telegram access use independent deployment allowlists.
 cfg.STUDENT_WEB_SOCIAL_READ_PARTICIPANTS=JSON.stringify([webStudent]);
 cfg.STUDENT_SOCIAL_READ_PARTICIPANTS=JSON.stringify([telegramStudent]);
 await web(telegramStudent,{operation:'review',message:'What is shown in '+instagram},404);
 const disabledTelegram=await send(101,'What is shown in '+instagram);
 assert.doesNotMatch(disabledTelegram,/Review this Instagram post/);
 assert.equal(providerCalls.length,0);

 const noServiceReview=await web<{status:string;token:string}>(webStudent,{operation:'review',message:'Describe '+instagram});
 assert.equal(noServiceReview.data.status,'review');assert.equal(providerCalls.length,0,'a web review does not read the provider');
 const serviceUrl=cfg.ORON_SOCIAL_SERVICE_URL,serviceToken=cfg.ORON_SOCIAL_SERVICE_TOKEN;
 cfg.ORON_SOCIAL_SERVICE_URL='';cfg.ORON_SOCIAL_SERVICE_TOKEN='';
 const unavailable=await web<{status:string;reply:{summary:string}}>(webStudent,{operation:'confirm',token:noServiceReview.data.token});
 assert.equal(unavailable.data.status,'complete');assert.match(unavailable.data.reply.summary,/reader is currently unavailable/);
 assert.equal(providerCalls.length,0,'an unconfigured service performs no provider request');
 await web(webStudent,{operation:'confirm',token:noServiceReview.data.token},409);
 assert.equal(providerCalls.length,0,'retrying an unavailable service does not trigger a request');
 cfg.ORON_SOCIAL_SERVICE_URL=serviceUrl;cfg.ORON_SOCIAL_SERVICE_TOKEN=serviceToken;

 const webReview=await web<{status:string;token:string;url:string}>(webStudent,{operation:'review',message:'Describe '+instagram});
 assert.equal(webReview.data.url,instagram);assert.equal(providerCalls.length,0);
 const webResult=await web<{status:string;reply:{summary:string;sections:{items?:string[]}[]}}>(webStudent,{operation:'confirm',token:webReview.data.token});
 assert.equal(webResult.data.status,'complete');assert.deepEqual(providerCalls.map(call=>call.path),['/v1/read']);
 assert.match(webResult.data.reply.summary,/metadata only/);
 assert.match(JSON.stringify(webResult.data.reply.sections),/Synthetic lecture title/);
 await web(webStudent,{operation:'confirm',token:webReview.data.token},409);
 assert.deepEqual(providerCalls.map(call=>call.path),['/v1/read'],'a completed web review is not replayed');
 await web(telegramStudent,{operation:'confirm',token:webReview.data.token},404);

 const telegramProposal=await send(202,'What is shown in '+instagram);
 assert.match(telegramProposal,/Review this Instagram post/);
 const code=proposalCode(telegramProposal);
 assert.deepEqual(providerCalls.map(call=>call.path),['/v1/read'],'Telegram proposes without reading the post');
 assert.deepEqual(providerCalls[0]?.body,{url:instagram},'the reader receives only the canonical public URL');

 // Give the web-only invitee temporary social-read permission to probe the other invitee's sealed review.
 cfg.STUDENT_SOCIAL_READ_PARTICIPANTS=JSON.stringify([webStudent,telegramStudent]);
 const peerReply=await send(101,'confirm read '+code);
 assert.match(peerReply,/unavailable/i);
 assert.deepEqual(providerCalls.map(call=>call.path),['/v1/read'],'a peer cannot spend the other invitee’s review token');
 cfg.STUDENT_SOCIAL_READ_PARTICIPANTS=JSON.stringify([telegramStudent]);

 const telegramReply=await send(202,'confirm read '+code);
 assert.match(telegramReply,/metadata only/);
 assert.deepEqual(providerCalls.map(call=>call.path),['/v1/read','/v1/read']);
 const sendsAfterConfirm=f.sends.length;
 const retry=await send(202,'confirm read '+code);
 assert.doesNotMatch(retry,/Synthetic lecture title/);
 assert.deepEqual(providerCalls.map(call=>call.path),['/v1/read','/v1/read'],'Telegram retry does not read twice');
 assert.equal(f.sends.length,sendsAfterConfirm+1,'the stale Telegram retry may receive an unavailable response');

 const pending=await web<{status:string;token:string}>(webStudent,{operation:'review',message:'Summarize '+instagram});
 const roster=await call<{participants:{actor:string;generation:string|null}[]}>(owner,access);
 const generation=roster.data.participants.find(row=>row.actor===webStudent)?.generation;assert.equal(generation,null);
 const revoked=await call<{participants:{actor:string;generation:string|null}[]}>(owner,access,{actor:webStudent,active:false,generation});
 await web(webStudent,{operation:'confirm',token:pending.data.token},404);
 const revokedGeneration=revoked.data.participants.find(row=>row.actor===webStudent)?.generation;
 assert.ok(revokedGeneration?.startsWith('revoked:'));
 await call(owner,access,{actor:webStudent,active:true,generation:revokedGeneration});
 await web(webStudent,{operation:'confirm',token:pending.data.token},409);
 assert.deepEqual(f.sends.map(message=>message.chatId).filter(id=>id==='901'),[],'no social result is sent to the owner chat');
 assert.doesNotMatch(JSON.stringify(providerCalls),/private-owner|social-web-invitee|social-telegram-invitee|101|202/);
 assert.doesNotMatch(JSON.stringify(f.sends),/private-owner|social-web-invitee|social-telegram-invitee/);
});
