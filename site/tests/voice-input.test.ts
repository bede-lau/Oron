import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'123456:fixture-telegram-token'};(globalThis as unknown as Data).__oronVoiceEnv=environment;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-voice:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-voice:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-voice:env')return {format:'module',source:'export const env=globalThis.__oronVoiceEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-voice:identity')return {format:'module',source:'export const getChatGPTUser=async()=>({userId:"owner"});',shortCircuit:true};return next(url,context);}});

const {ingestVoiceMessage,voicePromptFor,purgeExpiredTranscripts,transcriptLooksLikeApproval,VOICE_LIMITS}=await import('../lib/oron/voice-input.ts');
const {handleUpdate}=await import('../lib/oron/telegram.ts');
const {saveSettings,keySet}=await import('../lib/oron/store.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const sent:string[]=[];let modelCalls=0;const downloads:string[]=[];
 globalThis.fetch=(async(url,init)=>{const target=String(url);
  if(target.includes('/getFile'))return Response.json({ok:true,result:{file_path:'voice/file_1.oga'}});
  if(target.startsWith('https://api.telegram.org/file/')){downloads.push(target);return new Response(new Uint8Array([1,2,3,4]));}
  if(target.includes('/sendMessage')){sent.push(JSON.parse(String(init?.body)).text);return Response.json({ok:true,result:{message_id:sent.length}});}
  if(target.startsWith('https://api.telegram.org/'))return Response.json({ok:true,result:[]});
  if(target==='https://api.openai.com/v1/responses'){const body=JSON.parse(String(init?.body));if(body.text?.format?.name==='oron_reply')modelCalls++;return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'Noted the voice note.',sections:[],sources:[],followUp:null})}]}],usage:{input_tokens:10,output_tokens:5}});}
  throw new Error(`unexpected fetch ${target}`);}) as typeof fetch;
 return {sqlite,sent,downloads,modelCalls:()=>modelCalls};
}
const voiceInput=(over:Data={})=>({updateId:1,messageId:10,chatId:'1',fileId:'file-1',fileUniqueId:'uniq-1',durationSec:12,mimeType:'audio/ogg',fileSize:2048,caption:null,...over});
const adapter=(text:string,confidence:number|null=0.9)=>({id:'fixture',transcribe:async()=>({text,confidence})});
const download=async()=>new Uint8Array(16);

