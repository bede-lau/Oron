import {db,runtime,settings} from './store';
import {HttpError} from './auth';
import {ask} from './agent';
import {conversationStore} from './conversations';
import {executeTurn,turnAskOptions,turnFingerprint,TURN_LIMITS,type TurnOutcome} from './turns';
import {renderTelegramReply,splitTelegram} from './format';
import {isQuietTime} from './schedule-time';

/**
 * Authenticated ingress for the separate iMessage bridge. The Photon SDK and its gRPC transport live only in that Node
 * process; this module receives one normalized text message at a time and answers through the existing durable turn.
 * It fails closed: an unsigned, replayed, oversized, wrong-project, unbound, group, outbound or non-text delivery never
 * reaches the agent. Phone numbers never arrive here, only HMAC keys the bridge derives from them.
 */
export const IMESSAGE_PATHS={inbound:'/api/imessage/inbound',delivery:'/api/imessage/delivery',pending:'/api/imessage/pending'} as const;
export const IMESSAGE_LIMITS={minSecretChars:32,maxBodyBytes:16*1024,skewSeconds:300,nonceTtlSeconds:900,maxTextChars:4000,maxMessageAgeMs:24*60*60_000,maxFutureMs:5*60_000,
 maxAttempts:3,maxSendAttempts:3,sendingStaleMs:180_000,receivedStaleMs:180_000,partChars:2000,maxParts:8,ratePerWindow:30,rateWindowMs:10*60_000,lateReplyMs:10*60_000,pendingBatch:5} as const;
const NONCE_PREFIX='imessage:nonce:',MESSAGE_PREFIX='imessage:msg:',BIND_PREFIX='imessage:bind:',PAIR_PREFIX='imessage:pair:';
const NOTICES={text_only:'I can only read text messages here for now',too_long:'That message is too long for me to read here. Send a shorter one'} as const;
const APPROVAL_LINE='Open Oron on the web to review and approve it';
type Notice=keyof typeof NOTICES;
type MessageState={state:'received'|'reply_ready'|'sending'|'done'|'uncertain'|'failed';attempts:number;sendAttempts:number;at:number;sentAt:number;requestHash:string;conversationId:string;text?:string;notice?:Notice;claim?:string;reason?:string;leaseUntil?:number};
export type IMessageIdentity={projectId:string;lineKey:string;senderKey:string};

const encoder=new TextEncoder();
const hex=(bytes:ArrayBuffer)=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
async function sha256Hex(value:Uint8Array|string){return hex(await crypto.subtle.digest("SHA-256",(typeof value==="string"?encoder.encode(value):value) as BufferSource));}
async function hmacHex(secret:string,message:string){
 const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return hex(await crypto.subtle.sign('HMAC',key,encoder.encode(message)));
}
function constantTimeEqual(a:string,b:string){const x=encoder.encode(a),y=encoder.encode(b);let diff=x.length^y.length;for(let i=0;i<Math.max(x.length,y.length);i++)diff|=(x[i]??0)^(y[i]??0);return diff===0;}
const bridgeSecret=()=>runtime().IMESSAGE_BRIDGE_SECRET||'';
export function imessageEnabled(){return bridgeSecret().length>=IMESSAGE_LIMITS.minSecretChars&&/^[A-Za-z0-9_-]{1,80}$/.test(runtime().IMESSAGE_PROJECT_ID||'');}
/** The only form in which a line or sender number crosses into the Site. */
export async function imessageIdentityKey(secret:string,kind:'line'|'sender',e164:string){return hmacHex(secret,`imessage-${kind}:${e164}`);}
export async function signIMessageRequest(secret:string,timestamp:string,nonce:string,path:string,body:Uint8Array){return hmacHex(secret,`v1.${timestamp}.${nonce}.${path}.${await sha256Hex(body)}`);}

