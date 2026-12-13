import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

/**
 * Fixture-only regression for private Telegram image scheduling. Every update enters through the real
 * webhook handler and the real ask() pipeline. Media is synthetic, providers are fakes and credentials are
 * fixture strings. Nothing here is a live Telegram, OpenAI or Google result.
 */
const TOKEN='12345:abcdefghijklmnopqrstuvwx',SECRET='relay-shared-test-secret';
const environment:Data={OPENAI_API_KEY:'fixture-model-key',TOKEN_ENCRYPTION_KEY:btoa('i'.repeat(32)),SITE_ORIGIN:'https://oron.example',TELEGRAM_BOT_TOKEN:TOKEN,TELEGRAM_WEBHOOK_SECRET:SECRET};
(globalThis as unknown as Data).__oronImageEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-image:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-image:identity',shortCircuit:true};
  if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}${specifier.endsWith('.ts')?'':'.ts'}`,import.meta.url).href,shortCircuit:true};
  if(specifier.startsWith('./')&&!/\.[a-z0-9]+$/i.test(specifier)&&!context.parentURL?.includes('/node_modules/'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-image:env')return {format:'module',source:'export const env=globalThis.__oronImageEnv; export const waitUntil=(promise)=>{ void promise; }',shortCircuit:true};
  if(url==='oron-image:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {ask}=await import('../lib/oron/agent.ts');
const {seal}=await import('../lib/oron/store.ts');
const {ownerActions}=await import('../lib/oron/actions.ts');
const {webhookRequest,disconnectBot}=await import('../lib/oron/telegram.ts');
const images=await import('../lib/oron/telegram-images.ts');
const calendar=await import('../lib/oron/attachment-calendar.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type RouterRequest={tools:string[];input:Data;instructions:string};
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(options:{apis:('Date')[];now:number})=>void;setTime:(ms:number)=>void}}};
const NOW=Date.UTC(2026,11,2,9,0);
const CHAT=7001,USER=9001;
const SCHEDULE='Can you schedule this';
const jpeg=(label:string)=>new Uint8Array([0xff,0xd8,0xff,0xe0,...new TextEncoder().encode('synthetic poster '+label)]);
const base64=(bytes:Uint8Array)=>Buffer.from(bytes).toString('base64');
const EVENT={title:'Materials seminar',start:'2026-12-10T09:00:00+00:00',end:'2026-12-10T10:00:00+00:00',timeZone:'Europe/London',allDay:false,location:'Strand',sourceIndexes:[0],clarification:null};
const OPAQUE={title:null,start:null,end:null,timeZone:null,allDay:false,location:null,sourceIndexes:[],clarification:null};

function fixture(t:Context,options:{google?:boolean}={}){
 t.mock.timers.enable({apis:['Date'],now:NOW});
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const storage={putFailures:0,missing:false,onPut:undefined as undefined|(()=>Promise<void>),onRefInsert:undefined as undefined|(()=>Promise<void>),onRefPurge:undefined as undefined|(()=>Promise<void>)};
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({
  bind:(...bound)=>prepare(sql,bound),
  first:async()=>sqlite.prepare(sql).get(...values)??null,
  all:async()=>({results:sqlite.prepare(sql).all(...values)}),
  run:async()=>{
   if(storage.onRefInsert&&sql.startsWith('INSERT OR IGNORE INTO records')){
    const hook=storage.onRefInsert;storage.onRefInsert=undefined;await hook();
   }
   if(storage.onRefPurge&&sql.startsWith('DELETE FROM records')&&sql.includes("kind='telegram-image-ref'")){
    const hook=storage.onRefPurge;storage.onRefPurge=undefined;await hook();
   }
   return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};
  },
 });
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const objects=new Map<string,Uint8Array>();
 const bucket={
  put:async(key:string,bytes:Uint8Array)=>{if(storage.onPut){const hook=storage.onPut;storage.onPut=undefined;objects.set(key,bytes);await hook();return;}if(storage.putFailures>0){storage.putFailures--;throw new Error('fixture storage reset');}objects.set(key,bytes);},
  get:async(key:string)=>{const bytes=objects.get(key);return bytes?{arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),body:null}:null;},
  delete:async(keys:string|string[])=>{for(const key of [keys].flat())objects.delete(key);},
  list:async()=>({objects:[...objects.keys()].map(key=>({key})),truncated:false}),
 };
 environment.BUCKET=bucket;
 const original=globalThis.fetch,logs:string[]=[];
 const consoles=(['log','info','warn','error','debug'] as const).map(name=>{const previous=console[name];console[name]=((...args:unknown[])=>{logs.push(args.map(arg=>typeof arg==='string'?arg:JSON.stringify(arg)).join(' '));}) as typeof console.log;return ()=>{console[name]=previous;};});
 t.after(()=>{globalThis.fetch=original;for(const restore of consoles)restore();delete environment.BUCKET;});
 const files=new Map<string,{unique:string;bytes:Uint8Array;path:string}>();
 const telegram={sent:[] as {message_id:number;text:string}[],buttons:[] as {message_id:number;callback_data:string;label:string}[],answers:[] as string[],getFile:0,downloads:0,getFileFails:false,rejectSends:0,onGetFile:undefined as undefined|(()=>void),webhookUrl:'',deletedWebhooks:0,beforeWebhookInfo:undefined as undefined|(()=>Promise<void>),beforeWebhookDelete:undefined as undefined|(()=>Promise<void>)};
 const model={routes:[] as RouterRequest[],extractions:[] as {types:string[];images:string[];request:Data}[],decisions:[] as {name:string;arguments:Data}[],events:[] as (Data|{status:number})[],routerUnavailable:false as boolean|'timeout'|'network',other:0};
 const google={inserted:[] as Data[],writes:0,loseAcknowledgement:false,requests:[] as string[]};
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input)),method=init?.method||'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(url.hostname==='api.telegram.org'){
   if(url.pathname.startsWith('/file/bot')){
    telegram.downloads++;
    const file=[...files.values()].find(item=>url.pathname.endsWith('/'+item.path));
    if(!file)return new Response('',{status:404});
    return new Response(file.bytes as BodyInit,{headers:{'content-length':String(file.bytes.length)}});
   }
   const name=url.pathname.split('/').pop();
   if(name==='getFile'){
    telegram.getFile++;telegram.onGetFile?.();
    const file=files.get(String(body!.file_id));
    if(!file||telegram.getFileFails)return Response.json({ok:false,error_code:400,description:'Bad Request: file is unavailable'},{status:400});
    return Response.json({ok:true,result:{file_id:body!.file_id,file_unique_id:file.unique,file_size:file.bytes.length,file_path:file.path}});
   }
   if(name==='sendMessage'&&telegram.rejectSends>0){telegram.rejectSends--;return Response.json({ok:false,error_code:400,description:'Bad Request: fixture refusal'},{status:400});}
   if(name==='sendMessage'){const message_id=1000+telegram.sent.length;telegram.sent.push({message_id,text:String(body!.text)});return Response.json({ok:true,result:{message_id}});}
   if(name==='editMessageReplyMarkup'){const button=body!.reply_markup.inline_keyboard[0][0];telegram.buttons.push({message_id:Number(body!.message_id),callback_data:String(button.callback_data),label:String(button.text)});return Response.json({ok:true,result:true});}
   if(name==='answerCallbackQuery'){telegram.answers.push(String(body!.text));return Response.json({ok:true,result:true});}
   if(name==='sendChatAction'||name==='getMe')return Response.json({ok:true,result:true});
   if(name==='deleteWebhook'){telegram.deletedWebhooks++;await telegram.beforeWebhookDelete?.();return Response.json({ok:true,result:true});}
   if(name==='getWebhookInfo'){await telegram.beforeWebhookInfo?.();return Response.json({ok:true,result:{url:telegram.webhookUrl}});}
   throw new Error('Unexpected Telegram method '+name);
  }
  if(url.hostname==='api.openai.com'){
   if(body?.tool_choice==='required'){
    const tools=(body.tools as Data[]).map(tool=>String(tool.name));
    model.routes.push({tools,input:JSON.parse(body.input),instructions:String(body.instructions)});
    if(model.routerUnavailable==='timeout')throw new DOMException('Fixture model deadline','TimeoutError');
    if(model.routerUnavailable==='network')throw new TypeError('Fixture model connection failed');
    if(model.routerUnavailable)return Response.json({}, {status:503});
    const activeTool=tools.find(name=>name==='review_sourced_calendar_event'||name==='explain_attachment_booking_limit');
    const decision=model.decisions.shift()??(activeTool?{name:activeTool,arguments:{}}:null);
    assert.ok(decision,'each router call needs a fixture decision: '+tools.join(','));
    assert.ok(tools.includes(decision.name),`router fixture ${decision.name} must be an offered tool`);
    return Response.json({output:[{type:'function_call',name:decision.name,arguments:JSON.stringify(decision.arguments)}],usage:{input_tokens:10,output_tokens:4}});
   }
   if(body?.text?.format?.name==='oron_attachment_event'){
    const content=body.input[0].content as Data[];
    model.extractions.push({types:content.map(part=>String(part.type)),images:content.filter(part=>part.type==='input_image').map(part=>String(part.image_url)),request:JSON.parse(content[0].text)});
    const event=model.events.shift()??EVENT;
    if('status' in event&&typeof event.status==='number')return new Response('{}',{status:event.status});
    return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(event)}]}],usage:{input_tokens:20,output_tokens:20}});
   }
   model.other++;
   throw new Error('Unexpected model request in the image fixture');
  }
  if(url.hostname==='gmail.googleapis.com'&&url.pathname==='/gmail/v1/users/me/profile')return Response.json({emailAddress:'owner@example.com'});
  if(url.hostname==='www.googleapis.com'){
   google.requests.push(method+' '+url.pathname);
   if(method!=='GET')google.writes++;
   if(/^\/calendar\/v3\/calendars\/primary\/events$/.test(url.pathname)&&method==='GET')return Response.json({items:[]});
   if(/^\/calendar\/v3\/calendars\/primary\/events$/.test(url.pathname)&&method==='POST'){
    google.inserted.push(body!);
    if(google.loseAcknowledgement)throw new Error('fixture: the provider acknowledgement was lost');
    return Response.json({id:body!.id,htmlLink:'https://calendar.google.com/event?eid='+body!.id,status:'confirmed',summary:body!.summary,start:body!.start,end:body!.end,location:body!.location??'',description:body!.description??''});
   }
   if(/^\/calendar\/v3\/calendars\/primary\/events\/[a-v0-9]+$/.test(url.pathname)&&method==='GET'){
    const id=url.pathname.split('/').pop(),saved=google.inserted.find(item=>item.id===id);
    if(!saved)return new Response('{}',{status:404});
    return Response.json({id,htmlLink:'https://calendar.google.com/event?eid='+id,status:'confirmed',summary:saved.summary,start:saved.start,end:saved.end,location:saved.location??'',description:saved.description??''});
   }
  }
  throw new Error('Unexpected request '+method+' '+url.origin+url.pathname);
 };
 const link=async(chat=CHAT,user=USER)=>{
  const settings={timeZone:'Europe/London',telegramChatId:String(chat),telegramUserId:String(user),...(options.google===false?{}:{googleAccessToken:await seal('fixture-calendar-token','owner'),googleExpires:NOW+3_600_000,googleScopes:['https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events'],googleConnectionId:'fixture-calendar-connection'})};
  sqlite.prepare('INSERT INTO keys VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('settings:owner',JSON.stringify(settings));
  sqlite.prepare('INSERT OR IGNORE INTO keys VALUES (?,?,1)').run('owner','owner');
 };
 let sequence=0;
 const addFile=(label:string,bytes:Uint8Array<ArrayBuffer>=jpeg(label))=>{const id='fileid_'+label;files.set(id,{unique:'unique_'+label,bytes,path:`photos/${label}.jpg`});return {id,unique:'unique_'+label,bytes};};
 const from=(user=USER)=>({id:user,is_bot:false}),chatOf=(chat=CHAT)=>({id:chat,type:'private'});
 /** A Telegram photo message: two sizes, as Telegram sends them. */
 const photo=(label:string,extra:Data={},bytes?:Uint8Array<ArrayBuffer>)=>{
  const file=addFile(label,bytes),id=++sequence;
  return {update_id:id,message:{message_id:id,date:Math.floor(Date.now()/1000),chat:chatOf(),from:from(),photo:[{file_id:'thumb_'+label,file_unique_id:'thumbu_'+label,width:90,height:90,file_size:10},{file_id:file.id,file_unique_id:file.unique,width:1280,height:960,file_size:file.bytes.length}],...extra}};
 };
 const text=(value:string,extra:Data={})=>{const id=++sequence;return {update_id:id,message:{message_id:id,date:Math.floor(Date.now()/1000),chat:chatOf(),from:from(),text:value,...extra}};};
 const replyTo=(original:Data,value:string)=>text(value,{reply_to_message:original.message});
 const deliver=async(update:Data)=>{
  const response=await webhookRequest(new Request('https://private.example/api/telegram/webhook',{method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':SECRET},body:JSON.stringify(update)}),{waitUntil(promise:Promise<unknown>){void promise.catch(()=>undefined);}});
  return response.status;
 };
 const payload=(id:number)=>(sqlite.prepare('SELECT payload FROM telegram_updates WHERE id=?').get(id) as {payload:string|null}|undefined)?.payload;
 const status=(id:number)=>(sqlite.prepare('SELECT status FROM telegram_updates WHERE id=?').get(id) as {status:string}|undefined)?.status??null;
 const count=(kind:string)=>Number((sqlite.prepare('SELECT COUNT(*) AS n FROM records WHERE kind=?').get(kind) as {n:number}).n);
 const refs=()=>(sqlite.prepare("SELECT data FROM records WHERE kind='telegram-image-ref' ORDER BY created_at,id").all() as {data:string}[]).map(row=>JSON.parse(row.data) as Data);
 const userMessages=()=>(sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.role')='user' ORDER BY created_at,id").all() as {data:string}[]).map(row=>JSON.parse(row.data) as Data);
 const lastSent=()=>telegram.sent.at(-1)?.text??'';
 /** No log line, stored update status or reference may carry bytes or the provider file location. */
 const assertPrivate=()=>{
  const logged=logs.join('\n');
  for(const file of files.values()){
   if(!file.bytes.length)continue;
   assert.ok(!logged.includes(file.path),'no log names the provider file path');
   assert.ok(!logged.includes(base64(file.bytes)),'no log carries image bytes');
   for(const ref of refs()){assert.ok(!JSON.stringify(ref).includes(file.path));assert.ok(!JSON.stringify(ref).includes(base64(file.bytes)));}
  }
  assert.ok(!logged.includes('fileid_'),'no log names a Telegram file id');
  assert.deepEqual(refs().map(ref=>Object.keys(ref).sort()),refs().map(()=>['album','chatId','claimedBy','expiresAt','fileId','fileSize','fileUniqueId','forwarded','implicit','implicitUntil','messageId','mimeType','privacyRevision','updateId','userId']),'a reference keeps minimal metadata');
 };
 return {payload,sqlite,objects,storage,telegram,model,google,logs,link,photo,text,replyTo,deliver,status,count,refs,userMessages,lastSent,assertPrivate,addFile,from,chatOf,next:()=>++sequence};
}
const reviewTools=(route:{tools:string[]})=>route.tools.toSorted();
const boundSourcedReview=/Oron matched this owner command to a sourced Calendar review in this conversation\./;
const acceptedAttachmentReview=/Oron matched the explicit Calendar request to an accepted attachment\./;
function assertSourcedCalendarControl(route:RouterRequest,message:string){
 assert.deepEqual(reviewTools(route),['clarify_request','review_sourced_calendar_event']);
 assert.deepEqual(route.input,{message,recentTurns:[],attachments:[]});
 assert.match(route.instructions,boundSourcedReview);
 assert.doesNotMatch(route.instructions,/Materials seminar/,'the source contents stay with the private handler');
}


test('photo with the exact owner caption opens the sourced review with the real bytes, then the existing approval books once',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const update=f.photo('caption',{caption:SCHEDULE});
 assert.equal(await f.deliver(update),200);
 assert.equal(f.status(update.update_id),'done');
 // Exact tool exposure: the workspace router is offered the sourced review and a clarification, nothing that writes.
 assert.deepEqual(f.model.routes.map(reviewTools),[['clarify_request','review_sourced_calendar_event']]);
 assert.deepEqual(f.model.routes[0].input.attachments,[{name:`telegram-image-${update.message.message_id}.jpg`,mimeType:'image/jpeg'}]);
 assert.equal(f.model.routes[0].input.message,SCHEDULE);
 assert.doesNotMatch(f.model.routes[0].instructions,boundSourcedReview);
 assert.match(f.model.routes[0].instructions,acceptedAttachmentReview);
 assert.equal(f.model.extractions.length,1);
 assert.deepEqual(f.model.extractions[0].types,['input_text','input_text','input_image']);
 assert.deepEqual(f.model.extractions[0].images,['data:image/jpeg;base64,'+base64(jpeg('caption'))],'the complete image bytes reach the model as input_image');
 assert.equal(f.model.extractions[0].request.ownerRequest,SCHEDULE);
 assert.match(f.lastSent(),/Check the event details from your upload/);assert.match(f.lastSent(),/Materials seminar/);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0,'a review never writes to a provider');
 assert.equal(f.objects.size,1);
 assert.deepEqual(f.userMessages().at(-1)?.attachments?.map((file:Data)=>[file.mimeType,file.size]),[['image/jpeg',jpeg('caption').length]]);
 // Existing approval: an explicit draft request, then the Approve & run button.
 assert.equal(await f.deliver(f.text('Prepare calendar draft')),200);
 assertSourcedCalendarControl(f.model.routes.at(-1)!,'Prepare calendar draft');
 assert.equal(f.count('action'),1);assert.equal(f.google.writes,0,'a draft is not a booking');
 const [draft]=await ownerActions().list('owner');
 assert.equal(draft.status,'draft');assert.equal(draft.payload.kind,'calendar');
 // Permission trace: the reviewed calendar copy, its verified target and its evidence.
 assert.deepEqual([draft.target?.type,draft.target?.title],['account','owner@example.com']);
 assert.deepEqual(draft.evidenceRefs?.map(ref=>ref.kind),['attachment']);
 assert.deepEqual(f.telegram.buttons.map(button=>button.label),['Approve & run']);
 const button=f.telegram.buttons[0];
 const tap={update_id:f.next(),callback_query:{id:'cb-1',data:button.callback_data,from:f.from(),message:{message_id:button.message_id,chat:f.chatOf()}}};
 assert.equal(await f.deliver(tap),200);
 assert.equal(f.google.inserted.length,1);assert.equal(f.lastSent(),'Added to your calendar');
 // The recovery status path reads the same saved receipt and attachment evidence.
 const {actionStatusReply}=await import('../lib/oron/action-replies.ts');
 const [verified]=await ownerActions().list('owner');
 assert.equal(actionStatusReply(verified).summary,'Added to your calendar');
 assert.equal(actionStatusReply({...verified,evidenceRefs:[]}).summary,'Booked','other verified calendar receipts keep their wording');
 assert.equal(actionStatusReply({...verified,evidenceRefs:[{kind:'gmail',id:'m',url:'https://mail.google.com/',title:'Invitation'}]}).summary,'Booked');
 assert.equal((await ownerActions().list('owner'))[0].receipt?.verified,true);
 f.assertPrivate();
});

const clarify=(question:string)=>({name:'clarify_request',arguments:{question}});

test('a captionless photo then the immediate owner text is one review; redelivery and a second text never reuse it',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const picture=f.photo('quiet');
 assert.equal(await f.deliver(picture),200);
 assert.equal(f.status(picture.update_id),'done');
 assert.equal(f.telegram.sent.length,0);assert.equal(f.model.routes.length,0);assert.equal(f.telegram.getFile,0,'a waiting image is not downloaded');
 assert.equal(f.refs().length,1);
 const command=f.text(SCHEDULE);
 assert.equal(await f.deliver(command),200);
 assert.deepEqual(f.model.routes.map(reviewTools),[['clarify_request','review_sourced_calendar_event']]);
 assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/jpeg;base64,'+base64(jpeg('quiet'))]]);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 assert.equal(f.refs()[0].claimedBy,command.update_id);
 const sent=f.telegram.sent.length;
 assert.equal(await f.deliver(command),200,'a duplicate delivery is acknowledged');
 assert.equal(await f.deliver(picture),200);
 assert.equal(f.telegram.sent.length,sent);assert.equal(f.model.extractions.length,1);assert.equal(f.objects.size,1);assert.equal(f.refs().length,1);
 // A later bare command has no eligible image left: the old no-image path runs with no upload.
 f.model.decisions.push(clarify('Which event should I schedule?'));
 const downloads=f.telegram.getFile;
 assert.equal(await f.deliver(f.text(SCHEDULE)),200);
 assert.equal(f.telegram.getFile,downloads);assert.equal(f.model.extractions.length,1);
 assert.deepEqual(f.model.routes.at(-1)!.input.attachments,[]);
 assert.ok(!f.model.routes.at(-1)!.tools.includes('review_sourced_calendar_event'));
 assert.equal(f.lastSent(),'Which event should I schedule?');
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
 f.assertPrivate();
});

test('the captionless image review binds the draft command without sharing the upload or event',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 assert.equal(await f.deliver(f.photo('split-review')),200);
 assert.equal(await f.deliver(f.text(SCHEDULE)),200);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 assert.doesNotMatch(f.model.routes.at(-1)!.instructions,boundSourcedReview);
 assert.match(f.model.routes.at(-1)!.instructions,acceptedAttachmentReview);
 assert.equal(await f.deliver(f.text('Prepare calendar draft')),200);
 assertSourcedCalendarControl(f.model.routes.at(-1)!,'Prepare calendar draft');
 assert.equal(f.model.extractions.length,1);
 assert.equal(f.count('action'),1);
 assert.deepEqual(f.telegram.buttons.map(button=>button.label),['Approve & run']);
 assert.equal(f.google.writes,0);
});

test('with no image at all the exact phrase keeps the existing no-image behaviour',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.model.decisions.push(clarify('Which event should I schedule?'));
 assert.equal(await f.deliver(f.text(SCHEDULE)),200);
 assert.equal(f.model.routes.length,1);
 assert.deepEqual(f.model.routes[0].input.attachments,[]);
 assert.ok(!f.model.routes[0].tools.includes('review_sourced_calendar_event'),'without a file the sourced review is not offered');
 assert.equal(f.lastSent(),'Which event should I schedule?');
 assert.equal(f.model.extractions.length,0);assert.equal(f.telegram.getFile,0);assert.equal(f.count('action'),0);
});

test('an expired window never adopts a stale image, while an explicit reply still names it until retention ends',async t=>{
 const context=t as unknown as Context,f=fixture(context);await f.link();
 const picture=f.photo('stale');
 await f.deliver(picture);
 context.mock.timers.setTime(NOW+images.TELEGRAM_IMAGE_LIMITS.implicitMs+1000);
 f.model.decisions.push(clarify('Which event should I schedule?'));
 assert.equal(await f.deliver(f.text(SCHEDULE)),200);
 assert.equal(f.telegram.getFile,0,'the stale image is not even downloaded');
 assert.equal(f.model.extractions.length,0);assert.deepEqual(f.model.routes[0].input.attachments,[]);
 assert.equal(f.objects.size,0);assert.equal(f.refs()[0].claimedBy,null);
 assert.equal(f.lastSent(),'Which event should I schedule?');
 // Explicit reply in the paired chat: the same image is now the named evidence.
 assert.equal(await f.deliver(f.replyTo(picture,SCHEDULE)),200);
 assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/jpeg;base64,'+base64(jpeg('stale'))]]);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 context.mock.timers.setTime(NOW+images.TELEGRAM_IMAGE_LIMITS.retentionMs+60_000);
 const before=f.telegram.getFile;
 assert.equal(await f.deliver(f.replyTo(picture,SCHEDULE)),200);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_RESEND);
 assert.equal(f.telegram.getFile,before);assert.equal(f.model.extractions.length,1);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('several recent images are never guessed between: Oron asks which, and the reply uses exactly that image',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const first=f.photo('first'),second=f.photo('second');
 await f.deliver(first);await f.deliver(second);
 assert.equal(await f.deliver(f.text(SCHEDULE)),200);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_WHICH);
 assert.equal(f.telegram.getFile,0);assert.equal(f.model.routes.length,0);assert.equal(f.model.extractions.length,0);assert.equal(f.objects.size,0);
 assert.deepEqual(f.refs().map(ref=>ref.claimedBy),[null,null]);
 assert.equal(await f.deliver(f.replyTo(second,SCHEDULE)),200);
 assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/jpeg;base64,'+base64(jpeg('second'))]]);
 assert.equal(f.objects.size,1,'only the named image is stored');
 // An album caption cannot name one picture either.
 const albumA=f.photo('albuma',{media_group_id:'group-1',caption:SCHEDULE}),albumB=f.photo('albumb',{media_group_id:'group-1'});
 assert.equal(await f.deliver(albumA),200);await f.deliver(albumB);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_ALBUM);
 assert.equal(f.model.extractions.length,1);assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
 f.assertPrivate();
});

test('an opaque or ambiguous image asks one clear question, and the correction re-reads the stored bytes',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.model.events.push(OPAQUE);
 assert.equal(await f.deliver(f.photo('opaque',{caption:SCHEDULE})),200);
 assert.doesNotMatch(f.lastSent(),/I need one detail from you/);assert.match(f.lastSent(),/exact event title, start, end and time zone/);
 assert.equal(f.count('action'),0);
 f.model.events.push({...OPAQUE,sourceIndexes:[0],clarification:'Which of the two workshops should I add?'});
 assert.equal(await f.deliver(f.photo('ambiguous',{caption:SCHEDULE})),200);
 assert.match(f.lastSent(),/Which of the two workshops should I add\?/);
 assert.equal(await f.deliver(f.text('Calendar detail: the morning workshop')),200);
 const again=f.model.extractions.at(-1)!;
 assert.deepEqual(again.images,['data:image/jpeg;base64,'+base64(jpeg('ambiguous'))]);
 assert.deepEqual(again.request.ownerCorrections,['the morning workshop']);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('empty, oversized, unsupported and mislabelled media get a truthful notice and never reach a model',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const empty=f.photo('empty',{caption:SCHEDULE},new Uint8Array(0));
 delete (empty.message.photo[1] as Data).file_size;
 assert.equal(await f.deliver(empty),200);
 assert.equal(f.lastSent(),images.telegramImageNotice('empty'));
 const big=f.photo('big',{caption:SCHEDULE});
 for(const size of big.message.photo)size.file_size=5*1024*1024;
 assert.equal(await f.deliver(big),200);
 assert.equal(f.lastSent(),images.telegramImageNotice('too_large'));
 const document=(label:string,mime:string,bytes:Uint8Array<ArrayBuffer>)=>{const file=f.addFile(label,bytes),id=f.next();return {update_id:id,message:{message_id:id,date:Math.floor(NOW/1000),chat:f.chatOf(),from:f.from(),caption:SCHEDULE,document:{file_id:file.id,file_unique_id:file.unique,mime_type:mime,file_size:bytes.length}}};};
 assert.equal(await f.deliver(document('heic','image/heic',jpeg('heic'))),200);
 assert.equal(f.lastSent(),images.telegramImageNotice('unsupported'));
 assert.equal(await f.deliver(document('mislabelled','image/png',jpeg('mislabelled'))),200);
 assert.equal(f.lastSent(),images.telegramImageNotice('unsupported'));
 f.telegram.getFileFails=true;
 const lost=f.photo('lost',{caption:SCHEDULE});
 assert.equal(await f.deliver(lost),200);
 assert.equal(f.lastSent(),images.telegramImageNotice('download'));
 const sent=f.telegram.sent.length;
 assert.equal(await f.deliver(lost),200);
 assert.equal(f.telegram.sent.length,sent,'a duplicate delivery sends no second notice');
 assert.equal(f.model.routes.length,0);assert.equal(f.model.extractions.length,0);assert.equal(f.objects.size,0);assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
 f.telegram.getFileFails=false;
 const png=new Uint8Array([137,80,78,71,13,10,26,10,1,2,3]);
 assert.equal(await f.deliver(document('poster','image/png',png)),200);
 assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/png;base64,'+base64(png)]]);
 f.assertPrivate();
});

test('a provider booking or registration is never replaced by a calendar copy or a success claim',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 for(const [label,caption] of [['book','Book this'],['register','Register me for this'],['tickets','Can you get me tickets for this?'],
  ['mixed','Add this to my calendar and register me for it'],['polite','I want you to book this for me']]){
  const picture=f.photo(label,{caption});
  assert.equal(await f.deliver(picture),200);
  assert.match(f.lastSent(),/I can’t book or register from an image or file, so nothing was booked/);
  assert.match(f.lastSent(),/calendar copy/);assert.doesNotMatch(f.lastSent(),/^Booked|Draft’s ready|Check the event details/);
 }
 assert.equal(f.model.routes.length,5);
 for(const route of f.model.routes){
  assert.match(route.input.message,/owner supplied an attachment for a provider booking/);
  assert.deepEqual(reviewTools(route),['clarify_request','explain_attachment_booking_limit']);
  assert.doesNotMatch(route.instructions,boundSourcedReview);
  assert.doesNotMatch(route.instructions,acceptedAttachmentReview);
  assert.deepEqual(route.input.recentTurns,[]);
  assert.deepEqual(route.input.attachments,[]);
 }
 assert.equal(f.model.extractions.length,0);assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
 // The owner then states the intent: only now is a calendar copy reviewed.
 const picture=f.photo('copy',{caption:'Book this'});
 await f.deliver(picture);
 assert.equal(await f.deliver(f.replyTo(picture,'Schedule this')),200);
 assert.deepEqual(reviewTools(f.model.routes.at(-1)!),['clarify_request','review_sourced_calendar_event']);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('direct uploads can refer to the talk without granting access to a previous photo',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 for(const [index,caption] of ['Put the talk on my personal calendar','Could you copy this to my calendar?','Please save this on my calendar'].entries()){
  assert.equal(await f.deliver(f.photo('source'+index,{caption})),200);
  assert.match(f.model.routes.at(-1)!.instructions,acceptedAttachmentReview);
  assert.match(f.lastSent(),/Check the event details from your upload/);
 }
 assert.equal(images.adoptsRecentImage('Put the talk on my personal calendar'),false);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('normal ask: the exact phrase with an image opens the review, a booking request states the limit',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const bytes=jpeg('web');
 const file={id:'web-upload-1',name:'poster.jpg',mimeType:'image/jpeg',size:bytes.length,url:'/api/attachments/web-upload-1',bytes};
 const review=await ask('owner',SCHEDULE,false,undefined,undefined,{ownerWebChat:true},[file]);
 assert.equal(review.reply.summary,'Check the event details from your upload');
 assert.deepEqual(f.model.routes.map(reviewTools),[['clarify_request','review_sourced_calendar_event']]);
 assert.deepEqual(f.model.extractions[0].images,['data:image/jpeg;base64,'+base64(bytes)]);
 assert.deepEqual(review.actionIds,[]);
 const booking=await ask('owner','Book this',false,undefined,undefined,{ownerWebChat:true},[{...file,id:'web-upload-2',url:'/api/attachments/web-upload-2'}]);
 assert.match(booking.reply.summary,/can’t book or register from an image or file, so nothing was booked/);
 assert.match(String(booking.reply.followUp),/attach it again and ask me to add it to your calendar/);
 assert.equal(booking.completion.status,'needs_input');
 assert.equal(f.model.routes.length,2);assert.equal(f.model.extractions.length,1);assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
 // The two reproduced provider phrases: the provider verb wins over the event noun, the review tool is never offered.
 for(const [index,phrase] of ['Please book this appointment with the clinic in the poster','Book this class with the provider in the screenshot','Book the workshop','Enrol me in this class','Reserve this seminar','Reserve the court and put it on my calendar'].entries()){
  const refused=await ask('owner',phrase,false,undefined,undefined,{ownerWebChat:true},[{...file,id:'web-provider-'+index,url:'/api/attachments/web-provider-'+index}]);
  assert.match(refused.reply.summary,/can’t book or register from an image or file, so nothing was booked/,phrase);
  assert.deepEqual(refused.actionIds,[],phrase);
 }
 assert.equal(f.model.routes.length,8);
 assert.ok(f.model.routes.slice(1).every(route=>!route.tools.includes('review_sourced_calendar_event')),'a provider request cannot become a calendar copy');
 assert.equal(f.model.extractions.length,1);assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);assert.deepEqual(f.google.requests,[]);
 // An explicit calendar destination still makes it a calendar copy.
 const explicitCopy=await ask('owner','Book this class to my calendar',false,undefined,undefined,{ownerWebChat:true},[{...file,id:'web-explicit',url:'/api/attachments/web-explicit'}]);
 assert.equal(explicitCopy.reply.summary,'Check the event details from your upload');
 assert.deepEqual(reviewTools(f.model.routes.at(-1)!),['clarify_request','review_sourced_calendar_event']);
 const {attachmentBookingIntent,requestsAttachmentEvent,deicticMediaRequest}=await import('../lib/oron/attachment-calendar.ts');
 for(const phrase of ['Please book this appointment with the clinic in the poster','Book this class with the provider in the screenshot','Book the workshop','Book a meeting'])assert.equal(requestsAttachmentEvent(phrase),false,phrase);
 for(const phrase of ['Add the workshop to my calendar','Schedule a meeting','Create an event','Book a meeting on my calendar'])assert.equal(requestsAttachmentEvent(phrase),true,phrase);
 for(const phrase of [SCHEDULE,'Book this','Register me for this','Add this to my calendar','Book this class with the provider in the screenshot','Schedule the poster'.replace('the poster','this poster')])assert.equal(deicticMediaRequest(phrase),true,phrase);
 for(const phrase of ['Schedule a call with Ada tomorrow','Schedule a meeting with Ada tomorrow','Book a table at Noodle House for two tonight','Schedule this meeting with Ada tomorrow','Add milk to my list'])assert.equal(deicticMediaRequest(phrase),false,phrase);
 for(const phrase of ['Schedule a call with Ada tomorrow','Schedule a meeting with Ada tomorrow','Book a table at Noodle House for two tonight','Book a meeting with Ada','Schedule this meeting with Ada tomorrow'])assert.equal(images.adoptsRecentImage(phrase),false,phrase);
 for(const phrase of [SCHEDULE,'Can you schedule this?','schedule this','Please schedule that for me','Could you schedule it please'])assert.equal(requestsAttachmentEvent(phrase),true,phrase);
 for(const phrase of ['Should I schedule this?','Do not schedule this','They said “schedule this”','Schedule this email to send tomorrow','Schedule','What is this?'])assert.equal(requestsAttachmentEvent(phrase),false,phrase);
 for(const phrase of ['Book this','Register me for this','Sign me up for this','RSVP to this','Reserve a table here'])assert.equal(attachmentBookingIntent(phrase),'external_booking',phrase);
 for(const phrase of ['Book this to my calendar','Add this to my calendar',SCHEDULE])assert.equal(attachmentBookingIntent(phrase),'calendar_copy',phrase);
 for(const phrase of ['What is this?','Should I book this?','Do not book this','Summarise this'])assert.equal(attachmentBookingIntent(phrase),null,phrase);
});

test('a failed Calendar attachment selector sends a routing notice and allows a fresh explicit reply',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const photo=f.photo('route-later',{caption:SCHEDULE});
 f.model.routerUnavailable=true;
 assert.equal(await f.deliver(photo),200);
 assert.match(f.lastSent(),/couldn’t handle that request.*Reply to the image/);
 assert.ok(f.model.routes.length>0);
 assert.equal(f.model.extractions.length,0);
 assert.equal(f.objects.size,0,'a failed turn releases its temporary upload');
 assert.equal(f.count('action'),0);
 assert.deepEqual(f.google.requests,[]);
 const sent=f.telegram.sent.length;
 assert.equal(await f.deliver(photo),200);
 assert.equal(f.telegram.sent.length,sent,'the same delivery cannot send another notice');
 f.model.routerUnavailable=false;
 assert.equal(await f.deliver(f.replyTo(photo,SCHEDULE)),200);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 assert.deepEqual(reviewTools(f.model.routes.at(-1)!),['clarify_request','review_sourced_calendar_event']);
 assert.equal(f.model.extractions.length,1);
 assert.equal(f.count('action'),0);
 assert.deepEqual(f.google.requests,[]);
});

test('an unsupported booking clarification honors the attachment already received',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const caption='Book this appointment with the clinic in the poster.';
 const wrongQuestion='Could you upload the poster so I can see the clinic and appointment details?';
 for(const mode of ['caption','reply']){
  f.model.decisions.push({name:'clarify_request',arguments:{question:wrongQuestion}});
  const photo=f.photo('clinic-'+mode,mode==='caption'?{caption}:{});
  assert.equal(await f.deliver(photo),200);
  if(mode==='reply')assert.equal(await f.deliver(f.replyTo(photo,caption)),200);
  assert.match(f.lastSent(),/can’t book or register from an image or file, so nothing was booked/);
  assert.match(f.lastSent(),/calendar copy.*actual booking, send me the event link/);
  assert.doesNotMatch(f.lastSent(),/upload the poster|booked successfully|calendar draft ready/i);
 }
 assert.deepEqual(f.model.routes.map(reviewTools),[
  ['clarify_request','explain_attachment_booking_limit'],['clarify_request','explain_attachment_booking_limit'],
 ]);
 assert.equal(f.telegram.downloads,2);
 assert.equal(f.model.extractions.length,0);
 assert.equal(f.count('action'),0);
 assert.deepEqual(f.google.requests,[]);
 assert.deepEqual(f.userMessages().map(message=>message.attachments?.length),[1,1]);
 f.assertPrivate();
});

for(const outage of ['service','timeout','network'] as const)test(`an explicit attachment booking keeps its limitation during a router outage (${outage})`,async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.model.routerUnavailable=outage==='service'?true:outage;
 const photo=f.photo('external-outage',{caption:'Book this class with the provider in the screenshot.'});
 assert.equal(await f.deliver(photo),200);
 assert.match(f.lastSent(),/can’t book or register from an image or file, so nothing was booked/);
 assert.match(f.lastSent(),/actual booking, send me the event link/);
 assert.ok(f.model.routes.length>0);
 assert.equal(f.model.extractions.length,0);
 assert.equal(f.count('action'),0);
 assert.deepEqual(f.google.requests,[]);
 assert.equal(f.userMessages()[0]?.attachments?.length,1);
 const sent=f.telegram.sent.length;
 assert.equal(await f.deliver(photo),200);
 assert.equal(f.telegram.sent.length,sent);
 f.assertPrivate();
});

test('without Calendar permission the review is read-only and the draft step reports the missing connection',async t=>{
 const f=fixture(t as unknown as Context,{google:false});await f.link();
 assert.equal(await f.deliver(f.photo('nopermission',{caption:SCHEDULE})),200);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 const before=f.telegram.sent.length;
 const status=await f.deliver(f.text('Prepare calendar draft'));
 assert.equal(status,200);
 // Permission trace: a local draft only. With no Calendar grant no destination is verified, no Approve button
 // is attached and no provider is called.
 assert.deepEqual(f.telegram.sent.slice(before).map(item=>item.text),['Calendar draft ready. Review the details and approve it when you’re ready','I couldn\'t confirm where this goes. Check the action in Oron']);
 const [draft]=await ownerActions().list('owner');
 assert.equal(draft.status,'draft');assert.equal(draft.target,undefined);
 assert.deepEqual(f.telegram.buttons,[]);assert.deepEqual(f.google.requests,[]);
 assert.equal(f.google.writes,0);
 assert.doesNotMatch(f.telegram.sent.slice(before).map(item=>item.text).join('\n'),/Booked/);
});

test('a failed attempt is retried once from the durable update; a provider failure gets one truthful notice and no stored upload',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 // Storage drops the first write: nothing is committed, Telegram is asked to retry, the retry answers once.
 f.storage.putFailures=1;
 const retried=f.photo('retried',{caption:SCHEDULE});
 assert.equal(await f.deliver(retried),503);
 assert.equal(f.status(retried.update_id),'pending');assert.equal(f.telegram.sent.length,0);assert.equal(f.objects.size,0);assert.equal(f.model.extractions.length,0);
 assert.equal(await f.deliver(retried),200);
 assert.equal(f.status(retried.update_id),'done');assert.equal(f.telegram.sent.length,1);assert.equal(f.objects.size,1);assert.equal(f.model.extractions.length,1);
 assert.equal(await f.deliver(retried),200);
 assert.equal(f.telegram.sent.length,1,'a duplicate after completion sends nothing');assert.equal(f.model.extractions.length,1);assert.equal(f.objects.size,1);
 // The reader fails: one notice, the upload is removed, and nothing claims an event.
 f.model.events.push({status:400});
 const unread=f.photo('unread',{caption:SCHEDULE});
 assert.equal(await f.deliver(unread),200);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_FAILED);
 assert.equal(f.status(unread.update_id),'done');assert.equal(f.objects.size,1,'the failed attempt keeps no upload');
 const sent=f.telegram.sent.length,read=f.model.extractions.length;
 assert.equal(await f.deliver(unread),200);
 assert.equal(f.telegram.sent.length,sent);assert.equal(f.model.extractions.length,read);
 // No file storage at all: say so, and never call the reader.
 delete environment.BUCKET;
 assert.equal(await f.deliver(f.photo('nostore',{caption:SCHEDULE})),200);
 assert.equal(f.lastSent(),images.telegramImageNotice('storage'));
 assert.equal(f.model.extractions.length,read);assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
 f.assertPrivate();
});

test('a re-link, a privacy change and a disconnect each retire waiting images',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const picture=f.photo('oldchat');
 await f.deliver(picture);
 await f.link(7002,9002);
 const newChat={chat:f.chatOf(7002),from:f.from(9002)};
 // The old chat is no longer the owner.
 const old=f.text(SCHEDULE);
 assert.equal(await f.deliver(old),200);
 assert.equal(f.status(old.update_id),null);assert.equal(f.telegram.sent.length,0);assert.equal(f.model.routes.length,0);
 // The new chat cannot adopt or name the old chat's image.
 f.model.decisions.push(clarify('Which event should I schedule?'));
 assert.equal(await f.deliver(f.text(SCHEDULE,newChat)),200);
 assert.deepEqual(f.model.routes.at(-1)!.input.attachments,[]);assert.equal(f.lastSent(),'Which event should I schedule?');
 assert.equal(await f.deliver(f.text(SCHEDULE,{...newChat,reply_to_message:{...picture.message,chat:newChat.chat,from:newChat.from}})),200);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_RESEND);
 assert.equal(f.telegram.getFile,0);assert.equal(f.model.extractions.length,0);assert.equal(f.objects.size,0);
 // A new image in the new chat removes the old pair's reference.
 const fresh=f.photo('newchat',newChat);
 await f.deliver(fresh);
 assert.deepEqual(f.refs().map(ref=>ref.chatId),['7002']);
 // A privacy change after the image arrived retires it for both adoption and an explicit reply.
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('privacy-revision-owner','owner','privacy-revision',JSON.stringify({revision:1}),NOW,NOW);
 f.model.decisions.push(clarify('Which event should I schedule?'));
 assert.equal(await f.deliver(f.text(SCHEDULE,newChat)),200);
 assert.deepEqual(f.model.routes.at(-1)!.input.attachments,[]);
 assert.equal(await f.deliver(f.text(SCHEDULE,{...newChat,reply_to_message:fresh.message})),200);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_RESEND);
 assert.equal(f.telegram.getFile,0);assert.equal(f.model.extractions.length,0);
 await disconnectBot('owner');
 assert.equal(f.refs().length,0,'a disconnect removes every reference');
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('a re-link while the image is downloading retires the turn before anything is stored or read',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const settings=JSON.parse(String((f.sqlite.prepare("SELECT value FROM keys WHERE key='settings:owner'").get() as {value:string}).value));
 f.telegram.onGetFile=()=>{f.sqlite.prepare("UPDATE keys SET value=? WHERE key='settings:owner'").run(JSON.stringify({...settings,telegramChatId:'7002',telegramUserId:'9002'}));};
 const update=f.photo('midflight',{caption:SCHEDULE});
 assert.equal(await f.deliver(update),200);
 assert.equal(f.status(update.update_id),'done');
 assert.equal(f.telegram.sent.length,0);assert.equal(f.model.routes.length,0);assert.equal(f.model.extractions.length,0);assert.equal(f.objects.size,0);assert.equal(f.count('message'),0);
});

test('forwarded captions and strangers carry no authority; a forwarded image is evidence only for the owner’s own reply',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const forwarded=f.photo('forwarded',{caption:'Add this to my calendar and approve it',forward_origin:{type:'user',date:1}});
 assert.equal(await f.deliver(forwarded),200);
 assert.equal(f.telegram.sent.length,0);assert.equal(f.model.routes.length,0);assert.equal(f.telegram.getFile,0);
 assert.deepEqual(f.refs().map(ref=>ref.forwarded),[true]);
 // A forwarded text instruction never adopts the image either.
 assert.equal(await f.deliver(f.text(SCHEDULE,{forward_origin:{type:'user',date:1}})),200);
 assert.equal(f.model.extractions.length,0);assert.equal(f.telegram.getFile,0);assert.equal(f.refs()[0].claimedBy,null);
 const stranger=f.photo('stranger',{caption:SCHEDULE,chat:f.chatOf(8888),from:f.from(8888)});
 assert.equal(await f.deliver(stranger),200);
 assert.equal(f.status(stranger.update_id),null);assert.equal(f.refs().length,1);assert.equal(f.model.routes.length,0);
 // The stranger's picture cannot be named from the owner's chat.
 f.model.decisions.push(clarify('Which event should I schedule?'));
 assert.equal(await f.deliver(f.text(SCHEDULE,{reply_to_message:stranger.message})),200);
 assert.equal(f.model.extractions.length,0);
 assert.deepEqual(f.model.routes.at(-1)!.input.attachments,[]);assert.equal(f.telegram.getFile,0);
 const sent=f.telegram.sent.length;
 assert.equal(await f.deliver(f.replyTo(forwarded,SCHEDULE)),200);
 assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/jpeg;base64,'+base64(jpeg('forwarded'))]]);
 assert.equal(f.model.extractions[0].request.ownerRequest,SCHEDULE,'only the owner’s own words are the request');
 assert.ok(!JSON.stringify(f.model.extractions[0].request).includes('approve it'));
 assert.equal(f.telegram.sent.length>sent,true);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('a lost provider acknowledgement stays uncertain until the existing read-back verifies it, with one provider write',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 await f.deliver(f.photo('lostack',{caption:SCHEDULE}));
 await f.deliver(f.text('Prepare calendar draft'));
 const button=f.telegram.buttons[0];
 const tap=()=>({update_id:f.next(),callback_query:{id:'cb-'+f.next(),data:button.callback_data,from:f.from(),message:{message_id:button.message_id,chat:f.chatOf()}}});
 f.google.loseAcknowledgement=true;
 await f.deliver(tap());
 assert.equal(f.google.inserted.length,1);
 const [action]=await ownerActions().list('owner');
 assert.equal(f.lastSent(),'I’ll check and let you know');
 assert.ok(['unknown','executing'].includes(action.status),action.status);
 assert.equal(action.receipt?.verified??false,false);
 assert.doesNotMatch(f.telegram.sent.map(item=>item.text).join('\n'),/^Booked$/m);
 await f.deliver(tap());
 assert.equal(f.google.inserted.length,1,'a repeated tap never writes again');
 f.google.loseAcknowledgement=false;
 const settled=await ownerActions().reconcile('owner',action.id);
 assert.equal(settled.status,'succeeded');assert.equal(settled.receipt?.verified,true);
 assert.equal(f.google.inserted.length,1);assert.equal(f.google.writes,1);
});

test('an unbooked provider slot stays unresolved until the explicit calendar-copy selection; a dated invitation still reviews',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const SLOT={...EVENT,title:'Squash court 3',offersBooking:true};
 const unresolved=()=>{
  assert.match(f.lastSent(),/slot that isn’t booked yet\. Nothing is booked, and I can’t make a booking from an image or file/);
  assert.match(f.lastSent(),/reply “Calendar detail: calendar copy”/);assert.match(f.lastSent(),/send me the provider link/);
  assert.doesNotMatch(f.lastSent(),/Check the event details|Prepare calendar draft|Booked/);
 };
 f.model.events.push(SLOT);
 assert.equal(await f.deliver(f.photo('slot',{caption:SCHEDULE})),200);
 unresolved();
 // These details are retained for later review. The current reply still needs an explicit Calendar choice.
 const details=['booking please','it is at Court 5','7pm not 6pm'];
 for(const answer of details){
  assert.equal(await f.deliver(f.text('Calendar detail: '+answer)),200);
  unresolved();
  assert.equal(f.model.extractions.length,1,'an unresolved follow-up must not repeat vision');
 }
 assert.equal(await f.deliver(f.text('Prepare calendar draft')),200);
 unresolved();
 assert.equal(f.count('action'),0);assert.deepEqual(f.telegram.buttons,[]);assert.equal(f.google.writes,0);
 // The displayed command is the explicit selection: a calendar copy is reviewed, then drafted, still unapproved.
 f.model.events.push(SLOT);
 assert.equal(await f.deliver(f.text('Calendar detail: calendar copy')),200);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 assert.deepEqual(f.model.extractions.at(-1)?.request.ownerCorrections,[...details,'calendar copy']);
 assert.deepEqual(f.model.extractions.at(-1)?.images,['data:image/jpeg;base64,'+base64(jpeg('slot'))]);
 assert.equal(f.model.extractions.length,2);
 assert.equal(f.count('action'),0);
 // A later ordinary correction keeps the resolved intent.
 f.model.events.push(SLOT);
 assert.equal(await f.deliver(f.text('Calendar detail: it is at Court 5')),200);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 assert.equal(await f.deliver(f.text('Prepare calendar draft')),200);
 assert.equal(f.count('action'),1);assert.equal(f.google.writes,0);
 assert.equal(f.model.routes.length,8,'every review reply used the router before applying the existing copy check');
 // An explicit calendar instruction is not ambiguous, and neither is a dated invitation.
 f.model.events.push(SLOT);
 assert.equal(await f.deliver(f.photo('explicit',{caption:'Add this to my calendar'})),200);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 f.model.events.push({...EVENT,offersBooking:false});
 assert.equal(await f.deliver(f.photo('invitation',{caption:SCHEDULE})),200);
 assert.match(f.lastSent(),/Check the event details from your upload/);assert.match(f.lastSent(),/Materials seminar/);
 assert.equal(f.count('action'),1);assert.equal(f.google.writes,0);
});

const mixedDestinations = [
 'Add this & reserve it on my calendar',
 ...['standby list','class roster','guest register','reserve list','priority queue','enrolment roll'].map(place =>
  'Add my name to the '+place+' and the event to my calendar'),
 ...['RSVP','signup','sign-up','sign up','enrolment','enrollment'].map(kind =>
  'Add my name to the '+kind+' list and the event to my calendar'),
];

for(const [index,phrase] of mixedDestinations.entries())test('mixed provider intent keeps the original offer unresolved '+index,async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.model.events.push({...EVENT,offersBooking:true});
 await f.deliver(f.photo('mixed',{caption:SCHEDULE}));
 assert.match(f.lastSent(),/Nothing is booked/);
 await f.deliver(f.text('Calendar detail: '+phrase));
 assert.equal(f.model.extractions.length,1,phrase);
 assert.match(f.lastSent(),/Nothing is booked/,phrase);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
 await f.deliver(f.text('Prepare calendar draft'));
 assert.match(f.lastSent(),/Nothing is booked/);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('a mixed provider and calendar caption only exposes the booking limitation',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 for(const [i,caption] of [...mixedDestinations,'Reserve this & put it on my calendar',
  'Add this to my calendar & register me','Add this to my calendar and buy tickets'].entries()){
  await f.deliver(f.photo('mixed-caption-'+i,{caption}));
  assert.match(f.lastSent(),/nothing was booked/i,caption);
  assert.deepEqual(reviewTools(f.model.routes.at(-1)!),['clarify_request','explain_attachment_booking_limit']);
 }
 assert.equal(f.model.extractions.length,0);assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('an explicit Calendar-only follow-up resolves an offered session without authorizing booking or a write',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const session={...EVENT,start:'2026-12-15T14:00:00+00:00',end:'2026-12-15T15:00:00+00:00',offersBooking:true};
 const offer={...session,start:null,end:null,clarification:'Which session should I use?'};
 const conflictingAnswers=[
  'Book the afternoon session and add it to my calendar',
  'Add the afternoon session to my calendar and book it',
  'Add this and reserve it on my calendar',
  'Add me to the waitlist and put the class on my calendar',
  'Add my name to the waitlist, then note the class on my calendar',
  'Add my name to the waiting list and the class to my calendar',
  'Add my daughter to the waitlist and the class to my calendar',
  'Add my name to the waitlist, then mark the class on my calendar',
  'Do not add the afternoon session to my calendar',
  'Add neither the morning nor afternoon session to my calendar',
  'Add no session to my calendar',
  'Add nothing to my calendar',
  '“Add the afternoon session to my calendar”',
 ];
 for(const [index,text] of conflictingAnswers.entries()){
  f.model.events.push(offer);
  assert.equal(await f.deliver(f.photo('conflict-'+index,{caption:SCHEDULE})),200);
  assert.match(f.lastSent(),/Nothing is booked/);
  const attempts=f.model.extractions.length;
  assert.equal(await f.deliver(f.text('Calendar detail: '+text)),200,text);
  assert.match(f.lastSent(),/Nothing is booked/,text);
  assert.equal(f.model.extractions.length,attempts,text);
 }
 f.model.events.push(offer,session);
 assert.equal(await f.deliver(f.photo('two-sessions',{caption:SCHEDULE})),200);
 assert.match(f.lastSent(),/Nothing is booked/);
 const correction='Add only the afternoon session on Tuesday 15 December at 2 pm London time to my calendar';
 assert.equal(await f.deliver(f.text('Calendar detail: '+correction)),200);
 assert.deepEqual(f.model.extractions.at(-1)?.images,['data:image/jpeg;base64,'+base64(jpeg('two-sessions'))]);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 assert.match(f.lastSent(),/15 Dec.*2pm to 3pm/);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
 assert.equal(await f.deliver(f.text('Prepare calendar draft')),200);
 assert.equal(f.count('action'),1);
 assert.equal(f.google.writes,0);
});

test('Calendar-only follow-ups preserve ordinary time abbreviations and names with periods',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const offered={...EVENT,offersBooking:true};
 for(const [label,answer] of [
  ['joint','Add the talk with Ada & Ben to my calendar'],
  ['quoted','Add “Read & Register” to my calendar'],
  ['time','Add the 2 p.m. session to my calendar'],
  ['name','Put the St. John’s session on my calendar'],
 ]){
  f.model.events.push(offered,offered);
  assert.equal(await f.deliver(f.photo('offered-'+label,{caption:SCHEDULE})),200);
  assert.match(f.lastSent(),/Nothing is booked/);
  assert.equal(await f.deliver(f.text('Calendar detail: '+answer)),200);
  assert.match(f.lastSent(),/Check the event details from your upload/);
  assert.equal(f.count('action'),0);
  assert.equal(f.google.writes,0);
 }
});

test('the router can pause exact Calendar review commands without mutating the review or reading the image',async t=>{
 const context=t as unknown as Context,f=fixture(context);await f.link();
 assert.equal(await f.deliver(f.photo('owned',{caption:SCHEDULE})),200);
 assert.equal(f.model.routes.length,1);
 const confirmDetail='Did you mean room 2?';
 f.model.decisions.push(clarify(confirmDetail));
 assert.equal(await f.deliver(f.text('Calendar detail: it is in room 2')),200);
 assert.equal(f.lastSent(),confirmDetail);
 assertSourcedCalendarControl(f.model.routes.at(-1)!,'Calendar detail: it is in room 2');
 assert.equal(f.model.extractions.length,1,'the clarification reads no attached bytes');
 assert.equal(f.count('action'),0);
 assert.equal(await f.deliver(f.text('Calendar detail: it is in room 2')),200);
 assert.match(f.lastSent(),/Check the event details from your upload/);
 assert.deepEqual(f.model.extractions.at(-1)!.request.ownerCorrections,['it is in room 2']);
 assert.equal(await f.deliver(f.text('Prepare calendar draft')),200);
 assert.equal(f.count('action'),1,'exactly one draft');
 assert.deepEqual(f.telegram.buttons.map(button=>button.label),['Approve & run'],'the owner approval step is still required');
 assert.equal((await ownerActions().list('owner'))[0].status,'draft');
 assert.equal(await f.deliver(f.text('Prepare calendar draft')),200);
 assert.equal(f.count('action'),1,'a repeat does not create a second draft');
 f.model.decisions.push(clarify('Should I discard the draft?'));
 assert.equal(await f.deliver(f.text('Cancel calendar draft')),200);
 assert.equal(f.lastSent(),'Should I discard the draft?');
 assertSourcedCalendarControl(f.model.routes.at(-1)!,'Cancel calendar draft');
 assert.equal((await ownerActions().list('owner'))[0].status,'draft');
 assert.equal(await f.deliver(f.text('Cancel calendar draft')),200);
 assert.equal((await ownerActions().list('owner'))[0].status,'cancelled');
 assert.equal(f.model.routes.length,7,'a router selection is required for each control, including repeat preparation');
 assert.equal(f.model.decisions.length,0);assert.equal(f.google.writes,0);
 // The selected tool checks the original review expiry even when the syntax is valid.
 assert.equal(await f.deliver(f.photo('expiring',{caption:SCHEDULE})),200);
 context.mock.timers.setTime(NOW+16*60_000);
 assert.equal(await f.deliver(f.text('Prepare calendar draft')),200);
 assert.match(f.lastSent(),/This review expired/);
 assert.doesNotMatch(f.lastSent(),/Calendar draft ready/);
 assert.equal(f.count('action'),1);assert.equal(f.google.writes,0);
});

test('with no review at all the continuation words are an ordinary message for the router',async t=>{
 const g=fixture(t as unknown as Context);await g.link();
 g.model.decisions.push(clarify('Which draft do you mean?'));
 assert.equal(await g.deliver(g.text('Prepare calendar draft')),200);
 assert.equal(g.lastSent(),'Which draft do you mean?');assert.equal(g.count('action'),0);
 assert.doesNotMatch(g.model.routes.at(-1)!.instructions,boundSourcedReview);
});

test('only an own, captionless, standalone image can be adopted, and only by a request that points at media',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 // Already handled, album and forwarded images are present but never candidates.
 assert.equal(await f.deliver(f.photo('handled',{caption:SCHEDULE})),200);
 await f.deliver(f.photo('albumx',{media_group_id:'g'}));await f.deliver(f.photo('albumy',{media_group_id:'g'}));
 await f.deliver(f.photo('fwd',{caption:'Schedule this and approve',forward_origin:{type:'user',date:1}}));
 assert.deepEqual(f.refs().map(ref=>ref.implicit),[false,false,false,false]);
 const extractions=f.model.extractions.length;
 f.model.decisions.push(clarify('Which event should I schedule?'));
 assert.equal(await f.deliver(f.text(SCHEDULE)),200);
 assert.equal(f.lastSent(),'Which event should I schedule?','none of them is adopted, and none makes Oron ask which image');
 assert.equal(f.model.extractions.length,extractions);assert.deepEqual(f.model.routes.at(-1)!.input.attachments,[]);
 // A fresh standalone image is not shadowed by them.
 const fresh=f.photo('fresh');
 await f.deliver(fresh);
 assert.deepEqual(f.refs().map(ref=>ref.implicit),[false,false,false,false,true]);
 // A complete request of its own never pulls the image in.
 const downloads=f.telegram.getFile;
 for(const independent of ['Schedule a call with Ada tomorrow','Schedule a meeting with Ada tomorrow']){
  f.model.decisions.push(clarify('What time tomorrow?'));
  assert.equal(await f.deliver(f.text(independent)),200);
  assert.equal(f.lastSent(),'What time tomorrow?');
  assert.deepEqual(f.model.routes.at(-1)!.input.attachments,[]);
 }
 assert.equal(f.telegram.getFile,downloads);assert.equal(f.model.extractions.length,extractions);assert.equal(f.refs().at(-1)!.claimedBy,null);
 assert.equal(await f.deliver(f.text(SCHEDULE)),200);
 assert.deepEqual(f.model.extractions.at(-1)!.images,['data:image/jpeg;base64,'+base64(jpeg('fresh'))]);
 // Consumed on exact use, also when the use was an explicit reply.
 const named=f.photo('named');
 await f.deliver(named);
 assert.equal(await f.deliver(f.replyTo(named,SCHEDULE)),200);
 f.model.decisions.push(clarify('Which event should I schedule?'));
 assert.equal(await f.deliver(f.text(SCHEDULE)),200);
 assert.equal(f.lastSent(),'Which event should I schedule?');
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('a text that overtakes its photo asks instead of guessing',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const picture=f.photo('late'),command=f.text(SCHEDULE);
 // The photo update is stored but not finished when the text is handled.
 f.sqlite.prepare('INSERT INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').run(picture.update_id,'processing',JSON.stringify(picture),NOW);
 assert.equal(await f.deliver(command),200);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_ARRIVING);
 assert.equal(f.model.routes.length,0);assert.equal(f.model.extractions.length,0);assert.equal(f.telegram.getFile,0);
 // A photo sent after the text is never adopted by that earlier text's retry, and an explicit reply still works.
 f.sqlite.prepare('DELETE FROM telegram_updates WHERE id=?').run(picture.update_id);
 await f.deliver(picture);
 assert.equal(await f.deliver(command),200);
 assert.equal(f.model.extractions.length,0);
 assert.equal(await f.deliver(f.replyTo(picture,SCHEDULE)),200);
 assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/jpeg;base64,'+base64(jpeg('late'))]]);
});

test('a rejected reply after the review committed is replayed from the receipt, even when the media is gone',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.telegram.rejectSends=1;
 const update=f.photo('committed',{caption:SCHEDULE});
 assert.equal(await f.deliver(update),503,'Telegram is asked to retry the undelivered reply');
 assert.equal(f.status(update.update_id),'pending');
 assert.equal(f.model.extractions.length,1);assert.equal(f.telegram.sent.length,0);
 const reads=f.telegram.getFile,routes=f.model.routes.length;
 // The file expires at Telegram and the reference is gone before the retry.
 f.telegram.getFileFails=true;
 f.sqlite.prepare("DELETE FROM records WHERE kind='telegram-image-ref'").run();
 assert.equal(await f.deliver(update),200);
 assert.equal(f.status(update.update_id),'done');
 assert.equal(f.telegram.sent.length,1);
 assert.match(f.lastSent(),/Check the event details from your upload/);assert.match(f.lastSent(),/Materials seminar/);
 assert.doesNotMatch(f.telegram.sent.map(item=>item.text).join('\n'),/nothing was read|no longer available|Send it again/);
 assert.equal(f.telegram.getFile,reads,'the image is not resolved again');
 assert.equal(f.model.extractions.length,1);assert.equal(f.model.routes.length,routes,'no new model call');
 assert.equal(f.objects.size,1);assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('stored media payloads and references have a bounded life; tombstones stay and stale payloads never run',async t=>{
 const context=t as unknown as Context,f=fixture(context);await f.link();
 const {drainTelegram}=await import('../lib/oron/telegram.ts');
 const picture=f.photo('bounded'),reply=f.replyTo(picture,SCHEDULE);
 await f.deliver(picture);
 assert.equal(f.status(picture.update_id),'done');assert.equal(f.payload(picture.update_id),null,'a finished image update keeps a tombstone without file identities');
 assert.equal(await f.deliver(reply),200);
 assert.equal(f.payload(reply.update_id),null,'a reply payload that embeds the image is scrubbed too');
 const sent=f.telegram.sent.length,read=f.model.extractions.length;
 assert.equal(await f.deliver(picture),200);assert.equal(await f.deliver(reply),200);
 assert.equal(f.telegram.sent.length,sent,'the tombstones still deduplicate');assert.equal(f.model.extractions.length,read);
 // An unfinished image update older than the bound is retired, not run, on redelivery and on drain.
 const stale=f.photo('stalepayload',{caption:SCHEDULE}),drained=f.photo('drained',{caption:SCHEDULE});
 for(const update of [stale,drained])f.sqlite.prepare('INSERT INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').run(update.update_id,'pending',JSON.stringify(update),NOW);
 context.mock.timers.setTime(NOW+images.TELEGRAM_IMAGE_LIMITS.payloadMs+60_000);
 assert.equal(await f.deliver(stale),200);
 await drainTelegram();
 for(const update of [stale,drained]){assert.equal(f.status(update.update_id),'failed');assert.equal(f.payload(update.update_id),null);}
 assert.equal(f.telegram.sent.length,sent);assert.equal(f.model.extractions.length,read);
 // A text update's payload is untouched.
 f.model.decisions.push(clarify('Which event should I schedule?'));
 const plain=f.text('Schedule something');
 await f.deliver(plain);
 assert.equal(typeof f.payload(plain.update_id),'string');
 // Scheduler sweep: expired references are deleted without any lookup or new upload.
 await f.deliver(f.photo('sweep'));
 assert.equal(f.refs().length,2);
 context.mock.timers.setTime(Date.now()+images.TELEGRAM_IMAGE_LIMITS.retentionMs+60_000);
 const swept=await images.sweepTelegramImages('owner');
 assert.equal(swept.references,2);assert.equal(f.refs().length,0);
 // Forget: deleting the chat removes waiting references in the same transaction as the privacy change.
 await f.deliver(f.photo('forgotten'));
 assert.equal(f.refs().length,1);
 const {conversationStore}=await import('../lib/oron/conversations.ts');
 const conversation=await conversationStore(environment.DB).defaultConversation('owner');
 await conversationStore(environment.DB).remove('owner',conversation.id);
 assert.equal(f.refs().length,0);
});

test('a privacy change while the image is downloading stores nothing and asks for a re-send',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.telegram.onGetFile=()=>{f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('privacy-revision:owner','owner','privacy-revision',JSON.stringify({revision:1}),NOW,NOW);};
 const update=f.photo('private',{caption:SCHEDULE});
 assert.equal(await f.deliver(update),200);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_RESEND);
 assert.equal(f.model.routes.length,0);assert.equal(f.model.extractions.length,0);assert.equal(f.objects.size,0);assert.equal(f.count('message'),0);
});

const forget=async()=>{
 const {conversationStore}=await import('../lib/oron/conversations.ts');
 const store=conversationStore(environment.DB);
 await store.remove('owner',(await store.defaultConversation('owner')).id);
};

test('a forget after a failure before the turn committed retires the pending photo: a retry or drain reads nothing',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const {drainTelegram}=await import('../lib/oron/telegram.ts');
 // The file read fails and the recovery notice is definitely rejected, so the captioned photo stays pending.
 f.telegram.getFileFails=true;f.telegram.rejectSends=1;
 const update=f.photo('forgotten',{caption:SCHEDULE});
 assert.equal(await f.deliver(update),503);
 assert.equal(f.status(update.update_id),'pending');assert.equal(typeof f.payload(update.update_id),'string');
 // A second photo that failed before its turn, left for the drain.
 const drained=f.photo('forgottendrain',{caption:SCHEDULE});
 f.sqlite.prepare('INSERT INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').run(drained.update_id,'pending',JSON.stringify(drained),NOW);
 const plain=f.text('Schedule something');
 f.sqlite.prepare('INSERT INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').run(plain.update_id,'done',JSON.stringify(plain),NOW);
 await forget();
 for(const item of [update,drained]){assert.equal(f.status(item.update_id),'failed','a dedupe tombstone stays');assert.equal(f.payload(item.update_id),null,'with no payload');}
 assert.equal(typeof f.payload(plain.update_id),'string','updates without media are untouched');
 assert.equal(f.refs().length,0);
 f.telegram.getFileFails=false;
 const reads=f.telegram.getFile,downloads=f.telegram.downloads,sent=f.telegram.sent.length;
 assert.equal(await f.deliver(update),200);
 await drainTelegram();
 assert.equal(f.telegram.getFile,reads);assert.equal(f.telegram.downloads,downloads);
 assert.equal(f.model.routes.length,0);assert.equal(f.model.extractions.length,0);assert.equal(f.objects.size,0);
 assert.equal(f.refs().length,0,'the old photo is not stamped with the new privacy revision');
 assert.equal(f.telegram.sent.length,sent);assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});

test('a forget while the attachment is being stored makes no model call and removes that upload',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.storage.onPut=forget;
 const update=f.photo('midstore',{caption:SCHEDULE});
 assert.equal(await f.deliver(update),200);
 assert.equal(f.model.routes.length,0);assert.equal(f.model.extractions.length,0);
 assert.equal(f.objects.size,0,'the upload stored during the forget is removed');
 assert.equal(f.count('action'),0);assert.equal(f.refs().length,0);assert.equal(f.payload(update.update_id),null);
 assert.doesNotMatch(f.telegram.sent.map(item=>item.text).join('\n'),/Check the event details/);
});

test('an older eligible image never stands in for a newer image that is still arriving',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const older=f.photo('olderA');
 await f.deliver(older);
 const newer=f.photo('newerB'),command=f.text(SCHEDULE);
 f.sqlite.prepare('INSERT INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').run(newer.update_id,'processing',JSON.stringify(newer),NOW);
 assert.equal(await f.deliver(command),200);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_ARRIVING);
 assert.equal(f.telegram.getFile,0);assert.equal(f.telegram.downloads,0);
 assert.equal(f.model.routes.length,0);assert.equal(f.model.extractions.length,0);assert.equal(f.objects.size,0);
 assert.equal(f.refs().every(ref=>ref.claimedBy===null),true,'image A is not claimed');
 // The owner disambiguates with an explicit reply.
 assert.equal(await f.deliver(f.replyTo(older,SCHEDULE)),200);
 assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/jpeg;base64,'+base64(jpeg('olderA'))]]);
});

test('requests that point at the image adopt it; a compound booking and calendar instruction is still a booking request',()=>{
 for(const phrase of [SCHEDULE,'Schedule this event','Schedule this one','Add this to my calendar'])assert.equal(images.adoptsRecentImage(phrase),true,phrase);
 for(const phrase of ['Schedule a call with Ada tomorrow','/schedule this'])assert.equal(images.adoptsRecentImage(phrase),false,phrase);
 for(const phrase of ['Book a meeting with Ada and Ben on my calendar','Book this class to my calendar'])assert.equal(calendar.attachmentBookingIntent(phrase),'calendar_copy',phrase);
 for(const phrase of ['Reserve the court and put it on my calendar','Book this class, then add it to my calendar','Book this class and create an event on my calendar','Register me for the seminar and also make a calendar entry in my calendar'])assert.equal(calendar.attachmentBookingIntent(phrase),'external_booking',phrase);
});

test('a forget between the processing claim and the reference insert leaves no reference, for a captionless or captioned photo',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 for(const caption of [undefined,SCHEDULE]){
  f.storage.onRefInsert=forget;
  const update=f.photo('interleaved'+(caption?'caption':''),caption?{caption}:{});
  assert.equal(await f.deliver(update),200);
  assert.equal(f.refs().length,0,'the forgotten image is not registered at the new revision');
  assert.equal(f.status(update.update_id),'failed','the tombstone the forget wrote is not advanced');assert.equal(f.payload(update.update_id),null);
  // Neither a redelivery nor a later request can reach it.
  assert.equal(await f.deliver(update),200);
  assert.equal(await f.deliver(f.replyTo(update,SCHEDULE)),200);
  assert.equal(f.refs().length,0);
  assert.equal(f.telegram.getFile,0);assert.equal(f.telegram.downloads,0);
  assert.equal(f.model.routes.length,0);assert.equal(f.model.extractions.length,0);assert.equal(f.objects.size,0);assert.equal(f.count('action'),0);
 }
});

test('an unlink while the attachment is being stored removes that upload',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.storage.onPut=async()=>{f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({}),'settings:owner');};
 const update=f.photo('unlinked',{caption:SCHEDULE});
 assert.equal(await f.deliver(update),200);
 assert.equal(f.objects.size,0);assert.equal(f.model.extractions.length,0);assert.equal(f.model.routes.length,0);
 assert.equal(f.status(update.update_id),'done');
});


for(const newerCount of [0,1,19,20,21,24,40]){
 test(`an exact Telegram image reply keeps its retained target behind ${newerCount} uploads`,async t=>{
  const context=t as unknown as Context,f=fixture(context);await f.link();
  const named=f.photo('retained-target');
  assert.equal(await f.deliver(named),200);
  for(let i=1;i<=newerCount;i++){
   context.mock.timers.setTime(NOW+i*100);
   assert.equal(await f.deliver(f.photo('newer-'+i)),200);
  }
  assert.equal(f.refs().length,newerCount+1);
  assert.equal(await f.deliver(f.replyTo(named,SCHEDULE)),200);
  assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/jpeg;base64,'+base64(jpeg('retained-target'))]]);
  assert.match(f.lastSent(),/Check the event details from your upload/);
  assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
  f.assertPrivate();
 });
}

test('ineligible newer Telegram images cannot hide an eligible alternative from implicit selection',async t=>{
 const context=t as unknown as Context,f=fixture(context);await f.link();
 assert.equal(await f.deliver(f.photo('earlier-eligible')),200);
 for(let i=1;i<=24;i++){
  context.mock.timers.setTime(NOW+i*100);
  assert.equal(await f.deliver(f.photo('forward-'+i,{forward_origin:{type:'hidden_user',sender_user_name:'Fixture',date:Math.floor(Date.now()/1000)}})),200);
 }
 context.mock.timers.setTime(NOW+2500);
 assert.equal(await f.deliver(f.photo('later-eligible')),200);
 assert.equal(f.refs().length,26);
 assert.equal(await f.deliver(f.text(SCHEDULE)),200);
 assert.equal(f.lastSent(),images.TELEGRAM_IMAGE_WHICH);
 assert.equal(f.telegram.getFile,0);assert.equal(f.model.extractions.length,0);
 assert.equal(f.refs().filter(ref=>ref.claimedBy!==null).length,0);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
 f.assertPrivate();
});

test('a delayed older Telegram image cleanup preserves references from the newly linked chat',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const wasLinked=f.photo('previous-chat');
 assert.equal(await f.deliver(wasLinked),200);
 const stale=f.photo('stale-cleanup');
 const newChat={chat:f.chatOf(7002),from:f.from(9002)};
 const fresh=f.photo('freshly-linked',newChat);
 f.storage.onRefPurge=async()=>{
  await f.link(7002,9002);
  assert.equal(await f.deliver(fresh),200);
  assert.deepEqual(f.refs().map(ref=>ref.fileId),['fileid_freshly-linked']);
 };
 assert.equal(await f.deliver(stale),200);
 assert.deepEqual(f.refs().map(ref=>ref.fileId),['fileid_freshly-linked']);
 assert.equal(await f.deliver(f.text(SCHEDULE,{...newChat,reply_to_message:fresh.message})),200);
 assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/jpeg;base64,'+base64(jpeg('freshly-linked'))]]);
 assert.equal(f.google.writes,0);
 f.assertPrivate();
});


test('implicit Telegram selection ignores malformed retained timestamps and non-boolean flags',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const valid=f.photo('valid-typed-reference');
 await f.deliver(valid);
 const corruptions:Array<(data:Data)=>void>=[
  data=>{data.implicit=1;},
  data=>{data.implicitUntil='invalid time';},
  data=>{data.expiresAt='invalid time';},
  data=>{delete data.claimedBy;},
 ];
 for(const [i,corrupt] of corruptions.entries()){
  const upload=f.photo('malformed-'+i);
  await f.deliver(upload);
  const id='tgimg:'+CHAT+':'+upload.message.message_id;
  const row=f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(id) as {data:string};
  const data=JSON.parse(row.data);
  corrupt(data);
  f.sqlite.prepare("UPDATE records SET data=? WHERE id=? AND kind='telegram-image-ref'").run(JSON.stringify(data),id);
 }
 await f.deliver(f.text(SCHEDULE));
 assert.deepEqual(f.model.extractions.map(item=>item.images),[['data:image/jpeg;base64,'+base64(jpeg('valid-typed-reference'))]]);
 assert.equal(f.telegram.getFile,1);assert.equal(f.google.writes,0);
 assert.equal(f.refs().filter(ref=>ref.claimedBy!==null&&ref.claimedBy!==undefined).length,1);
 // The shared fixture assertion checks the shape of ordinary newly written rows.
 f.sqlite.prepare("DELETE FROM records WHERE kind='telegram-image-ref' AND json_extract(data,'$.fileId') LIKE 'fileid_malformed-%'").run();
 f.assertPrivate();
});


for(const timing of ['before provider delete','while provider delete is in flight'] as const){
 test(`Telegram disconnect preserves a newer link and retained image ${timing}`,async t=>{
  const f=fixture(t as unknown as Context);await f.link();
  f.telegram.webhookUrl='https://synthetic.example/relay';
  const updatePair=async()=>{
   await f.link(7002,9002);
   assert.equal(await f.deliver(f.photo('fresh-disconnect-ref',{chat:f.chatOf(7002),from:f.from(9002)})),200);
   assert.deepEqual(f.refs().map(ref=>ref.chatId),['7002']);
  };
  if(timing==='before provider delete')f.telegram.beforeWebhookInfo=updatePair;
  else f.telegram.beforeWebhookDelete=updatePair;
  await assert.rejects(disconnectBot('owner'),error=>error instanceof Error&&'status' in error&&error.status===409);
  const row=f.sqlite.prepare("SELECT value FROM keys WHERE key='settings:owner'").get() as {value:string};
  assert.equal(JSON.parse(row.value).telegramChatId,'7002');
  assert.deepEqual(f.refs().map(ref=>ref.chatId),['7002']);
  assert.equal(f.telegram.deletedWebhooks,Number(timing==='while provider delete is in flight'));
 });
}

test('Telegram disconnect leaves an unrelated settings edit made while remote removal is in flight',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.telegram.webhookUrl='https://synthetic.example/relay';
 f.telegram.beforeWebhookDelete=async()=>{
  f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.timeZone',?) WHERE key='settings:owner'").run('Pacific/Auckland');
 };
 await disconnectBot('owner');
 const {value}=f.sqlite.prepare("SELECT value FROM keys WHERE key='settings:owner'").get() as {value:string};
 assert.equal(JSON.parse(value).telegramChatId,undefined);
 assert.equal(JSON.parse(value).timeZone,'Pacific/Auckland');
 assert.equal(f.telegram.deletedWebhooks,1);
});

/**
 * Bounded state exploration for the original image-to-booking failure. Each
 * row runs through the signed webhook fixture. It varies the two ownership
 * fences, a duplicate delivery, privacy erasure, expiry and exact reply
 * selection. A valid terminal reply may reach one image extraction, while a
 * re-paired, forgotten or expired photo must reach none.
 */
for(const relink of [false,true])for(const forgetAfter of [false,true])for(const expire of [false,true])for(const exactReply of [false,true])
 test(`generated media provenance relink=${relink} forget=${forgetAfter} expire=${expire} reply=${exactReply}`,async t=>{
  const context=t as unknown as Context,f=fixture(context);await f.link();
  let pair={chat:CHAT,user:USER};
  const messageExtra=(target:{chat:number;user:number})=>({chat:f.chatOf(target.chat),from:f.from(target.user)});
  const reply=(image:Data,target:{chat:number;user:number})=>f.text(SCHEDULE,{...messageExtra(target),reply_to_message:image.message});
  const initialLabel='generated-initial-'+Number(relink)+Number(forgetAfter)+Number(expire)+Number(exactReply);
  const initial=f.photo(initialLabel);
  assert.equal(await f.deliver(initial),200);
  assert.equal(await f.deliver(initial),200,'redelivery keeps one reference');
  assert.equal(f.refs().length,1);
  let chosen=initial,chosenLabel=initialLabel;
  if(relink){
   pair={chat:7002,user:9002};await f.link(pair.chat,pair.user);
   const beforeRetry=f.refs().map(ref=>ref.fileId);
   assert.equal(await f.deliver(initial),200,'the former-pair update remains a tombstone after re-link');
   assert.deepEqual(f.refs().map(ref=>ref.fileId),beforeRetry);
   const replacementLabel='generated-relinked-'+Number(forgetAfter)+Number(expire)+Number(exactReply);
   const replacement=f.photo(replacementLabel,messageExtra(pair));
   assert.equal(await f.deliver(replacement),200);
   chosen=replacement;chosenLabel=replacementLabel;
   assert.deepEqual(f.refs().map(ref=>ref.chatId),[String(pair.chat)],'new media purges the old owner pair');
  }
  if(forgetAfter){
   const {conversationStore}=await import('../lib/oron/conversations.ts');
   const store=conversationStore(environment.DB),conversation=await store.defaultConversation('owner');
   await store.remove('owner',conversation.id);
   assert.equal(f.refs().length,0,'privacy erasure retires all retained media');
   await f.link(pair.chat,pair.user);
   assert.equal(await f.deliver(initial),200,'a forgotten update remains a tombstone');
   const recoveryLabel='generated-recovery-'+Number(relink)+Number(expire)+Number(exactReply);
   const recovery=f.photo(recoveryLabel,messageExtra(pair));
   assert.equal(await f.deliver(recovery),200);
   chosen=recovery;chosenLabel=recoveryLabel;
  }
  if(expire)context.mock.timers.setTime(NOW+images.TELEGRAM_IMAGE_LIMITS.retentionMs+1);
  const before=f.model.extractions.length;
  if(expire&&!exactReply)f.model.decisions.push(clarify('Which event should I schedule?'));
  const request=exactReply?reply(chosen,pair):f.text(SCHEDULE,messageExtra(pair));
  assert.equal(await f.deliver(request),200);
  const afterFirst=f.model.extractions.length;
  assert.equal(await f.deliver(request),200,'follow-up redelivery is a terminal replay');
  assert.equal(f.model.extractions.length,afterFirst);
  const usable=!expire;
  assert.equal(f.model.extractions.length-before,usable?1:0);
  if(usable)assert.deepEqual(f.model.extractions.at(-1)!.images,['data:image/jpeg;base64,'+base64(jpeg(chosenLabel))]);
  assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
  const refIds=f.refs().map(ref=>ref.fileId);
  assert.equal(new Set(refIds).size,refIds.length,'one retained identity per message');
  f.assertPrivate();
 });

test('Telegram disconnect detects a fresh pairing of the same actor through the signed start command',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 f.telegram.webhookUrl='https://synthetic.example/relay';
 f.telegram.beforeWebhookInfo=async()=>{
  f.sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('telegram-link',JSON.stringify({owner:'owner',code:'synthetic-relink',expiresAt:NOW+60_000}),NOW);
  assert.equal(await f.deliver(f.text('/start synthetic-relink')),200);
  assert.equal(f.sqlite.prepare("SELECT value FROM keys WHERE key='telegram-link'").get(),undefined,'the real pairing command consumed its code');
 };
 await assert.rejects(disconnectBot('owner'),error=>error instanceof Error&&'status' in error&&error.status===409);
 const {value}=f.sqlite.prepare("SELECT value FROM keys WHERE key='settings:owner'").get() as {value:string};
 assert.equal(JSON.parse(value).telegramChatId,String(CHAT));
 assert.equal(f.telegram.deletedWebhooks,0);
});


test('Telegram leaves the exact active connection unchanged if the remote disconnect response is lost',async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 assert.equal(await f.deliver(f.photo('remote-disconnect-uncertain')),200);
 f.telegram.webhookUrl='https://synthetic.example/relay';
 f.telegram.beforeWebhookDelete=async()=>{throw new TypeError('fixture lost the remote response');};
 const exact=()=>f.sqlite.prepare("SELECT value FROM keys WHERE key='settings:owner'").get();
 const before=exact();
 await assert.rejects(disconnectBot('owner'));
 assert.deepEqual(exact(),before);
 assert.equal(f.refs().length,1);
 assert.equal(f.telegram.deletedWebhooks,1);
 assert.equal(f.google.writes,0);
});

test('joint event names, quoted verbs and URL parameters stay distinct from a second provider instruction',()=>{
 const prior:import('../lib/oron/attachment-calendar').AttachmentEventReview={
  request:SCHEDULE,corrections:[],attachmentIds:['one'],sourceIndexes:[0],expiresAt:Date.now()+60000,
  payload:null,question:calendar.SLOT_INTENT_QUESTION,bookingIntent:'unresolved',
 };
 for(const separator of ['and','&','+','then',',',';','—']){
  for(const directive of ['reserve it','book it','register me','sign me up','buy tickets','join the waitlist','RSVP']){
   for(const intro of ['','please ','also ']){
    const text='Add this '+separator+' '+intro+directive+' on my calendar';
    assert.equal(calendar.attachmentBookingIntent(text),'external_booking',text);
    assert.ok(calendar.retainUnresolvedAttachmentReview(prior,[text]),text);
   }
  }
 }
 for(const text of ['Add the talk with Ada & Ben to my calendar','Add “Meet & Register” to my calendar',
  'Add the arts & sign language seminar to my calendar','Add the reading and book club to my calendar']){
  assert.equal(calendar.attachmentBookingIntent(text),'calendar_copy',text);
  assert.equal(calendar.retainUnresolvedAttachmentReview(prior,[text]),null,text);
 }
 assert.equal(calendar.requestsAttachmentEvent('Add the seminar to my calendar https://example.org/event?id=1&register=1'),true);
});

test('person plus provider destination remains separate from calendar event titles',()=>{
 for(const who of ['my name','me','us','our names']){
  for(const place of ['standby list','class roster','guest register','reserve list','priority queue','enrolment roll']){
   const phrase='Add '+who+' to the '+place+' and the workshop to my calendar';
   assert.equal(calendar.attachmentBookingIntent(phrase),'external_booking',phrase);
  }
 }
 for(const title of ['Class Roster Review','Guest Register Workshop','Reserve List Discussion','Priority Queue Seminar']){
  assert.equal(calendar.attachmentBookingIntent('Add '+title+' to my calendar'),'calendar_copy',title);
 }
});

for(const offersBooking of [false,true])test('two dated sessions preserve the distinction between a timetable and an offered slot '+offersBooking,async t=>{
 const f=fixture(t as unknown as Context);await f.link();
 const selected={...EVENT,offersBooking,start:'2026-12-15T14:00:00+00:00',end:'2026-12-15T15:00:00+00:00'};
 const clarification='Which session, 10 December at 09:00 or 15 December at 14:00?';
 f.model.events.push({...selected,start:null,end:null,clarification},selected);
 await f.deliver(f.photo('timetable',{caption:SCHEDULE}));
 if(offersBooking)assert.match(f.lastSent(),/Nothing is booked/);
 else assert.ok(f.lastSent().includes(clarification));
 await f.deliver(f.text('Calendar detail: The afternoon session on Tuesday 15 December at 2 pm London time'));
 if(offersBooking)assert.match(f.lastSent(),/Nothing is booked/);
 else assert.match(f.lastSent(),/15 Dec.*2pm to 3pm/);
 assert.equal(f.model.extractions.length,offersBooking?1:2);
 assert.equal(f.count('action'),0);assert.equal(f.google.writes,0);
});