test('ingestion is bounded, deduplicated per file, retained with expiry and never trusts spoken approvals',async t=>{
 const {sqlite}=fixture(t);
 const ok=await ingestVoiceMessage('owner',voiceInput(),{download,adapter:adapter('What is on my calendar tomorrow'),now:1000});
 assert.equal(ok.status,'transcribed');assert.equal(ok.text,'What is on my calendar tomorrow');assert.equal(ok.expiresAt,1000+VOICE_LIMITS.retentionMs);
 assert.deepEqual(ok.source,{updateId:1,messageId:10,chatId:'1',fileUniqueId:'uniq-1',durationSec:12,mimeType:'audio/ogg',fileSize:2048});
 let downloads=0;
 const again=await ingestVoiceMessage('owner',voiceInput({updateId:2}),{download:async()=>{downloads++;return new Uint8Array(1);},adapter:adapter('different'),now:2000});
 assert.equal(again.id,ok.id);assert.equal(again.text,ok.text);assert.equal(downloads,0,'a duplicate update for the same file is served from the record');
 assert.deepEqual(voicePromptFor(ok),{kind:'prompt',text:'What is on my calendar tomorrow'});
 const withCaption=await ingestVoiceMessage('owner',voiceInput({fileUniqueId:'uniq-2',caption:'About Friday'}),{download,adapter:adapter('move the meeting'),now:1000});
 assert.deepEqual(voicePromptFor(withCaption),{kind:'prompt',text:'About Friday\n\nVoice note: move the meeting'});
 const lowConfidence=await ingestVoiceMessage('owner',voiceInput({fileUniqueId:'uniq-3'}),{download,adapter:adapter('mumble',0.2),now:1000});
 assert.equal(lowConfidence.status,'uncertain');assert.equal(voicePromptFor(lowConfidence).kind,'unusable');
 const failed=await ingestVoiceMessage('owner',voiceInput({fileUniqueId:'uniq-4'}),{download,adapter:{id:'broken',transcribe:async()=>{throw new Error('provider down');}},now:1000});
 assert.equal(failed.status,'uncertain');assert.equal(failed.text,'');
 const tooLong=await ingestVoiceMessage('owner',voiceInput({fileUniqueId:'uniq-5',durationSec:VOICE_LIMITS.maxDurationSec+1}),{download,adapter:adapter('x'),now:1000});
 assert.equal(tooLong.status,'rejected');
 const tooBig=await ingestVoiceMessage('owner',voiceInput({fileUniqueId:'uniq-6',fileSize:VOICE_LIMITS.maxBytes+1}),{download,adapter:adapter('x'),now:1000});
 assert.equal(tooBig.status,'rejected');
 const badType=await ingestVoiceMessage('owner',voiceInput({fileUniqueId:'uniq-7',mimeType:'video/mp4'}),{download,adapter:adapter('x'),now:1000});
 assert.equal(badType.status,'rejected');
 const oversizedBody=await ingestVoiceMessage('owner',voiceInput({fileUniqueId:'uniq-8',fileSize:null}),{download:async()=>new Uint8Array(VOICE_LIMITS.maxBytes+1),adapter:adapter('x'),now:1000});
 assert.equal(oversizedBody.status,'rejected');
 await assert.rejects(ingestVoiceMessage('owner',voiceInput({fileUniqueId:'../etc'}),{download,adapter:adapter('x')}),/identity/);
 const approval=await ingestVoiceMessage('owner',voiceInput({fileUniqueId:'uniq-9'}),{download,adapter:adapter('Approve and send it'),now:1000});
 assert.deepEqual(voicePromptFor(approval),{kind:'approval_refused'});
 for(const phrase of ['yes','Yes, go ahead','confirm','/review abc','book it'])assert.equal(transcriptLooksLikeApproval(phrase),true,phrase);
 assert.equal(transcriptLooksLikeApproval('What did I approve last week'),false);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='voice-transcript'").get()!.n,9);
 assert.equal(await purgeExpiredTranscripts('owner',1000+VOICE_LIMITS.retentionMs),9);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='voice-transcript'").get()!.n,0);
});

test('a linked Telegram voice note becomes one chat turn; strangers, duplicates and spoken approvals do not',async t=>{
 const {sqlite,sent,downloads,modelCalls}=fixture(t);
 await keySet('owner','owner');
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'7'});
 const update=(id:number,text:string,over:Data={})=>({update_id:id,message:{message_id:id,from:{id:7,is_bot:false},chat:{id:1,type:'private'},voice:{file_id:`f${id}`,file_unique_id:`u${id}`,duration:5,mime_type:'audio/ogg',file_size:900},...over},__text:text});
 const run=(u:Data)=>handleUpdate({update_id:u.update_id,message:u.message},{transcriptionAdapter:adapter(u.__text)});
 await run(update(1,'What is on today'));
 assert.equal(modelCalls(),1);assert.equal(downloads.length,1);
 assert.equal(sent.at(-1),'Noted the voice note');
 const saved=sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.role')='user'").all() as {data:string}[];
 assert.equal(saved.length,1);assert.equal(JSON.parse(saved[0].data).content,'What is on today');
 await run(update(1,'replayed'));
 assert.equal(modelCalls(),1,'the same update id is not processed twice');
 await run(update(2,'Approve and send it'));
 assert.equal(modelCalls(),1);assert.match(sent.at(-1)!,/can’t approve or confirm/);
 await run(update(3,'ignored',{from:{id:99,is_bot:false}}));
 assert.equal(modelCalls(),1);assert.equal(downloads.length,2,'a stranger\'s voice note is never downloaded or answered');
 assert.equal(sqlite.prepare("SELECT status FROM telegram_updates WHERE id=3").get(),undefined,'a stranger\'s voice update is never queued');
 await run(update(4,'',{voice:{file_id:'f4',file_unique_id:'u4',duration:5,mime_type:'audio/ogg',file_size:900}}));
 assert.equal(modelCalls(),1);assert.match(sent.at(-1)!,/Nothing was heard/);
});