async function boundedBody(request:Request){
 const declared=Number(request.headers.get('content-length'));
 if(Number.isFinite(declared)&&declared>IMESSAGE_LIMITS.maxBodyBytes)throw new HttpError(413,'Payload too large.');
 if(!request.body)return new Uint8Array();
 const reader=request.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>IMESSAGE_LIMITS.maxBodyBytes){await reader.cancel().catch(()=>undefined);throw new HttpError(413,'Payload too large.');}chunks.push(value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}return bytes;
}
/** Verifies the signature over the exact received bytes, then the clock skew, then claims the nonce so a replay is refused. */
export async function verifyIMessageRequest(request:Request,path:string,now=Date.now()){
 if(!imessageEnabled())throw new HttpError(403,'iMessage ingress is not enabled on this Site.');
 const body=await boundedBody(request);
 const timestamp=request.headers.get('x-oron-timestamp')||'',nonce=request.headers.get('x-oron-nonce')||'',auth=request.headers.get('authorization')||'';
 const presented=auth.startsWith('Oron-HMAC ')?auth.slice('Oron-HMAC '.length).trim():'';
 if(!/^\d{9,11}$/.test(timestamp)||!/^[a-f0-9]{16,64}$/.test(nonce)||!/^[a-f0-9]{64}$/.test(presented))throw new HttpError(401,'Unauthorized');
 if(!constantTimeEqual(await signIMessageRequest(bridgeSecret(),timestamp,nonce,path,body),presented))throw new HttpError(401,'Unauthorized');
 if(Math.abs(Math.floor(now/1000)-Number(timestamp))>IMESSAGE_LIMITS.skewSeconds)throw new HttpError(401,'Unauthorized');
 const claimed=await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(NONCE_PREFIX+nonce,String(now),now).run();
 if(!claimed.meta.changes)throw new HttpError(401,'Unauthorized');
 try{await db().prepare('DELETE FROM keys WHERE key COLLATE BINARY>=? AND key COLLATE BINARY<? AND updated_at<?').bind(NONCE_PREFIX,NONCE_PREFIX.slice(0,-1)+';',now-IMESSAGE_LIMITS.nonceTtlSeconds*1000).run();}catch{/* pruning is best-effort */}
 let parsed:unknown;try{parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));}catch{throw new HttpError(400,'The request could not be read.');}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||(parsed as Record<string,unknown>).v!==1)throw new HttpError(400,'The request could not be read.');
 return parsed as Record<string,unknown>;
}

