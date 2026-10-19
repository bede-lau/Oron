import {db,keyGet,keySet,settings,saveSettings,seal,unseal,runtime,type Data} from './store';
import {ask} from './agent';
import {renderTelegramReply,splitTelegram} from './format';
import {HttpError,constantTimeEqual,jsonBody} from './auth';
import {conversationStore} from './conversations';
import {executeTurn,turnAskOptions,turnFingerprint,TURN_LIMITS,type TurnOutcome} from './turns';
export class TelegramDeliveryError extends HttpError {uncertain:boolean;constructor(uncertain:boolean){super(502,'Telegram could not complete delivery.');this.uncertain=uncertain;}}
class TelegramRequestError extends HttpError {telegramStatus:number;constructor(telegramStatus:number){super(502,'Telegram could not complete that request. Check the bot token and connection.');this.telegramStatus=telegramStatus;}}
type NetworkErrorDetails={name?:unknown;code?:unknown;message?:unknown;cause?:unknown};
/** Only fixed categories and explicitly allowed metadata may cross the private transport boundary. */
function safeNetworkFailure(error:unknown){
 const value=error&&typeof error==='object'?error as NetworkErrorDetails:{};
 const cause=value.cause&&typeof value.cause==='object'?value.cause as NetworkErrorDetails:{};
 const names=new Set(['AbortError','TimeoutError','TypeError','SecurityError','Error']);
 const name=[value.name,cause.name].find((item):item is string=>typeof item==='string'&&names.has(item));
 const groups={
  dns:['ENOTFOUND','EAI_AGAIN','EAI_FAIL','EAI_NONAME'],
  tls:['CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE','ERR_TLS_CERT_ALTNAME_INVALID','ERR_SSL_PROTOCOL_ERROR','ERR_SSL_WRONG_VERSION_NUMBER','ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION','ERR_SSL_CERTIFICATE_VERIFY_FAILED'],
  timeout:['ETIMEDOUT','ESOCKETTIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT'],
  connection:['ECONNREFUSED','ECONNRESET','ECONNABORTED','EHOSTUNREACH','ENETUNREACH','EPIPE','UND_ERR_SOCKET'],
  security:['ERR_ACCESS_DENIED','ERR_NETWORK_ACCESS_DENIED'],
  redirect:['ERR_TOO_MANY_REDIRECTS'],
 };
 const code=[value.code,cause.code].find((item):item is string=>typeof item==='string'&&Object.values(groups).some(group=>group.includes(item)));
 // Exception text can contain the full credential-bearing URL. Inspect a bounded prefix, never return it.
 const hints=[value.message,cause.message].filter((item):item is string=>typeof item==='string').map(item=>item.slice(0,1024)).join(' ');
 let detail='';
 if(code&&groups.dns.includes(code)||/\b(dns|name resolution|host not found|name or service not known)\b/i.test(hints))detail='DNS resolution failed. Retry later or check the hosting network.';
 else if(code&&groups.tls.includes(code)||/\b(tls|ssl|certificate|handshake)\b/i.test(hints))detail='The secure connection failed. Check the hosting network TLS connection.';
 else if(/AbortSignal\.timeout.*(?:not a function|unsupported)/i.test(hints))detail='The hosting runtime does not support the request timeout API.';
 else if(name==='TimeoutError'||code&&groups.timeout.includes(code)||/\b(timed out|timeout)\b/i.test(hints))detail='The network request timed out. Retry later.';
 else if(name==='AbortError')detail='The network request was aborted. Retry later.';
 else if(code&&groups.redirect.includes(code)||/\bredirect\b/i.test(hints))detail='The request redirect handling failed. Check hosting support.';
 else if(name==='SecurityError'||code&&groups.security.includes(code)||/\b(disallowed|forbidden|blocked|not permitted)\b/i.test(hints))detail='The hosting network denied this request. Check outbound access.';
 else if(code&&groups.connection.includes(code)||/\b(network connection lost|connection reset|connection refused|socket closed|network unreachable)\b/i.test(hints))detail='The network connection failed. Retry later or check hosting outbound access.';
 const metadata=[name,code].filter(Boolean).join(' / ');
 return 'Telegram could not be reached.'+(detail?' '+detail:'')+(metadata?' ['+metadata+']':'');
}
async function call(token:string,method:string,payload:Data={}){
 let response:Response;
 try{response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),redirect:'manual',signal:AbortSignal.timeout(15000)});}catch(error){if(method==='sendMessage')throw new TelegramDeliveryError(true);throw new HttpError(502,safeNetworkFailure(error));}
 // Never follow a credential-bearing URL. A redirect cannot confirm whether a send completed.
 if(response.status>=300&&response.status<400){if(method==='sendMessage')throw new TelegramDeliveryError(true);throw new HttpError(502,'Telegram returned an unexpected redirect. No redirected request was sent.');}
 let data:Data;try{data=await response.json() as Data;}catch{if(method==='sendMessage')throw new TelegramDeliveryError(true);throw new HttpError(502,'Telegram returned an unreadable response.');}
 if(!response.ok||!data.ok){if(method==='sendMessage')throw new TelegramDeliveryError(false);const status=Number.isInteger(data.error_code)?data.error_code:response.status;throw new TelegramRequestError(status);}return data.result;
}
async function resolveToken(owner:string,currentSettings?:Data){
 const s=currentSettings??await settings(owner);
 const token=s.telegramToken?await unseal(s.telegramToken,owner):runtime().TELEGRAM_BOT_TOKEN||'';
 if(!token)throw new HttpError(409,'Add a Telegram bot token first.');
 return token;
}
async function deleteWebhookForToken(token:string){
 const info=await call(token,'getWebhookInfo') as Data;
 if(typeof info.url==='string'&&info.url)return call(token,'deleteWebhook',{drop_pending_updates:false});
 return null;
}
/** Remove Telegram's remote callback before the local credentials are replaced or removed. */
export async function removeWebhook(owner:string){return deleteWebhookForToken(await resolveToken(owner));}
export async function disconnectBot(owner:string){
 const saved=await settings(owner);
 if(saved.telegramToken||runtime().TELEGRAM_BOT_TOKEN)await removeWebhook(owner);
 for(const key of ['telegramToken','telegramChatId','telegramUserId','telegramTransport','telegramWebhookUrl'])delete saved[key];
 await saveSettings(owner,saved);
}
function configuredWebhookUrl(required=false){
 const raw=runtime().TELEGRAM_WEBHOOK_URL?.trim()||'';
 const secret=runtime().TELEGRAM_WEBHOOK_SECRET||'';
 if(!raw||!secret){if(required)throw new HttpError(503,'Instant Telegram replies need the relay configuration.');return null;}
 let url:URL;try{url=new URL(raw);}catch{if(required)throw new HttpError(503,'Instant Telegram replies need a valid relay URL.');return null;}
 if(url.protocol!=='https:'||!url.hostname.endsWith('.chatgpt.site')||url.hostname==='chatgpt.site'||url.port||url.username||url.password||url.pathname!=='/api/telegram/webhook'||url.search||url.hash){if(required)throw new HttpError(503,'Instant Telegram replies need a valid relay URL.');return null;}
 return url.href;
}
export function webhookRelayAvailable(){return !!configuredWebhookUrl()&&(runtime().TELEGRAM_WEBHOOK_SECRET||'').length>=16;}
function isTelegramUpdate(value:unknown):value is Data{
 return !!value&&typeof value==='object'&&Number.isSafeInteger((value as Data).update_id);
}
function monotonicNow(){try{return performance.now();}catch{return Date.now();}}
function elapsedMs(start:number,end:number){const elapsed=end-start;return Number.isFinite(elapsed)&&elapsed>=0?Math.round(elapsed*10)/10:0;}
function messageAgeAtDeliveryMs(messageDate:unknown,deliveredAt:number):number|undefined{
 if(!Number.isSafeInteger(messageDate)||Number(messageDate)<946684800)return undefined;
 const dateMs=Number(messageDate)*1000;const age=deliveredAt-dateMs;
 if(!Number.isSafeInteger(dateMs)||age<0||age>30*24*60*60*1000)return undefined;
 return Math.round(age/1000)*1000;
}
function reportTelegramPerformance(values:{receiveMs:number;claimMs:number;askMs:number;sendMs:number;totalMs:number;messageAgeAtDeliveryMs?:number}){
 try{console.info('oron.telegram.performance',JSON.stringify(values));}catch{/* Telemetry never changes delivery behaviour. */}
}
function webhookSummary(info:Data,expected:string){
 const registered=typeof info.url==='string'&&info.url.length>0;
 return {
  configured: true,
  active: info.url===expected,
  registered,
  pendingUpdates: typeof info.pending_update_count==='number'&&Number.isSafeInteger(info.pending_update_count)?Math.max(0,info.pending_update_count):0,
 };
}
export async function saveBot(owner:string,token:string){
 if(!/^\d{5,15}:[A-Za-z0-9_-]{20,100}$/.test(token))throw new HttpError(400,'Enter the full BotFather token.');
 const bot=await call(token,'getMe');const s=await settings(owner);
 const previous=s.telegramToken?await unseal(s.telegramToken,owner):runtime().TELEGRAM_BOT_TOKEN||'';
 if(previous)try{await deleteWebhookForToken(previous);}catch(error){
  // A BotFather rotation can revoke the old token before this replacement reaches us.
  // Its webhook cannot be removed, but a known 401 must not block saving the valid new token.
  if(!(error instanceof TelegramRequestError&&error.telegramStatus===401))throw error;
 }
 delete s.telegramTransport;delete s.telegramWebhookUrl;
 await saveSettings(owner,{...s,telegramToken:await seal(token,owner),telegramUsername:bot.username,telegramChatId:null,telegramUserId:null});return {username:bot.username};
}
/** Checks the saved bot token without reading or processing pending updates. */
export async function checkBotConnection(owner:string){
 const s=await settings(owner);const token=await resolveToken(owner,s);const bot=await call(token,'getMe') as Data;
 if(!s.telegramUsername&&bot.username)await saveSettings(owner,{...s,telegramUsername:bot.username});
 return {linked:!!s.telegramChatId,username:s.telegramUsername||bot.username||null,tokenSource:s.telegramToken?'settings':'runtime'};
}
export async function linkBot(owner:string){
 const s=await settings(owner);const token=await resolveToken(owner,s);const bot=await call(token,'getMe') as Data;
 if(bot.username&&!s.telegramUsername)await saveSettings(owner,{...s,telegramUsername:bot.username});
 const code=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
 const expiresAt=Date.now()+10*60*1000;await keySet('telegram-link',JSON.stringify({owner,code,expiresAt}));return {code,username:s.telegramUsername||bot.username,expiresAt};
}
export async function sendReply(owner:string,reply:unknown){
 const s=await settings(owner);if(!s.telegramChatId)throw new HttpError(409,'Link your Telegram account first.');const token=await resolveToken(owner,s);
 let sent=0;for(const part of splitTelegram(renderTelegramReply(reply))){try{await call(token,'sendMessage',{chat_id:s.telegramChatId,text:part.text,entities:part.entities,link_preview_options:{is_disabled:true}});sent++;}catch(error){if(error instanceof TelegramDeliveryError&&sent>0)throw new TelegramDeliveryError(true);throw error;}}
}
export async function sendPlainText(owner:string,text:string){
 const s=await settings(owner);if(!s.telegramChatId)throw new HttpError(409,'Link your Telegram account first.');const token=await resolveToken(owner,s);
 const safe=text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,' ').trim().slice(0,12000);
 if(!safe)throw new TypeError('Telegram message is empty.');
 let sent=0;for(const part of splitTelegram({text:safe,entities:[]})){try{await call(token,'sendMessage',{chat_id:s.telegramChatId,text:part.text,link_preview_options:{is_disabled:true}});sent++;}catch(error){if(error instanceof TelegramDeliveryError&&sent>0)throw new TelegramDeliveryError(true);throw error;}}
}
export async function ensureDeliveryReady(owner:string){
 const s=await settings(owner);if(!s.telegramChatId)throw new HttpError(409,'Link your Telegram account first.');
 const token=await resolveToken(owner,s);await call(token,'getMe');return true;
}
type HandleUpdateOptions={waitUntil?:(promise:Promise<unknown>)=>void};
class TelegramTurnState extends Error {busy:boolean;constructor(busy:boolean){super(busy?'Conversation busy.':'Turn outcome unavailable.');this.busy=busy;}}
function telegramTurnReply(outcome:TurnOutcome<{reply:unknown}>){
 if(outcome.kind==='completed')return outcome.result.reply;
 if(outcome.kind==='replayed')return outcome.receipt.reply;
 if(outcome.kind==='queued'||outcome.kind==='pending')throw new TelegramTurnState(true);
 // A cancelled (deleted chat) or expired queue position is terminal: never re-run or reorder it.
 if(outcome.kind==='failed')throw outcome.errorCode==='queue_expired'||outcome.errorCode==='conversation_deleted'?new TelegramTurnState(false):new HttpError(503,'The earlier attempt did not complete.');
 throw new TelegramTurnState(false);
}
export async function handleUpdate(update:unknown,options:HandleUpdateOptions={}){
 const receivedAt=monotonicNow();
 if(!isTelegramUpdate(update))return;
 const owner=await keyGet('owner');if(!owner)return;
 const message=update.message;
 if(!message?.from?.id||message.from.is_bot||message.chat?.type!=='private'||typeof message.text!=='string')return;
 let receiveMs=0,claimMs=0,askMs=0,sendMs=0,deliveredAt:number|undefined,deliveredReply=false;
 await enqueueUpdate(update);
 receiveMs=elapsedMs(receivedAt,monotonicNow());
 const claimId=crypto.randomUUID();
 const claimStarted=monotonicNow();
 const claim=await db().prepare('UPDATE telegram_updates SET status=?,reply=?,attempts=attempts+1,updated_at=? WHERE id=? AND attempts<3 AND (status=? OR (status=? AND updated_at<?))').bind('processing',claimId,Date.now(),update.update_id,'pending','processing',Date.now()-180000).run();if(!claim.meta.changes)return;
 claimMs=elapsedMs(claimStarted,monotonicNow());
 let deliveryStarted=false;
 const beginDelivery=async(reply:string)=>!!(await db().prepare('UPDATE telegram_updates SET reply=?,status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind(reply,'sending',Date.now(),update.update_id,'processing',claimId).run()).meta.changes;
 try{
  const s=await settings(owner);const token=await resolveToken(owner,s);
  if(message.text.startsWith('/start ')){
   const raw=await keyGet('telegram-link');const link=raw?JSON.parse(raw):null;
  if(link&&link.owner===owner&&link.expiresAt>Date.now()&&constantTimeEqual(message.text.slice(7).trim(),link.code)){
    const consumed=await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind('telegram-link',raw).run();
    if(consumed.meta.changes){await saveSettings(owner,{...s,telegramChatId:String(message.chat.id),telegramUserId:String(message.from.id)});if(!await beginDelivery('link acknowledgement'))return;deliveryStarted=true;await call(token,'sendMessage',{chat_id:message.chat.id,text:'Oron is linked. Ask a question, scout an item, or send /brief.'});}
   }
  }else if(String(message.chat.id)===s.telegramChatId&&String(message.from.id)===s.telegramUserId){
   if(message.text==='/start'||message.text==='/help'){if(!await beginDelivery('help response'))return;deliveryStarted=true;await call(token,'sendMessage',{chat_id:message.chat.id,text:'Ask anything, send /brief, or open Oron to edit memory and review drafts. Shopping is scouting only.'});}
   else{const prompt=message.text==='/brief'?'Give me my morning brief from my saved sources: priorities, useful updates and outstanding decisions.':message.text;const askOptions=options.waitUntil?{waitUntil:(promise:Promise<unknown>)=>options.waitUntil!(promise)}:{};const askStarted=monotonicNow();
    // One durable turn per bot update: a committed answer is replayed from its
    // saved receipt (after a crash or a definite send rejection), never regenerated.
    const conversation=await conversationStore(db()).defaultConversation(owner);
    const outcome=await executeTurn({owner,conversationId:conversation.id,key:`telegram:${token.split(':')[0]}:${update.update_id}`,requestHash:await turnFingerprint({owner,conversationId:conversation.id,channel:'telegram',prompt}),channel:'telegram',retryFailed:true,waitMs:TURN_LIMITS.backgroundWaitMs},turn=>ask(owner,prompt,false,undefined,conversation.id,turnAskOptions(owner,turn,askOptions)));
    const reply=telegramTurnReply(outcome);askMs=elapsedMs(askStarted,monotonicNow());
    if(!await beginDelivery(JSON.stringify(reply)))return;
    // Once sending begins, an ambiguous transport result is never automatically replayed.
    deliveryStarted=true;
    const sendStarted=monotonicNow();await sendReply(owner,reply);sendMs=elapsedMs(sendStarted,monotonicNow());deliveredAt=Date.now();deliveredReply=true;}
  }
  await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=?').bind('done',Date.now(),update.update_id).run();
  if(deliveredReply&&deliveredAt!==undefined){
   const messageAge=messageAgeAtDeliveryMs(message.date,deliveredAt);
   reportTelegramPerformance({receiveMs,claimMs,askMs,sendMs,totalMs:elapsedMs(receivedAt,monotonicNow()),...(messageAge===undefined?{}:{messageAgeAtDeliveryMs:messageAge})});
  }
 }catch(error){
  if(!deliveryStarted&&error instanceof TelegramTurnState){
   // Busy: another turn holds the conversation; retry later without spending an attempt.
   // Terminal: the outcome is unconfirmed or no longer disclosable; never regenerate.
   await db().prepare(`UPDATE telegram_updates SET status=?,attempts=${error.busy?'MAX(attempts-1,0)':'attempts'},updated_at=? WHERE id=? AND status=? AND reply=?`).bind(error.busy?'pending':'failed',Date.now(),update.update_id,'processing',claimId).run();
  }
  else if(deliveryStarted){
   const uncertain=!(error instanceof TelegramDeliveryError)||error.uncertain;
   const current=await db().prepare('SELECT attempts FROM telegram_updates WHERE id=? AND status=?').bind(update.update_id,'sending').first<{attempts:number}>();
   const nextStatus=uncertain?'uncertain':(current?.attempts||0)>=3?'failed':'pending';
   await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=? AND status=?').bind(nextStatus,Date.now(),update.update_id,'sending').run();
  }
  else{
   const current=await db().prepare('SELECT attempts FROM telegram_updates WHERE id=? AND status=? AND reply=?').bind(update.update_id,'processing',claimId).first<{attempts:number}>();
   const status=(current?.attempts||0)>=3?'failed':'pending';
   await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind(status,Date.now(),update.update_id,'processing',claimId).run();
  }
 }
}
export async function pollBot(owner:string){
 const token=await resolveToken(owner);const info=await call(token,'getWebhookInfo');if(info.url)throw new HttpError(409,'The bot is using a webhook. Disable it before switching to polling.');
 const leaseKey=`telegram-poll-lease:${owner}`;const now=Date.now();const prior=await keyGet(leaseKey);const lease=prior?JSON.parse(prior) as {until:number}:null;if(lease&&lease.until>now)return {processed:0,busy:true};
 const next=JSON.stringify({until:now+30000});const claim=prior?await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(next,now,leaseKey,prior).run():await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(leaseKey,next,now).run();if(!claim.meta.changes)return {processed:0,busy:true};
 try{
  const offsetKey=`telegram-offset:${owner}`;const offset=Number(await keyGet(offsetKey)||'0');const updates=await call(token,'getUpdates',{offset,limit:20,timeout:0,allowed_updates:['message']}) as Data[];let accepted=0;
  for(const update of updates){await enqueueUpdate(update);accepted++;}
  if(updates.length)await keySet(offsetKey,String(updates[updates.length-1].update_id+1));
  const drained=await drainTelegram();return {processed:drained.processed,received:updates.length,accepted};
 }finally{await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind(leaseKey,next).run();}
}
export async function registerWebhook(owner:string){
 const webhookUrl=configuredWebhookUrl(true)!;
 const secret=runtime().TELEGRAM_WEBHOOK_SECRET||'';
 if(secret.length<16)throw new HttpError(503,'Instant Telegram replies need a stronger relay secret.');
 const token=await resolveToken(owner);
 await call(token,'setWebhook',{url:webhookUrl,secret_token:secret,allowed_updates:['message'],max_connections:1});
 const info=await call(token,'getWebhookInfo') as Data;
 const status=webhookSummary(info,webhookUrl);
 if(!status.active)throw new HttpError(502,'Telegram did not confirm the instant-reply relay.');
 const saved=await settings(owner);
 await saveSettings(owner,{...saved,telegramTransport:'webhook',telegramWebhookUrl:webhookUrl});
 return status;
}

/** Read Telegram's authoritative webhook state without exposing the relay URL or token. */
export async function webhookStatus(owner:string){
 const webhookUrl=configuredWebhookUrl();
 if(!webhookUrl)return {configured:false,active:false,registered:false,pendingUpdates:0};
 const token=await resolveToken(owner);
 return webhookSummary(await call(token,'getWebhookInfo') as Data,webhookUrl);
}

export async function enqueueUpdate(update:unknown){
 if(!isTelegramUpdate(update))throw new HttpError(400,'Invalid Telegram update.');
 const message=update.message;if(!message?.from?.id||message.from.is_bot||message.chat?.type!=='private'||typeof message.text!=='string')return;
 const owner=await keyGet('owner');if(!owner)return;
 const cfg=await settings(owner);const linked=String(message.chat.id)===cfg.telegramChatId&&String(message.from.id)===cfg.telegramUserId;
 if(!linked){const raw=await keyGet('telegram-link');const link=raw?JSON.parse(raw):null;if(!message.text.startsWith('/start ')||!link||link.expiresAt<=Date.now()||!constantTimeEqual(message.text.slice(7).trim(),link.code))return;}
 await db().prepare('INSERT OR IGNORE INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').bind(update.update_id,'pending',JSON.stringify(update),Date.now()).run();
}
export async function drainTelegram(){
 await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE status=? AND updated_at<?').bind('uncertain',Date.now(),'sending',Date.now()-180000).run();
 const jobs=await db().prepare('SELECT payload FROM telegram_updates WHERE attempts<3 AND (status=? OR (status=? AND updated_at<?)) ORDER BY id LIMIT 5').bind('pending','processing',Date.now()-180000).all<{payload:string}>();
 for(const job of jobs.results||[])if(job.payload)await handleUpdate(JSON.parse(job.payload));
 return {processed:jobs.results?.length||0};
}
export async function webhookRequest(request:Request,ctx:{waitUntil(p:Promise<unknown>):void}){
 if(request.method!=='POST')return new Response('Method not allowed',{status:405});
 const secret=runtime().TELEGRAM_WEBHOOK_SECRET||'';
 if(!secret||!constantTimeEqual(request.headers.get('X-Telegram-Bot-Api-Secret-Token')||'',secret))return new Response('Unauthorized',{status:401});
 try{
  const update=await jsonBody(request);
  if(!isTelegramUpdate(update))throw new HttpError(400,'Invalid Telegram update.');
  // Telegram retries only non-2xx responses. Process this update before acknowledging it;
  // the durable insert and claim make a repeated delivery harmless.
  const processing=handleUpdate(update,{waitUntil:(promise)=>ctx.waitUntil(promise)});
  ctx.waitUntil(processing);
  await processing;
  const current=await db().prepare('SELECT status FROM telegram_updates WHERE id=?').bind(update.update_id).first<{status:string}>();
  // An unlinked or non-owner message is intentionally ignored. For a tracked update,
  // ask Telegram to retry until the durable handler reaches a terminal state.
  if(current&&['pending','processing','sending'].includes(current.status))return Response.json({error:'Update is still processing.'},{status:503});
  return Response.json({ok:true});
 }catch(e){return Response.json({error:e instanceof HttpError?e.message:'Unable to accept update.'},{status:e instanceof HttpError?e.status:500});}
}