test('a natural Telegram voice reminder reaches review and only an exact typed reply saves it',async t=>{
 const {sqlite,sent,modelCalls}=fixture(t);
 const now=Date.now;
 Date.now=()=>Date.parse('2026-11-16T13:00:00Z');
 t.after(()=>{Date.now=now;});
 await keySet('owner','owner');
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'7',timeZone:'Europe/London'});
 const update=(id:number,body:Data)=>({update_id:id,message:{message_id:id,from:{id:7,is_bot:false},chat:{id:1,type:'private'},...body}});
 const say=(id:number,text:string)=>handleUpdate(update(id,{voice:{file_id:`f${id}`,file_unique_id:`u${id}`,duration:5,mime_type:'audio/ogg',file_size:900}}),{transcriptionAdapter:adapter(text)});
 const type=(id:number,text:string)=>handleUpdate(update(id,{text}));
 const {listFollowups}=await import('../lib/oron/followups.ts');
 await say(10,'Remind me to ask Maya about the group project tomorrow.');
 assert.match(sent.at(-1)!,/2026-11-17.*Europe\/London/);
 await type(11,'confirm commitment');
 assert.match(sent.at(-1)!,/time.*2026-11-17/i);
 assert.equal((await listFollowups('owner')).length,0);
 await say(12,'5:30 pm');
 assert.match(sent.at(-1)!,/Task: ask Maya about the group project/);
 assert.match(sent.at(-1)!,/Person: Maya/);
 assert.match(sent.at(-1)!,/Deadline: Not specified/);
 assert.match(sent.at(-1)!,/Reminder: 2026-11-17 at 17:30/);
 await say(13,'confirm commitment');
 assert.match(sent.at(-1)!,/can’t approve or confirm/);
 assert.equal((await listFollowups('owner')).length,0);
 await type(14,'confirm commitment');
 assert.match(sent.at(-1)!,/Commitment saved/);
 const [saved]=await listFollowups('owner');
 assert.equal(saved.commitment.person,'Maya');
 assert.equal(saved.commitment.deadline,null);
 assert.equal(saved.dueAt,Date.parse('2026-11-17T17:30:00Z'));
 await type(14,'confirm commitment');
 assert.equal((await listFollowups('owner')).length,1);
 assert.equal(modelCalls(),0);
 assert.equal(sqlite.prepare('select count(*) as n from telegram_updates').get()!.n,5);
});

test('transcription uploads retain the accepted container extension, bytes and media type',async t=>{
 const {openaiTranscriptionAdapter}=await import('../lib/oron/voice-input.ts');
 const original=globalThis.fetch;
 t.after(()=>{globalThis.fetch=original;});
 const cases=[
  ['audio/ogg; codecs=opus','ogg'],['audio/opus','ogg'],['audio/mpeg','mp3'],['audio/mp4','mp4'],
  ['AUDIO/X-M4A','m4a'],['audio/m4a','m4a'],['audio/wav','wav'],['audio/webm','webm'],
 ];
 const audio=new Uint8Array([19,31,47]);
 for(const [mime,extension] of cases){
  globalThis.fetch=async(url,init)=>{
   assert.equal(String(url),'https://api.openai.com/v1/audio/transcriptions');assert.equal(init?.redirect,'manual');
   const file=(init?.body as FormData).get('file') as File;
   assert.equal(file.name,'voice.'+extension);
   assert.equal(file.type,mime.split(';')[0].toLowerCase());
   assert.deepEqual(new Uint8Array(await file.arrayBuffer()),audio);
   return Response.json({text:'Synthetic transcript'});
  };
  const result=await openaiTranscriptionAdapter().transcribe(audio,mime,new AbortController().signal);
  assert.equal(result.text,'Synthetic transcript');
 }
});

