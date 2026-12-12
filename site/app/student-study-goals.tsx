"use client";

import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {GoalAchievementReview,StudyGoalReview,StudentStudyGoal} from '@/lib/oron/student-study-goals';
import {request} from './oron-shared';
import {StudentGoalComposer} from './student-goal-composer';
import StudentWorkoutRoutine,{type WorkoutRoutineEditing} from './student-workout-routine';
import {accountabilityGoalInput, type AccountabilitySetupDraft} from '@/lib/oron/accountability-conversation';

const endpoint='/api/student-workspace/study-goals';
const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
type CheckInSupport={goalId:string;version:string;kind:'missed'|'smaller'};
function cadence(goal:StudyGoalReview['fields']){
 return (goal.schedule.type==='once'?goal.schedule.date:goal.schedule.type==='weekly'?days[goal.schedule.weekday]+'s':goal.schedule.type==='routine'?'Workout routine':'Daily')+(goal.schedule.type==='routine'?'':' at '+goal.schedule.time)+' ('+goal.timeZone+')';
}
function routineSlots(goal:StudentStudyGoal){return goal.schedule.type==='routine'?goal.schedule.slots:undefined;}
function checkInSupport(goal:StudentStudyGoal,kind:CheckInSupport['kind']){
 const reassurance=kind==='missed'
  ?goal.tone==='gentle'?'A missed step happens. You can come back to it when you are ready.':'You missed one step. That does not undo your progress. Restart when you are ready.'
  :goal.tone==='gentle'?'It is okay to make the start smaller. You only need to begin.':'Choose one small part. You do not need to finish the full step now.';
 const firstAction='Optional two-minute first action: set a timer, open what you need for “'+goal.nextStep+'”, and do one small part. Stop when the timer ends, or carry on if you want.';
 return {reassurance,firstAction};
}
const post=<T,>(body:object)=>request<T>(endpoint,{method:'POST',body:JSON.stringify(body)});

