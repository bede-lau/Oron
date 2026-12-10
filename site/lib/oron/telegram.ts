import { actionReviewUrl } from './action-review-link';
import {directCompletionKinds} from './commitment-action-contract';
import {db,get,keyGet,keySet,settings,seal,unseal,runtime,type Data} from './store';
import {ask} from './agent';
import {renderTelegramVisual,splitTelegram,TELEGRAM_CAPTION_UNITS} from './format';
import type {TelegramRichMessage} from './telegram-rich';
import {renderRichReply} from './telegram-rich-layouts';
import {visualPreference} from './venue-cards';
import {HttpError,constantTimeEqual,jsonBody} from './auth';
import {conversationStore} from './conversations';
import {executeTurn,readTurn,turnAskOptions,turnFingerprint,turnRecordId,TurnPrivacyChangedError,TurnUncertainError,TURN_LIMITS,type TurnOutcome} from './turns';
import {ownerActions} from './actions';
import {ActionError,actionHash} from './actions-store';
import {actionStatusReply} from './action-replies';
import type {ActionPayload,ActionRecord} from './action-types';
import type {OutcomeReviewButton,OutcomeReviewDelivery} from './action-outcome-watch';
import {calendarColorLabel} from './calendar-colors';
import {isWhatsAppAdvisoryLookupCandidate,isWhatsAppMeetingBookingCandidate,matchTelegramReviewCommand} from './telegram-natural-language';
import type {TelegramTaskTool} from './turn-router';
import {deleteChatAttachments,queueChatAttachmentCleanup,saveChatAttachments,type ModelAttachment} from './attachments';
import {adoptsRecentImage,claimedTelegramImage,claimTelegramImage,downloadTelegramImage,imageUpdateInFlight,purgeTelegramImageRefs,recentTelegramImages,rememberTelegramImage,scrubTelegramMediaPayloads,telegramImageNotice,telegramPrivacyRevision,telegramImageOf,telegramImageRefFor,TelegramImageError,TELEGRAM_IMAGE_ALBUM,TELEGRAM_IMAGE_ARRIVING,TELEGRAM_IMAGE_FAILED,TELEGRAM_IMAGE_RESEND,TELEGRAM_IMAGE_WHICH} from './telegram-images';
import {InterpretationModelError} from './interpretation-model';
export class TelegramDeliveryError extends HttpError {
 uncertain:boolean;
 /** Telegram's own error code, set only for its explicit refusal. */
 refusal?:number;
 retryAfterMs?:number;
 constructor(uncertain:boolean,refusal?:number,retryAfterMs?:number){
  super(502,'Telegram could not complete delivery.');
  this.uncertain=uncertain;
  if(!uncertain){this.refusal=refusal;this.retryAfterMs=retryAfterMs;}
 }
}
class TelegramRequestError extends HttpError {
 telegramStatus:number;
 retryAfterMs?:number;
 alreadyApplied:boolean;
 constructor(telegramStatus:number,retryAfterMs?:number,alreadyApplied=false){
  super(502,'Telegram could not complete that request. Check the bot token and connection.');
  this.telegramStatus=telegramStatus;
  this.retryAfterMs=retryAfterMs;
  this.alreadyApplied=alreadyApplied;
 }
}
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
const isDelivery=(method:string)=>method==='sendMessage'||method==='sendPhoto'||method==='sendRichMessage';
async function call(token:string,method:string,payload:Data={},checkedStudentSend=false){
 let response:Response;
 try{response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),redirect:'manual',signal:AbortSignal.timeout(15000)});}catch(error){if(isDelivery(method))throw new TelegramDeliveryError(true);throw new HttpError(502,safeNetworkFailure(error));}
 // Never follow a credential-bearing URL. A redirect cannot confirm whether a send completed.
 if(response.status>=300&&response.status<400){if(isDelivery(method))throw new TelegramDeliveryError(true);throw new HttpError(502,'Telegram returned an unexpected redirect. No redirected request was sent.');}
 let data:Data;try{data=await response.json() as Data;}catch{if(isDelivery(method))throw new TelegramDeliveryError(true);throw new HttpError(502,'Telegram returned an unreadable response.');}
 const seconds=data?.ok===false?data.parameters?.retry_after:undefined;
 const retryAfterMs=Number.isSafeInteger(seconds)&&seconds>0?Math.min(seconds,7*86400)*1000:undefined;
 if(isDelivery(method)){
  if(response.ok&&data&&typeof data==='object'&&data.ok===true)return data.result;
  if(checkedStudentSend){
   const rejected=data?.ok===false && data.error_code===response.status && [400,401,403,404,409,429].includes(response.status);
   throw new TelegramDeliveryError(!rejected);
  }
  // Only Telegram's own explicit refusal is definite: a JSON object with ok:false and no 5xx in the HTTP status or
  // error_code. Anything else that parses ({}, a result without ok, a 5xx inside or outside the body) may have been sent.
  const body=data&&typeof data==='object'&&!Array.isArray(data)?data:null,code=body?.error_code;
  const refused=!!body&&body.ok===false&&response.status<500&&(code===undefined||Number.isInteger(code)&&(code as number)>=400&&(code as number)<500);
  throw new TelegramDeliveryError(!refused,refused?Number.isInteger(code)?code as number:response.status:undefined,refused?retryAfterMs:undefined);
 }
 if(!response.ok||!data?.ok){
  const status=Number.isInteger(data?.error_code)?data.error_code:response.status;
  const alreadyApplied=method==='editMessageReplyMarkup'&&response.status===400&&status===400&&data?.ok===false
   &&typeof data.description==='string'&&/^Bad Request: message is not modified\b/i.test(data.description);
  throw new TelegramRequestError(status,retryAfterMs,alreadyApplied);
 }
 return data.result;
}
async function resolveToken(owner:string,currentSettings?:Data){
 const s=currentSettings??await settings(owner);
 const token=s.telegramToken?await unseal(s.telegramToken,owner):runtime().TELEGRAM_BOT_TOKEN||'';
 if(!token)throw new HttpError(409,'Add a Telegram bot token first.');
 return token;
}
/** Owner-only transport shared by personal inbox review and Business Bot delivery. */
export async function telegramApi(owner:string,method:string,payload:Data={}){return call(await resolveToken(owner),method,payload);}
/** Student delivery uses one checked bot credential and never reads the owner's destination for a send. */
export async function studentBotTransport(owner:string){
 const cfg=await settings(owner),url=configuredWebhookUrl();
 if(!url || !webhookRelayAvailable() || cfg.telegramTransport!=='webhook' || cfg.telegramWebhookUrl!==url)return null;
 const token=await resolveToken(owner,cfg).catch(()=>null);
 if(!token || !/^\d{5,15}:[A-Za-z0-9_-]{20,100}$/.test(token))return null;
 const botId=token.split(':',1)[0];
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
 const tag=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
 return {botId,tag,url,storedToken:typeof cfg.telegramToken==='string'?cfg.telegramToken:null,
  getIdentity:()=>call(token,'getMe') as Promise<Data>,
  getWebhook:()=>call(token,'getWebhookInfo') as Promise<Data>,
  async downloadVoice(id:string,unique:string,declaredSize:number|null,limit:number,stillCurrent:()=>Promise<boolean>){
   if(!await stillCurrent())throw new HttpError(409,'The voice review changed.');
   const file=await call(token,'getFile',{file_id:id}) as Data;
   const size=file?.file_size??declaredSize;
   if(file?.file_id!==id||file?.file_unique_id!==unique||size!==null&&(!Number.isSafeInteger(size)||size<=0||size>limit)||
      declaredSize!==null&&size!==declaredSize||typeof file.file_path!=='string'||!/^([\w-]+\/)+[\w.-]+$/.test(file.file_path)||!await stillCurrent())throw new HttpError(400,'Telegram could not verify this voice note.');
   const audio=await downloadTelegramFile(token,file.file_path,limit);
   if(size!==null&&audio.length!==size)throw new HttpError(400,'Telegram returned an incomplete voice note.');
   return audio;
  },
  send:(chatId:string,text:string,disablePreview=false)=>call(token,'sendMessage',{chat_id:chatId,text,...(disablePreview?{link_preview_options:{is_disabled:true}}:{})},true) as Promise<Data>};
}
/** Bounded image download. Neither the token nor the media URL leaves this module. */
export async function telegramFile(owner:string,path:string,limit:number){
 return downloadTelegramFile(await resolveToken(owner),path,limit);
}
async function downloadTelegramFile(token:string,path:string,limit:number){
 if(!/^[A-Za-z0-9_/.-]+$/.test(path)||path.includes('..'))throw new HttpError(400,'Invalid Telegram image path.');
 let response:Response;try{response=await fetch(`https://api.telegram.org/file/bot${token}/${path}`,{redirect:'manual',signal:AbortSignal.timeout(15000)});}catch{throw new HttpError(502,'The Telegram image could not be downloaded.');}
 if(!response.ok||!response.body||Number(response.headers.get('content-length'))>limit)throw new HttpError(502,'The Telegram image could not be read.');
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let length=0;
 try{for(;;){const {value,done}=await reader.read();if(done)break;length+=value.byteLength;if(length>limit)throw new HttpError(413,'Use an image under 4 MB.');chunks.push(value);}}catch(error){await reader.cancel().catch(()=>undefined);throw error;}
 const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
}
async function deleteWebhookForToken(token:string,beforeDelete?:()=>Promise<void>){
 const info=await call(token,'getWebhookInfo') as Data;
 await beforeDelete?.();
 if(typeof info.url==='string'&&info.url)return call(token,'deleteWebhook',{drop_pending_updates:false});
 return null;
}
const telegramPairedFields=['telegramToken','telegramChatId','telegramUserId','telegramTransport','telegramWebhookUrl'] as const;
const telegramConnectionFields=[...telegramPairedFields,'telegramLinkRevision'] as const;
const telegramPath=(field:typeof telegramConnectionFields[number])=>"'$."+field+"'";
const telegramConnectionSql=`json_array(${telegramConnectionFields.map(field=>`json_extract(value,${telegramPath(field)})`).join(',')})`;
const telegramConnectionSnapshot=(value:Data)=>JSON.stringify(telegramConnectionFields.map(field=>value[field]??null));

