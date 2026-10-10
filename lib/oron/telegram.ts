import {db,keyGet,keySet,settings,saveSettings,seal,unseal,runtime,type Data} from './store';
import {ask} from './agent';
import {renderAssistantReply,splitTelegram} from './format';
import {HttpError,constantTimeEqual,jsonBody} from './auth';
async function call(token:string,method:string,payload:Data={}){
 let response:Response;
 try{response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(15000)});}catch{throw new HttpError(502,'Telegram could not be reached.');}
 const data=await response.json() as Data;if(!response.ok||!data.ok)throw new HttpError(502,'Telegram could not complete that request. Check the bot token and connection.');return data.result;
}
export async function saveBot(owner:string,token:string){
 if(!/^\d{5,15}:[A-Za-z0-9_-]{20,100}$/.test(token))throw new HttpError(400,'Enter the full BotFather token.');
 const bot=await call(token,'getMe');const s=await settings(owner);
 await saveSettings(owner,{...s,telegramToken:await seal(token,owner),telegramUsername:bot.username,telegramChatId:null});return {username:bot.username};
}
/** Checks the saved bot token without reading or processing pending updates. */
export async function checkBotConnection(owner:string){
 const s=await settings(owner);if(!s.telegramToken)throw new HttpError(409,'Add a Telegram bot token first.');
 await call(await unseal(s.telegramToken,owner),'getMe');
 return {linked:!!s.telegramChatId,username:s.telegramUsername||null};
}
export async function linkBot(owner:string){
 const s=await settings(owner);if(!s.telegramToken)throw new HttpError(400,'Add the BotFather token in Settings first.');
 const code=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
 const expiresAt=Date.now()+10*60*1000;await keySet('telegram-link',JSON.stringify({owner,code,expiresAt}));return {code,username:s.telegramUsername,expiresAt};
}
export async function sendReply(owner:string,reply:unknown){
 const s=await settings(owner);if(!s.telegramChatId)throw new HttpError(400,'Link your Telegram account first.');const token=await unseal(s.telegramToken,owner);
 for(const part of splitTelegram(renderAssistantReply(reply))){await call(token,'sendMessage',{chat_id:s.telegramChatId,text:part.text,entities:part.entities,link_preview_options:{is_disabled:true}});}
}
export async function handleUpdate(update:Data){
 if(!Number.isSafeInteger(update.update_id))return;
 const owner=await keyGet('owner');if(!owner)return;
 const message=update.message;
 if(!message?.from?.id||message.from.is_bot||message.chat?.type!=='private'||typeof message.text!=='string')return;
 await enqueueUpdate(update);
 const claim=await db().prepare('UPDATE telegram_updates SET status=?,attempts=attempts+1,updated_at=? WHERE id=? AND attempts<3 AND (status=? OR (status=? AND updated_at<?))').bind('processing',Date.now(),update.update_id,'pending','processing',Date.now()-180000).run();if(!claim.meta.changes)return;
 try{
  const s=await settings(owner);const token=await unseal(s.telegramToken,owner);
  if(message.text.startsWith('/start ')){
   const raw=await keyGet('telegram-link');const link=raw?JSON.parse(raw):null;
   if(link&&link.owner===owner&&link.expiresAt>Date.now()&&constantTimeEqual(message.text.slice(7).trim(),link.code)){
    const consumed=await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind('telegram-link',raw).run();
    if(consumed.meta.changes){await saveSettings(owner,{...s,telegramChatId:String(message.chat.id),telegramUserId:String(message.from.id)});await call(token,'sendMessage',{chat_id:message.chat.id,text:'Oron is linked. Ask a question, scout an item, or send /brief.'});}
   }
  }else if(String(message.chat.id)===s.telegramChatId&&String(message.from.id)===s.telegramUserId){
   if(message.text==='/start'||message.text==='/help')await call(token,'sendMessage',{chat_id:message.chat.id,text:'Ask anything, send /brief, or open Oron to edit memory and review drafts. Shopping is scouting only.'});
   else{const prompt=message.text==='/brief'?'Give me my morning brief from my saved sources: priorities, useful updates and outstanding decisions.':message.text;const {reply}=await ask(owner,prompt);
    await db().prepare('UPDATE telegram_updates SET reply=?,status=?,updated_at=? WHERE id=?').bind(JSON.stringify(reply),'sending',Date.now(),update.update_id).run();
    // Once sending begins, an ambiguous transport result is never automatically replayed.
    await sendReply(owner,reply);}
  }
  await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=?').bind('done',Date.now(),update.update_id).run();
 }catch(e){
  await db().prepare('UPDATE telegram_updates SET status=?,updated_at=? WHERE id=?').bind('failed',Date.now(),update.update_id).run();
  const s=await settings(owner);if(String(message.chat.id)===s.telegramChatId){try{const token=await unseal(s.telegramToken,owner);await call(token,'sendMessage',{chat_id:message.chat.id,text:e instanceof HttpError?e.message:'Oron could not finish that request. Please try again.'});}catch{}}
 }
}
export async function pollBot(owner:string){
 const s=await settings(owner);if(!s.telegramToken)throw new HttpError(400,'Add the BotFather token first.');
 const token=await unseal(s.telegramToken,owner);const info=await call(token,'getWebhookInfo');if(info.url)throw new HttpError(409,'The bot is using a webhook. Disable it before switching to polling.');
 const offset=Number(await keyGet('telegram-offset')||'0');const updates=await call(token,'getUpdates',{offset,limit:5,timeout:0,allowed_updates:['message']});let processed=0;
 for(const update of updates){await handleUpdate(update);await keySet('telegram-offset',String(update.update_id+1));processed++;}return {processed};
}
export async function registerWebhook(owner:string){
 if(runtime().SITE_OWNER_PRIVATE==='true')throw new HttpError(409,'Always-on Telegram needs a publicly reachable webhook. This Site is currently private.');
 const s=await settings(owner);if(!s.telegramToken)throw new HttpError(400,'Add the BotFather token first.');
 if(!runtime().SITE_ORIGIN||!runtime().TELEGRAM_WEBHOOK_SECRET)throw new HttpError(503,'The webhook needs server configuration.');
 return call(await unseal(s.telegramToken,owner),'setWebhook',{url:runtime().SITE_ORIGIN+'/api/telegram/webhook',secret_token:runtime().TELEGRAM_WEBHOOK_SECRET,allowed_updates:['message'],max_connections:1});
}