function identityOf(body:Record<string,unknown>):IMessageIdentity{
 const {projectId,lineKey,senderKey}=body;
 if(typeof projectId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(projectId)||typeof lineKey!=='string'||!/^[a-f0-9]{64}$/.test(lineKey)||typeof senderKey!=='string'||!/^[a-f0-9]{64}$/.test(senderKey))throw new HttpError(400,'The request could not be read.');
 return {projectId,lineKey,senderKey};
}
const bindingKey=(identity:IMessageIdentity)=>`${BIND_PREFIX}${identity.projectId}:${identity.lineKey}:${identity.senderKey}`;
/** One sender on one line of one project speaks for exactly one owner. Rebinding to a different owner is refused. */
export async function bindIMessageSender(owner:string,identity:IMessageIdentity){
 identityOf(identity);const now=Date.now();
 await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(bindingKey(identity),owner,now).run();
 if(await boundOwner(identity)!==owner)throw new HttpError(409,'That iMessage sender is linked to another owner.');
}
export async function unbindIMessageSender(owner:string,identity:IMessageIdentity){
 return !!(await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind(bindingKey(identity),owner).run()).meta.changes;
}
const PAIR_ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',PAIR_TTL_MS=10*60_000,PAIR_PATTERN=/^link ([A-HJ-NP-Z2-9]{8})$/i;
/** Owner-session pairing: the signed-in owner gets a short-lived one-time code and texts "link CODE" from the phone to prove possession. Only its hash is stored. */
export async function createIMessagePairing(owner:string,now=Date.now()){
 const secret=runtime().IMESSAGE_BRIDGE_SECRET||'';
 if(secret.length<IMESSAGE_LIMITS.minSecretChars||!runtime().IMESSAGE_PROJECT_ID)throw new HttpError(503,'iMessage is not configured.');
 const code=Array.from(crypto.getRandomValues(new Uint8Array(8)),byte=>PAIR_ALPHABET[byte%32]).join('');
 await db().prepare('DELETE FROM keys WHERE key COLLATE BINARY>=? AND key COLLATE BINARY<? AND (updated_at<? OR value=?)').bind(PAIR_PREFIX,PAIR_PREFIX.slice(0,-1)+';',now-PAIR_TTL_MS,owner).run();
 await db().prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(PAIR_PREFIX+await sha256Hex(code),owner,now).run();
 return {code,expiresAt:now+PAIR_TTL_MS};
}
/** Consumes the code in one conditional delete, so it links at most one sender, and never moves a sender that is already bound. */
async function redeemPairing(identity:IMessageIdentity,body:Record<string,unknown>,now:number){
 const content=body.content as Record<string,unknown>|null;
 if(body.direction!=='inbound'||body.chat!=='dm'||!content||content.type!=='text'||typeof content.text!=='string')return false;
 const match=PAIR_PATTERN.exec(content.text.trim());if(!match)return false;
 const key=PAIR_PREFIX+await sha256Hex(match[1].toUpperCase());
 const row=await db().prepare('SELECT value,updated_at FROM keys WHERE key=?').bind(key).first<{value:string;updated_at:number}>();
 if(!row||row.updated_at<now-PAIR_TTL_MS)return false;
 if(!(await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind(key,row.value).run()).meta.changes)return false;
 try{await bindIMessageSender(row.value,identity);return true;}catch{return false;}
}
async function boundOwner(identity:IMessageIdentity){
 // The configured project is checked before any lookup, so another project's valid keys resolve to nothing.
 if(identity.projectId!==runtime().IMESSAGE_PROJECT_ID)return null;
 return (await db().prepare('SELECT value FROM keys WHERE key=?').bind(bindingKey(identity)).first<{value:string}>())?.value||null;
}

const messageKey=(owner:string,deliveryId:string)=>`${MESSAGE_PREFIX}${owner}:${deliveryId}`;
async function readState(key:string){
 const row=await db().prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{value:string}>();
 return row?{raw:row.value,value:JSON.parse(row.value) as MessageState}:null;
}
/** Every transition is one conditional statement on the exact value read, so of two concurrent callers one wins. */
async function swap(key:string,from:string,to:MessageState,now=Date.now()){
 return !!(await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(JSON.stringify(to),now,key,from).run()).meta.changes;
}
async function admitRate(owner:string,now:number){
 const key=`imessage:rate:${owner}`;
 await db().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=CASE WHEN ?-CAST(substr(keys.value,1,instr(keys.value,':')-1) AS INTEGER)>=? THEN excluded.value ELSE substr(keys.value,1,instr(keys.value,':'))||(CAST(substr(keys.value,instr(keys.value,':')+1) AS INTEGER)+1) END,updated_at=excluded.updated_at").bind(key,`${now}:1`,now,now,IMESSAGE_LIMITS.rateWindowMs).run();
 const value=(await db().prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{value:string}>())?.value||'0:0';
 return Number(value.slice(value.indexOf(':')+1))<=IMESSAGE_LIMITS.ratePerWindow;
}
const ignored=(reason:string)=>({status:'ignored' as const,reason});
const cleanText=(text:string)=>text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,' ').replace(/\r\n?/g,'\n');

