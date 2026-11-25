"use client";

import {useCallback,useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {StudyGoalReview,StudentStudyGoal} from '@/lib/oron/student-study-goals';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/study-goals';
const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
function cadence(goal:StudyGoalReview['fields']){
 return (goal.schedule.type==='weekly'?days[goal.schedule.weekday]+'s':'Daily')+' at '+goal.schedule.time+' ('+goal.timeZone+')';
}
const post=<T,>(body:object)=>request<T>(endpoint,{method:'POST',body:JSON.stringify(body)});

export default function StudentStudyGoals(){
 const [goals,setGoals]=useState<StudentStudyGoal[]>([]),[review,setReview]=useState<StudyGoalReview|null>(null);
 const [title,setTitle]=useState(''),[nextStep,setNextStep]=useState(''),[day,setDay]=useState('daily'),[time,setTime]=useState('18:00');
 const [zone,setZone]=useState('Europe/London'),[tone,setTone]=useState('gentle');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const read=useCallback((signal?:AbortSignal)=>request<{goals:StudentStudyGoal[]}>(endpoint,{signal})
  .then(data=>{if(!signal?.aborted){setGoals(data.goals);setError('');}})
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
 function preview(){
  return perform(async()=>{
   const schedule=day==='daily'?{type:'daily',time}:{type:'weekly',weekday:Number(day),time};
   setReview(await post<StudyGoalReview>({operation:'review',title,nextStep,tone,timeZone:zone,schedule}));
  });
 }
 function confirm(){
  if(!review)return;
  return perform(async()=>{
   await post({operation:'confirm',token:review.token});
   setReview(null);setTitle('');setNextStep('');await read();
  });
 }
 function change(goal:StudentStudyGoal,operation:'stop'|'check'|'remove'){
  return perform(async()=>{await post({operation,id:goal.id,version:goal.version});await read();});
 }
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-goals-title">
  <h2 id="student-goals-title" className="text-lg font-semibold">Study goals</h2>
  <p>Check-ins appear here when you open or refresh your workspace. They do not send a message.</p>
  {error&&<p role="alert">{error}</p>}
  {review?<section aria-label="Review study goal" className="space-y-2">
   <h3>Review your study goal</h3><strong>{review.fields.title}</strong><p>{review.fields.nextStep}</p>
   <p>{cadence(review.fields)} · {review.fields.tone} tone · in this workspace</p>
   <Button type="button" disabled={busy} onClick={()=>void confirm()}>Save study goal</Button>
   <Button type="button" disabled={busy} variant="outline" onClick={()=>setReview(null)}>Edit draft</Button>
  </section>:<form className="grid gap-3" onSubmit={event=>{event.preventDefault();void preview();}}>
   <label>Study goal<input className="block w-full" required maxLength={120} value={title} onChange={event=>setTitle(event.target.value)}/></label>
   <label>First step<input className="block w-full" required maxLength={500} value={nextStep} onChange={event=>setNextStep(event.target.value)}/></label>
   <label>Check-in days<select value={day} onChange={event=>setDay(event.target.value)}><option value="daily">Daily</option>{days.map((name,index)=><option key={name} value={index}>{name}s</option>)}</select></label>
   <label>Check-in time<input required type="time" value={time} onChange={event=>setTime(event.target.value)}/></label>
   <label>Time zone<input required maxLength={90} value={zone} onChange={event=>setZone(event.target.value)}/></label>
   <label>Check-in tone<select value={tone} onChange={event=>setTone(event.target.value)}><option value="gentle">Gentle</option><option value="direct">Direct</option></select></label>
   <Button type="submit" disabled={busy}>Review study goal</Button>
  </form>}
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void perform(()=>read())}>Refresh study goals</Button>
  {goals.map(goal=><article key={goal.id} aria-label={goal.title} className="space-y-2">
   <h3 className="font-semibold">{goal.title}</h3><p>{goal.nextStep}</p>
   {goal.status==='stopped'?<><p>Stopped</p><Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'remove')}>Remove stopped goal</Button></>:<>
    <p>{cadence(goal)}</p>
    {goal.due?<><p>{goal.tone==='gentle'?'Ready for a small step?':'Time for your study check-in.'}</p>
     <Button type="button" disabled={busy} onClick={()=>void change(goal,'check')}>Record check-in</Button></>:
     goal.nextDueAt!==null&&<p>Next check-in {new Date(goal.nextDueAt).toLocaleString(undefined,{timeZone:goal.timeZone})} ({goal.timeZone})</p>}
    {goal.lastCheckedAt!==null&&<p>Last checked in {new Date(goal.lastCheckedAt).toLocaleDateString(undefined,{timeZone:goal.timeZone})}</p>}
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(goal,'stop')}>Stop goal</Button>
   </>}
  </article>)}
 </Card>;
}