export async function enqueueUpdate(update:Data){
 if(!Number.isSafeInteger(update.update_id))throw new HttpError(400,'Invalid Telegram update.');
 const message=update.message;if(!message?.from?.id||message.from.is_bot||message.chat?.type!=='private'||typeof message.text!=='string')return;
 const owner=await keyGet('owner');if(!owner)return;
 const cfg=await settings(owner);const linked=String(message.chat.id)===cfg.telegramChatId&&String(message.from.id)===cfg.telegramUserId;
 if(!linked){const raw=await keyGet('telegram-link');const link=raw?JSON.parse(raw):null;if(!message.text.startsWith('/start ')||!link||link.expiresAt<Date.now()||!constantTimeEqual(message.text.slice(7).trim(),link.code))return;}
 await db().prepare('INSERT OR IGNORE INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').bind(update.update_id,'pending',JSON.stringify(update),Date.now()).run();
}
export async function drainTelegram(){
 const jobs=await db().prepare('SELECT payload FROM telegram_updates WHERE attempts<3 AND (status=? OR (status=? AND updated_at<?)) ORDER BY id LIMIT 3').bind('pending','processing',Date.now()-180000).all<{payload:string}>();
 for(const job of jobs.results||[])if(job.payload)await handleUpdate(JSON.parse(job.payload));
 return {processed:jobs.results?.length||0};
}
export async function webhookRequest(request:Request,ctx:{waitUntil(p:Promise<unknown>):void}){
 if(request.method!=='POST')return new Response('Method not allowed',{status:405});
 if(!constantTimeEqual(request.headers.get('X-Telegram-Bot-Api-Secret-Token')||'',runtime().TELEGRAM_WEBHOOK_SECRET||''))return new Response('Unauthorized',{status:401});
 try{const update=await jsonBody(request);await enqueueUpdate(update);ctx.waitUntil(drainTelegram());return Response.json({ok:true});}catch(e){return Response.json({error:e instanceof HttpError?e.message:'Unable to accept update.'},{status:e instanceof HttpError?e.status:500});}
}
