import {HttpError} from './auth';
import {db,runtime,keyGet,keySet,settings,saveSettings} from './store';
import {syncAllSources} from './sources';
import {drainTelegram,pollBot,webhookStatus} from './telegram';
import {tickScheduled,getBriefStatus} from './scheduling';
import {serviceAccessEnabled} from './service-capability';
import {checkDuePublicWatches} from './followups';

// Dispatch validates Site service access before this private Worker receives a request.
// This endpoint never supplies connected-app consent or exposes provider credentials.
export async function serviceOwner(){
 if(!serviceAccessEnabled({siteOwnerPrivate:runtime().SITE_OWNER_PRIVATE,serviceTicksEnabled:runtime().SERVICE_TICKS_ENABLED}))throw new HttpError(403,'Private Site service access is not enabled.');
 const owner=await keyGet('owner');if(!owner)throw new HttpError(409,'Open Oron once to link its owner.');
 return owner;
}
/** Error receipts name only the failing segment, the error class and an allowlisted category: never messages, rows or identifiers. */
function tickErrorReceipt(segment:string,error:unknown,at:number){
 const text=error instanceof Error?error.message:'';
 const category=error instanceof HttpError?`http_${error.status}`:/malformed JSON|JSON path error/i.test(text)?'database_json':/no such (?:table|column)/i.test(text)?'database_schema':/too many (?:SQL variables|arguments)|SQLITE_TOOBIG/i.test(text)?'database_limit':/D1_|SQLITE_/i.test(text)?'database_other':error instanceof SyntaxError?'parse':'unknown';
 return {at,segment,name:error instanceof Error?error.name:'unknown',category};
}
export async function serviceTick(owner:string){
 const result:Record<string,unknown>={};
 const startedAt=Date.now();const failure:{first:ReturnType<typeof tickErrorReceipt>|null}={first:null};
 // Every segment is fenced so one unreadable row or provider fault degrades its own receipt instead of failing the
 // whole tick with a 500, which would make the scheduler service back off and delay unrelated due work.
 const segment=async<T,F>(name:string,work:()=>Promise<T>,fallback:F):Promise<T|F>=>{try{return await work();}catch(error){const receipt=tickErrorReceipt(name,error,Date.now());failure.first??=receipt;console.error('Oron service tick segment failed',name,receipt.name,receipt.category);return fallback;}};
 const prefs=await segment('settings',()=>settings(owner),{} as Awaited<ReturnType<typeof settings>>);
 if(prefs.telegramToken||runtime().TELEGRAM_BOT_TOKEN){try{
  const webhook=await webhookStatus(owner);
  if(webhook.active){
   result.telegram={...webhook,transport:'webhook'};
   result.telegramQueue=await drainTelegram();
  }else if(webhook.registered){result.telegram={...webhook,transport:'webhook',error:'Telegram webhook needs attention in Settings.'};}
  else result.telegram=await pollBot(owner);
 }catch(error){result.telegram=error instanceof HttpError?{error:error.message,status:error.status}:{error:'Telegram needs attention in Settings.'};}}
 await segment('sources',async()=>{const cursor=await keyGet('automation-sync-cursor:'+owner);try{const synced=await syncAllSources(owner,cursor||undefined);await keySet('automation-sync-cursor:'+owner,synced.hasMore?synced.nextCursor||'':'');result.sources=synced;}catch{result.sources={error:'Source refresh needs attention in Sources.'};}},undefined);
 result.delivery=await segment('delivery',()=>tickScheduled(owner),{error:'Scheduled delivery needs attention.'});
 try{result.jobs=await (await import('./jobs')).tickJobs(owner);}catch{result.jobs={error:'Scheduled jobs need attention.'};}
 try{result.events=await (await import('./event-consumer')).consumeEvents(owner);}catch{result.events={error:'Background events need attention.'};}
 try{result.voiceTranscriptsPurged=await (await import('./voice-input')).purgeExpiredTranscripts(owner);}catch{result.voiceTranscriptsPurged=null;}
 try{result.skillTracesPurged=await (await import('./skill-improvement')).purgeExpiredTraces(owner);}catch{result.skillTracesPurged=null;}
 try{result.personalInbox=await (await import('./inbox')).ownerInbox().drain(owner);await (await import('./inbox-telegram')).deliverTelegramInbox(owner);}catch{result.personalInbox={error:'Personal reply drafts need attention in Settings.'};}
 try{result.workflows=await (await import('./workflow-chat')).tickWorkflows(owner);}catch{result.workflows={error:'Workflow progress needs attention.'};}
 try{const {refreshAutoMemory}=await import('./auto-memory');result.memoryLearning=await refreshAutoMemory(owner,{limit:4,budgetMs:15000});}catch{result.memoryLearning={error:'Memory learning needs attention.'};}
 await segment('receipt',()=>keySet('last-service-tick:'+owner,new Date().toISOString()),undefined);
 result.brief=await segment('brief',()=>getBriefStatus(owner),{error:'Brief status needs attention.'});
 await segment('error-receipt',async()=>{
  if(failure.first)await keySet('last-service-tick-error:'+owner,JSON.stringify({...failure.first,startedAt}));
  else await db().prepare('DELETE FROM keys WHERE key=?').bind('last-service-tick-error:'+owner).run();
 },undefined);
 if(failure.first)result.degraded={segment:failure.first.segment,category:failure.first.category};
 return result;
}
export async function serviceTickErrorReceipt(owner:string){
 const raw=await keyGet('last-service-tick-error:'+owner);if(!raw)return null;
 try{return JSON.parse(raw) as {at:number;segment:string;name:string;category:string;startedAt:number};}catch{return null;}
}
/** Narrow F02 trigger for an explicitly scheduled accountability check-in. */
export async function serviceGoalTick(owner:string,now=Date.now()){
 if(!serviceAccessEnabled({siteOwnerPrivate:runtime().SITE_OWNER_PRIVATE,serviceTicksEnabled:runtime().SERVICE_TICKS_ENABLED}))throw new HttpError(403,'Private Site service access is not enabled.');
 const key=`last-goal-tick:${owner}`,startedAt=Date.now();
 await keySet(key,JSON.stringify({startedAt,completedAt:null,result:null,error:null}));
 try{
  const result=await (await import('./jobs')).tickAccountabilityJobs(owner,now);
  const receipt={startedAt,completedAt:Date.now(),result,error:null};await keySet(key,JSON.stringify(receipt));return receipt;
 }catch(error){
  const receipt={startedAt,completedAt:Date.now(),result:null,error:error instanceof HttpError?error.message:'Goal check-ins need attention.'};
  await keySet(key,JSON.stringify(receipt));return receipt;
 }
}
/** The public-watch service route is deliberately isolated from the full owner tick. */
export async function serviceWatchTick(owner:string,now=Date.now()){
 if(!serviceAccessEnabled({siteOwnerPrivate:runtime().SITE_OWNER_PRIVATE,serviceTicksEnabled:runtime().SERVICE_TICKS_ENABLED}))throw new HttpError(403,'Private Site service access is not enabled.');
 const key='last-public-watch-tick:'+owner;
 const startedAt=Date.now();
 await keySet(key,JSON.stringify({startedAt,completedAt:null,result:null,error:null}));
 try{
  const result=await checkDuePublicWatches(owner,now);
  const receipt={startedAt,completedAt:Date.now(),result,error:null};
  await keySet(key,JSON.stringify(receipt));
  return receipt;
 }catch(error){
  const receipt={startedAt,completedAt:Date.now(),result:{checked:0,notified:0},error:error instanceof HttpError?error.message:'Public watch check failed.'};
  await keySet(key,JSON.stringify(receipt));
  return receipt;
 }
}
export async function markSchedulerConnected(owner:string,automationId:string){
 const prefs=await settings(owner);await saveSettings(owner,{...prefs,schedulerConnected:true,schedulerAutomationId:automationId});
}