test('direct transcription rejects a redirect without parsing or forwarding the response',async t=>{
 const {openaiTranscriptionAdapter}=await import('../lib/oron/voice-input.ts');let calls=0;
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  calls++;assert.equal(String(input),'https://api.openai.com/v1/audio/transcriptions');assert.equal(init?.redirect,'manual');
  return Response.json({text:'synthetic false transcript'},{status:302,headers:{location:'https://other.example/'}});
 });
 await assert.rejects(openaiTranscriptionAdapter().transcribe(new Uint8Array([19,31,47]),'audio/ogg',new AbortController().signal));assert.equal(calls,1);
});

for(const extension of ['m4a','ogg']){
 test('synthetic Telegram '+extension+' reaches real transcription, correction, exact confirmation and stop',{
 skip:process.env.ORON_QUALIFY_SYNTHETIC_MEDIA!=='1',
},async t=>{
 const {readFile}=await import('node:fs/promises');
 const {listFollowups,stopFollowup}=await import('../lib/oron/followups.ts');
 const {listVoiceTranscripts}=await import('../lib/oron/voice-input.ts');
 const audio=await readFile(new URL('./fixtures/student-capture/reminder.'+extension,import.meta.url));
 const liveFetch=globalThis.fetch;
 const {sent}=fixture(t);
 const localFetch=globalThis.fetch;
 const credential=process.env.OPENAI_API_KEY;
 assert.ok(credential,'Set OPENAI_API_KEY to run the explicitly enabled synthetic-media qualification.');
 let transcriptions=0;
 globalThis.fetch=async(input,init)=>{
  const url=String(input);
  if(url.startsWith('https://api.telegram.org/file/'))return new Response(audio);
  if(url==='https://api.openai.com/v1/audio/transcriptions'){
   const upload=(init?.body as FormData).get('file') as File;
   assert.equal(upload.name,'voice.'+extension);
   assert.deepEqual(Buffer.from(await upload.arrayBuffer()),audio);
   transcriptions++;
   const headers=new Headers(init?.headers);headers.set('Authorization','Bearer '+credential);
   return liveFetch(url,{...init,headers,redirect:'error'});
  }
  return localFetch(input,init);
 };
 const now=Date.now;Date.now=()=>Date.parse('2026-11-25T12:00:00Z');t.after(()=>{Date.now=now;});
 await keySet('owner','owner');
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'7',timeZone:'Europe/London'});
 const send=(id:number,body:Data)=>handleUpdate({update_id:id,message:{message_id:id,from:{id:7,is_bot:false},chat:{id:1,type:'private'},...body}});
 const voice={file_id:'synthetic-reminder',file_unique_id:'synthetic-reminder-1',duration:4,...(extension==='ogg'?{}:{mime_type:'audio/x-m4a'}),file_size:audio.length};
 await send(101,{voice});
 const [received]=await listVoiceTranscripts('owner');
 assert.equal(received.status,'transcribed');
 assert.match(received.text,/group project tomorrow/i);
 assert.match(sent.at(-1)!,/2026-11-26/);
 await send(101,{voice});
 assert.equal(transcriptions,1);
 await send(102,{text:'Capture a commitment: Ask Maya about the group project. Person: Maya. Remind me tomorrow at 17:30.'});
 assert.match(sent.at(-1)!,/Person: Maya/);
 assert.match(sent.at(-1)!,/2026-11-26 at 17:30/);
 assert.equal((await listFollowups('owner')).length,0);
 await send(103,{text:'confirm commitment'});
 const [saved]=await listFollowups('owner');
 assert.equal(saved.commitment.person,'Maya');
 assert.equal(saved.dueAt,Date.parse('2026-11-26T17:30:00Z'));
 await stopFollowup('owner',saved.id);
 assert.equal((await listFollowups('owner'))[0].status,'stopped');
 t.diagnostic('Real synthetic '+extension+' transcript: '+received.text);
});
}