/** Compare only Telegram state and transform the latest owner settings atomically. */
function telegramSettingsUpdate(owner:string,valueSql:string,bindings:string[],expected:string,equivalent=expected){
 const key='settings:'+owner;
 return db().prepare(`INSERT INTO keys (key,value,updated_at)
   SELECT ?,${valueSql},? FROM (SELECT COALESCE((SELECT value FROM keys WHERE key=?),'{}') AS value)
   WHERE ${telegramConnectionSql} IN (?,?)
   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
  .bind(key,...bindings,Date.now(),key,expected,equivalent);
}
const telegramGenerationChanged=()=>new HttpError(409,'The linked Telegram connection changed. Check the current connection again.');
async function confirmTelegramGeneration(owner:string,expected:string,fallback:string|undefined){
 if(telegramConnectionSnapshot(await settings(owner))!==expected||
    (fallback!==undefined&&(runtime().TELEGRAM_BOT_TOKEN||'')!==fallback))throw telegramGenerationChanged();
}
async function replaceTelegramGeneration(owner:string,valueSql:string,bindings:string[],expected:string,revision:string){
 const [settled]=await db().batch([
  telegramSettingsUpdate(owner,valueSql,bindings,expected),
  db().prepare(`DELETE FROM keys WHERE key='telegram-link' AND json_extract(value,'$.owner')=?
   AND (SELECT json_extract(value,'$.telegramLinkRevision') FROM keys WHERE key=?)=?`).bind(owner,'settings:'+owner,revision),
 ]);
 return !!settled.meta.changes;
}
export async function disconnectBot(owner:string){
 const saved=await settings(owner),expected=telegramConnectionSnapshot(saved),revision=crypto.randomUUID();
 const connectionChanged=()=>new HttpError(409,'The linked Telegram connection changed. Review the current connection before disconnecting.');
 const fallback=saved.telegramToken?undefined:runtime().TELEGRAM_BOT_TOKEN||'';
 const assertCurrent=async()=>{
  try{await confirmTelegramGeneration(owner,expected,fallback);}catch(error){
   if(error instanceof HttpError&&error.status===409)throw connectionChanged();
   throw error;
  }
 };
 if(saved.telegramToken||fallback)await deleteWebhookForToken(await resolveToken(owner,saved),assertCurrent);
 // A disconnect still changes the generation when a runtime-only connection lacked settings.
 const cleared=await replaceTelegramGeneration(owner,
  `json_set(json_remove(value,${telegramPairedFields.map(telegramPath).join(',')}),'$.telegramLinkRevision',?)`,[revision],expected,revision);
 if(!cleared)throw connectionChanged();
 await purgeTelegramImageRefs(owner).catch(()=>undefined);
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
export async function saveBot(owner:string,token:string,initial?:Data){
 if(!/^\d{5,15}:[A-Za-z0-9_-]{20,100}$/.test(token))throw new HttpError(400,'Enter the full BotFather token.');
 const saved=initial??await settings(owner),expected=telegramConnectionSnapshot(saved);
 const fallback=saved.telegramToken?undefined:runtime().TELEGRAM_BOT_TOKEN||'';
 if(initial)await confirmTelegramGeneration(owner,expected,fallback);
 const bot=await call(token,'getMe') as Data;
 await confirmTelegramGeneration(owner,expected,fallback);
 const previous=fallback??await unseal(saved.telegramToken,owner);
 if(previous)try{await deleteWebhookForToken(previous,()=>confirmTelegramGeneration(owner,expected,fallback));}catch(error){
  // A BotFather rotation can revoke the old token before this replacement reaches us.
  // Its webhook cannot be removed, but a known 401 must not block saving the valid new token.
  if(!(error instanceof TelegramRequestError&&error.telegramStatus===401))throw error;
 }
 const revision=crypto.randomUUID();
 const replacement=JSON.stringify({telegramToken:await seal(token,owner),telegramUsername:bot?.username??null,
  telegramTransport:null,telegramWebhookUrl:null,telegramLinkRevision:revision});
 const stored=await replaceTelegramGeneration(owner,
  "json_set(json_patch(value,?),'$.telegramChatId',NULL,'$.telegramUserId',NULL)",[replacement],expected,revision);
 if(!stored)throw telegramGenerationChanged();
 return {username:bot?.username};
}
async function verifyTelegramConnection(owner:string){
 const saved=await settings(owner),expected=telegramConnectionSnapshot(saved),token=await resolveToken(owner,saved);
 const fallback=saved.telegramToken?undefined:token;
 const bot=await call(token,'getMe') as Data;
 await confirmTelegramGeneration(owner,expected,fallback);
 if(!saved.telegramUsername&&bot?.username){
  const updated=await telegramSettingsUpdate(owner,"json_set(value,'$.telegramUsername',?)",[bot.username],expected).run();
  if(!updated.meta.changes)throw telegramGenerationChanged();
 }
 return {saved,expected,token,username:saved.telegramUsername||bot?.username||null};
}
/** Checks the saved bot token without reading or processing pending updates. */
export async function checkBotConnection(owner:string){
 const {saved,username}=await verifyTelegramConnection(owner);
 return {linked:!!saved.telegramChatId,username,tokenSource:saved.telegramToken?'settings':'runtime'};
}
export async function linkBot(owner:string){
 const {saved,expected,token,username}=await verifyTelegramConnection(owner);
 const code=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
 const now=Date.now(),expiresAt=now+10*60*1000;
 const link=JSON.stringify({owner,code,expiresAt,revision:saved.telegramLinkRevision??null,botId:token.split(':',1)[0]});
 const issued=await db().prepare(`INSERT INTO keys (key,value,updated_at)
  SELECT 'telegram-link',?,? FROM (SELECT COALESCE((SELECT value FROM keys WHERE key=?),'{}') AS value)
  WHERE ${telegramConnectionSql}=?
  ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`).bind(link,now,'settings:'+owner,expected).run();
 if(!issued.meta.changes)throw telegramGenerationChanged();
 return {code,username,expiresAt};
}
/**
 * Sends one reply. A venue card with a vetted photo goes out as a single photo message (caption, entities and link
 * buttons); only an explicit Telegram rejection of that first message allows one text send in its place. An
 * uncertain result (timeout, redirect, unreadable response) is never retried, so nothing is delivered twice.
 */
/**
 * Rich replies are on unless the deployment sets TELEGRAM_RICH_REPLIES to off, 0, false or no. The switch is read on
 * every send, so turning it off needs no webhook change; the owner's own "no links and no photos" also keeps a turn plain.
 */
const richRepliesEnabled=()=>!/^(?:off|0|false|no)$/i.test((runtime().TELEGRAM_RICH_REPLIES||'').trim());
/** Telegram refused the rich message itself (bad request) or does not know the method: the same turn may be sent the existing way. */
const RICH_REFUSED_AS_UNSUPPORTED=[400,404];
export async function sendReply(owner:string,reply:unknown,options:{includeSources?:boolean;links?:boolean;photos?:boolean;rich?:boolean;binding?:{chatId:string;userId:string}}={}){
 const s=await settings(owner);
 if(options.binding&&(s.telegramChatId!==options.binding.chatId||s.telegramUserId!==options.binding.userId))throw new HttpError(409,'The linked Telegram chat changed.');
 if(!s.telegramChatId)throw new HttpError(409,'Link your Telegram account first.');const token=await resolveToken(owner,s);
 if(options.rich===true&&richRepliesEnabled()){
  // One rich call per turn. Rendering is pure; if it cannot render this reply, nothing was sent and the existing path runs.
  let rich:TelegramRichMessage|null=null,layout='none';try{const rendered=renderRichReply(reply,options);if(rendered){rich=rendered.message;layout=rendered.layout;}}catch{rich=null;}
  // Which layout a reply took: fixed words only, never text, a name or an address.
  const report=(outcome:'sent'|'refused'|'legacy')=>{try{console.info('oron.telegram.rich',JSON.stringify({layout,outcome}));}catch{/* Telemetry never changes delivery behaviour. */}};
  if(!rich)report('legacy');
  if(rich){
   try{await call(token,'sendRichMessage',{chat_id:s.telegramChatId,rich_message:rich});report('sent');return;}
   // Accepted, timed out, unreadable or ambiguous: never sent again. A rate limit, a blocked bot or a bad token is
   // not about the format, so it is reported as it is. Only Telegram's explicit refusal of this message falls back.
   catch(error){if(!(error instanceof TelegramDeliveryError)||error.uncertain||!RICH_REFUSED_AS_UNSUPPORTED.includes(error.refusal??0))throw error;report('refused');}
  }
 }
 const visual=renderTelegramVisual(reply,options);
 const markup=visual.buttons.length?{reply_markup:{inline_keyboard:[visual.buttons.map(button=>({text:button.text,url:button.url}))]}}:{};
 if(visual.photo&&visual.text.length<=TELEGRAM_CAPTION_UNITS){
  // The backup is a second vetted image of the same place from the same page. It is tried only after Telegram's
  // explicit refusal of the first (for example the page still names an image it has since deleted).
  for(const photo of [visual.photo,...(visual.photoBackup?[visual.photoBackup]:[])]){
   try{await call(token,'sendPhoto',{chat_id:s.telegramChatId,photo,caption:visual.text,caption_entities:visual.entities,...markup});return;}
   catch(error){if(!(error instanceof TelegramDeliveryError)||error.uncertain)throw error;}
  }
 }
 const parts=splitTelegram({text:visual.text,entities:visual.entities});
 let sent=0,lastMessageId:number|undefined;
 for(const [index,part] of parts.entries()){
  try{
   const message=await call(token,'sendMessage',{chat_id:s.telegramChatId,text:part.text,entities:part.entities,link_preview_options:{is_disabled:true},...(index===parts.length-1?markup:{})}) as Data;
   lastMessageId=Number.isSafeInteger(message?.message_id)?message.message_id:undefined;
   sent++;
  }catch(error){if(error instanceof TelegramDeliveryError&&sent>0)throw new TelegramDeliveryError(true);throw error;}
 }
 return lastMessageId;
}
/** First feedback only, never the answer: shows "typing" if the turn is still running after a short delay. Best effort and never awaited. */
function typingWhileSlow(token:string,chatId:string,delayMs=1200){
 let timer:ReturnType<typeof setTimeout>|null=setTimeout(()=>{timer=null;void call(token,'sendChatAction',{chat_id:chatId,action:'typing'}).catch(()=>undefined);},delayMs);
 return ()=>{if(timer){clearTimeout(timer);timer=null;}};
}
export async function sendPlainText(owner:string,text:string,binding?:{chatId:string;userId:string}){
 const s=await settings(owner);
 if(binding&&(s.telegramChatId!==binding.chatId||s.telegramUserId!==binding.userId))throw new HttpError(409,'The linked Telegram chat changed.');
if(!s.telegramChatId)throw new HttpError(409,'Link your Telegram account first.');const token=await resolveToken(owner,s);
 const safe=text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,' ').trim().slice(0,12000);
 if(!safe)throw new TypeError('Telegram message is empty.');
 let sent=0;for(const part of splitTelegram({text:safe,entities:[]})){try{await call(token,'sendMessage',{chat_id:s.telegramChatId,text:part.text,link_preview_options:{is_disabled:true}});sent++;}catch(error){if(error instanceof TelegramDeliveryError&&sent>0)throw new TelegramDeliveryError(true);throw error;}}
}
// A link word the owner is declining ("no meeting links", "without any sources") is not a request for links.
function asksForSourceLinks(text:string){return /\b(?:sources?|citations?|cite|links?)\b/i.test(text.replace(/\bas (?:the |an? |my )?(?:sources?|evidence|references?)\b/gi,' ').replace(/\b(?:no|without|skip|don(?:'|’)?t\s+(?:send|include|add|show|give|want|need))\s+(?:(?!(?:sources?|citations?|links?|but|and|then|plus|with|include|add|show|give|send|cite)\b)[\p{L}'’-]+\s+){0,3}(?:sources?|citations?|links?)\b/giu,' '));}
type TelegramActionTarget=NonNullable<ActionRecord['target']>;
type ScopedCommitmentReview={
 ref:import('./commitment-review').CommitmentReviewRef;
 presentingMessage:import('./turn-guard').ContextMessageRef;
};
type WorkflowReceiptChallenge={scope:import('./workflow-outcome-recovery').WorkflowReceiptScope;stopped:boolean};
type TelegramActionChallenge={commitmentReview?:ScopedCommitmentReview;workflowReceipt?:WorkflowReceiptChallenge;kind:'confirm'|'reconcile';owner:string;actionId:string;revision:number;payloadHash:string;targetHash:string;chatId:string;userId:string;messageId:number;expiresAt:number};
const challengePrefix='telegram-action-challenge:';
const actionChallengeLifetimeMs=10*60*1000;
const actionCallbackPattern=/^oa:([a-f0-9]{48})$/;
function actionPayloadSize(payload:ActionPayload){return JSON.stringify(payload).length;}
function calendarDate(value:string,timeZone:string){
 const date=new Date(value);
 const day=new Intl.DateTimeFormat('en-GB',{timeZone,weekday:'short',day:'numeric',month:'short',year:'numeric'}).format(date).replace(',', '');
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone,hour:'numeric',minute:'2-digit',hourCycle:'h12'}).formatToParts(date);
 const part=(type:string)=>parts.find(item=>item.type===type)?.value||'';
 const hour=part('hour'),minute=part('minute'),period=part('dayPeriod').toLowerCase();
 const time=minute==='00'&&hour==='12'?(period==='am'?'midnight':'noon'):minute==='00'?`${hour} ${period}`:`${hour}:${minute} ${period}`;
 const zone=new Intl.DateTimeFormat('en-GB',{timeZone,timeZoneName:'short'}).formatToParts(date).find(item=>item.type==='timeZoneName')?.value||'';
 return {day,time,zone};
}
function calendarDay(value:string){return new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short',year:'numeric'}).format(new Date(`${value}T12:00:00.000Z`)).replace(',', '');}
function previousCalendarDay(value:string){const date=new Date(`${value}T00:00:00.000Z`);date.setUTCDate(date.getUTCDate()-1);return date.toISOString().slice(0,10);}
function calendarInterval(start:string,end:string,timeZone:string,allDay=false){
 if(allDay){const last=previousCalendarDay(end),span=start===last?calendarDay(start):`${calendarDay(start)}–${calendarDay(last)}`;const zone=new Intl.DateTimeFormat('en-GB',{timeZone,timeZoneName:'short'}).formatToParts(new Date(`${start}T12:00:00.000Z`)).find(item=>item.type==='timeZoneName')?.value||'';return `${span} (all day)${zone?` ${zone}`:''}`;}
 const from=calendarDate(start,timeZone),to=calendarDate(end,timeZone);
 const span=from.day===to.day?`${from.day}, ${from.time}–${to.time}`:`${from.day}, ${from.time} – ${to.day}, ${to.time}`;
 const zone=from.zone===to.zone?from.zone:`${from.zone}–${to.zone}`;
 return `${span}${zone?` ${zone}`:''}`;
}
/** Concise, human-readable review text for calendar drafts; provider identifiers stay internal. */
export function renderTelegramCalendarReview(payload:Extract<ActionPayload,{kind:'calendar'|'calendar-update'|'calendar-cancel'}>){
 if(payload.kind==='calendar-cancel')return `Cancel this event?\n\n“${payload.title}”\n${calendarInterval(payload.start,payload.end,payload.timeZone,payload.allDay)}\nOn your primary calendar`;
 if(payload.kind==='calendar-update')return `Here’s the calendar update:\n\n“${payload.title}”\nWas: ${calendarInterval(payload.previous.start,payload.previous.end,payload.timeZone)}\nNow: ${calendarInterval(payload.start,payload.end,payload.timeZone)}${payload.previous.location!==payload.location?`\nLocation: ${payload.location||'none'}`:''}`;
 return `Here’s the calendar draft:\n\n${calendarTitleLine(payload.title)}\n${calendarInterval(payload.start,payload.end,payload.timeZone,payload.allDay)}${payload.location?`\nAt ${payload.location}`:''}${calendarColorLine(payload)}${payload.visibility==='private'?'\nPrivate event':''}${payload.description?`\nNote: ${payload.description}`:''}`;
}
function calendarColorLine(payload:Extract<ActionPayload,{kind:'calendar'}>){const label=calendarColorLabel(payload.colorId);return `${label?`\nColour: ${label}`:''}${payload.meet?'\nGoogle Meet link: will be added':''}`;}
const calendarTitleLine=(title:string)=>title?`“${title}”`:'(No title)';
function renderActionPayload(payload:ActionPayload){
 if(payload.kind==='contact')return `Contact name: ${payload.name}\nEmail: ${payload.email}`;
 if(payload.kind==='gmail-label')return `Label name: ${payload.name}`;
 if(payload.kind==='email')return `To: ${payload.to}\nSubject: ${payload.subject}\n\nMessage:\n${payload.body}`;
 if(payload.kind==='calendar')return `${calendarTitleLine(payload.title)}\n${calendarInterval(payload.start,payload.end,payload.timeZone,payload.allDay)}${payload.location?`\nAt ${payload.location}`:''}${calendarColorLine(payload)}${payload.visibility==='private'?'\nPrivate event':''}${payload.description?`\nNote: ${payload.description}`:''}`;
 if(payload.kind==='calendar-update')return `“${payload.title}”\nWas: ${calendarInterval(payload.previous.start,payload.previous.end,payload.timeZone)}\nNow: ${calendarInterval(payload.start,payload.end,payload.timeZone)}${payload.previous.location!==payload.location?`\nLocation: ${payload.location||'none'}`:''}`;
 if(payload.kind==='calendar-cancel')return renderTelegramCalendarReview(payload);
 if(payload.kind==='task')return `Task: ${payload.title}\nGoogle Tasks list ID: ${payload.taskListId}\nDue: ${payload.due||'No due date'}${payload.notes?`\n\nNotes:\n${payload.notes}`:''}`;
 return `Notion page ID: ${payload.pageId}\n\nText to append:\n${payload.text}`;
}
function actionKindLabel(payload:ActionPayload){return payload.kind==='contact'?'Google contact':payload.kind==='gmail-label'?'Gmail label':payload.kind==='email'?'Email':payload.kind==='calendar'?'Calendar event':payload.kind==='calendar-update'?'Calendar event update':payload.kind==='calendar-cancel'?'Calendar event cancellation':payload.kind==='task'?'Google Task':'Notion update';}
function actionTargetLine(target:TelegramActionTarget){
 return `Verified ${target.type==='account'?'account':'destination'}: ${target.title}${target.id!==target.title?`\nID: ${target.id}`:''}`;
}
async function makeActionChallenge(owner:string,action:ActionRecord,target:TelegramActionTarget,chatId:string,userId:string,messageId:number,kind:TelegramActionChallenge['kind'],authority?:Pick<TelegramActionChallenge,'commitmentReview'|'workflowReceipt'>){
 await db().prepare("DELETE FROM keys WHERE key LIKE ? AND json_valid(value) AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)<=?").bind(challengePrefix+'%',Date.now()).run();
 const challengeId=Array.from(crypto.getRandomValues(new Uint8Array(24)),byte=>byte.toString(16).padStart(2,'0')).join('');
 const challenge:TelegramActionChallenge={kind,owner,actionId:action.id,revision:action.revision,payloadHash:await actionHash(action.payload),targetHash:await actionHash(target),chatId,userId,messageId,expiresAt:Date.now()+actionChallengeLifetimeMs,...authority};
 const value=JSON.stringify(challenge),stored=await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(challengePrefix+challengeId,value,Date.now()).run();
 if(!stored.meta.changes)throw new HttpError(503,'A Telegram review could not be prepared.');
 return {callbackData:`oa:${challengeId}`,value,expiresAt:challenge.expiresAt};
}
async function sendActionText(token:string,chatId:string,text:string){
 const parts=splitTelegram({text,entities:[]});let last:Data|null=null,sent=0;
 for(const part of parts){try{last=await call(token,'sendMessage',{chat_id:chatId,text:part.text,entities:[],link_preview_options:{is_disabled:true}}) as Data;sent++;}catch(error){if(error instanceof TelegramDeliveryError&&sent>0)throw new TelegramDeliveryError(true);throw error;}}
 if(!last||!Number.isSafeInteger(last.message_id))throw new TelegramDeliveryError(true);
 return Number(last.message_id);
}
async function attachActionButton(token:string,chatId:string,messageId:number,callbackData:string,label:string){
 await call(token,'editMessageReplyMarkup',{chat_id:chatId,message_id:messageId,reply_markup:{inline_keyboard:[[{text:label,callback_data:callbackData}]]}});
}
async function sendActionReview(owner:string,actionId:string,chatId:string,userId:string,token:string,options:{pendingOnly?:boolean;checkPair?:boolean;commitmentReview?:ScopedCommitmentReview;saveButton?:(button:OutcomeReviewButton)=>Promise<boolean>}={}){
 let action:ActionRecord;
 try{action=await ownerActions().get(owner,actionId);}catch(error){
  if(options.saveButton&&!(error instanceof ActionError&&error.status===404))throw error;
  if(options.pendingOnly)return;
  await sendActionText(token,chatId,'That draft’s gone. Open Oron to check it.');return;
 }
 if(options.checkPair){
  const current=await settings(owner);
  if(chatId!==current.telegramChatId||userId!==current.telegramUserId)return;
 }
 const scope=options.commitmentReview;
 const verifyScope=scope?(await import('./commitment-review')).currentCommitmentReview:null;
 const scopeIsCurrent=async()=>{
  if(!scope||!verifyScope)return true;
  const proof=await verifyScope(owner,scope.ref,{chatId,userId},scope.presentingMessage);
  if(proof?.action.id===action.id&&proof.action.revision===action.revision)return true;
  await sendPlainText(owner,'That review changed. Ask me to reopen it again',{chatId,userId});
  return false;
 };
 if(scope&&!await scopeIsCurrent())return;
 // Status replies keep action IDs for the web receipt, not a second Telegram message.
 if(options.pendingOnly&&!['draft','approved'].includes(action.status))return;
 const handoff=actionReviewUrl(action.id);
 if(actionPayloadSize(action.payload)>10000){await sendActionText(token,chatId,`That action’s too long to show here. Open it in Oron: ${handoff||'Action review.'}`);return;}
 if(!['draft','approved'].includes(action.status)){await sendActionText(token,chatId,`That draft’s no longer waiting for approval. Check its status in Oron${handoff?`: ${handoff}`:''}`);return;}
 try{action=await ownerActions().inspect(owner,action.id,action.revision);}catch{await sendActionText(token,chatId,`I couldn't confirm where this goes. Check the action in Oron${handoff?`: ${handoff}`:''}`);return;}
 const target=action.target;
 if(!target){await sendActionText(token,chatId,"I couldn't confirm where this goes. Check the action in Oron.");return;}
 if(action.whatsAppMeeting||options.checkPair){
  const current=await settings(owner);
  if(chatId!==current.telegramChatId||userId!==current.telegramUserId)return;
 }
 if(scope&&!await scopeIsCurrent())return;
 const text=action.payload.kind==='calendar'||action.payload.kind==='calendar-update'||action.payload.kind==='calendar-cancel'
  ?renderTelegramCalendarReview(action.payload)+(action.inviteCommitment||action.whatsAppMeeting?'\nOn your primary calendar':'')+(action.whatsAppMeeting?.kind==='owner_supplied'?'\nSource: text you provided, unverified against WhatsApp':'')+(action.availabilityCheck?.allowOverlap?'\n\nYou said this time can overlap other events.':'')
  :`Review ${actionKindLabel(action.payload)}\n\n${renderActionPayload(action.payload)}\n\n${actionTargetLine(target)}`;
 const messageId=await sendActionText(token,chatId,text);
 const challenge=await makeActionChallenge(owner,action,target,chatId,userId,messageId,'confirm',scope?{commitmentReview:scope}:undefined);
 if(options.saveButton){await options.saveButton({messageId,callbackData:challenge.callbackData,expiresAt:challenge.expiresAt});return;}
 await attachActionButton(token,chatId,messageId,challenge.callbackData,action.payload.kind==='calendar-cancel'?'Approve cancellation':'Approve & run');
}

export async function sendLinkedActionReview(owner:string,actionId:string,pair:{chatId:string;userId:string}){
 const current=await settings(owner);
 if(current.telegramChatId!==pair.chatId||current.telegramUserId!==pair.userId)return;
 await sendActionReview(owner,actionId,pair.chatId,pair.userId,await resolveToken(owner,current),{pendingOnly:true,checkPair:true});
}

export function linkedActionReviewDelivery(owner:string):OutcomeReviewDelivery{
 return {
  async post(id,pair,saveButton){
   try{
    const current=await settings(owner);
    if(current.telegramChatId!==pair.chatId||current.telegramUserId!==pair.userId)return {status:'done'};
    await sendActionReview(owner,id,pair.chatId,pair.userId,await resolveToken(owner,current),{pendingOnly:true,checkPair:true,saveButton});
    return {status:'done'};
   }catch(error){
    if(error instanceof TelegramDeliveryError&&!error.uncertain&&error.refusal===429)return {status:'retry',delayMs:error.retryAfterMs};
    return {status:'uncertain'};
   }
  },
  async attach(id,pair,button){
   const challengeId=actionCallbackPattern.exec(button.callbackData)?.[1];
   const raw=challengeId?await keyGet(challengePrefix+challengeId):null;
   if(!raw)return {status:'uncertain'};
   const challenge=JSON.parse(raw) as TelegramActionChallenge;
   if(challenge.kind!=='confirm'||challenge.owner!==owner||challenge.actionId!==id||challenge.chatId!==pair.chatId
    ||challenge.userId!==pair.userId||challenge.messageId!==button.messageId||challenge.expiresAt<=Date.now())return {status:'uncertain'};
   const action=await ownerActions().get(owner,id);
   if(action.status!=='draft'&&action.status!=='approved')return {status:'done'};
   if(action.revision!==challenge.revision)return {status:'uncertain'};
   const current=await settings(owner);
   if(current.telegramChatId!==pair.chatId||current.telegramUserId!==pair.userId)return {status:'done'};
   try{
    await attachActionButton(await resolveToken(owner,current),pair.chatId,button.messageId,button.callbackData,'Approve & run');
    return {status:'done'};
   }catch(error){
    if(error instanceof TelegramRequestError){
     if(error.alreadyApplied)return {status:'done'};
     if(error.telegramStatus===429)return {status:'retry',delayMs:error.retryAfterMs};
     if(error.telegramStatus>=400&&error.telegramStatus<500)return {status:'uncertain'};
    }
    return {status:'retry'};
   }
  },
 };
}

async function sendWhatsAppMeetingResult(owner:string,token:string,chatId:string,userId:string,booking:import('./whatsapp-meeting-booking').MeetingBookingResult){
 if(booking.status==='draft_ready'){
  await sendActionReview(owner,booking.actionId,chatId,userId,token,{pendingOnly:true});
 }else if(booking.status==='verified'){
  await sendPlainText(owner,'Booked');
 }else if(booking.status==='already_exists'){
  await sendPlainText(owner,`“${booking.title}” is already on your calendar for ${new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:booking.timeZone}).format(new Date(booking.start))}`);
 }else{
  await sendPlainText(owner,booking.message);
 }
}
/**
 * Owner-only recovery after a stale or expired approval card: re-present the SAME
 * saved pending draft with a fresh exact challenge. No new draft, no provider write,
 * no model call. Several pending drafts -> short exact choices.
 */
async function telegramFormDeps(token:string){
 const {browserApi}=await import('./browser-api'),api=browserApi(db(),runtime().SITE_ORIGIN?.trim()||'');
 return {keyGet,keySet,send:async(chatId:string,text:string)=>await call(token,'sendMessage',{chat_id:chatId,text}) as {message_id?:number},
  reviewLink:(reviewId:string)=>`${runtime().SITE_ORIGIN?.trim()||''}/browser?review=${encodeURIComponent(reviewId)}`,
  draft:(owner:string,input:{url:string;conversationId:string})=>api.formDraft(owner,input),
  reply:(owner:string,input:{reviewId:string;conversationId:string;revision:number;text:string})=>api.formReply(owner,input)};
}
/** Reads a restaurant lookup once. Other messages continue to Calendar and regular chat. */
async function diningRequestFor(text:string):Promise<{text:string;request:Promise<import('./dining').DiningRequest>}|null>{
 const dining=await import('./dining');if(!dining.isDiningLookup(dining.diningIntentOf(text)))return null;
 const {localDateTime}=await import('./schedule-time');
 try{const request=await dining.interpretDiningRequest({text,today:localDateTime(Date.now(),'Europe/London').date,defaultTimeZone:'Europe/London'});return dining.isDiningLookup(request.intent)?{text,request:Promise.resolve(request)}:null;}
 catch(error){const failed=Promise.reject(error);failed.catch(()=>{});return {text,request:failed};}
}
/**
 * Dining in Telegram. No booking driver for real venue sites exists: a real request ends in an owner handoff with
 * the venue's own link, after a read-only check of table times when a browser is paired. Nothing is booked from here.
 */
async function telegramDiningDeps(token:string,owner:string,pair:{chatId:string;userId:string},first?:{text:string;request:Promise<import('./dining').DiningRequest>}){
 const dining=await import('./dining'),{localDateTime}=await import('./schedule-time'),zone='Europe/London';
 const currentPair="EXISTS (SELECT 1 FROM keys s WHERE s.key=? AND json_extract(s.value,'$.telegramChatId')=? AND json_extract(s.value,'$.telegramUserId')=?)";
 const pairBindings=['settings:'+owner,pair.chatId,pair.userId];
 return {keyGet,send:async(chatId:string,text:string)=>{
   const saved=await settings(owner);
   if(chatId!==pair.chatId||saved.telegramChatId!==pair.chatId||saved.telegramUserId!==pair.userId)return {};
   return await call(token,'sendMessage',{chat_id:chatId,text,link_preview_options:{is_disabled:true}}) as {message_id?:number};
  },
  keyCas:async(key:string,expected:string|null,next:string,guard?:{key:string;value:string})=>{
   const now=Date.now(),prompt=guard?" AND EXISTS (SELECT 1 FROM keys p WHERE p.key=? AND p.value=?)":"";
   const guardBindings=guard?[guard.key,guard.value]:[];
   const statement=expected===null
    ?db().prepare("INSERT OR IGNORE INTO keys (key,value,updated_at) SELECT ?,?,? WHERE "+currentPair+prompt).bind(key,next,now,...pairBindings,...guardBindings)
    :db().prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND "+currentPair+prompt).bind(next,now,key,expected,...pairBindings,...guardBindings);
   return (await statement.run()).meta.changes>0;
  },
  interpret:(input:{text:string;previous?:import('./dining').DiningRequest})=>first&&!input.previous&&input.text===first.text?first.request:dining.interpretDiningRequest({...input,today:localDateTime(Date.now(),zone).date,defaultTimeZone:zone}),
  findVenue:async(query:string,place:{venue:string;area:string})=>{const found=await (await import('./web-research')).researchWeb(query),name=place.venue||query.replace(/ restaurant official website reservations$/,'');return {name,...dining.officialSiteFrom(name,found.urls,place.venue?place.area:'')};},
  // Read-only: with a paired browser, table times the owner's browser read from the venue's own page are matched
  // exactly. `book` on this browser cannot send anything, so real booking stays unavailable.
  browserFor:async(_route:import('./dining').BookingRoute,request:import('./dining').DiningRequest)=>{
   const {browserForms}=await import('./browser-forms'),forms=browserForms(db(),{siteOrigin:runtime().SITE_ORIGIN?.trim()||'https://oron.invalid'});
   if(!await forms.hasPairedDevice(owner))return null;
   return dining.readOnlyDiningBrowser(async(origin,accept)=>(await forms.availabilityReadings(owner,origin)).find(reading=>!accept||accept(reading))??null,request.area,Date.now,request.venue);
  },guestName:async()=>'',checkGoogleReceipt:async(account:string,request:import('./dining').DiningRequest,location:'mail'|'trash')=>(await import('./google-dining')).checkGoogleDiningReceipt(account,request,location)};
}
async function reviewPendingAction(owner:string,token:string,chatId:string,userId:string,text:string){
 const requested=matchTelegramReviewCommand(text)?.[1];
 const pending=(await ownerActions().list(owner)).filter(action=>action.status==='draft'||action.status==='approved');
 const chosen=requested?pending.filter(action=>action.id===requested):pending;
 if(!chosen.length){await sendActionText(token,chatId,requested?'That draft’s no longer waiting. Send /review to see the current drafts.':'Nothing’s waiting for review.');return;}
 if(chosen.length>1){
  const lines=chosen.slice(0,5).map(action=>`• ${actionKindLabel(action.payload)}: ${actionTitle(action.payload)}\n/review ${action.id}`);
  await sendActionText(token,chatId,`Which draft should I reopen?\n\n${lines.join('\n\n')}${chosen.length>5?`\n\n…and ${chosen.length-5} more in Oron.`:''}`);return;
 }
 await sendActionReview(owner,chosen[0].id,chatId,userId,token);
}
function actionTitle(payload:ActionPayload){return (payload.kind==='contact'||payload.kind==='gmail-label'?payload.name:payload.kind==='email'?payload.subject:payload.kind==='notion'?payload.text:payload.title).replace(/\s+/g,' ').trim().slice(0,80)||'(untitled)';}
function privateCallbackUpdate(update:Data){
 const query=update.callback_query;
 if(!query||typeof query.id!=='string'||!Number.isSafeInteger(query.from?.id)||query.from?.is_bot||!Number.isSafeInteger(query.message?.message_id)||!Number.isSafeInteger(query.message?.chat?.id)||query.message?.chat?.type!=='private'||typeof query.data!=='string')return null;
 return query as Data;
}
function callbackUpdate(update:Data){
 const query=privateCallbackUpdate(update);
 if(!query||!actionCallbackPattern.test(query.data))return null;
 return query;
}
async function answerActionCallback(token:string,queryId:string,text:string){
 try{await call(token,'answerCallbackQuery',{callback_query_id:queryId,text,show_alert:false});}catch{/* Callback acknowledgement does not authorize or repeat an action. */}
}
function targetFor(action:ActionRecord){return action.target||action.approval?.target||null;}
function outcomeText(action:ActionRecord){return actionStatusReply(action).summary;}
async function sendActionOutcome(owner:string,action:ActionRecord,chatId:string,userId:string,token:string,watching:boolean){
 const current=await settings(owner);
 if(chatId!==current.telegramChatId||userId!==current.telegramUserId)return;
 const uncertain=action.status==='unknown'||action.status==='executing';
 const text=uncertain&&watching?'I’ll check and let you know':outcomeText(action);
 const messageId=await sendActionText(token,chatId,text);
 if(!uncertain)return;
 const target=targetFor(action);if(!target)return;
 const challenge=await makeActionChallenge(owner,action,target,chatId,userId,messageId,'reconcile');
 await attachActionButton(token,chatId,messageId,challenge.callbackData,'Check status');
}
async function processActionCallback(owner:string,token:string,query:Data,claimId:string,updateId:number,onDeliveryStart:()=>void){
 const settingsNow=await settings(owner),chatId=String(query.message.chat.id),userId=String(query.from.id),messageId=Number(query.message.message_id);
 if(chatId!==settingsNow.telegramChatId||userId!==settingsNow.telegramUserId){await answerActionCallback(token,query.id,'That review’s no longer available.');return 'done' as const;}
 const match=String(query.data).match(actionCallbackPattern);if(!match){await answerActionCallback(token,query.id,'That review’s no longer available.');return 'done' as const;}
 const challengeKey=challengePrefix+match[1],raw=await keyGet(challengeKey);
 if(!raw){await answerActionCallback(token,query.id,'That review’s no longer available.');return 'done' as const;}
 let parsed:unknown;
 try{parsed=JSON.parse(raw) as unknown;}catch{await answerActionCallback(token,query.id,'That review’s no longer available.');return 'done' as const;}
 if(typeof parsed!=='object'||parsed===null||Array.isArray(parsed)){await answerActionCallback(token,query.id,'That review’s no longer available.');return 'done' as const;}
 const challenge=parsed as TelegramActionChallenge;
 const invalid=!['confirm','reconcile'].includes(challenge.kind)||typeof challenge.actionId!=='string'||!challenge.actionId||challenge.owner!==owner||challenge.chatId!==chatId||challenge.userId!==userId||challenge.messageId!==messageId||!Number.isSafeInteger(challenge.revision)||!Number.isFinite(challenge.expiresAt)||challenge.expiresAt<=Date.now()||! /^[a-f0-9]{64}$/.test(challenge.payloadHash)||! /^[a-f0-9]{64}$/.test(challenge.targetHash);
 if(invalid){await answerActionCallback(token,query.id,'That review expired or changed. Send /review for a fresh one.');return 'done' as const;}
 let action:ActionRecord;
 try{action=await ownerActions().get(owner,challenge.actionId);}catch{await answerActionCallback(token,query.id,'That review’s no longer available.');return 'done' as const;}
 const target=targetFor(action),payloadMatches=action.revision===challenge.revision&&await actionHash(action.payload)===challenge.payloadHash,targetMatches=target?await actionHash(target)===challenge.targetHash:false,exact=payloadMatches&&targetMatches;
 // A still-current exact approval is a reviewable state too (inspection no longer clears it); execution re-validates it.
 const stateMatches=challenge.kind==='confirm'?action.status==='draft'||action.status==='approved':action.status==='unknown'||action.status==='executing';
 if(!exact||!stateMatches){await answerActionCallback(token,query.id,'That review expired or changed. Send /review for a fresh one.');return 'done' as const;}
 let authority:import('./actions-store').ActionReviewAuthority|undefined;
 if(challenge.commitmentReview){
  const {ref,presentingMessage}=challenge.commitmentReview;
  const scoped=await (await import('./commitment-review')).currentCommitmentReview(owner,ref,{chatId,userId},presentingMessage);
  if(challenge.kind!=='confirm'||!scoped||scoped.action.id!==action.id||scoped.action.revision!==action.revision){
   await answerActionCallback(token,query.id,'That commitment review changed. Ask me to reopen it again');return 'done' as const;
  }
  authority=scoped.authority;
 }
 if(challenge.workflowReceipt){
  const {scope,stopped}=challenge.workflowReceipt;
  const {workflowReceiptProof}=await import('./workflow-outcome-recovery');
  if(challenge.kind!=='reconcile'||!scope||typeof stopped!=='boolean'||!await workflowReceiptProof(owner,action,scope,stopped)){
   await answerActionCallback(token,query.id,'That plan or its sources changed. Ask me to check it again');return 'done' as const;
  }
 }
 const consumed=await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind(challengeKey,raw).run();
 if(!consumed.meta.changes){await answerActionCallback(token,query.id,'That review was already used. Check the action in Oron.');return 'done' as const;}
 const started=await db().prepare('UPDATE telegram_updates SET reply=?,status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind(`action ${challenge.kind}: ${challenge.actionId}`,'sending',Date.now(),updateId,'processing',claimId).run();
 if(!started.meta.changes){await answerActionCallback(token,query.id,"Couldn't start that review. Send /review for a fresh one.");return 'done' as const;}
 onDeliveryStart();
 await answerActionCallback(token,query.id,challenge.kind==='confirm'?'Running once…':'Checking status…');
 const workflowRunId=action.workflowRunId??(action.conversationId&&!action.inviteCommitment&&!action.whatsAppMeeting
  ? (await (await import('./workflow-store')).runsLinkedToAction(owner,action.id).catch(()=>[])).find(run=>run.conversationId===action.conversationId)?.id
  : undefined);
 const watch=await import('./action-outcome-watch');
 const armed=challenge.kind==='confirm'&&await watch.armActionOutcomeWatch(owner,action,{chatId,userId},workflowRunId).catch(()=>false);
 let updated:ActionRecord;
 try{updated=challenge.kind==='confirm'?await ownerActions().confirmAndExecute(owner,action.id,challenge.revision,authority):await ownerActions().reconcile(owner,action.id);}
 catch(error){
  try{updated=await ownerActions().get(owner,action.id);}catch{await sendActionText(token,chatId,'I couldn’t confirm the result. Check the action in Oron.');return 'sending' as const;}
  if(!['executing','unknown','succeeded','failed','cancelled'].includes(updated.status)){
   // The store's own 409 reason (source context, connection, inspection) is the useful answer; keep it, with the way forward.
   await sendActionText(token,chatId,error instanceof ActionError?`${error.message} Send /review for a fresh one.`:'That review changed. Send /review for a fresh one.');return 'sending' as const;
  }
 }
 const finished=updated.status==='succeeded';
 const canCheck=watch.canCheckActionOutcome(updated);
 const directWebOutcome=finished&&!workflowRunId&&updated.executionSurface==='web';
 if(!canCheck||['failed','cancelled'].includes(updated.status)||(finished&&!workflowRunId&&!directWebOutcome))await watch.stopActionOutcomeWatch(owner,updated.id).catch(()=>{});
 if(!directWebOutcome||await watch.claimDirectWebActionNotice(owner,updated,{chatId,userId}).catch(()=>false)){
  await sendActionOutcome(owner,updated,chatId,userId,token,armed&&canCheck);
 }
 if(!workflowRunId&&finished&&directCompletionKinds.has(updated.payload.kind)&&updated.receipt?.verified){
  await (await import('./commitment-action-outcome')).settleDirectCommitmentOutcomes(owner,Date.now(),updated.id).catch(()=>undefined);
 }
 if(workflowRunId&&finished&&updated.receipt?.verified){
  await watch.continueActionOutcomeWatch(owner,updated.id,{
   text:(text,pair)=>sendPlainText(owner,text,pair),review:linkedActionReviewDelivery(owner),
  }).catch(()=>undefined);
 }
 return 'sending' as const;
}
export async function ensureDeliveryReady(owner:string){
 const s=await settings(owner);if(!s.telegramChatId)throw new HttpError(409,'Link your Telegram account first.');
 const token=await resolveToken(owner,s);await call(token,'getMe');return true;
}
type HandleUpdateOptions={waitUntil?:(promise:Promise<unknown>)=>void;transcriptionAdapter?:import('./voice-input').TranscriptionAdapter};
const voiceOf=(message:Data|undefined)=>message&&typeof message==='object'&&message.voice&&typeof message.voice==='object'&&typeof message.voice.file_id==='string'&&typeof message.voice.file_unique_id==='string'?message.voice as Data:null;
function sourceContactName(text:string){
 const possessive=text.match(/\b([\p{L}][\p{L}'’-]{1,30}(?:\s+[\p{L}][\p{L}'’-]{1,30})?)['’]s\b/iu)?.[1];
 const contextual=text.match(/\b(?:from|about|regarding)\s+([\p{L}][\p{L}'’-]{1,30}(?:\s+[\p{L}][\p{L}'’-]{1,30})?)(?=\s+(?:on|in|and|who|sent|WhatsApp|the|to|for)\b|[,.!?]|$)/iu)?.[1];
 return (contextual||possessive)?.trim()||null;
}
/** The pairing, privacy revision or update claim changed while an image turn was starting: stop without storing or replying. */
class TelegramImageRetired extends Error {}
class TelegramTurnState extends Error {busy:boolean;constructor(busy:boolean){super(busy?'Conversation busy.':'Turn outcome unavailable.');this.busy=busy;}}
function telegramTurnReply(outcome:TurnOutcome<{id?:string;reply:unknown;actionIds?:string[];userId?:string}>):{reply:unknown;actionIds?:string[];userId?:string;assistantId?:string}{
 if(outcome.kind==='completed')return {reply:outcome.result.reply,actionIds:outcome.result.actionIds,userId:outcome.result.userId,assistantId:outcome.result.id};
 if(outcome.kind==='replayed')return {reply:outcome.receipt.reply,actionIds:outcome.receipt.actionIds,userId:outcome.receipt.userMessageId,assistantId:outcome.receipt.messageId};
 if(outcome.kind==='queued'||outcome.kind==='pending')throw new TelegramTurnState(true);
 // A cancelled (deleted chat) or expired queue position is terminal: never re-run or reorder it.
 if(outcome.kind==='failed')throw outcome.errorCode==='queue_expired'||outcome.errorCode==='conversation_deleted'?new TelegramTurnState(false):new HttpError(503,'The earlier attempt did not complete.');
 throw new TelegramTurnState(false);
}
export async function handleUpdate(update:unknown,options:HandleUpdateOptions={}){
 const receivedAt=monotonicNow();
 if(!isTelegramUpdate(update))return;
 const owner=await keyGet('owner');if(!owner)return;
 const inbox=await import('./inbox-telegram');
 if(await inbox.handleInboxTelegramUpdate(owner,update))return;
 const message=update.message,privateCallback=privateCallbackUpdate(update),callback=callbackUpdate(update);
 const replyTo=Number(message?.reply_to_message?.message_id);
 if(!privateCallback&&(!message?.from?.id||message.from.is_bot||message.chat?.type!=='private'||(typeof message.text!=='string'&&!voiceOf(message)&&!telegramImageOf(message)&&!Number.isSafeInteger(replyTo))))return;
 let voiceDerived=false;
 let receiveMs=0,claimMs=0,askMs=0,sendMs=0,deliveredAt:number|undefined,deliveredReply=false;
 await enqueueUpdate(update);
 // A stored update that names Telegram files is retried only while fresh, and loses its payload once finished.
 const mediaBearing=!privateCallback&&!!(telegramImageOf(message)||telegramImageOf(message?.reply_to_message));
 if(mediaBearing)await scrubTelegramMediaPayloads(Date.now(),update.update_id);
 receiveMs=elapsedMs(receivedAt,monotonicNow());
 const claimId=crypto.randomUUID();
 const claimStarted=monotonicNow();
 const claim=await db().prepare('UPDATE telegram_updates SET status=?,reply=?,attempts=attempts+1,updated_at=? WHERE id=? AND attempts<3 AND (status=? OR (status=? AND updated_at<?))').bind('processing',claimId,Date.now(),update.update_id,'pending','processing',Date.now()-180000).run();if(!claim.meta.changes)return;
 claimMs=elapsedMs(claimStarted,monotonicNow());
 // The privacy revision this media update is admitted under; a later forget can never be adopted by it.
 const admittedRevision=mediaBearing?await telegramPrivacyRevision(owner):0;
 let deliveryStarted=false,actionCallbackStarted=false,replyDelivered=false;
 const beginDelivery=async(reply:string)=>!!(await db().prepare('UPDATE telegram_updates SET reply=?,status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind(reply,'sending',Date.now(),update.update_id,'processing',claimId).run()).meta.changes;
 try{
  const s=await settings(owner);const token=await resolveToken(owner,s);
  const modelTasks=runtime().MODEL_FIRST_ROUTER!=='false';
  const pairedMessage=!privateCallback&&String(message?.chat?.id)===s.telegramChatId&&String(message?.from?.id)===s.telegramUserId;
  const pairedText=pairedMessage&&typeof message?.text==='string';
  const forwarded=!!(message?.forward_origin||message?.forward_from||message?.forward_from_chat||message?.forward_sender_name||message?.forward_date||message?.is_automatic_forward);
  const pair={chatId:String(s.telegramChatId),userId:String(s.telegramUserId)};
  const inboxEdit=pairedMessage&&!forwarded?await inbox.inboxEditPrompt(owner,pair,replyTo):null;
  if(!privateCallback&&typeof message?.text!=='string'&&(inboxEdit||!voiceOf(message)&&!(pairedMessage&&telegramImageOf(message)))){
   if(inboxEdit&&await beginDelivery('Inbox edit text required')){
    deliveryStarted=true;
    await sendPlainText(owner,'Send the complete reply as text under 3,000 characters',pair);
   }
   await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=?').bind('done',Date.now(),update.update_id).run();
   return;
  }
  // Image evidence. Only the linked owner's own caption, typed text or reply text is a command; a forwarded
  // caption and anything written inside the picture never are. The bytes join the turn as an ordinary upload.
  let imageTurn:{messageId:number;privacyRevision?:number}|null=null,imageFile:File|null=null;
  let imageFence:()=>Promise<boolean>=async()=>true;
  if(pairedMessage){
   const finishImage=async(notice?:string)=>{
    if(notice){if(!await beginDelivery('Telegram image notice'))return;deliveryStarted=true;await sendPlainText(owner,notice,pair);}
    // Only this claim, or the notice it just delivered, is finished: a row a forget retired stays retired.
    await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind('done',Date.now(),update.update_id,notice?'sending':'processing',notice?'Telegram image notice':claimId).run();
   };
   const own=typeof message.text==='string'?null:telegramImageOf(message),messageId=Number(message.message_id);
   // Step 1: which image message, if any, this update names. Nothing is downloaded yet.
   let bound=0,command='',explicit=false;
   if(own){
    if('problem' in own){await finishImage(telegramImageNotice(own.problem));return;}
    const album=message.media_group_id!==undefined;
    const caption=typeof message.caption==='string'?message.caption.trim():'';
    await rememberTelegramImage(owner,{...pair,messageId,updateId:update.update_id,image:own.image,forwarded,album,captioned:!!caption,claimId,privacyRevision:admittedRevision});
    if(forwarded||!caption||caption.startsWith('/')){await finishImage();return;}
    if(album){await finishImage(TELEGRAM_IMAGE_ALBUM);return;}
    bound=messageId;command=caption;explicit=true;
   }else if(typeof message.text==='string'&&!forwarded&&!message.text.startsWith('/')&&!inboxEdit){
    const replied=message.reply_to_message as Data|undefined;
    const repliedImage=Number.isSafeInteger(replyTo)&&String(replied?.from?.id)===pair.userId&&!replied?.from?.is_bot?telegramImageOf(replied):null;
    if(repliedImage){
     // An explicit reply names its image. It is used only through the reference bound to this chat and privacy revision.
     if('problem' in repliedImage){await finishImage(telegramImageNotice(repliedImage.problem));return;}
     bound=replyTo;command=message.text;explicit=true;
    }else if(!Number.isSafeInteger(replyTo)&&adoptsRecentImage(message.text)){
     // Typed text that points at media adopts an image only when exactly one eligible standalone image is waiting.
     const mine=await claimedTelegramImage(owner,update.update_id);
     if(mine)bound=mine.messageId;
     else{
      // An earlier image update that is still being handled cannot be judged, even beside an older eligible image:
      // ask first, never guess and never answer as if there were none.
      if(await imageUpdateInFlight(pair.chatId,update.update_id)){await finishImage(TELEGRAM_IMAGE_ARRIVING);return;}
      const recent=await recentTelegramImages(owner,pair,{beforeMessageId:messageId,updateId:update.update_id});
      if(recent.length>1){await finishImage(TELEGRAM_IMAGE_WHICH);return;}
      if(recent.length===1&&await claimTelegramImage(owner,recent[0].id,update.update_id,true))bound=recent[0].messageId;
     }
     if(bound)command=message.text;
    }
   }
   if(bound){
    imageTurn={messageId:bound};
    // Step 2: a turn this update already committed is replayed from its receipt (after a rejected send), so the
    // image is not resolved or downloaded again and a since-expired file cannot turn a saved review into a failure.
    const committed=(await readTurn(owner,turnRecordId(owner,`telegram:${token.split(':')[0]}:${update.update_id}`)))?.status==='succeeded';
    if(!committed){
     const ref=await telegramImageRefFor(owner,pair,bound);
     if(!ref){await finishImage(TELEGRAM_IMAGE_RESEND);return;}
     // Consumed on use: an image named explicitly is not left for a later bare request to adopt.
     if(explicit)await claimTelegramImage(owner,ref.id,update.update_id);
     imageTurn.privacyRevision=ref.privacyRevision;
     // Pair, privacy revision (through the reference) and this update's claim must all still hold.
     imageFence=async()=>{
      const current=await settings(owner);
      return current.telegramChatId===pair.chatId&&current.telegramUserId===pair.userId&&!!await telegramImageRefFor(owner,pair,bound)
       &&!!await db().prepare('SELECT 1 AS held FROM telegram_updates WHERE id=? AND status=? AND reply=?').bind(update.update_id,'processing',claimId).first();
     };
     // Nothing is fetched for an update a forget or re-link already retired.
     if(!await imageFence()){await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind('done',Date.now(),update.update_id,'processing',claimId).run();return;}
     try{imageFile=await downloadTelegramImage(ref,bound,{getFile:id=>call(token,'getFile',{file_id:id}) as Promise<Data>,download:(path,limit)=>downloadTelegramFile(token,path,limit)});}
     catch(error){if(!(error instanceof TelegramImageError))throw error;await finishImage(telegramImageNotice(error.problem));return;}
     if(!await imageFence()){
      // Same chat, so only the privacy revision or the reference changed: say the image is gone. A re-link gets nothing.
      const current=await settings(owner);
      if(current.telegramChatId===pair.chatId&&current.telegramUserId===pair.userId){await finishImage(TELEGRAM_IMAGE_RESEND);return;}
      await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind('done',Date.now(),update.update_id,'processing',claimId).run();
      return;
     }
    }
    message.text=command;
   }
  }
  const taskStarted=monotonicNow();
  const rideOutcomeControl=pairedText&&!imageTurn&&/\bride\b/i.test(message.text)
   &&!!(await import('./ride-handoff')).rideOutcomeIntent(message.text);
  const task=modelTasks&&pairedText&&!imageTurn&&!rideOutcomeControl?await (await import('./telegram-task-routing')).routeOwnerTelegramTask(owner,{
   text:message.text,replyTo,chatId:pair.chatId,userId:pair.userId,timeZone:s.timeZone,forwarded,inboxEditAvailable:!!inboxEdit,
  }):null;
  if(task)askMs=elapsedMs(taskStarted,monotonicNow());
  const selectedTask=task&&'tool' in task?task.tool:null;
  const allows=(tool:TelegramTaskTool)=>!imageTurn&&(!modelTasks||selectedTask===tool);
  const taskNotice=task&&'notice' in task?task.notice:modelTasks&&pairedText&&forwarded&&!selectedTask
   ?'Tell me what to do with the forwarded message, or reply to the prompt that asked for it':null;
  if(task||taskNotice){
   const current=await settings(owner);
   if(current.telegramChatId!==s.telegramChatId||current.telegramUserId!==s.telegramUserId){
    await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind('done',Date.now(),update.update_id,'processing',claimId).run();
    return;
   }
  }
  const advisoryApi=await import('./inbox-advisory');
  if((privateCallback||allows('continue_whatsapp_advisory'))&&await advisoryApi.handleWhatsAppAdvisoryTelegramUpdate(owner,update)){
   await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind('done',Date.now(),update.update_id,'processing',claimId).run();
   return;
  }
  let specialTaskHandled=false;
  if(taskNotice){
   if(!await beginDelivery('Telegram task clarification'))return;deliveryStarted=true;
   await sendActionText(token,String(message.chat.id),taskNotice);
   replyDelivered=true;deliveredAt=Date.now();deliveredReply=true;specialTaskHandled=true;
  }
  const meetingApi=await import('./whatsapp-meeting-booking');
  const ownerSourcePending=!privateCallback&&!specialTaskHandled&&allows('supply_whatsapp_source')?await meetingApi.claimWhatsAppOwnerSourceFollowup(owner,update):null;
  if(ownerSourcePending){
   if(!await beginDelivery(`Owner-supplied ${ownerSourcePending.purpose} source`))return;deliveryStarted=true;
   if(ownerSourcePending.purpose==='hiking'){
    await advisoryApi.createOwnerSuppliedHikingAdvisory(owner,{text:ownerSourcePending.text,senderName:ownerSourcePending.senderName,promptMessageId:ownerSourcePending.promptMessageId,updateId:ownerSourcePending.claimUpdateId});
   }else{
    const supplied=await advisoryApi.saveOwnerSuppliedWhatsAppMessage(owner,{text:ownerSourcePending.text,senderName:ownerSourcePending.senderName||undefined,promptMessageId:ownerSourcePending.promptMessageId,updateId:ownerSourcePending.claimUpdateId});
    const sourceQuery=ownerSourcePending.text;
    const {runWhatsAppMeetingBookingForOwner}=await import('./whatsapp-meeting-booking-provider');
    const booking=await runWhatsAppMeetingBookingForOwner({ownerId:owner,conversationId:ownerSourcePending.conversationId,ownerRequest:ownerSourcePending.ownerRequest,sourceQuery,expectedSource:{id:supplied.id,eventHash:supplied.eventHash,kind:'owner_supplied'},executionId:ownerSourcePending.executionId});
    if(booking.status==='needs_clarification'&&booking.followUp&&booking.source){
     const promptMessageId=await sendActionText(token,ownerSourcePending.chatId,booking.message);
     await meetingApi.saveWhatsAppMeetingFollowup(owner,{promptMessageId,chatId:ownerSourcePending.chatId,userId:ownerSourcePending.userId,ownerRequest:ownerSourcePending.ownerRequest,sourceQuery,executionId:ownerSourcePending.executionId,conversationId:ownerSourcePending.conversationId,source:booking.source});
    }else await sendWhatsAppMeetingResult(owner,token,ownerSourcePending.chatId,ownerSourcePending.userId,booking);
   }
   await meetingApi.completeWhatsAppOwnerSourceFollowup(owner,ownerSourcePending);
   replyDelivered=true;deliveredAt=Date.now();deliveredReply=true;specialTaskHandled=true;
  }
  const pendingMeeting=!privateCallback&&!specialTaskHandled&&allows('continue_whatsapp_meeting')?await meetingApi.claimWhatsAppMeetingFollowup(owner,update):null;
  if(pendingMeeting){
   const {runWhatsAppMeetingBookingForOwner}=await import('./whatsapp-meeting-booking-provider');
   const ownerRequest=`${pendingMeeting.ownerRequest}\nOwner’s exact reply to the requested details: ${message.text}`;
   const booking=await runWhatsAppMeetingBookingForOwner({ownerId:owner,conversationId:pendingMeeting.conversationId,ownerRequest,ownerClarification:message.text,sourceQuery:pendingMeeting.sourceQuery,expectedSource:pendingMeeting.source,executionId:pendingMeeting.executionId});
   if(!await beginDelivery('WhatsApp meeting clarification'))return;deliveryStarted=true;
   if(booking.status==='needs_clarification'&&booking.followUp&&booking.source){
    const promptMessageId=await sendActionText(token,pendingMeeting.chatId,booking.message);
    await meetingApi.saveWhatsAppMeetingFollowup(owner,{promptMessageId,chatId:pendingMeeting.chatId,userId:pendingMeeting.userId,ownerRequest,sourceQuery:pendingMeeting.sourceQuery,executionId:pendingMeeting.executionId,conversationId:pendingMeeting.conversationId,source:booking.source});
   }else await sendWhatsAppMeetingResult(owner,token,pendingMeeting.chatId,pendingMeeting.userId,booking);
   await meetingApi.completeWhatsAppMeetingFollowup(owner,pendingMeeting);
   replyDelivered=true;deliveredAt=Date.now();deliveredReply=true;specialTaskHandled=true;
  }
  if(!privateCallback&&typeof message.text!=='string'){
   // Voice note: only from the linked chat, transcribed once per file, never an approval.
   if(String(message.chat.id)!==s.telegramChatId||String(message.from.id)!==s.telegramUserId){await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=?').bind('done',Date.now(),update.update_id).run();return;}
   const voice=voiceOf(message)!;
   const {ingestVoiceMessage,voicePromptFor,openaiTranscriptionAdapter}=await import('./voice-input');
   const transcript=await ingestVoiceMessage(owner,{updateId:update.update_id,messageId:Number(message.message_id)||0,chatId:String(message.chat.id),fileId:String(voice.file_id),fileUniqueId:String(voice.file_unique_id),durationSec:Number(voice.duration)||0,mimeType:String(voice.mime_type||'audio/ogg'),fileSize:typeof voice.file_size==='number'?voice.file_size:null,caption:typeof message.caption==='string'?message.caption:null},{download:async(fileId,limit)=>{const file=await call(token,'getFile',{file_id:fileId}) as Data;return telegramFile(owner,String(file.file_path||''),limit);},adapter:options.transcriptionAdapter??openaiTranscriptionAdapter()});
   const usable=voicePromptFor(transcript);
   if(usable.kind!=='prompt'){if(!await beginDelivery('voice note notice'))return;deliveryStarted=true;await call(token,'sendMessage',{chat_id:message.chat.id,text:usable.kind==='approval_refused'?'Voice notes can’t approve or confirm anything. Tap the button on the review message instead':usable.reason.replace(/\.$/,'')});await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=?').bind('done',Date.now(),update.update_id).run();return;}
   message.text=usable.text;voiceDerived=true;
  }
  if(specialTaskHandled){
   // A typed task reply or clarification was already handled.
  }else if(callback){
   await processActionCallback(owner,token,callback,claimId,update.update_id,()=>{deliveryStarted=true;actionCallbackStarted=true;});
  }else if(privateCallback){
   await answerActionCallback(token,privateCallback.id,'That action is no longer available.');
  }else if(message.text.startsWith('/start ')){
   const raw=await keyGet('telegram-link');const link=raw?JSON.parse(raw):null;
  if(link&&link.owner===owner&&link.expiresAt>Date.now()&&
     (link.botId===undefined||link.botId===token.split(':',1)[0])&&constantTimeEqual(message.text.slice(7).trim(),link.code)){
    const {noStudentChatSql}=await import('./student-telegram');
    const chat=String(message.chat.id),user=String(message.from.id),at=Date.now();
    const assigned=db().prepare(`INSERT INTO keys(key,value,updated_at)
     SELECT ?,json_set(COALESCE((SELECT value FROM keys WHERE key=?),'{}'),'$.telegramChatId',?,'$.telegramUserId',?,'$.telegramLinkRevision',?),?
     WHERE (SELECT value FROM keys WHERE key='telegram-link')=? AND (json_type(?,'$.revision') IS NULL OR
      (SELECT json_extract(value,'$.telegramLinkRevision') FROM keys WHERE key=?) IS json_extract(?,'$.revision'))
      AND ${noStudentChatSql}
     ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
     .bind('settings:'+owner,'settings:'+owner,chat,user,crypto.randomUUID(),at,raw,raw,'settings:'+owner,raw,chat);
    const [assignment]=await db().batch([assigned,db().prepare("DELETE FROM keys WHERE key='telegram-link' AND value=? AND (SELECT json_extract(value,'$.telegramChatId') FROM keys WHERE key=?)=?").bind(raw,'settings:'+owner,chat)]);
    if(assignment.meta.changes){if(!await beginDelivery('link acknowledgement'))return;deliveryStarted=true;await call(token,'sendMessage',{chat_id:message.chat.id,text:'Ok, Oron’s linked. Send a question, scout an item, or ask for /brief.'});}
   }
  }else if(String(message.chat.id)===s.telegramChatId&&String(message.from.id)===s.telegramUserId){
   const goalReplyId=replyTo;
   let diningFirst:Awaited<ReturnType<typeof diningRequestFor>>=null;
   const goalReply=!voiceDerived&&allows('record_goal_checkin')&&Number.isSafeInteger(goalReplyId)&&(await import('./accountability')).classifyCheckinReply(message.text).kind!=='unknown'&&await keyGet(`goal-checkin:${owner}:${goalReplyId}`);
   if(!voiceDerived&&inboxEdit&&allows('edit_inbox_reply')){
    if(!await beginDelivery('Inbox reply edit'))return;deliveryStarted=true;
    await inbox.applyTelegramInboxEdit(owner,inboxEdit,message.text);
   }
   else if(goalReply){
    if(!await beginDelivery('goal check-in response'))return;deliveryStarted=true;
    const {answerGoalCheckin}=await import('./accountability');
    const answer=await answerGoalCheckin(owner,goalReplyId,String(message.chat.id),String(message.from.id),message.text.trim());
    await call(token,'sendMessage',{chat_id:message.chat.id,text:answer||'That check-in is no longer available'});
   }
   else if(!voiceDerived&&allows('continue_form_review')&&Number.isSafeInteger(goalReplyId)&&await keyGet(`form-review:${owner}:${goalReplyId}`)){
    if(!await beginDelivery('form review reply'))return;deliveryStarted=true;
    const forms=await import('./telegram-forms');
    await forms.replyTelegramForm(await telegramFormDeps(token),owner,String(message.chat.id),String(message.from.id),goalReplyId,message.text);
   }
   else if(!voiceDerived&&allows('start_form_review')&&(await import('./telegram-forms')).isFormRequest(message.text)){
    if(!await beginDelivery('form draft'))return;deliveryStarted=true;
    const forms=await import('./telegram-forms');
    await forms.startTelegramForm(await telegramFormDeps(token),owner,String(message.chat.id),String(message.from.id),forms.formRequestUrl(message.text.trim()));
   }
   else if(!voiceDerived&&allows('continue_dining_lookup')&&Number.isSafeInteger(goalReplyId)&&await keyGet(`dining:${owner}:${goalReplyId}`)){
    if(!await beginDelivery('dining reply'))return;deliveryStarted=true;
    await (await import('./telegram-dining')).replyTelegramDining(await telegramDiningDeps(token,owner,pair),owner,pair.chatId,pair.userId,goalReplyId,message.text);
   }
   else if(!voiceDerived&&selectedTask==='continue_recent_dining_details'&&task&&'tool' in task&&task.diningPromptId!==undefined){
    if(!await beginDelivery('dining details'))return;deliveryStarted=true;
    const deps=await telegramDiningDeps(token,owner,pair);
    const handled=await (await import('./telegram-dining')).replyTelegramDining(deps,owner,pair.chatId,pair.userId,task.diningPromptId,message.text,true);
    if(!handled)await deps.send(pair.chatId,'That question changed. Reply to my latest message');
   }
   else if(!voiceDerived&&!imageTurn&&(selectedTask==='start_dining_lookup'||!modelTasks&&(diningFirst=await diningRequestFor(message.text)))){
    if(!await beginDelivery('dining request'))return;deliveryStarted=true;
    const started=await (await import('./telegram-dining')).startTelegramDining(await telegramDiningDeps(token,owner,pair,diningFirst??undefined),owner,pair.chatId,pair.userId,message.text);
    if(!started)await sendActionText(token,String(message.chat.id),'Which restaurant should I check for a table?');
   }
   else if(!voiceDerived&&allows('reopen_action_review')&&matchTelegramReviewCommand(message.text)){if(!await beginDelivery('review recovery'))return;deliveryStarted=true;await reviewPendingAction(owner,token,String(message.chat.id),String(message.from.id),message.text);}
   else if(!voiceDerived&&allows('show_telegram_start')&&message.text.trim()==='/start'){if(!await beginDelivery('start response'))return;deliveryStarted=true;await call(token,'sendMessage',{chat_id:message.chat.id,text:'Ok, you’re all set. Send me a question or ask for /brief.'});}
   else if(!voiceDerived&&allows('prepare_whatsapp_meeting')&&isWhatsAppMeetingBookingCandidate(message.text)){
    const conversation=await conversationStore(db()).defaultConversation(owner);
    const {runWhatsAppMeetingBookingForOwner}=await import('./whatsapp-meeting-booking-provider');
    const booking=await runWhatsAppMeetingBookingForOwner({ownerId:owner,conversationId:conversation.id,ownerRequest:message.text,executionId:`telegram:${token.split(':')[0]}:${update.update_id}:whatsapp-meeting`});
    if(!await beginDelivery('WhatsApp meeting booking'))return;deliveryStarted=true;
    if(booking.status==='needs_clarification'&&booking.followUp==='owner_message'){
     const promptMessageId=await sendActionText(token,String(message.chat.id),booking.message);
     await meetingApi.saveWhatsAppOwnerSourceFollowup(owner,{promptMessageId,chatId:String(message.chat.id),userId:String(message.from.id),ownerRequest:message.text,sourceQuery:message.text,executionId:`telegram:${token.split(':')[0]}:${update.update_id}:whatsapp-meeting`,conversationId:conversation.id,senderName:sourceContactName(message.text)});
    }else if(booking.status==='needs_clarification'&&booking.followUp&&booking.source){
     const promptMessageId=await sendActionText(token,String(message.chat.id),booking.message);
     await meetingApi.saveWhatsAppMeetingFollowup(owner,{promptMessageId,chatId:String(message.chat.id),userId:String(message.from.id),ownerRequest:message.text,sourceQuery:message.text,executionId:`telegram:${token.split(':')[0]}:${update.update_id}:whatsapp-meeting`,conversationId:conversation.id,source:booking.source});
    }else await sendWhatsAppMeetingResult(owner,token,String(message.chat.id),String(message.from.id),booking);
    replyDelivered=true;deliveredAt=Date.now();deliveredReply=true;
   }
   else{const lookup=!voiceDerived&&allows('look_up_whatsapp_invitation')&&isWhatsAppAdvisoryLookupCandidate(message.text)?await advisoryApi.requestWhatsAppAdvisoryLookup(owner,message.text,update.update_id):{handled:false as const};
    if(lookup.handled){if(!await beginDelivery('WhatsApp invitation lookup'))return;deliveryStarted=true;
     if(lookup.sourceReplyNeeded){
      const promptMessageId=await sendActionText(token,String(message.chat.id),lookup.message||'Reply directly with the exact invitation text. It will be treated as owner-supplied and unverified.');
      const conversation=await conversationStore(db()).defaultConversation(owner);
      const senderName=sourceContactName(message.text);
      await meetingApi.saveWhatsAppOwnerSourceFollowup(owner,{promptMessageId,chatId:String(message.chat.id),userId:String(message.from.id),purpose:'hiking',ownerRequest:message.text,sourceQuery:message.text,executionId:`telegram:${token.split(':')[0]}:${update.update_id}:whatsapp-hiking`,conversationId:conversation.id,senderName});
     }else await sendPlainText(owner,lookup.message||'I couldn’t find a recent WhatsApp invitation advisory to match that request.');
     replyDelivered=true;deliveredAt=Date.now();deliveredReply=true;}
    else if(selectedTask){
     if(!await beginDelivery('Telegram task no longer available'))return;deliveryStarted=true;
     await sendActionText(token,String(message.chat.id),'I couldn’t use that reply. Try again from the latest prompt');
    }
    else{const prompt=message.text==='/brief'?'Give me my morning brief from my saved sources: priorities, useful updates and outstanding decisions.':message.text==='/help'?'What can I ask you to do in Telegram? Keep it short.':message.text;const allowed=visualPreference(message.text);
    const includeSource=allowed.links&&asksForSourceLinks(message.text);
    const askOptions={telegramComputerOrigin:{updateId:update.update_id,chatId:String(message.chat.id),userId:String(message.from.id),includeSource},generatedPrompt:message.text==='/brief',voiceDerived,ownerTelegramText:!forwarded&&!voiceDerived&&!message.text.startsWith('/'),telegramCommitmentPair:{chatId:String(message.chat.id),userId:String(message.from.id)},deferMemoryJob:true,...(options.waitUntil?{waitUntil:(promise:Promise<unknown>)=>options.waitUntil!(promise)}:{})};const askStarted=monotonicNow();
    // One durable turn per bot update: a committed answer is replayed from its
    // saved receipt (after a crash or a definite send rejection), never regenerated.
    // Completed and replayed outcomes both carry the original user-message ID, so
    // deferred memory learning is released exactly once, after confirmed delivery.
    const conversation=await conversationStore(db()).defaultConversation(owner);
    const retireUnpairedTurn=async()=>{
     const current=await settings(owner),original=askOptions.telegramCommitmentPair;
     if(current.telegramChatId===original.chatId&&current.telegramUserId===original.userId)return false;
     await db().prepare("UPDATE telegram_updates SET status='done',updated_at=? WHERE id=? AND status='processing' AND reply=?")
      .bind(Date.now(),update.update_id,claimId).run();
     return true;
    };
    const stopTyping=typingWhileSlow(token,String(message.chat.id));
    let uploads:ModelAttachment[]=[],imageFailure:string|null=null;
    const outcome=await executeTurn({owner,conversationId:conversation.id,key:`telegram:${token.split(':')[0]}:${update.update_id}`,requestHash:await turnFingerprint({owner,conversationId:conversation.id,channel:'telegram',prompt,...(imageTurn?{image:{messageId:imageTurn.messageId}}:{})}),channel:'telegram',retryFailed:true,waitMs:TURN_LIMITS.backgroundWaitMs,
      // The turn is admitted only at the privacy revision the image arrived under.
      ...(imageTurn?.privacyRevision!==undefined?{privacyRevision:imageTurn.privacyRevision}:{})},
     // The image is stored only once this update owns its turn, as on the web, and only while its fences hold.
     turn=>imageTurn?(async()=>{
      if(!imageFile)throw new HttpError(409,'The image is no longer available.');
      if(!await imageFence())throw new TelegramImageRetired();
      uploads=await saveChatAttachments(owner,conversation.id,[imageFile]);
      // A forget or re-link while the bytes were being stored: no model call, and the catch below removes this upload.
      if(!await imageFence())throw new TelegramImageRetired();
      return ask(owner,prompt,false,undefined,conversation.id,turnAskOptions(owner,turn,askOptions),uploads);
     })():ask(owner,prompt,false,undefined,conversation.id,turnAskOptions(owner,turn,askOptions))).catch(async error=>{
     // A definite no-commit: remove this attempt's upload first, also when the chat was unlinked meanwhile.
     if(imageTurn&&!(error instanceof TurnUncertainError)){
      if(uploads.length){try{await deleteChatAttachments(owner,uploads,conversation.id);}catch{await queueChatAttachmentCleanup(owner,conversation.id,uploads.map(file=>file.id)).catch(()=>undefined);}}
      uploads=[];
     }
     if(await retireUnpairedTurn())return null;
     if(imageTurn&&!(error instanceof TurnUncertainError)){
      // Then retire, retry or tell the owner what happened.
      if(error instanceof TelegramImageRetired){imageFailure=TELEGRAM_IMAGE_RESEND;return null;}
      if(error instanceof TurnPrivacyChangedError){imageFailure=TELEGRAM_IMAGE_RESEND;return null;}
      if(error instanceof InterpretationModelError&&error.role==='turn_router'){
       imageFailure='I couldn’t handle that request just now. Reply to the image to try again';return null;
      }
      const storage=error instanceof HttpError&&error.status===503&&/storage/i.test(error.message);
      const attempts=(await db().prepare('SELECT attempts FROM telegram_updates WHERE id=?').bind(update.update_id).first<{attempts:number}>())?.attempts||0;
      if(storage||error instanceof TypeError||error instanceof HttpError&&(error.status<500||error.status===502)||attempts>=3){imageFailure=storage?telegramImageNotice('storage'):TELEGRAM_IMAGE_FAILED;return null;}
     }
     throw error;
    }).finally(stopTyping);
    if(imageFailure){
     if(!await beginDelivery('Telegram image failure'))return;deliveryStarted=true;
     await sendPlainText(owner,imageFailure,askOptions.telegramCommitmentPair);
     await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=?').bind('done',Date.now(),update.update_id).run();
     return;
    }
    if(!outcome||await retireUnpairedTurn())return;
    const {reply,actionIds=[],userId,assistantId}=telegramTurnReply(outcome);askMs=elapsedMs(askStarted,monotonicNow());
    if(!await beginDelivery(JSON.stringify(reply)))return;
    // Once sending begins, an ambiguous transport result is never automatically replayed.
    deliveryStarted=true;
    const sendStarted=monotonicNow();
    const replyMessageId=await sendReply(owner,reply,{includeSources:includeSource,links:allowed.links,photos:allowed.photos,rich:allowed.plain!==true,binding:askOptions.telegramCommitmentPair});replyDelivered=true;if(userId&&message.text!=='/brief'){const release=async()=>{await db().prepare("UPDATE records SET data=json_set(data,'$.memoryPendingDelivery',json('false')),updated_at=? WHERE owner=? AND kind='message' AND id=? AND json_extract(data,'$.role')='user'").bind(Date.now(),owner,userId).run();const {enqueueMemoryAnchor,refreshAutoMemory}=await import('./auto-memory');await enqueueMemoryAnchor(owner,'message',userId);await refreshAutoMemory(owner,{limit:1,budgetMs:15000});};const work=release().catch(()=>undefined);if(options.waitUntil){try{options.waitUntil(work);}catch{void work;}}else void work;}
    if(assistantId&&actionIds.length){
     const saved=await get(owner,'message',assistantId);
     // The committed response, rather than the wording of the incoming text, identifies a scoped approval.
     // A missing response cannot be used to issue an ordinary unscoped button.
     if(saved?.workflowReceiptCheck){
      const check=saved.workflowReceiptCheck;
      if(replyMessageId&&actionIds.length===1&&actionIds[0]===check.id){
       const action=await ownerActions().get(owner,check.id).catch(()=>null);
       const target=action&&targetFor(action);
       if(action&&target&&action.workflowRunId===saved.workflowRunId&&action.revision===check.revision
        &&(action.status==='unknown'||action.status==='executing')){
        const stopped=check.stopped!==false;
        const {workflowReceiptProof}=await import('./workflow-outcome-recovery');
        const proof=await workflowReceiptProof(owner,action,undefined,stopped);
        if(proof){
         const challenge=await makeActionChallenge(owner,action,target,pair.chatId,pair.userId,replyMessageId,'reconcile',{workflowReceipt:{scope:proof.scope,stopped}});
         await attachActionButton(token,pair.chatId,replyMessageId,challenge.callbackData,'Check status');
        }
       }
      }
     }else if(saved?.commitmentInventoryReply||saved?.commitmentReviewRef){
      const presentingMessage={id:assistantId,conversationId:conversation.id};
      const ref=(await import('./commitment-review')).readCommitmentReviewRef(saved.commitmentReviewRef);
      if(ref&&actionIds.length===1&&ref.actionId===actionIds[0])await sendActionReview(owner,ref.actionId,pair.chatId,pair.userId,token,{
       pendingOnly:true,checkPair:true,commitmentReview:{ref,presentingMessage},
      });
      else await sendPlainText(owner,'That review changed. Ask me to reopen it again',pair);
     }else if(saved)for(const actionId of new Set(actionIds))
      await sendActionReview(owner,actionId,pair.chatId,pair.userId,token,{pendingOnly:true,checkPair:true});
    }
    sendMs=elapsedMs(sendStarted,monotonicNow());deliveredAt=Date.now();deliveredReply=true;}}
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
   const uncertain=actionCallbackStarted||replyDelivered||!(error instanceof TelegramDeliveryError)||error.uncertain;
   const current=await db().prepare('SELECT attempts FROM telegram_updates WHERE id=? AND status=?').bind(update.update_id,'sending').first<{attempts:number}>();
   const nextStatus=uncertain?'uncertain':(current?.attempts||0)>=3?'failed':'pending';
   await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=? AND status=?').bind(nextStatus,Date.now(),update.update_id,'sending').run();
  }
  else{
   const current=await db().prepare('SELECT attempts FROM telegram_updates WHERE id=? AND status=? AND reply=?').bind(update.update_id,'processing',claimId).first<{attempts:number}>();
   const status=(current?.attempts||0)>=3?'failed':'pending';
   await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=? AND status=? AND reply=?').bind(status,Date.now(),update.update_id,'processing',claimId).run();
  }
 }finally{
  if(mediaBearing)await scrubTelegramMediaPayloads(Date.now(),update.update_id).catch(()=>undefined);
 }
}
export async function pollBot(owner:string){
 const token=await resolveToken(owner);const info=await call(token,'getWebhookInfo');if(info.url)throw new HttpError(409,'The bot is using a webhook. Disable it before switching to polling.');
 const leaseKey=`telegram-poll-lease:${owner}`;const now=Date.now();const prior=await keyGet(leaseKey);const lease=prior?JSON.parse(prior) as {until:number}:null;if(lease&&lease.until>now)return {processed:0,busy:true};
 const next=JSON.stringify({until:now+30000});const claim=prior?await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(next,now,leaseKey,prior).run():await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(leaseKey,next,now).run();if(!claim.meta.changes)return {processed:0,busy:true};
 try{
  const offsetKey=`telegram-offset:${owner}`;const offset=Number(await keyGet(offsetKey)||'0');const updates=await call(token,'getUpdates',{offset,limit:20,timeout:0,allowed_updates:['message','callback_query','business_connection','business_message','edited_business_message','deleted_business_messages']}) as Data[];let accepted=0;
  for(const update of updates){if(await (await import('./inbox-telegram')).handleInboxTelegramUpdate(owner,update)){accepted++;continue;}await enqueueUpdate(update);accepted++;}
  if(updates.length)await keySet(offsetKey,String(updates[updates.length-1].update_id+1));
  const drained=await drainTelegram();return {processed:drained.processed,received:updates.length,accepted};
 }finally{await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind(leaseKey,next).run();}
}
export async function registerWebhook(owner:string){
 const webhookUrl=configuredWebhookUrl(true)!;
 const secret=runtime().TELEGRAM_WEBHOOK_SECRET||'';
 if(secret.length<16)throw new HttpError(503,'Instant Telegram replies need a stronger relay secret.');
 const saved=await settings(owner),expected=telegramConnectionSnapshot(saved);
 const ready=telegramConnectionSnapshot({...saved,telegramTransport:'webhook',telegramWebhookUrl:webhookUrl});
 const token=await resolveToken(owner,saved);
 const connectionChanged=()=>new HttpError(409,'The linked Telegram connection changed. Check the current connection before enabling instant replies.');
 const assertRelayCurrent=()=>{
  if(configuredWebhookUrl()!==webhookUrl||runtime().TELEGRAM_WEBHOOK_SECRET!==secret||
     (!saved.telegramToken&&runtime().TELEGRAM_BOT_TOKEN!==token))throw connectionChanged();
 };
 const assertCurrent=async()=>{
  const current=telegramConnectionSnapshot(await settings(owner));
  if(current!==expected&&current!==ready)throw connectionChanged();
  assertRelayCurrent();
 };
 const callForConnection=async(method:'setWebhook'|'getWebhookInfo',payload?:Data)=>{
  await assertCurrent();
  try{return await call(token,method,payload) as Data;}
  catch(error){await assertCurrent();throw error;}
 };
 await callForConnection('setWebhook',{url:webhookUrl,secret_token:secret,allowed_updates:['message','callback_query','business_connection','business_message','edited_business_message','deleted_business_messages'],max_connections:1});
 const status=webhookSummary(await callForConnection('getWebhookInfo'),webhookUrl);
 if(!status.active){
  await assertCurrent();
  throw new HttpError(502,'Telegram did not confirm the instant-reply relay.');
 }
 assertRelayCurrent();
 const stamped=await telegramSettingsUpdate(owner,
  "json_set(value,'$.telegramTransport','webhook','$.telegramWebhookUrl',?)",[webhookUrl],expected,ready).run();
 if(!stamped.meta.changes)throw connectionChanged();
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
 const callback=privateCallbackUpdate(update),message=update.message;
 const owner=await keyGet('owner');if(!owner)return;
 const cfg=await settings(owner);
 if(callback){
  if(String(callback.message.chat.id)!==cfg.telegramChatId||String(callback.from.id)!==cfg.telegramUserId)return;
  await db().prepare('INSERT OR IGNORE INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').bind(update.update_id,'pending',JSON.stringify(update),Date.now()).run();return;
 }
 if(!message?.from?.id||message.from.is_bot||message.chat?.type!=='private'||(typeof message.text!=='string'&&!voiceOf(message)&&!telegramImageOf(message)))return;
 const isLinked=String(message.chat.id)===cfg.telegramChatId&&String(message.from.id)===cfg.telegramUserId;
 if(!isLinked&&typeof message.text!=='string')return;
 if(!isLinked){const raw=await keyGet('telegram-link');const link=raw?JSON.parse(raw):null;if(!message.text.startsWith('/start ')||!link||link.expiresAt<=Date.now()||!constantTimeEqual(message.text.slice(7).trim(),link.code))return;}
 await db().prepare('INSERT OR IGNORE INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').bind(update.update_id,'pending',JSON.stringify(update),Date.now()).run();
}
export async function drainTelegram(){
 await scrubTelegramMediaPayloads().catch(()=>undefined);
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
  if(await (await import('./student-telegram')).studentTelegramUpdate(update))return Response.json({ok:true});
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
