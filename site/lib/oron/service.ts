import {configuredStudentWatchActors,studentGroupNoticeCandidates,studentWatchActors} from './student-workspace';
import {HttpError} from './auth';
import {db,runtime,keyGet,keySet,settings,saveSettings} from './store';
import {syncAllSources} from './sources';
import {isOverloadError} from './d1-errors';
export {isOverloadError} from './d1-errors';
import {drainTelegram,pollBot,webhookStatus} from './telegram';
import {tickScheduled,getBriefStatus} from './scheduling';
import {serviceAccessEnabled} from './service-capability';
import {checkDuePublicWatches} from './followups';
import {GOAL_RUN_SOURCE_PATHS,type GoalRunSourcePath} from './jobs';
import {SCHEDULER_CREDENTIAL_LABEL,type VerifiedSchedulerRequest} from './scheduler-ingress';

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
/** How long the scheduler service should wait after an overloaded tick before waking the Site again. */
export const OVERLOAD_RETRY_MS=120_000;
/** Reserve time for cached-watch delivery and jobs after a scheduled source-refresh wave. */
export const SCHEDULER_SOURCE_READ_BUDGET_MS=12_000;
/** Error receipts name only the failing segment, the error class and an allowlisted category: never messages, rows or identifiers. */
function tickErrorReceipt(segment:string,error:unknown,at:number){
 const text=error instanceof Error?error.message:'';
 const category=isOverloadError(error)?'database_overload':error instanceof HttpError?`http_${error.status}`:/malformed JSON|JSON path error/i.test(text)?'database_json':/no such (?:table|column)/i.test(text)?'database_schema':/too many (?:SQL variables|arguments)|SQLITE_TOOBIG/i.test(text)?'database_limit':/D1_|SQLITE_/i.test(text)?'database_other':error instanceof SyntaxError?'parse':'unknown';
 return {at,segment,name:error instanceof Error?error.name:'unknown',category};
}
export async function serviceTick(owner:string,sourcePath:GoalRunSourcePath=GOAL_RUN_SOURCE_PATHS.internalServiceTick,verifiedSchedulerRequest?:VerifiedSchedulerRequest){
 const result:Record<string,unknown>={};
 const schedulerCredential=sourcePath===GOAL_RUN_SOURCE_PATHS.schedulerIngress&&verifiedSchedulerRequest?.credentialLabel===SCHEDULER_CREDENTIAL_LABEL
  ?{credentialLabel:SCHEDULER_CREDENTIAL_LABEL,requestNonce:verifiedSchedulerRequest.nonce,signedTimestamp:verifiedSchedulerRequest.timestamp,...(verifiedSchedulerRequest.caller?{caller:verifiedSchedulerRequest.caller}:{})}:undefined;
 const startedAt=Date.now();const failure:{first:ReturnType<typeof tickErrorReceipt>|null}={first:null};
 const budgeted=sourcePath===GOAL_RUN_SOURCE_PATHS.schedulerIngress;
 // Every segment is fenced so one unreadable row or provider fault degrades its own receipt instead of failing the
 // whole tick with a 500, which would make the scheduler service back off and delay unrelated due work.
 // After a database overload the rest of this tick is skipped: more statements inside the same 10 second window only deepen the throttle.
 const overloaded=()=>failure.first?.category==='database_overload';
 let skippedAfterOverload=false;
 const noteFailure=(name:string,error:unknown)=>{const receipt=tickErrorReceipt(name,error,Date.now());failure.first??=receipt;if(receipt.category==='database_overload'&&failure.first.category!=='database_overload')failure.first=receipt;console.error('Oron service tick segment failed',name,receipt.name,receipt.category);return receipt;};
 const segment=async<T,F>(name:string,work:()=>Promise<T>,fallback:F):Promise<T|F>=>{if(overloaded()){skippedAfterOverload=true;return fallback;}const started=Date.now();try{return await work();}catch(error){noteFailure(name,error);return fallback;}finally{if(sourcePath===GOAL_RUN_SOURCE_PATHS.schedulerIngress)console.info('Oron scheduler segment timing',name,Math.max(0,Date.now()-started));}};
 // Due accountability check-ins run first: a stall or overload in email, Telegram, sources or delivery can no longer skip
 // them. The general jobs pass below is a no-op for these occurrences (the job-run claim row exists and nextRunAt advanced).
 result.goalJobs=await segment('goal-jobs',async()=>(await import('./jobs')).tickAccountabilityJobs(owner,Date.now(),sourcePath,schedulerCredential),{error:'Goal check-ins need attention.'});
 if(schedulerCredential){
  result.studentStudyDelivery=await segment('student-study-delivery',async()=>(await import('./student-study-delivery')).tickStudentStudyGoals(owner,Date.now(),sourcePath,schedulerCredential),{error:'Student check-ins need attention.'});
  await segment('student-memory-review-expiry',async()=>(await import('./student-memory')).purgeStudentMemoryReviews(Date.now()),null);
  await segment('student-google-event-expiry',async()=>(await import('./student-google-event')).purgeStudentEvents(Date.now()),null);
  await segment('student-gmail-draft-expiry',async()=>(await import('./student-gmail-provider-draft')).purgeStudentGmailDraftReviews(Date.now()),null);
  await segment('student-gmail-label-expiry',async()=>(await import('./student-gmail-label')).purgeStudentGmailLabelReviews(Date.now()),null);
  await segment('student-watch-delete-expiry',async()=>(await import('./student-public-watch')).purgeStudentWatchTombstones(Date.now()),null);
  await segment('student-google-review-expiry',async()=>(await import('./student-google-calendar')).purgeStudentGoogleReviews(Date.now()),null);
  await segment('student-calendar-review-expiry',async()=>(await import('./student-calendar-import')).purgeStudentCalendarReviews(Date.now()),null);
  await segment('student-voice-expiry',async()=>(await import('./student-voice-reminder')).purgeStudentVoiceState(Date.now()),null);
  await segment('student-goal-chat-expiry',async()=>(await import('./student-goal-chat')).purgeExpiredStudentGoalChats(Date.now(),owner),null);
 }
 async function proactiveEmail(){result.proactiveEmail=await segment('proactive-email',async()=>(await import('./proactive-email')).checkProactiveEmail(owner),{status:'error',lastError:'Email checking could not start; the next scheduler tick will retry.'});}
 async function telegram(){const prefs=await segment('settings',()=>settings(owner),{} as Awaited<ReturnType<typeof settings>>);
 // Inside the breaker: after an overload no Telegram work (webhook status, queue drain or polling) runs, even with a runtime token.
 await segment('telegram',async()=>{
  if(!(prefs.telegramToken||runtime().TELEGRAM_BOT_TOKEN))return;
  try{
   const webhook=await webhookStatus(owner);
   if(webhook.active){
    result.telegram={...webhook,transport:'webhook'};
    result.telegramQueue=await drainTelegram();
   }else if(webhook.registered){result.telegram={...webhook,transport:'webhook',error:'Telegram webhook needs attention in Settings.'};}
   else result.telegram=await pollBot(owner);
  }catch(error){if(isOverloadError(error))throw error;result.telegram=error instanceof HttpError?{error:error.message,status:error.status}:{error:'Telegram needs attention in Settings.'};}
 },undefined);}
 async function sources(){await segment('sources',async()=>{const cursor=await keyGet('automation-sync-cursor:'+owner);try{const synced=await syncAllSources(owner,cursor||undefined,{automatic:true,...(budgeted?{signal:AbortSignal.timeout(SCHEDULER_SOURCE_READ_BUDGET_MS)}:{})});await keySet('automation-sync-cursor:'+owner,synced.hasMore?synced.nextCursor||'':'');result.sources=synced;}catch(error){if(isOverloadError(error))throw error;result.sources={error:'Source refresh needs attention in Sources.'};}},undefined);}
 async function delivery(){result.delivery=await segment('delivery',()=>tickScheduled(owner),{error:'Scheduled delivery needs attention.'});}
 async function jobs(){result.jobs=await segment('jobs',async()=>(await import('./jobs')).tickJobs(owner,Date.now(),undefined,sourcePath,schedulerCredential),{error:'Scheduled jobs need attention.'});}
 async function events(){result.events=await segment('events',async()=>(await import('./event-consumer')).consumeEvents(owner),{error:'Background events need attention.'});}
 async function whatsappAdvisories(){result.whatsappAdvisories=await segment('whatsapp-advisories',async()=>(await import('./inbox-advisory')).drainWhatsAppAdvisories(owner,{limit:3}),{processed:0,error:'WhatsApp invitation advisories need attention.'});}
 async function voicePurge(){result.voiceTranscriptsPurged=await segment('voice-purge',async()=>(await import('./voice-input')).purgeExpiredTranscripts(owner),null);}
 async function telegramImagePurge(){result.telegramImagesPurged=await segment('telegram-image-purge',async()=>(await import('./telegram-images')).sweepTelegramImages(owner),null);}
 async function skillPurge(){result.skillTracesPurged=await segment('skill-purge',async()=>(await import('./skill-improvement')).purgeExpiredTraces(owner),null);}
 async function inbox(){result.personalInbox=await segment('inbox',async()=>{const pending=await (await import('./inbox')).ownerInbox().drain(owner);await (await import('./inbox-telegram')).deliverTelegramInbox(owner);return pending;},{error:'Personal reply drafts need attention in Settings.'});}
 async function workflows(){result.workflows=await segment('workflows',async()=>(await import('./workflow-chat')).tickWorkflows(owner),{error:'Workflow progress needs attention.'});}
 async function memoryLearning(){result.memoryLearning=await segment('memory-learning',async()=>(await import('./auto-memory')).refreshAutoMemoryForTick(owner,{limit:4,budgetMs:15000,...(sourcePath===GOAL_RUN_SOURCE_PATHS.schedulerIngress?{omitStatus:true as const}:{})}),{error:'Memory learning needs attention.'});}
 // The signed wake-up has a cooperative budget, checked only between awaited segments.
 // A slow segment can exceed it; never abandon a live side effect or release its lock early.
 // Preserve the existing ordering of check-ins, incoming Telegram commands,
 // source refresh, delivery and time-sensitive jobs on every signed tick.
 if(budgeted){await proactiveEmail();await telegram();await sources();await delivery();await jobs();}
 const tasks=budgeted?[events,whatsappAdvisories,voicePurge,telegramImagePurge,skillPurge,inbox,workflows,memoryLearning]:[proactiveEmail,telegram,sources,delivery,jobs,events,whatsappAdvisories,voicePurge,telegramImagePurge,skillPurge,inbox,workflows,memoryLearning];
 // Cursor values identify slots, not ranks in this tick's changing list of eligible tasks.
 const slots=tasks.map((_,index)=>index);
 const optionalStart=slots.length;
 function include(offset:number,work:()=>Promise<void>){slots.push(optionalStart+offset);tasks.push(work);}
 if(schedulerCredential&&studentGroupNoticeCandidates().length)include(0,async()=>{result.groupNotices=await segment('student-group-notices',async()=>(await import('./group-notice-delivery')).tickGroupNotices(owner),{error:'Private group notices need attention.'});});
 const watchActors=schedulerCredential?await segment('student-watch-discovery',()=>studentWatchActors(owner),[]):configuredStudentWatchActors().filter(actor=>actor!==owner);
 if(watchActors.length)include(1,async()=>{result.studentWatches=await segment('student-watches',async()=>(await import('./student-public-watch')).tickStudentWatches(owner,Date.now(),watchActors),{error:'Student watches need attention.'});});
 if(runtime().SITE_ORIGIN&&runtime().TOKEN_ENCRYPTION_KEY)include(2,async()=>{
  result.youtubePush=await segment('youtube-push',async()=>(await import('./youtube-websub')).maintainYouTubePush(owner),{error:'YouTube push subscriptions could not be checked.'});
 });
 const cursorKey='scheduler:segment-cursor:'+owner;
 let cursor=0;
 if(budgeted&&!overloaded()){
  const raw=await segment('scheduler-cursor',()=>keyGet(cursorKey),null);
  const parsed=Number(raw);if(Number.isInteger(parsed)&&parsed>=0)cursor=Math.max(0,slots.findIndex(slot=>slot>=parsed));
  // Reserve a different starting point before work. A killed request or later D1
  // overload cannot keep restarting the same slow segment forever.
  await segment('scheduler-cursor',()=>keySet(cursorKey,String(slots[(cursor+1)%tasks.length])),undefined);
 }
 let completed=0;
 while(completed<tasks.length&&!overloaded()){
  // Always make progress on one segment, even if the goal pass used the budget.
  if(budgeted&&completed>0&&Date.now()-startedAt>=20_000)break;
  const index=(cursor+completed)%tasks.length;
  await tasks[index]();completed++;
 }
 if(budgeted&&!overloaded()){
  const next=(cursor+completed)%tasks.length;
  await segment('scheduler-cursor',()=>keySet(cursorKey,String(slots[next])),undefined);
  if(completed<tasks.length)result.deferred={remaining:tasks.length-completed};
 }
 // Upgrade work uses spare time and stays outside the delivery task cursor and response counts.
 if(schedulerCredential&&!overloaded()&&Date.now()-startedAt<20_000){
  await segment('legacy-workflow-erase-repair',async()=>(await import('./conversations')).repairLegacyWorkflowErase(db(),owner),undefined);
 }
 await segment('receipt',()=>keySet('last-service-tick:'+owner,new Date().toISOString()),undefined);
 result.brief=await segment('brief',()=>getBriefStatus(owner),{error:'Brief status needs attention.'});
 await (async()=>{try{
  if(failure.first)await keySet('last-service-tick-error:'+owner,JSON.stringify({...failure.first,startedAt,skippedRemaining:skippedAfterOverload}));
  else await db().prepare('DELETE FROM keys WHERE key=?').bind('last-service-tick-error:'+owner).run();
 }catch(error){console.error('Oron service tick segment failed','error-receipt',error instanceof Error?error.name:'unknown');}})();
 if(failure.first)result.degraded={segment:failure.first.segment,category:failure.first.category,...(failure.first.category==='database_overload'?{retryAfterMs:OVERLOAD_RETRY_MS,skippedRemaining:skippedAfterOverload}:{})};
 return result;
}
export async function serviceTickErrorReceipt(owner:string){
 const raw=await keyGet('last-service-tick-error:'+owner);if(!raw)return null;
 try{return JSON.parse(raw) as {at:number;segment:string;name:string;category:string;startedAt:number};}catch{return null;}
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
