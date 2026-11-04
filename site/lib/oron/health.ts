import {db,keyGet,runtime,settings} from './store';
import {jobsSummary,JOB_LIMITS} from './jobs';
import {eventsSummary,listDeadLetters,type EventRecord} from './events';
import {listNotices} from './event-consumer';

/**
 * Owner health view (B2b): one read-only snapshot of every background surface with explicit
 * recovery guidance. Numbers and statuses only; no prompts, payloads, tokens or message text.
 */
export const HEALTH_LIMITS={schedulerStaleMs:15*60_000,deadLetters:10,notices:10} as const;
export type HealthIssue={code:string;severity:'info'|'warning'|'blocked';message:string;recovery:string};

async function countBy(sql:string,...values:unknown[]):Promise<Record<string,number>>{
 const rows=(await db().prepare(sql).bind(...values).all<{bucket:string|null;n:number}>()).results||[];
 const out:Record<string,number>={};for(const row of rows)out[String(row.bucket??'unknown')]=Number(row.n);return out;
}

export async function healthView(owner:string,now=Date.now()){
 const prefs=await settings(owner);
 const issues:HealthIssue[]=[];
 const lastTickIso=await keyGet('last-service-tick:'+owner);
 const lastTick=lastTickIso?Date.parse(lastTickIso):null;
 const ticksEnabled=runtime().SERVICE_TICKS_ENABLED==='true';
 const scheduler={lastTick:lastTickIso,ageMs:lastTick===null||Number.isNaN(lastTick)?null:Math.max(0,now-lastTick),triggerReady:prefs.schedulerConnected===true&&ticksEnabled,stale:false};
 scheduler.stale=scheduler.ageMs===null||scheduler.ageMs>HEALTH_LIMITS.schedulerStaleMs;
 if(!scheduler.triggerReady)issues.push({code:'scheduler_not_connected',severity:'blocked',message:'Background ticks are not connected.',recovery:ticksEnabled?'Connect the scheduler in Settings so briefs, jobs and follow-ups can run.':'Enable SERVICE_TICKS_ENABLED in the private Site environment, then connect the scheduler in Settings.'});
 else if(scheduler.stale)issues.push({code:'scheduler_stale',severity:'warning',message:scheduler.ageMs===null?'No service tick has run yet.':`The last service tick was ${Math.round(scheduler.ageMs/60_000)} minutes ago.`,recovery:'Check the scheduler automation; a tick should arrive every few minutes.'});

 const jobs=await jobsSummary(owner,now);
 if(jobs.uncertainRuns>0)issues.push({code:'jobs_uncertain',severity:'warning',message:`${jobs.uncertainRuns} job delivery${jobs.uncertainRuns===1?' is':' are'} unconfirmed.`,recovery:'Open the job and confirm whether the Telegram message arrived; the schedule stays held until you do.'});
 if(jobs.overdue>0)issues.push({code:'jobs_overdue',severity:'warning',message:`${jobs.overdue} job${jobs.overdue===1?' is':'s are'} overdue by more than ${JOB_LIMITS.missedGraceMs/60_000} minutes.`,recovery:'Overdue jobs run once at the next tick (or are skipped by their policy). If ticks are healthy, check Telegram delivery.'});

 const briefRaw=await keyGet(`brief-run:${owner}:${new Date(now).toISOString().slice(0,10)}`);
 let brief:{today:string|null;error?:string}={today:null};
 try{const run=briefRaw?JSON.parse(briefRaw) as {status?:string;error?:string}:null;brief={today:run?.status??null,...(run?.error?{error:run.error.slice(0,120)}:{})};}catch{brief={today:'unreadable'};}
 if(brief.today==='failed')issues.push({code:'brief_failed',severity:'warning',message:'Today\'s brief failed.',recovery:'The next tick retries it. If it keeps failing, check Telegram and source connections in Settings.'});
 if(brief.today==='uncertain')issues.push({code:'brief_uncertain',severity:'warning',message:'Today\'s brief delivery is unconfirmed.',recovery:'Check Telegram for the brief; it is not resent automatically.'});

 const proactiveEmail=await (await import('./proactive-email')).proactiveEmailHealth(owner);
 if(proactiveEmail.status==='error')issues.push({code:'proactive_email_failed',severity:'warning',message:'Automatic email checking failed.',recovery:proactiveEmail.lastError||'The next scheduler tick will retry. Check Google access and scheduler health.'});
 if(proactiveEmail.status==='attention')issues.push({code:'proactive_email_attention',severity:'warning',message:'Gmail history was reset without scanning older mail.',recovery:proactiveEmail.lastError||'Check the latest messages in Gmail; future new mail will be monitored.'});
 if(proactiveEmail.status==='manual_review')issues.push({code:'proactive_email_history_gap',severity:'warning',message:'Gmail monitoring has a gap that needs your review.',recovery:proactiveEmail.lastError||'Review Gmail from the last successful check; future messages will continue to be monitored.'});
 if(proactiveEmail.priorAccountHistoryGapCount>0)issues.push({code:'proactive_email_prior_history_gap',severity:'warning',message:`${proactiveEmail.priorAccountHistoryGapCount} previously connected Google account${proactiveEmail.priorAccountHistoryGapCount===1?' has':'s have'} a Gmail history gap that still needs review.`,recovery:'Review the older mail in the previously connected Gmail account. Account identity is omitted from this health summary; future mail in the current account continues to be monitored.'});
 if(proactiveEmail.status==='delivery_not_ready'&&proactiveEmail.queued>0)issues.push({code:'proactive_email_delivery',severity:'warning',message:`${proactiveEmail.queued} email alert${proactiveEmail.queued===1?' is':'s are'} waiting for a private Telegram connection.`,recovery:'Link your private Telegram chat in Settings; queued alerts will be sent on a later scheduler tick.'});
 if(proactiveEmail.uncertain>0)issues.push({code:'proactive_email_uncertain',severity:'warning',message:`${proactiveEmail.uncertain} email alert${proactiveEmail.uncertain===1?' has':'s have'} an uncertain Telegram delivery.`,recovery:'Check the private Telegram chat before taking action; uncertain alerts are not resent automatically.'});
 if(proactiveEmail.failed>0)issues.push({code:'proactive_email_delivery_failed',severity:'warning',message:`${proactiveEmail.failed} email alert${proactiveEmail.failed===1?' failed':'s failed'} after retries.`,recovery:'Check Telegram connectivity and review the flagged messages in Gmail.'});
 if(proactiveEmail.priorConnectionQueued>0||proactiveEmail.priorConnectionUncertain>0)issues.push({code:'proactive_email_prior_account',severity:'warning',message:`${proactiveEmail.priorConnectionQueued+proactiveEmail.priorConnectionUncertain} unresolved email alert${proactiveEmail.priorConnectionQueued+proactiveEmail.priorConnectionUncertain===1?' remains':'s remain'} from a previously connected Google account.`,recovery:`These alerts are retained under the old account and will not be sent to the newly connected mailbox. Review them in the old Gmail account; ${proactiveEmail.priorConnectionUncertain} delivery outcome${proactiveEmail.priorConnectionUncertain===1?' is':'s are'} uncertain.`});

 // Delivery keys carry no owner column: join them to this owner's follow-up records so the view never counts another owner's rows.
 const followups=await countBy(`SELECT json_extract(k.value,'$.status') AS bucket,COUNT(*) AS n FROM keys k JOIN records r ON r.owner=? AND r.kind='followup' AND k.key='followup-delivery:'||r.id GROUP BY bucket`,owner);
 if((followups.failed||0)>0)issues.push({code:'followups_failed',severity:'warning',message:`${followups.failed} follow-up reminder${followups.failed===1?'':'s'} failed to send.`,recovery:'Open Follow-ups to resend or dismiss them once Telegram is healthy.'});
 if((followups.uncertain||0)>0)issues.push({code:'followups_uncertain',severity:'info',message:`${followups.uncertain} follow-up delivery is unconfirmed.`,recovery:'Check Telegram; the reminder stays visible in Follow-ups until you dismiss it.'});

 const telegramQueue=await countBy('SELECT status AS bucket,COUNT(*) AS n FROM telegram_updates GROUP BY status');
 const telegramDead=Number((await db().prepare('SELECT COUNT(*) AS n FROM telegram_updates WHERE attempts>=3 AND status NOT IN (?,?)').bind('done','sent').first<{n:number}>())?.n??0);
 const telegram={linked:!!prefs.telegramChatId,tokenReady:!!prefs.telegramToken||!!runtime().TELEGRAM_BOT_TOKEN,queue:telegramQueue,exhausted:telegramDead};
 if(!telegram.linked)issues.push({code:'telegram_unlinked',severity:'info',message:'Telegram is not linked.',recovery:'Link Telegram in Settings to receive briefs, reminders and job output.'});
 if((telegramQueue.uncertain||0)>0)issues.push({code:'telegram_uncertain',severity:'warning',message:`${telegramQueue.uncertain} Telegram update${telegramQueue.uncertain===1?'':'s'} ended uncertain.`,recovery:'Check the chat for a partial reply; Oron does not regenerate uncertain replies on its own.'});
 if(telegramDead>0)issues.push({code:'telegram_exhausted',severity:'warning',message:`${telegramDead} Telegram update${telegramDead===1?'':'s'} used all retries.`,recovery:'Resend the message in Telegram once the issue is fixed; the old update will not be retried.'});

 const workflows=await countBy(`SELECT json_extract(data,'$.status') AS bucket,COUNT(*) AS n FROM records WHERE owner=? AND kind='workflow-run' GROUP BY bucket`,owner);
 const blockedWorkflows=(workflows.needs_input||0)+(workflows.awaiting_approval||0);
 if((workflows.paused_unknown||0)>0)issues.push({code:'workflows_paused_unknown',severity:'warning',message:`${workflows.paused_unknown} workflow run${workflows.paused_unknown===1?' is':'s are'} paused with an unknown outcome.`,recovery:'Open the run in Agents and reconcile the step receipt before resuming.'});
 if(blockedWorkflows>0)issues.push({code:'workflows_waiting',severity:'info',message:`${blockedWorkflows} workflow run${blockedWorkflows===1?' is':'s are'} waiting on you.`,recovery:'Open Agents to answer the question or review the approval.'});

 const devices=Number((await db().prepare(`SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind='browser-device'`).bind(owner).first<{n:number}>())?.n??0);
 const pendingPairings=Number((await db().prepare(`SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind='browser-pairing' AND json_extract(data,'$.used')=0 AND json_extract(data,'$.expiresAt')>?`).bind(owner,now).first<{n:number}>())?.n??0);
 const browser={pairedDevices:devices,pendingPairings};
 if(pendingPairings>0)issues.push({code:'browser_pairing_pending',severity:'info',message:`${pendingPairings} browser pairing code${pendingPairings===1?' is':'s are'} waiting.`,recovery:'Enter the code in the companion popup within five minutes, or start pairing again.'});

 const events=await eventsSummary(owner);
 const deadLetters=(await listDeadLetters(owner,HEALTH_LIMITS.deadLetters)).map(redactEvent);
 if(events.counts.dead_letter>0)issues.push({code:'events_dead_letter',severity:'warning',message:`${events.counts.dead_letter} background event${events.counts.dead_letter===1?'':'s'} could not be handled.`,recovery:'Review the dead letters below. Dismiss each once you have checked the underlying job, delivery or connection.'});

 const notices=await listNotices(owner,HEALTH_LIMITS.notices);
 if(notices.length)issues.push({code:'notices_open',severity:'info',message:`${notices.length} background notice${notices.length===1?'':'s'} await${notices.length===1?'s':''} your review.`,recovery:'Read each notice below and dismiss it once you have checked the job, delivery or connection it names.'});
 const status:'ok'|'attention'|'blocked'=issues.some(i=>i.severity==='blocked')?'blocked':issues.some(i=>i.severity==='warning')?'attention':'ok';
 return {status,checkedAt:new Date(now).toISOString(),scheduler,jobs,brief,proactiveEmail,followups,telegram,workflows:{...workflows,waiting:blockedWorkflows} as Record<string,number>&{waiting:number},browser,events,deadLetters,notices,issues};
}

/** Dead letters shown to the owner keep type, key, timing and redacted notes only. */
export function redactEvent(event:EventRecord){
 return {id:event.id,type:event.type,key:event.key,status:event.status,depth:event.depth,attempts:event.attempts,reason:event.reason??null,createdAt:event.createdAt,updatedAt:event.updatedAt,trace:event.trace.slice(-4).map(entry=>({at:entry.at,status:entry.status,...(entry.note?{note:entry.note}:{})}))};
}
export type HealthView=Awaited<ReturnType<typeof healthView>>;