/** Accepts one inbound delivery. Rejections are reported by reason only and write nothing for an unbound sender. */
export async function receiveIMessage(body:Record<string,unknown>,now=Date.now()){
 const identity=identityOf(body);
 if(body.platform!=='imessage')return ignored('unsupported_platform');
 const owner=await boundOwner(identity);
 if(!owner){
  if(identity.projectId!==runtime().IMESSAGE_PROJECT_ID)return ignored('wrong_project');
  return ignored(await redeemPairing(identity,body,now)?'linked':'unbound_sender');
 }
 if(body.direction!=='inbound')return ignored('outbound_echo');
 if(body.chat!=='dm')return ignored('group');
 const {messageId,sentAt}=body,content=body.content as Record<string,unknown>|null;
 if(typeof messageId!=='string'||!messageId||messageId.length>200||typeof sentAt!=='number'||!Number.isSafeInteger(sentAt)||!content||typeof content!=='object'||typeof content.type!=='string')throw new HttpError(400,'The request could not be read.');
 if(sentAt<now-IMESSAGE_LIMITS.maxMessageAgeMs||sentAt>now+IMESSAGE_LIMITS.maxFutureMs)return ignored('stale');
 let text='',notice:Notice|undefined;
 if(content.type!=='text')notice='text_only';
 else{
  if(typeof content.text!=='string')throw new HttpError(400,'The request could not be read.');
  text=cleanText(content.text);
  if(!text.trim())return ignored('blank');
  if(text.length>IMESSAGE_LIMITS.maxTextChars){notice='too_long';text='';}
 }
 const deliveryId=await sha256Hex(`${identity.projectId}\n${identity.lineKey}\n${identity.senderKey}\n${messageId}`);
 const key=messageKey(owner,deliveryId);
 const conversation=await conversationStore(db()).defaultConversation(owner);
 const requestHash=await turnFingerprint({owner,conversationId:conversation.id,channel:'imessage',prompt:notice||text});
 const initial:MessageState={state:'received',attempts:0,sendAttempts:0,at:now,sentAt,requestHash,conversationId:conversation.id,...(notice?{notice}:{text})};
 const inserted=await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(key,JSON.stringify(initial),now).run();
 if(inserted.meta.changes&&!await admitRate(owner,now)){
  const current=await readState(key);if(current)await swap(key,current.raw,{...current.value,state:'failed',reason:'rate_limited',text:undefined},now);
  return {status:'rate_limited' as const,deliveryId};
 }
 const current=await readState(key);
 if(!current)throw new HttpError(503,'The message could not be saved.');
 // The same provider message ID with different content is never treated as the earlier message.
 if(current.value.requestHash!==requestHash)return ignored('id_conflict');
 return advance(owner,deliveryId,now);
}

