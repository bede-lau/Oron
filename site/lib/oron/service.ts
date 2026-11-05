import {HttpError} from './auth';
import {runtime,keyGet,keySet,settings,saveSettings} from './store';
import {syncAllSources} from './sources';
import {drainTelegram,pollBot,webhookStatus} from './telegram';
import {tickScheduled,getBriefStatus} from './scheduling';
import {serviceAccessEnabled} from './service-capability';
import {checkDuePublicWatches} from './followups';
import {GOAL_RUN_SOURCE_PATHS,tickJobs,type GoalRunSourcePath} from './jobs';

// Dispatch validates Site service access before this private Worker receives a request.
// This endpoint never supplies connected-app consent or exposes provider credentials.
export async function serviceOwner(){
 if(!serviceAccessEnabled({siteOwnerPrivate:runtime().SITE_OWNER_PRIVATE,serviceTicksEnabled:runtime().SERVICE_TICKS_ENABLED}))throw new HttpError(403,'Private Site service access is not enabled.');
 const owner=await keyGet('owner');if(!owner)throw new HttpError(409,'Open Oron once to link its owner.');
 return owner;
}
/** Narrow owner-only email watcher trigger for a dedicated private schedule. */
export async function serviceEmailTick(owner:string){
 return await (await import('./proactive-email')).checkProactiveEmail(owner);
}
export async function serviceTick(owner:string,sourcePath:GoalRunSourcePath=GOAL_RUN_SOURCE_PATHS.internalServiceTick){
 const result:Record<string,unknown>={};
 try{result.proactiveEmail=await (await import('./proactive-email')).checkProactiveEmail(owner);}catch{result.proactiveEmail={status:'error',lastError:'Email checking could not start; the next scheduler tick will retry.'};}
 const prefs=await settings(owner);
 if(prefs.telegramToken||runtime().TELEGRAM_BOT_TOKEN){try{
  const webhook=await webhookStatus(owner);
  if(webhook.active){
   result.telegram={...webhook,transport:'webhook'};
   result.telegramQueue=await drainTelegram();
  }else if(webhook.registered){result.telegram={...webhook,transport:'webhook',error:'Telegram webhook needs attention in Settings.'};}
  else result.telegram=await pollBot(owner);
 }catch(error){result.telegram=error instanceof HttpError?{error:error.message,status:error.status}:{error:'Telegram needs attention in Settings.'};}}
 const cursor=await keyGet('automation-sync-cursor:'+owner);
 try{const synced=await syncAllSources(owner,cursor||undefined);await keySet('automation-sync-cursor:'+owner,synced.hasMore?synced.nextCursor||'':'');result.sources=synced;}catch{result.sources={error:'Source refresh needs attention in Sources.'};}
 result.delivery=await tickScheduled(owner);
 try{result.jobs=await tickJobs(owner,Date.now(),undefined,sourcePath);}catch{result.jobs={error:'Scheduled jobs need attention.'};}
 try{result.events=await (await import('./event-consumer')).consumeEvents(owner);}catch{result.events={error:'Background events need attention.'};}
 try{result.voiceTranscriptsPurged=await (await import('./voice-input')).purgeExpiredTranscripts(owner);}catch{result.voiceTranscriptsPurged=null;}
 try{result.skillTracesPurged=await (await import('./skill-improvement')).purgeExpiredTraces(owner);}catch{result.skillTracesPurged=null;}
 try{result.whatsappAdvisories=await (await import('./inbox-advisory')).drainWhatsAppAdvisories(owner,{limit:3});}catch{result.whatsappAdvisories={processed:0,error:'WhatsApp invitation advisories need attention.'};}
 try{result.personalInbox=await (await import('./inbox')).ownerInbox().drain(owner);await (await import('./inbox-telegram')).deliverTelegramInbox(owner);}catch{result.personalInbox={error:'Personal reply drafts need attention in Settings.'};}
 try{result.workflows=await (await import('./workflow-chat')).tickWorkflows(owner);}catch{result.workflows={error:'Workflow progress needs attention.'};}
 try{const {refreshAutoMemory}=await import('./auto-memory');result.memoryLearning=await refreshAutoMemory(owner,{limit:4,budgetMs:15000});}catch{result.memoryLearning={error:'Memory learning needs attention.'};}
 await keySet('last-service-tick:'+owner,new Date().toISOString());
 result.brief=await getBriefStatus(owner);
 return result;
}
/** Narrow F02 trigger for an explicitly scheduled accountability check-in. */
export async function serviceGoalTick(owner:string,now=Date.now(),sourcePath:GoalRunSourcePath=GOAL_RUN_SOURCE_PATHS.internalGoalTick){
 if(!serviceAccessEnabled({siteOwnerPrivate:runtime().SITE_OWNER_PRIVATE,serviceTicksEnabled:runtime().SERVICE_TICKS_ENABLED}))throw new HttpError(403,'Private Site service access is not enabled.');
 const key=`last-goal-tick:${owner}`,startedAt=Date.now(),runId=crypto.randomUUID();
 await keySet(key,JSON.stringify({startedAt,completedAt:null,result:null,error:null,sourcePath,runId}));
 try{
  const result=await (await import('./jobs')).tickAccountabilityJobs(owner,now,sourcePath);
  const receipt={startedAt,completedAt:Date.now(),result,error:null,sourcePath,runId};await keySet(key,JSON.stringify(receipt));return receipt;
 }catch(error){
  const receipt={startedAt,completedAt:Date.now(),result:null,error:error instanceof HttpError?error.message:'Goal check-ins need attention.',sourcePath,runId};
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
