import {commitmentItem,studentReminderCursorContext,type CommitmentItem} from './student-commitment-lifecycle';
import {studentGoogleEnabled} from './student-workspace';
import {HttpError} from './auth';
import {exactCommitmentZone,extractPastedStudentCommitment,extractStudentCommitment,literalPerson,startsStudentCommitment,type CommitmentFields} from './student-commitment-capture';
import {studentCalendarDay} from './student-calendar-import';
import {exactReminderTime,commitmentFromTurn,type CommitmentProposal} from './commitment-conversation';
import {addLocalDays,localDateTime,validTimeZone,zonedTimeToUtc} from './schedule-time';
import {changeStudyGoal,confirmStudyGoal,reviewStudyGoal,studentStudyGoals,type ReminderTarget} from './student-study-goals';
import {nextStudentGoalOccurrence,workoutSessionAt} from './student-workout-routine';
import {studentDeliveryGuard,type StudentDeliveryBinding} from './student-telegram';
import {studentMutationGuard,type StudentGrant} from './student-workspace';
import {db,keyGet,seal,unseal} from './store';

export const studentChatHelp='I can show your private brief for today or tomorrow, set a one-time reminder, or help with a study goal. Try “Remind me to return my book tomorrow at 16:00 Europe/London”.';
export type DayItem={id:string;version:string;title:string;kind:'Reminder'|'Study goal'|'Workout routine'|'Commitment deadline'|'Commitment follow-up'|'Imported calendar';time:string;at:number;file?:string};
type ReminderCommitmentCandidate=Pick<CommitmentFields,'person'|'date'|'time'|'timeZone'>;
export type StudentDayResult={message:string;commitments?:CommitmentItem[];captureText?:string;commitmentFields?:CommitmentFields;reminderCommitment?:ReminderCommitmentCandidate;version?:string;stage?:'pending'|'review'|'saved'|'cancelled';items?:DayItem[];reminders?:{id:string;version:string;title:string;at:number;telegram:boolean;workspaceOnly?:true;overdue?:boolean;commitment?:{person:string|null}}[];date?:string;timeZone?:string;calendarVersion?:string|null};
type Options={commitmentFields?:CommitmentFields;reviewReminderAsCommitment?:boolean;pastedCommitment?:boolean;sourceGuard?:ReturnType<typeof studentMutationGuard>;binding?:StudentDeliveryBinding;updateId?:number;version?:string|null;timeZone?:string;notifyTelegram?:boolean;target?:ReminderTarget};
type Pending={captureText?:string;captureKind?:{type:'pasted';timeZone:string};retainedPerson?:{person:string|null};draft:CommitmentProposal;commitmentFields?:CommitmentFields;token?:string;notify:boolean;target?:ReminderTarget};
type Envelope={targetId?:string;savedVersion?:string;version:string;generation:string|null;invitation?:string;channel:string;expires:number;update:number;sealed:string|null};
const keyFor=(grant:StudentGrant,binding?:StudentDeliveryBinding)=>'student-reminder-chat:'+(binding?'telegram:':'web:')+grant.scope;

function reminderCandidate(pending:Pending):ReminderCommitmentCandidate|undefined{
 if(pending.commitmentFields||pending.target||!pending.captureText)return;
 const {person,reminder,pendingReminderDate,timeZone}=pending.draft;
 const date=reminder?.date??pendingReminderDate;
 if(!date||!literalPerson(person)||!exactCommitmentZone(timeZone))return;
 return {person,date,time:reminder?.time??'',timeZone};
}