type AskResult={reply:unknown;actionIds?:string[]};
function turnParts(outcome:TurnOutcome<AskResult>):{parts:string[]}|{busy:true}|{terminal:string}|{retry:true}{
 const reply=outcome.kind==='completed'?{reply:outcome.result.reply,actionIds:outcome.result.actionIds}:outcome.kind==='replayed'?{reply:outcome.receipt.reply,actionIds:outcome.receipt.actionIds}:null;
 if(reply){
  const rendered=splitTelegram(renderTelegramReply(reply.reply),IMESSAGE_LIMITS.partChars).map(part=>part.text.trim()).filter(Boolean).slice(0,IMESSAGE_LIMITS.maxParts);
  if(!rendered.length)return {terminal:'empty_reply'};
  // Approval never happens over iMessage: a drafted action stays pending until the owner reviews it in Oron.
  if(reply.actionIds?.length)rendered.push(APPROVAL_LINE);
  return {parts:rendered};
 }
 if(outcome.kind==='queued'||outcome.kind==='pending')return {busy:true};
 if(outcome.kind==='failed'&&outcome.errorCode!=='queue_expired'&&outcome.errorCode!=='conversation_deleted')return {retry:true};
 // Unconfirmed, cancelled or no longer disclosable (deleted, forgotten, revoked): never regenerate.
 return {terminal:outcome.kind==='failed'?String(outcome.errorCode):'undisclosable'};
}
async function replyParts(owner:string,deliveryId:string,state:MessageState,prompt:string|null){
 if(state.notice)return {parts:[NOTICES[state.notice]]};
 const outcome=await executeTurn<AskResult>({owner,conversationId:state.conversationId,key:`imessage:${deliveryId}`,requestHash:state.requestHash,channel:'imessage',retryFailed:true,waitMs:TURN_LIMITS.backgroundWaitMs},turn=>{
  // A replay-only read (the message text is already scrubbed) must never start a new generation.
  if(prompt===null)throw new HttpError(409,'The reply is no longer available.');
  return ask(owner,prompt,false,undefined,state.conversationId,turnAskOptions(owner,turn,{}));
 });
 return turnParts(outcome);
}
/** Moves a saved message from received to reply_ready. Safe to call again for a duplicate or recovered delivery. */
async function advance(owner:string,deliveryId:string,now:number):Promise<{status:'ready'|'processing'|'retry'|'duplicate'|'dropped';deliveryId:string;state?:string;retryAfterMs?:number}>{
 const key=messageKey(owner,deliveryId);let current=await readState(key);
 if(!current)return {status:'dropped',deliveryId};
 if(current.value.state==='sending'&&now-current.value.at>IMESSAGE_LIMITS.sendingStaleMs){
  // The bridge stopped between claiming the send and reporting it: the outcome is unknown and is never resent.
  await swap(key,current.raw,{...current.value,state:'uncertain',at:now,claim:undefined},now);current=await readState(key);if(!current)return {status:'dropped',deliveryId};
 }
 if(current.value.state==='reply_ready')return {status:'ready',deliveryId};
 if(current.value.state!=='received')return {status:'duplicate',deliveryId,state:current.value.state};
 if(current.value.attempts>=IMESSAGE_LIMITS.maxAttempts){await swap(key,current.raw,{...current.value,state:'failed',reason:'attempts',text:undefined,at:now},now);return {status:'dropped',deliveryId};}
 // One caller works on a message at a time; a second delivery of it waits instead of taking over a live attempt.
 if((current.value.leaseUntil||0)>now)return {status:'processing',deliveryId,retryAfterMs:2000};
 const claimed:MessageState={...current.value,attempts:current.value.attempts+1,at:now,leaseUntil:now+IMESSAGE_LIMITS.receivedStaleMs};
 if(!await swap(key,current.raw,claimed,now))return {status:'processing',deliveryId,retryAfterMs:2000};
 const raw=JSON.stringify(claimed);
 let result:Awaited<ReturnType<typeof replyParts>>;
 try{result=await replyParts(owner,deliveryId,claimed,claimed.text??null);}catch{result={retry:true};}
 if('parts' in result)return await swap(key,raw,{...claimed,state:'reply_ready',text:undefined,leaseUntil:undefined,at:Date.now()})?{status:'ready',deliveryId}:{status:'processing',deliveryId,retryAfterMs:2000};
 if('busy' in result){await swap(key,raw,{...claimed,attempts:claimed.attempts-1,leaseUntil:undefined});return {status:'processing',deliveryId,retryAfterMs:2000};}
 if('retry' in result&&claimed.attempts<IMESSAGE_LIMITS.maxAttempts){await swap(key,raw,{...claimed,leaseUntil:undefined});return {status:'retry',deliveryId,retryAfterMs:5000};}
 await swap(key,raw,{...claimed,state:'failed',reason:'terminal' in result?result.terminal:'attempts',text:undefined,leaseUntil:undefined,at:Date.now()});
 return {status:'dropped',deliveryId};
}