export default function StudentStudyGoals({telegram=false}:{telegram?:boolean}={}){
 const [goals,setGoals]=useState<StudentStudyGoal[]>([]),[review,setReview]=useState<StudyGoalReview|null>(null);
 const [achievement,setAchievement]=useState<GoalAchievementReview|null>(null),[notice,setNotice]=useState('');
 const [support,setSupport]=useState<CheckInSupport|null>(null);
 const readVersion=useRef(0),achievementHeading=useRef<HTMLHeadingElement>(null);
 const supportReturnFocus=useRef<HTMLElement|null>(null),restoreSupportFocus=useRef(false);
 useEffect(()=>{if(achievement)achievementHeading.current?.focus();},[achievement]);
 useLayoutEffect(()=>{
  if(support||!restoreSupportFocus.current)return;
  restoreSupportFocus.current=false;supportReturnFocus.current?.focus();supportReturnFocus.current=null;
 },[support]);
 const [editing,setEditing]=useState<StudentStudyGoal|null>(null);
 const [editingRoutine,setEditingRoutine]=useState<WorkoutRoutineEditing>();
 const [conversational,setConversational]=useState(false);
 const [oneOffMentioned,setOneOffMentioned]=useState(false);
 const [title,setTitle]=useState(''),[nextStep,setNextStep]=useState(''),[day,setDay]=useState('daily'),[time,setTime]=useState('18:00');
 const [zone,setZone]=useState('Europe/London'),[tone,setTone]=useState('gentle');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const focusAfterReview=useRef<{target:string;origin:Element|null}|null>(null);
 useLayoutEffect(()=>{
  const pending=focusAfterReview.current;
  if(!pending||busy)return;
  focusAfterReview.current=null;
  if(document.activeElement===document.body||document.activeElement===pending.origin){
   document.getElementById(pending.target)?.focus();
  }
 },[busy,goals,achievement]);
 const loadGoals=useCallback(async(signal?:AbortSignal)=>{
  const version=++readVersion.current;
  let data:{goals:StudentStudyGoal[]};
  try{data=await request<{goals:StudentStudyGoal[]}>(endpoint,{signal});}
  catch(reason){if(signal?.aborted||version!==readVersion.current)return;throw reason;}
  if(signal?.aborted||version!==readVersion.current)return;
  const current=data.goals.filter(goal=>goal.schedule.type!=='once'||goal.deadlineSource||(goal.workspaceOnly&&!goal.commitment));
  setGoals(current);
  setSupport(previous=>previous&&current.some(goal=>goal.id===previous.goalId&&goal.version===previous.version&&goal.status==='active')?previous:null);
  setAchievement(previous=>previous&&current.some(goal=>goal.id===previous.id&&goal.version===previous.version&&goal.status==='active')?previous:null);
  return current;
 },[]);
 const read=useCallback(async(signal?:AbortSignal)=>{
  try{if(await loadGoals(signal))setError('');}
  catch(reason){if(!signal?.aborted){setGoals([]);setAchievement(null);setError(reason instanceof Error?reason.message:'Could not load your study goals.');}}
 },[loadGoals]);
 useEffect(()=>{
  const controller=new AbortController();
  void Promise.resolve().then(()=>{if(!controller.signal.aborted)void read(controller.signal);});
  const refresh=()=>{void read(controller.signal);};
  window.addEventListener('oron-student-goal-changed',refresh);
  return ()=>{controller.abort();window.removeEventListener('oron-student-goal-changed',refresh);};
 },[read]);
 async function perform(work:()=>Promise<void>){
  if(busy)return;
  setBusy(true);setError('');setNotice('');
  try{await work();}
  catch(reason){setError(reason instanceof Error?reason.message:'Could not complete your goal change.');}
  finally{setBusy(false);}
 }
 async function reviewConversation(draft:AccountabilitySetupDraft){
  const result=await post<StudyGoalReview>({operation:'review',...accountabilityGoalInput(draft)});
  const fields=result.fields;
  setTitle(fields.title);setNextStep(fields.nextStep);setZone(fields.timeZone);setTone(fields.tone);
  if(fields.schedule.type!=='routine'){setTime(fields.schedule.time);setDay(fields.schedule.type==='weekly'?String(fields.schedule.weekday):'daily');}
  setOneOffMentioned(draft.oneOffDueDateMentioned===true);setConversational(false);setReview(result);
 }
 function preview(){
  return perform(async()=>{
   const schedule=day==='daily'?{type:'daily',time}:{type:'weekly',weekday:Number(day),time};
   setReview(await post<StudyGoalReview>({operation:editing?'reviewRevision':'review',title,nextStep,tone,timeZone:zone,schedule,...(editing?{id:editing.id,version:editing.version}:{})}));
  });
 }
 function confirm(){
  if(!review)return;
  return perform(async()=>{
   await post({operation:'confirm',token:review.token});
   setReview(null);setEditing(null);setTitle('');setNextStep('');setOneOffMentioned(false);await read();
  });
 }
 function revise(goal:StudentStudyGoal){
  if(goal.schedule.type==='routine')return;
  setSupport(null);setNotice('');
  setAchievement(null);
  setEditing(goal);setReview(null);setConversational(false);setOneOffMentioned(false);setError('');
  setTitle(goal.title);setNextStep(goal.nextStep);setZone(goal.timeZone);setTone(goal.tone);setTime(goal.schedule.time);
  setDay(goal.schedule.type==='weekly'?String(goal.schedule.weekday):'daily');
 }
 function cancelRevision(){
  setEditing(null);setReview(null);setTitle('');setNextStep('');setDay('daily');setTime('18:00');setTone('gentle');
 }
 function change(goal:StudentStudyGoal,operation:'stop'|'check'|'defer'|'skip'|'remove'|'enableTelegram'|'pauseTelegram'){
  return perform(async()=>{
   await post({operation,id:goal.id,version:goal.version,...(operation==='defer'?{occurrence:goal.deferOccurrence}:{})});
   if(operation==='stop')setSupport(null);
   if(['defer','check','skip','stop'].includes(operation))window.dispatchEvent(new Event('oron-student-goal-changed'));
   await read();
  });
 }
 function recordStepOutcome(goal:StudentStudyGoal,status:'completed'|'deferred'){
  const occurrence=goal.stepOccurrence;
  if(occurrence===undefined)return;
  const origin=document.activeElement;
  const matches=(item:StudentStudyGoal|undefined)=>item?.id===goal.id&&item.lastStepOutcome?.status===status&&item.lastStepOutcome.scheduledFor===occurrence;
  return perform(async()=>{
   const operation=status==='completed'?'completeStep':'deferStep';
   try{
    const saved=await post<StudentStudyGoal>({operation,id:goal.id,version:goal.version,occurrence});
    if(!matches(saved))throw Error('Refresh your goals to check whether the step was recorded.');
    setGoals(previous=>previous.map(item=>item.id===goal.id&&item.version===goal.version?saved:item));
    setSupport(previous=>previous?.goalId===goal.id?null:previous);
    setAchievement(previous=>previous?.id===goal.id?null:previous);
   }catch(reason){
    let current:StudentStudyGoal[]|undefined;
    try{current=await loadGoals();}catch{/* Keep the request error visible when reconciliation is unavailable. */}
    if(!matches(current?.find(item=>item.id===goal.id)))throw reason;
   }
   focusAfterReview.current={target:'study-step-'+goal.id,origin};
   setNotice(status==='completed'?'Your study step is marked done.':'Your study step is deferred until the next regular check-in.');
   window.dispatchEvent(new Event('oron-student-goal-changed'));
  });
 }
 function reviewCompletion(goal:StudentStudyGoal){
  return perform(async()=>{
   setSupport(null);
   const proposal=await post<GoalAchievementReview>({operation:'reviewAchievement',id:goal.id,version:goal.version});
   setAchievement(proposal);
  });
 }
 function finishCompletion(approved:GoalAchievementReview,cancel:boolean){
  return perform(async()=>{
   const {id,version,token}=approved,origin=document.activeElement;
   if(cancel)setAchievement(null);
   try{
    if(cancel){
     await post({operation:'cancelAchievement',id,version,token});setNotice('Achievement review cancelled.');focusAfterReview.current={target:'finish-goal-'+id,origin};
    }else{
     const updated=await post<StudentStudyGoal>({operation:'confirmAchievement',id,version,token,confirmed:true});
     ++readVersion.current;
     setSupport(null);
     setGoals(current=>current.map(goal=>goal.id===updated.id?updated:goal));setAchievement(null);
     if(editing?.id===id)cancelRevision();
     focusAfterReview.current={target:'achieved-'+id,origin};setNotice('Your goal is marked achieved.');window.dispatchEvent(new Event('oron-student-goal-changed'));
    }
   }catch(reason){
    let current:StudentStudyGoal[]|undefined;
    try{current=await loadGoals();}catch{/* Retain the exact review if the current status cannot be read. */}
    if(current?.some(goal=>goal.id===id&&goal.status==='completed')){
     setSupport(null);
     setAchievement(null);if(editing?.id===id)cancelRevision();focusAfterReview.current={target:'achieved-'+id,origin};setNotice('Your goal is marked achieved.');window.dispatchEvent(new Event('oron-student-goal-changed'));return;
    }
    throw reason;
   }
  });
 }
 function openSupport(goal:StudentStudyGoal,kind:CheckInSupport['kind'],trigger:HTMLElement){
  supportReturnFocus.current=trigger;restoreSupportFocus.current=false;
  setSupport({goalId:goal.id,version:goal.version,kind});
 }
 function closeSupport(){restoreSupportFocus.current=true;setSupport(null);}
 const currentSupport=support?goals.find(goal=>goal.id===support.goalId&&goal.version===support.version&&goal.status==='active'):undefined;
 const supportAnnouncement=currentSupport&&support?(()=>{const copy=checkInSupport(currentSupport,support.kind);return currentSupport.title+'. '+copy.reassurance+' '+copy.firstAction;})():'';
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-goals-title">
  <h2 id="student-goals-title" className="text-lg font-semibold">Study goals</h2>
  <p>Check-ins appear here when you open or refresh your workspace.{telegram?' You can also enable Telegram for an individual goal.':''}</p>
  {error&&<p role="alert">{error}</p>}
  <p className="sr-only" role="status">{notice}</p>
  <p className="sr-only" role="status">{supportAnnouncement}</p>
  {!review&&!conversational&&!editing&&<Button type="button" variant="outline" disabled={busy} onClick={()=>{setSupport(null);setConversational(true);}}>Set up a goal in your own words</Button>}
  {review?<section aria-label="Review study goal" className="space-y-2">
   {oneOffMentioned&&<p>This schedules recurring check-ins. A one-off deadline needs a separate reminder.</p>}
   <h3>{editing?'Review changes to your study goal':'Review your study goal'}</h3><strong>{review.fields.title}</strong><p>{review.fields.nextStep}</p>
   <p>{cadence(review.fields)} · {review.fields.tone} tone · {review.telegram?'workspace and your linked Telegram':'in this workspace'}</p>
   <p>Next check-in <time dateTime={new Date(review.nextDueAt).toISOString()}>{new Date(review.nextDueAt).toLocaleString(undefined,{timeZone:review.fields.timeZone})}</time> ({review.fields.timeZone})</p>
   <Button type="button" disabled={busy} onClick={()=>void confirm()}>{editing?'Save reviewed changes':'Save study goal'}</Button>
   <Button type="button" disabled={busy} variant="outline" onClick={()=>setReview(null)}>Edit draft</Button>
  </section>:conversational?<StudentGoalComposer openReview={reviewConversation} onForm={()=>setConversational(false)}/>:<><form className="grid gap-3" onSubmit={event=>{event.preventDefault();void preview();}}>
   <label>Study goal<input className="block w-full" required maxLength={120} value={title} onChange={event=>setTitle(event.target.value)}/></label>
   <label>First step<input className="block w-full" required maxLength={500} value={nextStep} onChange={event=>setNextStep(event.target.value)}/></label>
   <label>Check-in days<select value={day} onChange={event=>setDay(event.target.value)}><option value="daily">Daily</option>{days.map((name,index)=><option key={name} value={index}>{name}s</option>)}</select></label>
   <label>Check-in time<input required type="time" value={time} onChange={event=>setTime(event.target.value)}/></label>
   <label>Time zone<input required maxLength={90} value={zone} onChange={event=>setZone(event.target.value)}/></label>
   <label>Check-in tone<select value={tone} onChange={event=>setTone(event.target.value)}><option value="gentle">Gentle</option><option value="direct">Direct</option></select></label>
   <Button type="submit" disabled={busy}>{editing?'Review changes':'Review study goal'}</Button>
   {editing&&<Button type="button" variant="outline" disabled={busy} onClick={cancelRevision}>Cancel changes</Button>}
  </form>{!editing&&<StudentWorkoutRoutine key={editingRoutine?.id??'new'} post={post} onSaved={async()=>{setEditingRoutine(undefined);await read();}} telegram={telegram} editing={editingRoutine} onCancel={()=>setEditingRoutine(undefined)}/>}</>}
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void perform(()=>read())}>Refresh study goals</Button>
  {goals.map(goal=>goal.schedule.type==='once'?<article key={goal.id} aria-label={goal.title} className="space-y-2">
   <h3 className="font-semibold">{goal.title}</h3>
   <p>{goal.status==='active'?(goal.due?'Due · ':'Private reminder · '):'Stopped · '}{cadence(goal)}</p>
   {goal.deadlineSource&&<p className="break-words text-sm">Source {goal.deadlineSource.name} · {goal.deadlineSource.fingerprint.slice(0,12)}{goal.deadlineSource.sheet&&<> · {goal.deadlineSource.sheet} · Row {goal.deadlineSource.row}</>}</p>}
   {goal.status==='active'?<Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'stop')}>Stop reminder</Button>:
    <details><summary>Forget this reminder</summary><p>Remove the stopped reminder and its saved source details from your workspace?</p>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'remove')}>Confirm removal</Button>
    </details>}
  </article>:<article key={goal.id} aria-label={goal.title} className="space-y-2">
   <h3 className="font-semibold">{goal.title}</h3><p>{goal.nextStep}</p>{routineSlots(goal)&&<><p><strong>Workout routine</strong></p><ul aria-label="Workout routine sessions">{routineSlots(goal)!.map((slot,index)=><li key={index}>{days[slot.weekday]} at {slot.time} · {slot.label}</li>)}</ul></>}
   {goal.lastStepOutcome&&<p id={'study-step-'+goal.id} tabIndex={-1}>Last study step update: {goal.lastStepOutcome.status==='completed'?'Completed':'Deferred'} · recorded <time dateTime={new Date(goal.lastStepOutcome.recordedAt).toISOString()}>{new Date(goal.lastStepOutcome.recordedAt).toLocaleString(undefined,{timeZone:goal.timeZone})}</time> ({goal.timeZone})</p>}
   {goal.status==='completed'?<><p id={'achieved-'+goal.id} tabIndex={-1}><strong>Achieved</strong>{goal.completedAt!=null&&<> · <time dateTime={new Date(goal.completedAt).toISOString()}>{new Date(goal.completedAt).toLocaleString(undefined,{timeZone:goal.timeZone})}</time> ({goal.timeZone})</>}</p>
    <p>Future check-ins have ended.</p>
    {goal.lastCheckedAt!==null&&<p>Last checked in {new Date(goal.lastCheckedAt).toLocaleDateString(undefined,{timeZone:goal.timeZone})}</p>}
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'remove')}>Remove achieved goal</Button>
   </>:goal.status==='stopped'?<><p>Stopped</p><Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'remove')}>Remove stopped goal</Button></>:<>
    <p>{cadence(goal)}</p>
    {goal.due?<><p>{goal.tone==='gentle'?'Ready for a small step?':'Time for your study check-in.'}</p>
     <Button type="button" disabled={busy} onClick={()=>void change(goal,'check')}>Record check-in</Button>
     {goal.deferOccurrence!==undefined&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'defer')}>Defer 30 minutes</Button>}
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'skip')}>Skip this check-in</Button></>:
     goal.nextDueAt!==null&&<p>{goal.deferredFrom!==undefined?'Deferred check-in':'Next check-in'} {new Date(goal.nextDueAt).toLocaleString(undefined,{timeZone:goal.timeZone})} ({goal.timeZone})</p>}
    {goal.stepOccurrence!==undefined&&<div className="flex flex-wrap gap-2" role="group" aria-label={routineSlots(goal)?'Workout session outcome':'Study step outcome'}>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void recordStepOutcome(goal,'completed')}>{routineSlots(goal)?'Mark session done':'Mark step done'}</Button>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void recordStepOutcome(goal,'deferred')}>{routineSlots(goal)?'Defer this session':'Defer this study step'}</Button>
    </div>}
    {goal.workoutHistory&&<ul aria-label="Workout session history">{goal.workoutHistory.map(entry=><li key={entry.scheduledFor}>{entry.session} · {entry.status==='completed'?'Completed':'Deferred'} · <time dateTime={new Date(entry.recordedAt).toISOString()}>{new Date(entry.recordedAt).toLocaleString(undefined,{timeZone:goal.timeZone})}</time> ({goal.timeZone})</li>)}</ul>}
    {goal.lastCheckedAt!==null&&<p>Last checked in {new Date(goal.lastCheckedAt).toLocaleDateString(undefined,{timeZone:goal.timeZone})}</p>}
    <div className="flex flex-wrap gap-2">
     <Button type="button" variant="outline" disabled={busy} onClick={event=>openSupport(goal,'missed',event.currentTarget)}>I missed this step</Button>
     <Button type="button" variant="outline" disabled={busy} onClick={event=>openSupport(goal,'smaller',event.currentTarget)}>Help me make this smaller</Button>
    </div>
    {support?.goalId===goal.id&&support.version===goal.version&&<section aria-label="Check-in support" className="space-y-2">
     {(()=>{const copy=checkInSupport(goal,support.kind);return <><p>{copy.reassurance}</p><p>{copy.firstAction}</p></>;})()}
     <Button type="button" variant="outline" disabled={busy} onClick={()=>revise(goal)}>Edit my next step</Button>
     <Button type="button" variant="outline" disabled={busy} onClick={closeSupport}>Close check-in support</Button>
    </section>}
    {telegram&&<div className="space-y-1">
     <p>Telegram sends this title and next step to your linked private chat. Change the delivery window in your private Telegram settings.</p>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,goal.telegram?.enabled?'pauseTelegram':'enableTelegram')}>
      {goal.telegram?.enabled?'Pause Telegram check-ins':goal.telegram?'Resume Telegram check-ins':'Enable Telegram check-ins'}
     </Button>
    </div>}
    <Button type="button" variant="outline" disabled={busy} onClick={()=>{const routine=routineSlots(goal);if(routine)setEditingRoutine({id:goal.id,version:goal.version,title:goal.title,nextStep:goal.nextStep,tone:goal.tone,timeZone:goal.timeZone,schedule:{type:'routine',slots:routine}});else revise(goal);}}>{routineSlots(goal)?'Revise workout routine':'Revise goal'}</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'stop')}>Stop goal</Button>
    {achievement?.id===goal.id?<section className="space-y-2" aria-label="Review goal achievement">
     <h4 ref={achievementHeading} tabIndex={-1}>Mark this whole goal as achieved?</h4>
     <p><strong>{achievement.title}</strong></p>
     <p>{goal.telegram?.enabled?'This ends future workspace and private Telegram check-ins for this goal.':'This ends future workspace check-ins for this goal.'} Your last recorded check-in stays visible.</p>
     <Button type="button" disabled={busy} onClick={()=>void finishCompletion(achievement,false)}>Confirm achievement</Button>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void finishCompletion(achievement,true)}>Cancel achievement review</Button>
    </section>:<Button id={"finish-goal-"+goal.id} type="button" variant="outline" disabled={busy} onClick={()=>void reviewCompletion(goal)}>Mark goal as achieved</Button>}
   </>}
   {goal.telegram?.latest&&<p>Last Telegram check-in · {new Date(goal.telegram.latest.scheduledFor).toLocaleString(undefined,{timeZone:goal.timeZone})} · {({
    sent:'Delivered',failed:'Delivery failed',uncertain:'Delivery could not be confirmed',missed:'Missed check-in window'
   })[goal.telegram.latest.status]}</p>}
  </article>)}
 </Card>;
}
