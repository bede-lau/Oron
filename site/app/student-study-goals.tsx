"use client";

import {useCallback,useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {StudyGoalReview,StudentStudyGoal} from '@/lib/oron/student-study-goals';
import {request} from './oron-shared';
import {StudentGoalComposer} from './student-goal-composer';
import {accountabilityGoalInput, type AccountabilitySetupDraft} from '@/lib/oron/accountability-conversation';

const endpoint='/api/student-workspace/study-goals';
const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
function cadence(goal:StudyGoalReview['fields']){
 return (goal.schedule.type==='once'?goal.schedule.date:goal.schedule.type==='weekly'?days[goal.schedule.weekday]+'s':'Daily')+' at '+goal.schedule.time+' ('+goal.timeZone+')';
}
const post=<T,>(body:object)=>request<T>(endpoint,{method:'POST',body:JSON.stringify(body)});

export default function StudentStudyGoals({telegram=false}:{telegram?:boolean}={}){
 const [goals,setGoals]=useState<StudentStudyGoal[]>([]),[review,setReview]=useState<StudyGoalReview|null>(null);
 const [editing,setEditing]=useState<StudentStudyGoal|null>(null);
 const [conversational,setConversational]=useState(false);
 const [oneOffMentioned,setOneOffMentioned]=useState(false);
 const [title,setTitle]=useState(''),[nextStep,setNextStep]=useState(''),[day,setDay]=useState('daily'),[time,setTime]=useState('18:00');
 const [zone,setZone]=useState('Europe/London'),[tone,setTone]=useState('gentle');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const read=useCallback((signal?:AbortSignal)=>request<{goals:StudentStudyGoal[]}>(endpoint,{signal})
  .then(data=>{if(!signal?.aborted){setGoals(data.goals.filter(goal=>goal.schedule.type!=='once'));setError('');}})
  .catch(reason=>{if(!signal?.aborted){setGoals([]);setError(reason instanceof Error?reason.message:'Could not load your study goals.');}}),[]);
 useEffect(()=>{
  const controller=new AbortController();
  void read(controller.signal);
  return ()=>controller.abort();
 },[read]);
 async function perform(work:()=>Promise<void>){
  if(busy)return;
  setBusy(true);setError('');
  try{await work();}
  catch(reason){setError(reason instanceof Error?reason.message:'Could not complete your goal change.');}
  finally{setBusy(false);}
 }
 async function reviewConversation(draft:AccountabilitySetupDraft){
  const result=await post<StudyGoalReview>({operation:'review',...accountabilityGoalInput(draft)});
  const fields=result.fields;
  setTitle(fields.title);setNextStep(fields.nextStep);setZone(fields.timeZone);setTone(fields.tone);
  setTime(fields.schedule.time);setDay(fields.schedule.type==='weekly'?String(fields.schedule.weekday):'daily');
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
   if(['defer','check','skip','stop'].includes(operation))window.dispatchEvent(new Event('oron-student-goal-changed'));
   await read();
  });
 }
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-goals-title">
  <h2 id="student-goals-title" className="text-lg font-semibold">Study goals</h2>
  <p>Check-ins appear here when you open or refresh your workspace.{telegram?' You can also enable Telegram for an individual goal.':''}</p>
  {error&&<p role="alert">{error}</p>}
  {!review&&!conversational&&!editing&&<Button type="button" variant="outline" disabled={busy} onClick={()=>setConversational(true)}>Set up a goal in your own words</Button>}
  {review?<section aria-label="Review study goal" className="space-y-2">
   {oneOffMentioned&&<p>This schedules recurring check-ins. A one-off deadline needs a separate reminder.</p>}
   <h3>{editing?'Review changes to your study goal':'Review your study goal'}</h3><strong>{review.fields.title}</strong><p>{review.fields.nextStep}</p>
   <p>{cadence(review.fields)} · {review.fields.tone} tone · {review.telegram?'workspace and your linked Telegram':'in this workspace'}</p>
   <p>Next check-in <time dateTime={new Date(review.nextDueAt).toISOString()}>{new Date(review.nextDueAt).toLocaleString(undefined,{timeZone:review.fields.timeZone})}</time> ({review.fields.timeZone})</p>
   <Button type="button" disabled={busy} onClick={()=>void confirm()}>{editing?'Save reviewed changes':'Save study goal'}</Button>
   <Button type="button" disabled={busy} variant="outline" onClick={()=>setReview(null)}>Edit draft</Button>
  </section>:conversational?<StudentGoalComposer openReview={reviewConversation} onForm={()=>setConversational(false)}/>:<form className="grid gap-3" onSubmit={event=>{event.preventDefault();void preview();}}>
   <label>Study goal<input className="block w-full" required maxLength={120} value={title} onChange={event=>setTitle(event.target.value)}/></label>
   <label>First step<input className="block w-full" required maxLength={500} value={nextStep} onChange={event=>setNextStep(event.target.value)}/></label>
   <label>Check-in days<select value={day} onChange={event=>setDay(event.target.value)}><option value="daily">Daily</option>{days.map((name,index)=><option key={name} value={index}>{name}s</option>)}</select></label>
   <label>Check-in time<input required type="time" value={time} onChange={event=>setTime(event.target.value)}/></label>
   <label>Time zone<input required maxLength={90} value={zone} onChange={event=>setZone(event.target.value)}/></label>
   <label>Check-in tone<select value={tone} onChange={event=>setTone(event.target.value)}><option value="gentle">Gentle</option><option value="direct">Direct</option></select></label>
   <Button type="submit" disabled={busy}>{editing?'Review changes':'Review study goal'}</Button>
   {editing&&<Button type="button" variant="outline" disabled={busy} onClick={cancelRevision}>Cancel changes</Button>}
  </form>}
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void perform(()=>read())}>Refresh study goals</Button>
  {goals.map(goal=><article key={goal.id} aria-label={goal.title} className="space-y-2">
   <h3 className="font-semibold">{goal.title}</h3><p>{goal.nextStep}</p>
   {goal.status==='stopped'?<><p>Stopped</p><Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'remove')}>Remove stopped goal</Button></>:<>
    <p>{cadence(goal)}</p>
    {goal.due?<><p>{goal.tone==='gentle'?'Ready for a small step?':'Time for your study check-in.'}</p>
     <Button type="button" disabled={busy} onClick={()=>void change(goal,'check')}>Record check-in</Button>
     {goal.deferOccurrence!==undefined&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'defer')}>Defer 30 minutes</Button>}
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'skip')}>Skip this check-in</Button></>:
     goal.nextDueAt!==null&&<p>{goal.deferredFrom!==undefined?'Deferred check-in':'Next check-in'} {new Date(goal.nextDueAt).toLocaleString(undefined,{timeZone:goal.timeZone})} ({goal.timeZone})</p>}
    {goal.lastCheckedAt!==null&&<p>Last checked in {new Date(goal.lastCheckedAt).toLocaleDateString(undefined,{timeZone:goal.timeZone})}</p>}
    {telegram&&<div className="space-y-1">
     <p>Telegram sends this title and next step to your linked private chat. Change the delivery window in your private Telegram settings.</p>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,goal.telegram?.enabled?'pauseTelegram':'enableTelegram')}>
      {goal.telegram?.enabled?'Pause Telegram check-ins':goal.telegram?'Resume Telegram check-ins':'Enable Telegram check-ins'}
     </Button>
    </div>}
    <Button type="button" variant="outline" disabled={busy} onClick={()=>revise(goal)}>Revise goal</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'stop')}>Stop goal</Button>
   </>}
   {goal.telegram?.latest&&<p>Last Telegram check-in · {new Date(goal.telegram.latest.scheduledFor).toLocaleString(undefined,{timeZone:goal.timeZone})} · {({
    sent:'Delivered',failed:'Delivery failed',uncertain:'Delivery could not be confirmed',missed:'Missed check-in window'
   })[goal.telegram.latest.status]}</p>}
  </article>)}
 </Card>;
}
