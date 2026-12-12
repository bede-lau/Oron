import {HttpError} from './auth';
import {db,keyGet,type Data} from './store';
import {studentBotTransport,TelegramDeliveryError} from './telegram';
import {studentGrantCurrent,studentGoogleEnabled,studentMutationGuard,studentSocialReadGrantEnabled,studentStudyGrantEnabled,studentTelegramGrantEnabled,studentWatchGrantEnabled,studentWorkspace,type StudentGrant} from './student-workspace';

export type StudentDeliveryBinding={chatId:string;userId:string;version:string;botId:string};
type Transport=NonNullable<Awaited<ReturnType<typeof studentBotTransport>>>;
type Pair={state:'pending'|'review'|'linked'|'off';actor:string;generation:string|null;version:string;
 botId?:string;botTag?:string;username?:string;hash?:string;expires?:number;chatId?:string;userId?:string;display?:string};
const prefix='student-telegram-binding:';
const key=(grant:StudentGrant)=>prefix+grant.scope;
const witnesses=new WeakMap<StudentDeliveryBinding,Transport>();
const blocked=()=>new HttpError(409,'Telegram access changed. Refresh the link in your student workspace.');
const deny={sql:' AND 0',bindings:[] as (string|null)[]};
const ownerCollision="COALESCE(CAST(json_extract(value,'$.telegramChatId') AS TEXT),'')<>? AND COALESCE(CAST(json_extract(value,'$.telegramUserId') AS TEXT),'')<>?";
export const noStudentChatSql="NOT EXISTS(SELECT 1 FROM keys WHERE key GLOB 'student-telegram-binding:*' AND json_extract(value,'$.state')='linked' AND json_extract(value,'$.chatId')=?)";
async function hash(value:string){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
 return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}