async function ownerQuietHold(owner:string,state:MessageState,now:number){
 if(now-state.sentAt<=IMESSAGE_LIMITS.lateReplyMs)return false;
 const saved=await settings(owner);
 const hours=saved.quietHours as {start?:unknown;end?:unknown}|undefined;
 return isQuietTime(now,typeof saved.timeZone==='string'&&saved.timeZone?saved.timeZone:'Europe/London',typeof hours?.start==='string'&&typeof hours.end==='string'?{start:hours.start,end:hours.end}:{start:'22:00',end:'07:00'});
}
/** The bridge claims a send, then reports exactly one outcome. Only a definite provider rejection returns the reply to the queue. */
export async function deliverIMessage(body:Record<string,unknown>,now=Date.now()){
 const identity=identityOf(body);const owner=await boundOwner(identity);
 if(!owner)return ignored(identity.projectId!==runtime().IMESSAGE_PROJECT_ID?'wrong_project':'unbound_sender');
 const {deliveryId,phase,claim}=body;
 if(typeof deliveryId!=='string'||!/^[a-f0-9]{64}$/.test(deliveryId)||typeof phase!=='string')throw new HttpError(400,'The request could not be read.');
 const key=messageKey(owner,deliveryId);const current=await readState(key);
 if(!current)return ignored('unknown_delivery');
 const state=current.value;
 if(phase==='begin'){
  if(state.state!=='reply_ready')return {status:'not_ready' as const,state:state.state};
  // A reply recovered long after its message is not sent into the owner's quiet hours.
  if(await ownerQuietHold(owner,state,now))return {status:'held' as const,retryAfterMs:15*60_000};
  let result:Awaited<ReturnType<typeof replyParts>>;
  try{result=await replyParts(owner,deliveryId,state,null);}catch{result={terminal:'undisclosable'};}
  if(!('parts' in result)){
   if('busy' in result)return {status:'not_ready' as const,state:state.state};
   await swap(key,current.raw,{...state,state:'failed',reason:'terminal' in result?result.terminal:'undisclosable',at:now},now);
   return {status:'dropped' as const};
  }
  const token=crypto.randomUUID();
  if(!await swap(key,current.raw,{...state,state:'sending',claim:token,sendAttempts:state.sendAttempts+1,at:now},now))return {status:'not_ready' as const,state:'sending'};
  return {status:'send' as const,claim:token,parts:result.parts};
 }
 if(state.state!=='sending'||typeof claim!=='string'||!state.claim||!constantTimeEqual(state.claim,claim))return {status:'not_ready' as const,state:state.state};
 if(phase==='sent'){await swap(key,current.raw,{...state,state:'done',claim:undefined,at:now},now);return {status:'done' as const};}
 if(phase==='failed'){
  const exhausted=state.sendAttempts>=IMESSAGE_LIMITS.maxSendAttempts;
  await swap(key,current.raw,{...state,state:exhausted?'failed':'reply_ready',claim:undefined,...(exhausted?{reason:'send_rejected'}:{}),at:now},now);
  return exhausted?{status:'failed' as const}:{status:'retry' as const,retryAfterMs:5000};
 }
 if(phase==='uncertain'){await swap(key,current.raw,{...state,state:'uncertain',claim:undefined,at:now},now);return {status:'uncertain' as const};}
 throw new HttpError(400,'The request could not be read.');
}
/** After a bridge restart: replies that were ready but never claimed, and received messages whose processing stopped. */
export async function pendingIMessages(body:Record<string,unknown>,now=Date.now()){
 const identity=identityOf(body);const owner=await boundOwner(identity);
 if(!owner)return ignored(identity.projectId!==runtime().IMESSAGE_PROJECT_ID?'wrong_project':'unbound_sender');
 const prefix=messageKey(owner,'');
 const rows=await db().prepare("SELECT key FROM keys WHERE key COLLATE BINARY>=? AND key COLLATE BINARY<? AND (json_extract(value,'$.state')='reply_ready' OR ((json_extract(value,'$.state')='received' OR json_extract(value,'$.state')='sending') AND updated_at<?)) ORDER BY updated_at LIMIT ?").bind(prefix,prefix+'g',now-IMESSAGE_LIMITS.receivedStaleMs,IMESSAGE_LIMITS.pendingBatch).all<{key:string}>();
 const ready:string[]=[];
 for(const row of rows.results||[]){const deliveryId=row.key.slice(prefix.length);if((await advance(owner,deliveryId,now)).status==='ready')ready.push(deliveryId);}
 return {status:'ok' as const,ready};
}
