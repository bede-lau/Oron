import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
const {saveSettings}=await import('../lib/oron/store.ts');
const {POST}=await import('../app/api/[...path]/route.ts');

type Json=Record<string,unknown>;
export async function studentTelegramFixture(){
 const f=studentFixture(),cfg=env as unknown as Record<string,unknown>;
 const url='https://student-fixture.chatgpt.site/api/telegram/webhook',secret='fixture-webhook-secret-signed',owner='private-owner';
 Object.assign(cfg,{TELEGRAM_WEBHOOK_URL:url,TELEGRAM_WEBHOOK_SECRET:secret,TELEGRAM_BOT_TOKEN:'123456:fixture_token_abcdefghijklmnopqrstuvwxyz'});
 f.allowGoals(['student-a','student-b']);const allowDelivery=(actors:string[])=>{cfg.STUDENT_TELEGRAM_PARTICIPANTS=JSON.stringify(actors);};allowDelivery(['student-a','student-b']);
 f.sqlite.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 await saveSettings(owner,{telegramChatId:'901',telegramUserId:'901',telegramTransport:'webhook',telegramWebhookUrl:url});
 const previous=globalThis.fetch,sends:{chatId:string;text:string}[]=[];
 let response:((chatId:string,text:string)=>Response|Promise<Response>)|undefined;
 globalThis.fetch=(async(target,init)=>{
  const path=new URL(String(target));
  if(path.origin!=='https://api.telegram.org')throw new Error('Unexpected external transport');
  const method=path.pathname.split('/').pop(),body=JSON.parse(String(init?.body??'{}'));
  if(method==='getMe')return Response.json({ok:true,result:{id:123456,is_bot:true,username:'StudentFixtureBot'}});
  if(method==='getWebhookInfo')return Response.json({ok:true,result:{url}});
  if(method==='sendMessage'){
   const chatId=String(body.chat_id);sends.push({chatId,text:body.text});
   if(response)return response(chatId,body.text);
   return Response.json({ok:true,result:{chat:{type:'private',id:Number(chatId)},message_id:sends.length+100}});
  }
  throw new Error('Unexpected Telegram method');
 }) as typeof fetch;
 const channel=async(actor:string,input?:Json)=>{
  const r=await f.request(actor,'/api/student-workspace/telegram',input?'POST':'GET',input);
  return {status:r.status,data:await r.json() as {status:string;version:string|null;url?:string;expires?:number;account?:string}};
 };
 let sequence=41000;
 const update=(chatId:number,text:string,id=++sequence)=>({update_id:id,message:{date:Math.floor(Date.now()/1000),message_id:id,from:{id:chatId,is_bot:false,username:'fixture'+chatId},chat:{id:chatId,type:'private'},text}});
 const hook=(input:object,header=secret)=>POST(new Request(url,{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':header,'Content-Type':'application/json'},body:JSON.stringify(input)}));
 const start=async(actor:string)=>{
  const snapshot=await channel(actor),opened=await channel(actor,{operation:'start',consent:true,version:snapshot.data.version});
  if(opened.status!==200||!opened.data.url)throw new Error('Fixture could not start private pairing ('+opened.status+')');
  return new URL(opened.data.url).searchParams.get('start')!;
 };
 const link=async(actor:string,chatId:number)=>{
  const token=await start(actor);await hook(update(chatId,'/start '+token));const review=await channel(actor);
  if(review.data.status!=='review')throw new Error('Fixture did not obtain private account proof');
  const linked=await channel(actor,{operation:'confirm',version:review.data.version});
  if(linked.data.status!=='linked')throw new Error('Fixture could not confirm private Telegram channel');
  return linked.data;
 };
 return {...f,channel,hook,update,start,link,sends,allowDelivery,respond:(fn:typeof response)=>{response=fn;},close:()=>{globalThis.fetch=previous;f.close();}};
}