async function state(grant:StudentGrant){
 const raw=await keyGet(key(grant));
 return {raw,record:raw?JSON.parse(raw) as Pair:null};
}
async function available(grant:StudentGrant){
 if(!studentTelegramGrantEnabled(grant)||!await studentGrantCurrent(grant))throw new HttpError(404,'Student Telegram is unavailable.');
}
function configGuard(grant:StudentGrant,bot:Transport,chat:string){
 return {sql:` AND EXISTS(SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.telegramTransport')='webhook' AND json_extract(value,'$.telegramWebhookUrl')=? AND json_extract(value,'$.telegramToken') IS ? AND (?='' OR (${ownerCollision})))`,
  bindings:['settings:'+grant.owner,bot.url,bot.storedToken,chat,chat,chat]};
}
async function replace(grant:StudentGrant,raw:string|null,next:Pair,bot?:Transport){
 const guard=studentMutationGuard(grant);
 if(!studentTelegramGrantEnabled(grant))throw blocked();
 const channel=bot?configGuard(grant,bot,next.chatId||''):{sql:'',bindings:[]};
 // Pending tokens do not claim a chat. Final application confirmation arbitrates competing claimants.
 const unique=next.state==='linked'?' AND '+noStudentChatSql:'';
 const timely=next.state==='review'||next.state==='linked'?" AND (SELECT json_extract(value,'$.expires') FROM keys WHERE key=?)>round(unixepoch('subsec')*1000)":'';
 const write=db().prepare(`INSERT INTO keys(key,value,updated_at)
  SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?${guard.sql}${channel.sql}${unique}${timely}
  ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
  .bind(key(grant),JSON.stringify(next),Date.now(),key(grant),raw,...guard.bindings,...channel.bindings,...(unique?[next.chatId]:[]),...(timely?[key(grant)]:[]));
 const result=next.state==='off'?(await db().batch([write,db().prepare("DELETE FROM keys WHERE key IN (?,?,?,?) AND (SELECT json_extract(value,'$.version') FROM keys WHERE key=?)=?").bind('student-goal-chat:'+grant.scope,'student-reminder-chat:telegram:'+grant.scope,'student-voice-consent:'+grant.scope,'student-social-read:'+grant.scope,key(grant),next.version)]))[0]:await write.run();
 if(!result.meta.changes)throw blocked();
}
function display(grant:StudentGrant,p:Pair|null){
 if(!p||p.generation!==grant.generation||p.state==='off')return {status:'off',version:p?.version??null};
 if(p.state!=='linked'&&Number(p.expires)<=Date.now())return {status:'expired',version:p.version};
 return {status:p.state,version:p.version,username:p.username,...(p.expires?{expires:p.expires}:{}),
  ...(p.chatId?{account:p.display||'Private Telegram account',chatSuffix:p.chatId.slice(-4)}:{})};
}
export async function studentTelegramStatus(grant:StudentGrant){
 await available(grant);
 const {record}=await state(grant);
 const result=display(grant,record);
 if(result.status==='linked' && !await studentDeliveryBinding(grant))return {status:'inactive',version:record!.version};
 if(record?.generation===grant.generation && ['pending','review'].includes(result.status)){
  const bot=await studentBotTransport(grant.owner);
  if(!bot||bot.tag!==record.botTag)return {status:'inactive',version:record.version};
 }
 return result;
}
export async function changeStudentTelegram(grant:StudentGrant,input:Data){
 await available(grant);
 if(!input || typeof input.operation!=='string')throw new HttpError(400,'Choose a Telegram link action.');
 const {raw,record}=await state(grant);
 if(input.version!==(record?.version??null))throw blocked();
 const base={actor:grant.actor,generation:grant.generation,version:crypto.randomUUID()};
 if(input.operation==='unlink'){
  await replace(grant,raw,{...base,state:'off'});return {status:'off',version:base.version};
 }
 const bot=await studentBotTransport(grant.owner);
 if(!bot)throw new HttpError(409,'Ask the Site owner to connect the Telegram bot webhook.');
 if(input.operation==='confirm'){
  if(!record||record.state!=='review'||record.generation!==grant.generation||record.botTag!==bot.tag||!record.chatId||Number(record.expires)<=Date.now())throw blocked();
  const linked:Pair={...base,state:'linked',username:record.username,botId:bot.botId,botTag:bot.tag,chatId:record.chatId,userId:record.userId,display:record.display};
  await replace(grant,raw,linked,bot);return display(grant,linked);
 }
 if(input.operation!=='start'||input.consent!==true)throw new HttpError(400,'Review the private Telegram link first.');
 if(record?.state==='linked'&&record.generation===grant.generation)throw new HttpError(409,'Unlink your current Telegram account first.');
 const [identity,webhook]=await Promise.all([bot.getIdentity(),bot.getWebhook()]);
 if(String(identity.id)!==bot.botId||identity.is_bot!==true||typeof identity.username!=='string'||!/^\w{5,32}$/.test(identity.username)||webhook.url!==bot.url)throw new HttpError(409,'The Telegram bot webhook needs verification.');
 const code='std_'+crypto.randomUUID().replaceAll('-',''),expires=Date.now()+5*60_000;
 const pending:Pair={...base,state:'pending',hash:await hash(code),expires,botId:bot.botId,botTag:bot.tag,username:identity.username};
 await replace(grant,raw,pending,bot);
 return {...display(grant,pending),url:'https://t.me/'+identity.username+'?start='+code};
}
function privateIds(message:Data|undefined){
 if(!message||message.chat?.type!=='private'||message.from?.is_bot!==false||message.business_connection_id||message.sender_chat||
  !Number.isSafeInteger(message.chat.id)||message.chat.id<=0||message.chat.id!==message.from.id)return null;
 return {chatId:String(message.chat.id),userId:String(message.from.id)};
}
function isForwarded(message:Data){
 return Boolean(message.forward_origin||message.forward_date||message.forward_from||message.forward_from_chat||message.forward_sender_name||message.is_automatic_forward||message.via_bot||message.sender_business_bot);
}
async function acceptStart(update:Data){
 const message=update.message,match=typeof message?.text==='string'?/^\/start (std_[0-9a-f]{32})$/.exec(message.text):null;
 if(!match)return false;
 const ids=privateIds(message);if(!ids||isForwarded(message))return true;
 const found=await db().prepare("SELECT value FROM keys WHERE key GLOB 'student-telegram-binding:*' AND json_extract(value,'$.state')='pending' AND json_extract(value,'$.hash')=? LIMIT 1").bind(await hash(match[1])).first<{value:string}>();
 if(!found)return true;
 const record:Pair=JSON.parse(found.value);
 const access=await studentWorkspace(record.actor);
 if(access.mode!=='student'||!studentTelegramGrantEnabled(access.grant)||access.grant.generation!==record.generation||Number(record.expires)<=Date.now())return true;
 const bot=await studentBotTransport(access.grant.owner);
 if(!bot||bot.tag!==record.botTag)return true;
 const review:Pair={state:'review',actor:record.actor,generation:record.generation,version:crypto.randomUUID(),...ids,
  botId:bot.botId,botTag:bot.tag,username:record.username,expires:record.expires,display:typeof message.from.username==='string'&&/^\w{1,32}$/.test(message.from.username)?'@'+message.from.username:'Private Telegram account'};
 try{await replace(access.grant,found.value,review,bot);}catch(e){if(!(e instanceof HttpError&&e.status===409))throw e;}
 return true;
}
export function studentDeliveryGuard(grant:StudentGrant,binding:StudentDeliveryBinding){
 const bot=witnesses.get(binding);
 if(!bot||!studentTelegramGrantEnabled(grant))return deny;
 const guard=studentMutationGuard(grant),cfg=configGuard(grant,bot,binding.chatId);
 return {sql:guard.sql+cfg.sql+" AND EXISTS(SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.state')='linked' AND json_extract(value,'$.generation') IS ? AND json_extract(value,'$.version')=? AND json_extract(value,'$.chatId')=? AND json_extract(value,'$.userId')=? AND json_extract(value,'$.botTag')=?)",
  bindings:[...guard.bindings,...cfg.bindings,key(grant),grant.generation,binding.version,binding.chatId,binding.userId,bot.tag]};
}
export async function studentDeliveryBinding(grant:StudentGrant):Promise<StudentDeliveryBinding|null>{
 if(!studentTelegramGrantEnabled(grant))return null;
 const {record}=await state(grant);
 if(record?.state!=='linked'||record.generation!==grant.generation||!record.chatId||!record.userId)return null;
 const bot=await studentBotTransport(grant.owner);
 if(!bot||record.botTag!==bot.tag||record.botId!==bot.botId)return null;
 const binding={chatId:record.chatId,userId:record.userId,version:record.version,botId:bot.botId};
 witnesses.set(binding,bot);
 const gate=studentDeliveryGuard(grant,binding);
 return await db().prepare('SELECT 1 AS ok WHERE 1=1'+gate.sql).bind(...gate.bindings).first()?binding:null;
}
export async function sendStudentCheckin(grant:StudentGrant,binding:StudentDeliveryBinding,text:string,beforeSend?:()=>Promise<boolean>,disablePreview=false):Promise<{messageId:number}>{
 const current=await studentDeliveryBinding(grant);
 if(!current||current.version!==binding.version||current.botId!==binding.botId||current.chatId!==binding.chatId||current.userId!==binding.userId)throw new TelegramDeliveryError(false);
 if(beforeSend&&!await beforeSend())throw new TelegramDeliveryError(false);
 const result=await witnesses.get(current)!.send(current.chatId,text,disablePreview);
 if(!Number.isSafeInteger(result?.message_id)||result.message_id<=0||String(result.chat?.id)!==current.chatId||result.chat?.type!=='private')throw new TelegramDeliveryError(true);
 return {messageId:result.message_id};
}
export async function studentTelegramUpdate(update:Data){
 if(await acceptStart(update))return true;
 const m=update.message,ids=privateIds(m);
 if(!ids)return false;
 const found=await db().prepare("SELECT value FROM keys WHERE key GLOB 'student-telegram-binding:*' AND json_extract(value,'$.state')='linked' AND json_extract(value,'$.chatId')=? LIMIT 1")
  .bind(ids.chatId).first<{value:string}>();
 if(!found)return false;
 const stored:Pair=JSON.parse(found.value),access=await studentWorkspace(stored.actor);
 if(access.mode!=='student'||access.grant.generation!==stored.generation)return true;
 const binding=await studentDeliveryBinding(access.grant);
 // The lookup and revalidation must refer to the same link, even if the student reconnects the same chat.
 if(!binding || binding.version!==stored.version || binding.botId!==stored.botId ||
    binding.chatId!==ids.chatId || binding.userId!==ids.userId)return true;
 const voice=m.voice!==undefined;
 if(!Number.isSafeInteger(m.date)|| (voice?m.text!==undefined||m.audio!==undefined||m.document!==undefined:typeof m.text!=='string'||!m.text.trim()||m.text.length>4096))return true;
 const voiceControl=!voice&&/^(?:voice (?:reminder|commitment)|cancel (?:voice (?:reminder|commitment)|reminder))[.!]?$/i.test(m.text.trim());
 const reminderControl=!voice&&/^confirm reminder[.!]?$/i.test(m.text.trim());
 const forwarded=isForwarded(m);
 if((voice||voiceControl||reminderControl)&&forwarded)return true;
 const now=Date.now(),age=now-m.date*1000;
 if(age>86_400_000||age < -60_000)return true;
 const guard=studentDeliveryGuard(access.grant,binding);
 const receipt='student-telegram-reply:'+binding.botId+':'+update.update_id,claim=crypto.randomUUID();
 await db().prepare("DELETE FROM keys WHERE key GLOB 'student-telegram-reply:*' AND updated_at<?").bind(now-2*86_400_000).run();
 const result=await db().prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1'+guard.sql)
  .bind(receipt,claim,now,...guard.bindings).run();
 if(!result.meta.changes)return true;
 let outcome='failed';
 try{
  const {studentGoalChat}=await import('./student-goal-chat');
  const {studentGoalDeliveryReply}=await import('./student-study-delivery');
  const {studentDayChat,studentChatHelp}=await import('./student-reminder-brief');
  const {studentWatchChat,studentWatchControlReply,studentTopicWatchesEnabled,studentTopicWatchIntent}=await import('./student-public-watch');
  const {studentMemoryChat}=await import('./student-memory-chat');
  const voiceReply=voice||voiceControl?
   await (await import('./student-voice-reminder')).studentVoiceReminder(access.grant,binding,update.update_id,m,witnesses.get(binding)!.downloadVoice):null;
  const social=voice||studentTopicWatchIntent(m.text)?null:await (await import('./student-social-read')).studentSocialChat(access.grant,binding,update.update_id,m);
  const watchControl=voice||social?null:await studentWatchControlReply(access.grant,binding,m,forwarded);
  const reply=social?social.text:voice?voiceReply:voiceReply??await studentGoalDeliveryReply(access.grant,binding,update.update_id,m)
   ??watchControl??await studentMemoryChat(access.grant,binding,m.text)
   ??await studentWatchChat(access.grant,binding,update.update_id,m.text,forwarded)
   ??await (await import('./student-telegram-calendar')).studentTelegramCalendarChat(access.grant,binding,update.update_id,m.text,forwarded)
   ??await studentDayChat(access.grant,binding,update.update_id,m.text)
   ??await studentGoalChat(access.grant,binding,update.update_id,m.text,forwarded)
   ??(studentChatHelp+(studentStudyGrantEnabled(access.grant)?' For workouts, say “Set up a workout routine”.':'')+(studentWatchGrantEnabled(access.grant)?' To manage a watch from its alert, reply “watch controls”.':'')+(studentWatchGrantEnabled(access.grant)&&studentTopicWatchesEnabled()?' You can also start a recurring public search with “watch public topic: free pop-ups in London every 6 hours and alert me here”.':'')+(studentGoogleEnabled(access.grant.actor)?' You can request a private Google Calendar read with “my Google Calendar tomorrow”; review it before confirming.':'')+(studentSocialReadGrantEnabled(access.grant)?' You can also paste a public Instagram, Facebook, X or YouTube post to review a one-time read.':''));
  const text=typeof reply==='string'?reply:reply?.text;
  const beforeSend=social?.beforeSend??(typeof reply==='object'&&reply?reply.beforeSend:undefined);
  const disablePreview=!!social||!!(reply&&typeof reply==='object'&&'disablePreview' in reply&&reply.disablePreview);
  if(text){const sent=await sendStudentCheckin(access.grant,binding,text,beforeSend,disablePreview);outcome='sent:'+sent.messageId;}
  else outcome='ignored';
 }catch(error){outcome=error instanceof TelegramDeliveryError && error.uncertain?'uncertain':'failed';}
 await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(outcome,Date.now(),receipt,claim).run();
 return true;
}
