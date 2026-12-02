"use client";

import {useState, type FormEvent} from 'react';
import {Button} from '@/components/ui/button';

const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
type Slot={weekday:number;time:string;label:string};
type Fields={title:string;nextStep:string;tone:'gentle'|'direct';timeZone:string;schedule:{type:'routine';slots:Slot[]}};
type Review={fields:Fields;token:string;nextDueAt:number;telegram?:boolean};
export type WorkoutRoutineEditing={id:string;version:string;title:string;nextStep:string;tone:'gentle'|'direct';timeZone:string;schedule:{type:'routine';slots:Slot[]}};

const freshSlot=(weekday:number):Slot=>({weekday,time:'18:00',label:''});

export default function StudentWorkoutRoutine({post,onSaved,telegram,editing,onCancel}:{post:<T>(body:object)=>Promise<T>;onSaved:()=>Promise<void>;telegram:boolean;editing?:WorkoutRoutineEditing;onCancel?:()=>void}){
 const [open,setOpen]=useState(Boolean(editing)),[review,setReview]=useState<Review>(),[title,setTitle]=useState(editing?.title??''),[nextStep,setNextStep]=useState(editing?.nextStep??'Pack my bag');
 const [timeZone,setTimeZone]=useState(editing?.timeZone??'Europe/London'),[tone,setTone]=useState<'gentle'|'direct'>(editing?.tone??'gentle'),[slots,setSlots]=useState<Slot[]>(editing?.schedule.slots??[freshSlot(1)]),[notifyTelegram,setNotifyTelegram]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const reset=()=>{setOpen(false);setReview(undefined);setTitle('');setNextStep('Pack my bag');setTimeZone('Europe/London');setTone('gentle');setSlots([freshSlot(1)]);setNotifyTelegram(false);setError('');onCancel?.();};
 const valid=title.trim().length>0&&nextStep.trim().length>0&&timeZone.trim().length>0&&slots.length>=1&&slots.length<=7&&new Set(slots.map(slot=>slot.weekday)).size===slots.length&&slots.every(slot=>slot.label.trim()&&/^\d\d:\d\d$/.test(slot.time));
 function update(index:number,next:Partial<Slot>){setSlots(current=>current.map((slot,at)=>at===index?{...slot,...next}:slot));}
 async function preview(event:FormEvent){
  event.preventDefault();if(!valid||busy)return;setBusy(true);setError('');
  try{setReview(await post<Review>({operation:editing?'reviewRevision':'review',title:title.trim(),nextStep:nextStep.trim(),tone,timeZone:timeZone.trim(),schedule:{type:'routine',slots:slots.map(slot=>({weekday:slot.weekday,time:slot.time,label:slot.label.trim()}))},...(notifyTelegram?{notifyTelegram:true}:{}),...(editing?{id:editing.id,version:editing.version}:{})}));}
  catch(reason){setError(reason instanceof Error?reason.message:'Could not review this workout routine.');}
  finally{setBusy(false);}
 }
 async function confirm(){
  if(!review||busy)return;setBusy(true);setError('');
  try{await post({operation:'confirm',token:review.token});await onSaved();reset();}
  catch(reason){setError(reason instanceof Error?reason.message:'Could not save this workout routine.');}
  finally{setBusy(false);}
 }
 return <section className="space-y-3" aria-labelledby="workout-routine-title">
  <h3 id="workout-routine-title" className="font-semibold">Workout routine</h3>
  <p>Choose your own sessions and check-in times. Oron does not infer activity or record a workout unless you explicitly mark the scheduled session.</p>
  {error&&<p role="alert">{error}</p>}
  {!open&&!review&&<Button type="button" variant="outline" disabled={busy} onClick={()=>setOpen(true)}>Set up a workout routine</Button>}
  {review?<section aria-label="Review workout routine" className="space-y-2"><h4>{editing?'Review changes to your workout routine':'Review your workout routine'}</h4><strong>{review.fields.title}</strong><p>Preparation: {review.fields.nextStep}</p><ul aria-label="Reviewed workout sessions">{review.fields.schedule.slots.map((slot,index)=><li key={index}>{days[slot.weekday]} at {slot.time} · {slot.label}</li>)}</ul><p>{review.fields.tone} tone · {review.fields.timeZone} · {telegram&&review.telegram?'workspace and your linked Telegram':'in this workspace'}</p><p>Nothing has been recorded yet.</p><Button type="button" disabled={busy} onClick={()=>void confirm()}>{busy?'Saving workout routine…':editing?'Save reviewed routine changes':'Save workout routine'}</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setReview(undefined)}>Edit routine draft</Button></section>:open&&<form className="grid gap-3" onSubmit={event=>void preview(event)} aria-label="Workout routine setup">
   <label>Routine name<input required maxLength={120} value={title} onChange={event=>setTitle(event.target.value)}/></label>
   <label>Small preparation step<input required maxLength={500} value={nextStep} onChange={event=>setNextStep(event.target.value)}/></label>
   <fieldset className="grid gap-2"><legend>Sessions</legend>{slots.map((slot,index)=><div key={index} className="flex flex-wrap gap-2"><label>Day<select value={slot.weekday} onChange={event=>update(index,{weekday:Number(event.target.value)})}>{days.map((day,weekday)=><option key={day} value={weekday} disabled={slots.some((other,otherIndex)=>otherIndex!==index&&other.weekday===weekday)}>{day}</option>)}</select></label><label>Time<input required type="time" value={slot.time} onChange={event=>update(index,{time:event.target.value})}/></label><label>Session {index+1} label<input required maxLength={120} value={slot.label} onChange={event=>update(index,{label:event.target.value})}/></label>{slots.length>1&&<Button type="button" variant="outline" disabled={busy} onClick={()=>setSlots(current=>current.filter((_,at)=>at!==index))}>Remove session {index+1}</Button>}</div>)}</fieldset>
   {slots.length<7&&<Button type="button" variant="outline" disabled={busy} onClick={()=>setSlots(current=>[...current,freshSlot(days.findIndex((_,weekday)=>!current.some(slot=>slot.weekday===weekday)))] )}>Add session</Button>}
   <label>Time zone<input required maxLength={90} value={timeZone} onChange={event=>setTimeZone(event.target.value)}/></label>
   <label>Check-in tone<select value={tone} onChange={event=>setTone(event.target.value as 'gentle'|'direct')}><option value="gentle">Gentle</option><option value="direct">Direct</option></select></label>
   {telegram&&<label className="flex items-start gap-2"><input type="checkbox" checked={notifyTelegram} onChange={event=>setNotifyTelegram(event.target.checked)}/><span>Also send these routine check-ins to my linked private Telegram</span></label>}
   <Button type="submit" disabled={busy||!valid}>{busy?'Reviewing workout routine…':editing?'Review routine changes':'Review workout routine'}</Button><Button type="button" variant="outline" disabled={busy} onClick={reset}>{editing?'Cancel routine changes':'Cancel workout routine'}</Button>
  </form>}
 </section>;
}
