"use client";
import {useCallback,useEffect,useState,type FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {Input} from "@/components/ui/input";
import {request} from "./oron-shared";
import {useConfirm} from "./oron-ui";

type Goal={id:string;version:string;title:string;nextStep:string;tone:"gentle"|"direct";status:"active"|"paused"|"completed";timeZone:string;schedule:{type:"daily"|"weekly";time:string;weekday?:number};lastResponse:string|null;nextCheckAt:number|null;jobStatus:string;lastDelivery:string|null};
const days=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

export function Goals({timeZone,onError,deliveryReady,triggerReady}:{timeZone:string;onError:(message:string)=>void;deliveryReady:boolean;triggerReady:boolean}){
 const confirm=useConfirm();
 const [goals,setGoals]=useState<Goal[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
 const [title,setTitle]=useState(""),[step,setStep]=useState(""),[frequency,setFrequency]=useState<"daily"|"weekly">("weekly"),[weekday,setWeekday]=useState(1),[time,setTime]=useState("18:00"),[tone,setTone]=useState<"gentle"|"direct">("gentle"),[editing,setEditing]=useState<Goal|null>(null),[notice,setNotice]=useState("");
 const refresh=useCallback(async()=>{try{const data=await request<{goals:Goal[]}>("/api/goals");setGoals(data.goals);}catch(error){onError(error instanceof Error?error.message:"Could not load goals.");}finally{setLoading(false);}},[onError]);
 useEffect(()=>{let cancelled=false;void request<{goals:Goal[]}>("/api/goals").then(data=>{if(!cancelled)setGoals(data.goals);}).catch(error=>{if(!cancelled)onError(error instanceof Error?error.message:"Could not load goals.");}).finally(()=>{if(!cancelled)setLoading(false);});return()=>{cancelled=true;};},[onError]);
 const reset=()=>{setEditing(null);setTitle("");setStep("");setFrequency("weekly");setWeekday(1);setTime("18:00");setTone("gentle");};
 const edit=(goal:Goal)=>{setEditing(goal);setTitle(goal.title);setStep(goal.nextStep);setFrequency(goal.schedule.type);setWeekday(goal.schedule.weekday??1);setTime(goal.schedule.time);setTone(goal.tone);};
 const save=async(event:FormEvent)=>{event.preventDefault();if(busy)return;setBusy(true);setNotice("");try{
  const data={title,nextStep:step,tone,timeZone:editing?.timeZone||timeZone,schedule:frequency==="daily"?{type:"daily",time}:{type:"weekly",weekday,time}};
  await request(editing?`/api/goals/${encodeURIComponent(editing.id)}`:"/api/goals",{method:"POST",body:JSON.stringify(editing?{...data,operation:"edit",version:editing.version}:data)});
  setNotice(editing?"Goal updated.":"Goal saved.");reset();await refresh();
 }catch(error){onError(error instanceof Error?error.message:"Could not save that goal.");}finally{setBusy(false);}};
 const act=async(goal:Goal,operation:string)=>{if(busy)return;if(operation==="delete"&&!(await confirm("Delete this goal and its check-in history?")))return;setBusy(true);setNotice("");try{await request(`/api/goals/${encodeURIComponent(goal.id)}`,{method:"POST",body:JSON.stringify({operation,version:goal.version,...(operation==="check"?{requestId:crypto.randomUUID()}:{})})});setNotice(operation==="done"?"Marked done. Check-ins paused.":operation==="pause"?"Check-ins paused.":operation==="resume"?"Check-ins resumed.":operation==="delete"?"Goal deleted.":operation==="check"?"Check-in sent to Telegram.":"The upcoming check-in was skipped.");await refresh();}catch(error){onError(error instanceof Error?error.message:"Could not update that goal.");await refresh();}finally{setBusy(false);}};
 return <Card render={<section aria-labelledby="goals-title" />} className="brief-schedule-card goal-panel">
  <div className="brief-schedule-head"><div><h2 id="goals-title">Your goals</h2><p>Pick a small next step and choose when you want a check-in. You can pause anytime.</p></div></div>
  <form onSubmit={save} className="goal-form">
   <div className="goal-field"><label htmlFor="goal-title">Goal</label><Input id="goal-title" value={title} maxLength={120} onChange={e=>setTitle(e.target.value)} required disabled={busy} /></div>
   <div className="goal-field"><label htmlFor="goal-step">Next step</label><Input id="goal-step" value={step} maxLength={500} onChange={e=>setStep(e.target.value)} required disabled={busy} /></div>
   <div className="goal-schedule-fields"><div className="goal-field"><label htmlFor="goal-frequency">Frequency</label><select id="goal-frequency" value={frequency} onChange={e=>setFrequency(e.target.value as "daily"|"weekly")} disabled={busy}><option value="weekly">Weekly</option><option value="daily">Daily</option></select></div>
   {frequency==="weekly"&&<div className="goal-field"><label htmlFor="goal-day">Day</label><select id="goal-day" value={weekday} onChange={e=>setWeekday(Number(e.target.value))} disabled={busy}>{days.map((day,index)=><option value={index} key={day}>{day}</option>)}</select></div>}
   <div className="goal-field"><label htmlFor="goal-time">Time ({editing?.timeZone||timeZone})</label><Input id="goal-time" type="time" value={time} onChange={e=>setTime(e.target.value)} required disabled={busy} /></div>
   <div className="goal-field"><label htmlFor="goal-tone">Tone</label><select id="goal-tone" value={tone} onChange={e=>setTone(e.target.value as "gentle"|"direct")} disabled={busy}><option value="gentle">Gentle</option><option value="direct">Direct</option></select></div></div>
   <p>Scheduled check-ins use Telegram and respect your quiet hours.{!deliveryReady||!triggerReady?" Connect Telegram and background delivery in Settings to receive them.":""}</p>
   <div className="goal-actions"><Button type="submit" disabled={busy}>{editing?"Save changes":"Save goal and enable check-ins"}</Button>{editing&&<Button type="button" variant="outline" onClick={reset} disabled={busy}>Cancel editing</Button>}</div>
  </form>
  <p role="status" aria-live="polite">{notice}</p>
  {loading?<p>Loading goals…</p>:goals.length===0?<p>No goals yet. Start whenever you’re ready.</p>:<ul className="goal-list">{goals.map(goal=><li key={goal.id}>
   <h3>{goal.title}</h3><p>Next step: {goal.nextStep}</p><p>{goal.status} · {goal.schedule.type}{goal.schedule.type==="weekly"?` on ${days[goal.schedule.weekday??0]}`:""} at {goal.schedule.time} ({goal.timeZone})</p>
   {goal.status==="active"&&goal.jobStatus!=="active"?<p>Check-in schedule needs attention in Settings.</p>:goal.nextCheckAt?<p>Next check-in: {new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short",timeZone:goal.timeZone}).format(goal.nextCheckAt)}</p>:null}
   {goal.lastDelivery&&<p>Last delivery: {goal.lastDelivery}</p>}
   {goal.lastResponse&&<p>Last update: {goal.lastResponse}</p>}
   <div className="goal-actions"><Button type="button" variant="outline" onClick={()=>edit(goal)} disabled={busy}>Edit</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"delete")} disabled={busy}>Delete</Button>
   {goal.status==="active"?<><Button type="button" variant="outline" onClick={()=>void act(goal,"check")} disabled={busy}>Send check-in now</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"done")} disabled={busy}>Mark done</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"defer")} disabled={busy}>Defer</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"skip")} disabled={busy}>Skip</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"pause")} disabled={busy}>Pause check-ins</Button></>:<Button type="button" variant="outline" onClick={()=>void act(goal,"resume")} disabled={busy}>Resume check-ins</Button>}
   </div></li>)}</ul>}
 </Card>;
}