export async function studentDayBrief(grant:StudentGrant,day:'today'|'tomorrow',requestedZone?:string,now=Date.now(),telegram=false):Promise<StudentDayResult>{
 const goals=(await studentStudyGoals(grant,now)).filter(goal=>!telegram||!goal.commitment&&!goal.workspaceOnly);
 const zones=new Set(goals.filter(g=>g.status==='active').map(g=>g.timeZone));
 const zone=requestedZone??(zones.size===1?[...zones][0]:'Europe/London');
 if(!validTimeZone(zone))throw new HttpError(400,'Choose a time zone such as Europe/London.');
 const today=localDateTime(now,zone).date,date=day==='today'?today:addLocalDays(today,1);
 const start=zonedTimeToUtc(date,'00:00',zone),end=zonedTimeToUtc(addLocalDays(date,1),'00:00',zone);
 const items:DayItem[]=[];
 for(const g of goals){
  if(g.status!=='active')continue;
  // Single-date legacy reminders share the commitment lifecycle. Keep their
  // existing timeline identity and label when no separate deadline was saved.
  const commitment=g.commitment?.deadline?commitmentItem(g,now):null;
  if(commitment){
   const addTimelineItem=(id:string,kind:'Commitment deadline'|'Commitment follow-up',at:number)=>{
    if(at>=start&&at<end)items.push({id,version:g.version,title:commitment.fields.task,kind,time:localDateTime(at,zone).time,at});
   };
   const followUp=commitment.fields.followUp;
   const followUpAt=followUp?zonedTimeToUtc(followUp.date,followUp.time,followUp.timeZone):null;
   const distinct=followUpAt!==null&&followUpAt!==commitment.deadlineAt;
   addTimelineItem(distinct?g.id+'-deadline':g.id,'Commitment deadline',commitment.deadlineAt);
   if(distinct)addTimelineItem(g.id,'Commitment follow-up',followUpAt);
   continue;
  }
  if(g.nextDueAt===null)continue;
  const regular=nextStudentGoalOccurrence(g.schedule,g.timeZone,Math.max(start-1,g.nextDueAt-1));
  const times=g.deferredFrom!==undefined?[g.nextDueAt,regular]:[regular];
  for(const at of times){
   if(at===null||at<start||at>=end)continue;
   const routine=g.schedule.type==='routine';
   const session=routine?workoutSessionAt(g.schedule,g.timeZone,at===g.nextDueAt?(g.deferredFrom??at):at):undefined;
   items.push({id:g.id,version:g.version,title:session?g.title+' · '+session:g.title,
    kind:g.schedule.type==='once'?'Reminder':routine?'Workout routine':'Study goal',time:localDateTime(at,zone).time,at});
  }
 }
 const calendar=await studentCalendarDay(grant,date,start,end,zone);
 for(const [index,event] of calendar.events.entries())items.push({id:'calendar-'+index,version:'',kind:'Imported calendar',...event});
 items.sort((a,b)=>a.at-b.at||a.title.localeCompare(b.title));
 const lines=items.slice(0,10).map(i=>i.time+' · '+i.kind+' · '+i.title+(i.file?' ('+i.file+')':''));
 if(items.length>10)lines.push((items.length-10)+' more in your workspace.');
 const reminders=goals.filter(g=>g.status==='active'&&g.schedule.type==='once'&&g.nextDueAt!==null).map(g=>({id:g.id,version:g.version,title:g.title,at:g.nextDueAt!,telegram:g.telegram?.enabled===true,...(g.workspaceOnly?{workspaceOnly:true as const}:{}),...(g.commitment?{commitment:g.commitment,overdue:g.nextDueAt!<now}:{})})).sort((a,b)=>a.at-b.at);
 return {date,timeZone:zone,items,reminders,...(telegram?{}:{commitments:goals.flatMap(g=>{const item=commitmentItem(g,now);return item?[item]:[];})}),calendarVersion:calendar.version,message:[(day==='today'?'Today':'Tomorrow')+' · '+date+' · '+zone,...(lines.length?lines:[calendar.hasImport?'No imported events, private reminders or study goals for this day.':'You have no private reminders or study goals scheduled for this day.']),studentGoogleEnabled(grant.actor)?'This brief uses your workspace records. You can include primary Google Calendar events in Your day on the web.':calendar.hasImport?'Calendar events come from your selected files. Live Google Calendar is not connected.':'Your student calendar is not connected.'].join('\n')};
}

export async function studentDayTurn(grant:StudentGrant,text:string,options:Options={},now=Date.now()):Promise<StudentDayResult|null>{
 if(typeof text!=='string'||!text.trim()||text.length>600)return null;
 const pastedCommitment=options.pastedCommitment===true;
 if(pastedCommitment&&options.binding)throw new HttpError(400,'Pasted commitments are available only in Your day.');
 const message=text.trim();
 const calendar=!pastedCommitment&&/^(?:what(?:’s|'s| is) on my calendar|show (?:me )?my calendar)(?: (?:for )?(today|tomorrow))?[?!.]?$/i.exec(message);
 if(calendar)return studentDayBrief(grant,(calendar[1]?.toLowerCase()??'today') as 'today'|'tomorrow',options.timeZone,now,!!options.binding);
 const brief=!pastedCommitment&&/^(?:please\s+)?(?:(?:what(?:’s|'s| is) (?:on |my (?:schedule|agenda) (?:for )?)?|(?:show|give) me (?:my |a )?(?:brief (?:for )?)?|(?:my )?(?:brief|agenda)(?: for)? )?)(today|tomorrow)(?:[’']s? (?:brief|agenda)| (?:brief|agenda))?(?: in (UTC|[A-Za-z_]+\/[A-Za-z_+/-]+))?[?!.]?$/i.exec(message);
 if(brief)return studentDayBrief(grant,brief[1].toLowerCase() as 'today'|'tomorrow',brief[2]??options.timeZone,now,!!options.binding);
 const dismiss=!pastedCommitment&&/^dismiss (?:my |the )?reminder\s*[: ]\s*(.+?)\s*[.!]?$/i.exec(message);
 if(dismiss){
  const name=dismiss[1].replace(/^["“]|["”]$/g,'').toLowerCase();
  const matched=(await studentStudyGoals(grant,now)).filter(g=>g.schedule.type==='once'&&g.status==='active'&&g.nextDueAt!==null&&g.title.toLowerCase()===name&&(!options.binding||!g.commitment&&!g.workspaceOnly));
  if(matched.length!==1)return {message:matched.length?'Two reminders have that title. Choose the exact one in your workspace.':'I couldn’t find an active reminder with that exact title.'};
  const goal=matched[0],guard=options.binding?studentDeliveryGuard(grant,options.binding):undefined;
  await changeStudyGoal(grant,{id:goal.id,version:goal.version,operation:'dismiss'},now,guard?{...guard,updateId:options.updateId!,markReply:false}:undefined);
  return {message:'Dismissed “'+goal.title+'”.'};
 }
 const move=/^(?:move|change|reschedule) (?:my |the )?reminder (?:“([^”]+)”|"([^"]+)"|(.+?)) to (.+?)[.!]?$/i.exec(message);
 const rename=/^(?:change|correct) (?:the |my )?(?:reminder )?task to (.+)$/i.exec(message);
 const command=/^(confirm|cancel) reminder[.!]?$/i.exec(message)?.[1].toLowerCase();
 const begins=/^(?:please )?remind me to\b/i.test(message);
 const capture=!options.binding&&(pastedCommitment||startsStudentCommitment(message)),edit=!options.binding&&!!options.commitmentFields;
 const convert=!options.binding&&options.reviewReminderAsCommitment===true;
 const correction=/^(?:actually[, ]+|(?:change|move) (?:it|the reminder) to\s+|(?:make it|instead)\s+)(.+?)[.!]?$/i.exec(message);
 const dayAndTime=/^(?:today|tomorrow|\d{4}-\d{2}-\d{2}) at \S/i.test(message);
 const timeOnly=/^(?:at )?\d{1,2}(?::\d\d)?\s*(?:am|pm)?[.!]?$/i.test(message);
 if(!capture&&!edit&&!convert&&!move&&!rename&&!command&&!begins&&!correction&&!timeOnly&&!dayAndTime)return null;
 const key=keyFor(grant,options.binding),channel=options.binding?.version??'web';
 const context=studentReminderCursorContext(grant,key,channel);
 const channelGuard=options.binding?studentDeliveryGuard(grant,options.binding):studentMutationGuard(grant);
 const guard=options.sourceGuard?{sql:channelGuard.sql+options.sourceGuard.sql,bindings:[...channelGuard.bindings,...options.sourceGuard.bindings]}:channelGuard;
 const raw=await keyGet(key);let envelope=raw?JSON.parse(raw) as Envelope:null;
 if(envelope&&(envelope.generation!==grant.generation||envelope.invitation!==grant.invitation))envelope=null;
 if(command==='confirm'&&!options.binding&&options.version&&envelope?.savedVersion===options.version&&envelope.generation===grant.generation&&envelope.invitation===grant.invitation&&envelope.expires>now)
  return {stage:'saved',message:'This commitment was already saved. Your current private reminders show its latest details.'};
 if(options.version&&(envelope?.version!==options.version||envelope.invitation!==grant.invitation))throw new HttpError(409,'This reminder review changed. Refresh your workspace.');
 if(envelope?.channel===channel&&options.updateId!==undefined&&envelope.update>=options.updateId)return null;
 const pending=envelope?.channel===channel&&envelope.generation===grant.generation&&envelope.invitation===grant.invitation&&envelope.expires>now&&envelope.sealed
  ?JSON.parse(await unseal(envelope.sealed,context)) as Pending:null;
 if(pastedCommitment&&pending){
  if(pending.captureKind?.type==='pasted'&&pending.captureText===text&&pending.captureKind.timeZone===options.timeZone&&pending.commitmentFields){
   return {version:envelope!.version,stage:'pending',captureText:pending.captureText,commitmentFields:pending.commitmentFields,message:'Your pasted note is ready to review. Check the task, person and deadline before saving.'};
  }
  throw new HttpError(409,'Finish or cancel your current reminder review before opening a pasted commitment.');
 }
 async function save(next:Pending|null,savedVersion?:string,savedTarget?:string){
  const version=crypto.randomUUID(),expires=now+10*60_000;
  const value=JSON.stringify({version,savedVersion,targetId:next?.target?.id??savedTarget,generation:grant.generation,...(grant.invitation?{invitation:grant.invitation}:{}),channel,expires,update:options.updateId??0,sealed:next?await seal(JSON.stringify(next),context):null} satisfies Envelope);
  const targetFence=next?.target?" AND EXISTS (SELECT 1 FROM records WHERE owner=? AND id=? AND kind='student-study-goal' AND json_extract(data,'$.version')=?)":'';
  const targetPins=next?.target?[grant.scope,next.target.id,next.target.version]:[];
  // An ordinary confirmation may have written its reminder before it clears this draft.
  const conversionFence=convert&&pending?" AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND id=? AND kind='student-study-goal')":'';
  const conversionPins=convert&&pending?[grant.scope,pending.draft.id]:[];
  const expiryFence=next?" AND ?>round(unixepoch('subsec')*1000)":'';
  const expiryPins=next?[expires]:[];
  const r=await db().prepare(`INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?${guard.sql}${targetFence}${conversionFence}${expiryFence} ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`).bind(key,value,now,key,raw,...guard.bindings,...targetPins,...conversionPins,...expiryPins).run();
  if(!r.meta.changes){
   const latest=savedVersion?await keyGet(key):null;
   if(!latest||JSON.parse(latest).savedVersion!==savedVersion)throw new HttpError(409,'Another reminder reply arrived first. Check the latest review.');
  }
  return version;
 }
 if(capture||edit||convert){
  if(edit&&(!options.version||!pending?.commitmentFields))throw new HttpError(409,'Open the current commitment review.');
  const candidate=convert&&options.version&&pending?reminderCandidate(pending):undefined;
  if(convert&&!candidate)throw new HttpError(409,'Open the current reminder review with a suggested person first.');
  const zone=options.timeZone??'Europe/London';
  if(!validTimeZone(zone))throw new HttpError(400,'Choose a valid deadline time zone.');
  const fields:CommitmentFields=edit?options.commitmentFields!:candidate?{...candidate,task:pending!.draft.title,personState:'named',followUp:null}:pastedCommitment?extractPastedStudentCommitment(text,zone,now):extractStudentCommitment(message,zone,now);
  const {task,person,personState,date,time,timeZone}=fields;
  const rawFollowUp=fields.followUp;
  if(rawFollowUp!==undefined&&rawFollowUp!==null&&(!rawFollowUp||typeof rawFollowUp!=='object'||typeof rawFollowUp.date!=='string'||typeof rawFollowUp.time!=='string'||typeof rawFollowUp.timeZone!=='string'||Object.keys(rawFollowUp).some(k=>!['date','time','timeZone'].includes(k))))throw new HttpError(400,'Check the follow-up date, time and time zone.');
  const followUp=rawFollowUp==null?rawFollowUp:{date:rawFollowUp.date,time:rawFollowUp.time,timeZone:rawFollowUp.timeZone};
  if(typeof task!=='string'||task.length>600||typeof person!=='string'||person.length>100||typeof date!=='string'||date.length>10||typeof time!=='string'||time.length>5||(timeZone!==''&&!validTimeZone(timeZone))||!['named','none','unresolved'].includes(personState))throw new HttpError(400,'Check the task, person, deadline and time zone.');
  const cleanFields:CommitmentFields={task:task.trim(),person:person.trim(),personState,date,time,timeZone,...(followUp!==undefined?{followUp}:{})};
  const draft:CommitmentProposal={id:pending?.draft.id??crypto.randomUUID(),title:cleanFields.task,person:personState==='named'?cleanFields.person:null,deadline:null,reminder:null,timeZone,expiresAt:now+10*60_000};
  let review:Awaited<ReturnType<typeof reviewStudyGoal>>|undefined;
  let feedback='Check the task, person and deadline. You can change any of them before saving.';
  if(edit){
   if(!cleanFields.task||cleanFields.task.length>120||/[\u0000-\u001f\u007f]/u.test(cleanFields.task))feedback='Enter one task of up to 120 characters.';
   else if(personState==='unresolved'||personState==='named'&&!literalPerson(cleanFields.person)||personState==='none'&&cleanFields.person)feedback='Enter a literal person name or choose “No person”.';
   else if(!exactCommitmentZone(timeZone))feedback='Choose an exact deadline time zone such as Europe/London or UTC, then check the deadline date.';
   else if(!/^\d{4}-\d\d-\d\d$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))feedback='Choose an exact deadline date and time.';
   else{
    try{
     const due=exactReminderTime(date,time,timeZone,now);if(typeof due==='string')throw new HttpError(400,due);
     if(followUp!==undefined&&followUp!==null&&(!followUp||typeof followUp!=='object'||!exactCommitmentZone(followUp.timeZone)))throw new HttpError(400,'Choose an exact follow-up date, time and time zone.');
     const chosen=followUp??{date,time,timeZone};
     review=await reviewStudyGoal(grant,{title:cleanFields.task,nextStep:cleanFields.task,schedule:{type:'once',date:chosen.date,time:chosen.time},timeZone:chosen.timeZone,tone:'gentle'},now,undefined,{person:draft.person,...(followUp!==undefined?{deadline:{date,time,timeZone},followUp}:{})});}
    catch(error){if(!(error instanceof HttpError)||error.status!==400)throw error;feedback=error.message;}
   }
  }
  if(review){
   draft.deadline=date;const chosen=followUp??{date,time,timeZone};draft.reminder=followUp===null?null:{date:chosen.date,time:chosen.time,at:review.nextDueAt};
   feedback='Review your private commitment\nTask: '+draft.title+'\nPerson: '+(draft.person??'No person')+'\nDue: '+date+' at '+time+' '+timeZone+'\n'+(followUp===null?'No follow-up':followUp?'Follow-up: '+followUp.date+' at '+followUp.time+' '+followUp.timeZone:'Follow-up at the deadline')+'\nSaving adds this to your workspace.';
  }
  const captureText=edit||convert?pending?.captureText:pastedCommitment?text:message;
  const version=await save({draft,captureText,commitmentFields:cleanFields,notify:false,token:review?.token,...(pastedCommitment?{captureKind:{type:'pasted' as const,timeZone:zone}}:{})});
  return {version,stage:review?'review':'pending',captureText,commitmentFields:cleanFields,message:feedback};
 }
 if(command){
  if(!pending)return {stage:'cancelled',message:'There is no current reminder to '+command+'.'};
  if(!options.binding&&!options.version)throw new HttpError(409,'Open the current reminder review first.');
  if(command==='cancel'){await save(null);return {stage:'cancelled',message:'Reminder review cancelled.'};}
  if(pending.commitmentFields&&!pending.token)return {stage:'pending',version:envelope!.version,captureText:pending.captureText,commitmentFields:pending.commitmentFields,message:'Review the task, person and deadline before saving.'};
  if(!pending.token||(!pending.commitmentFields&&!pending.draft.reminder))return {stage:'pending',version:envelope!.version,message:'What time should I use for this reminder?'};
  const goal=await confirmStudyGoal(grant,pending.token,now,{sql:guard.sql+' AND (SELECT value FROM keys WHERE key=?)=?',bindings:[...guard.bindings,key,raw!] },envelope!.expires);
  await save(null,goal.commitment?envelope!.version:undefined,goal.commitment?goal.id:undefined);
  if(goal.commitment){const due=goal.commitment.deadline??pending.commitmentFields??{date:pending.draft.reminder!.date,time:pending.draft.reminder!.time,timeZone:goal.timeZone};return {stage:'saved',message:(pending.target?'Rescheduled follow-up for “':'Saved “')+goal.title+'” in your private workspace. Person: '+(goal.commitment.person??'No person')+'. Due '+due.date+' at '+due.time+' '+due.timeZone+'.'};}
  return {stage:'saved',message:(pending.target?'Rescheduled “':'Saved “')+goal.title+'” for '+(pending.commitmentFields?.date??pending.draft.reminder!.date)+' at '+(pending.commitmentFields?.time??pending.draft.reminder!.time)+' '+(pending.commitmentFields?.timeZone??goal.timeZone)+'.'};
 }
 if(pending?.commitmentFields&&!begins&&!move)return {stage:'pending',version:envelope!.version,captureText:pending.captureText,commitmentFields:pending.commitmentFields,message:'Use the commitment fields to make a correction, then review them.'};
 if(rename&&!pending)return {message:'There is no current reminder to correct.'};
 if(rename&&pending&&(rename[1].trim().length>120||/[\u0000-\u001f\u007f]/.test(rename[1]))){
  const version=await save({...pending,token:undefined});
  return {stage:'pending',version,message:'Use a task of up to 120 characters on one line, starting with “change task to”.'};
 }
 if(!move&&!begins&&!pending)return null;
 let request=message, target=begins?undefined:pending?.target, originalZone:string|undefined,retainedPerson=begins?undefined:pending?.retainedPerson;
 if(move&&!rename){
  const name=(move[1]??move[2]??move[3]).trim().toLowerCase(),when=move[4];
  const matches=(await studentStudyGoals(grant,now)).filter(g=>g.schedule.type==='once'&&g.status==='active'&&g.nextDueAt!==null&&g.title.toLowerCase()===name&&(!options.binding||!g.commitment&&!g.workspaceOnly));
  const original=options.target?matches.find(g=>g.id===options.target?.id&&g.version===options.target.version):matches.length===1?matches[0]:undefined;
  if(!original)return {message:matches.length>1?'Two reminders share that title. Use Reschedule on the exact reminder in your workspace.':'The selected reminder changed or there is no active reminder with that exact title.'};
  if(original.schedule.type!=='once'||!original.nextDueAt||original.nextDueAt<=now)return {message:'That reminder is no longer upcoming. Set a new one-time reminder.'};
  target={id:original.id,version:original.version};originalZone=original.timeZone;retainedPerson=original.commitment;
  request='Remind me to '+original.title+' '+(/^(?:today|tomorrow|\d{4}-\d\d-\d\d)\b/i.test(when)?when:original.schedule.date+' at '+when.replace(/^at\s+/i,''));
 }else if(dayAndTime&&pending)request='Remind me to '+pending.draft.title+' '+message;
 else if(correction&&pending){
  const revised=correction[1],date=pending.draft.reminder?.date??pending.draft.pendingReminderDate;
  const when=/^(?:today|tomorrow|\d{4}-\d\d-\d\d)\b/i.test(revised)?revised:(date?date+' at '+revised.replace(/^at\s+/i,''):null);
  if(when)request='Remind me to '+pending.draft.title+' '+when;
 }else if(timeOnly&&pending?.draft.reminder)request='Remind me to '+pending.draft.title+' '+pending.draft.reminder!.date+' at '+message.replace(/^at\s+/i,'');
 const zone=originalZone??(!begins?pending?.draft.timeZone:undefined)??options.timeZone??pending?.draft.timeZone??'Europe/London';
 if(!validTimeZone(zone))throw new HttpError(400,'Choose a valid reminder time zone.');
 const turn=rename&&pending?{kind:'reply' as const,summary:'',draft:{...pending.draft,title:rename[1].trim(),person:null}}:commitmentFromTurn(request,pending?.draft,{timeZone:zone,telegramReady:!!options.binding,now});
 const notify=retainedPerson?false:options.binding?true:options.notifyTelegram??pending?.notify??false;
 if(!turn||turn.kind!=='reply'||!turn.draft){
  const title=/^(?:please )?remind me to (.{1,120}?)\s*[.!]?$/i.exec(message)?.[1];
  if(title&&!/\b(?:at|by|daily|weekly|each|every|today|tomorrow|tonight|morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|\d{4}-\d\d-\d\d/i.test(title)){
   const draft:CommitmentProposal={id:crypto.randomUUID(),title,deadline:null,person:null,reminder:null,timeZone:zone,expiresAt:now+10*60_000};
   const version=await save({draft,notify,target,retainedPerson,...(!options.binding&&!target?{captureText:message}:{})});
   return {version,stage:'pending',message:'When should I remind you to '+title+'? Include a day and time, such as “tomorrow at 16:00”.'};
  }
  const messageText=turn?.kind==='reply'&&turn.summary&&!turn.summary.startsWith('Try “Capture')?turn.summary:'Include a task, day and time, for example “Remind me to return my book tomorrow at 16:00 Europe/London”.';
  if(pending){const version=await save({draft:pending.draft,notify,target:pending.target,retainedPerson});return {version,stage:'pending',message:messageText};}
  return {message:messageText};
 }
 const draft=!begins&&!options.binding&&!target&&pending?.captureText?{...turn.draft,id:pending.draft.id}:turn.draft;
 const captureText=!options.binding&&!target?(begins?message:pending?.captureText):undefined;
 const next:Pending={draft,notify,target,retainedPerson,...(captureText?{captureText}:{})};
 const reminderCommitment=reminderCandidate(next);
 if(!draft.reminder){
  const version=await save(next);
  return {version,stage:'pending',reminderCommitment,message:draft.pendingReminderDate?'What time should I remind you on '+draft.pendingReminderDate+' ('+draft.timeZone+') to '+draft.title+'?':'When should I remind you to '+draft.title+'? Include the day and time.'};
 }
 const {date,time}=draft.reminder;
 const review=await reviewStudyGoal(grant,{title:draft.title,nextStep:draft.title,schedule:{type:'once',date,time},timeZone:draft.timeZone,tone:'gentle',notifyTelegram:notify},now,target,undefined,reminderCommitment?{id:draft.id}:undefined);
 const version=await save({...next,token:review.token});
 return {version,stage:'review',reminderCommitment,message:(target?'Reschedule reminder: ':'One-time reminder: ')+draft.title+(retainedPerson?'\nPerson: '+(retainedPerson.person??'No person'):'')+'\n'+date+' at '+time+' '+draft.timeZone+'\n'+(notify?'Delivery: your linked private Telegram chat, with quiet hours 22:00–07:00.':'Delivery: your private workspace.')+'\nReply “confirm reminder”, “cancel reminder”, or send a corrected time.'};
}

export async function studentDayChat(grant:StudentGrant,binding:StudentDeliveryBinding,updateId:number,text:string){
 return (await studentDayTurn(grant,text,{binding,updateId}))?.message??null;
}
