"use client";
import {useCallback,useEffect,useRef,useState,type FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {Input} from "@/components/ui/input";
import {request} from "./oron-shared";
import {useConfirm} from "./oron-ui";

type SchedulerCaller={automationId?:string;serviceId?:string;deploymentId?:string;replicaId?:string};
type GoalCheckin={sourcePath:string|null;runId:string;status:string;startedAt:number|null;completedAt:number|null;schedulerCredential?:{credentialLabel:string;caller?:SchedulerCaller}};
type Goal={id:string;version:string;title:string;nextStep:string;tone:"gentle"|"direct";status:"active"|"paused"|"completed";timeZone:string;schedule:{type:"daily"|"weekly";time:string;weekday?:number};lastResponse:string|null;nextCheckAt:number|null;jobStatus:string;lastDelivery:string|null;lastDeliveryError?:string|null;lastCheckin?:GoalCheckin|null;recentCheckins?:GoalCheckin[]};
type GoalReceipt={startedAt:number;completedAt:number|null;sourcePath?:string;runId?:string;result:{due?:number;sent?:number;failed?:number;uncertain?:number;skipped?:number;deferred?:number}|null;error:string|null}|null;
type ServiceTickError={at:number;segment:string;name:string;category:string;skippedRemaining?:boolean}|null;
const days=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
function goalCheckinSource(path:string|null|undefined,credentialLabel?:string,caller?:SchedulerCaller){
 if(path==="/api/scheduler/tick" && credentialLabel==="Oron wake-up scheduler credential" && caller){
  return ["Signed scheduler declaration",caller.automationId?"automation "+caller.automationId:"automation unspecified",caller.serviceId&&"service "+caller.serviceId,caller.deploymentId&&"deployment "+caller.deploymentId,caller.replicaId&&"replica "+caller.replicaId].filter(Boolean).join(" · ");
 }
 switch(path){
  case "/api/scheduler/tick":return credentialLabel==="Oron wake-up scheduler credential"?"Oron wake-up scheduler credential · process/task unverified":"Signed scheduler service · specific automation unverified";
  case "/api/service/tick":return "Shared service tick · calling task unverified";
  case "/api/service/goals":return "Goal-only service check · calling task unverified";
  case "/api/automation/tick":return "Shared automation service · specific task unverified";
  case "/mcp/tools/call#oron_run_updates":return "MCP update tool · calling task unverified";
  case "/mcp/tools/call#oron_check_goals":return "MCP goal-only check · calling task unverified";
  case "/api/goals/:goalId (operation=check)":return "Manual check-in request";
  case "/internal/serviceTick":return "Internal service tick · external caller unknown";
  case "/internal/serviceGoalTick":return "Internal goal-only check · external caller unknown";
  default:return "Unknown (historical check-in)";
 }
}
function goalCheckinStatus(status:string){
 if(status==="sent")return "sent";
 if(status==="uncertain")return "delivery uncertain";
 if(status==="failed")return "failed";
 if(status==="sending")return "in progress";
 return "status unknown";
}
function checkinTime(value:number|null,timeZone:string){
 if(typeof value!=="number"||!Number.isFinite(value)||Math.abs(value)>8.64e15)return null;
 const date=new Date(value);if(!Number.isFinite(date.getTime()))return null;
 try{return {dateTime:date.toISOString(),label:new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short",timeZone}).format(date)};}catch{return null;}
}

export function Goals({active,timeZone,onError,deliveryReady,triggerReady}:{active:boolean;timeZone:string;onError:(message:string)=>void;deliveryReady:boolean;triggerReady:boolean}){
 const confirm=useConfirm();
 const [goals,setGoals]=useState<Goal[]>([]),[receipt,setReceipt]=useState<GoalReceipt>(null),[tickError,setTickError]=useState<ServiceTickError>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
 const latestFetch=useRef(0),lastFocusRefreshAt=useRef(0),mounted=useRef(false);
 const [title,setTitle]=useState(""),[step,setStep]=useState(""),[frequency,setFrequency]=useState<"daily"|"weekly">("weekly"),[weekday,setWeekday]=useState(1),[time,setTime]=useState("18:00"),[goalTimeZoneOverride,setGoalTimeZoneOverride]=useState<string|null>(null),[tone,setTone]=useState<"gentle"|"direct">("gentle"),[editing,setEditing]=useState<Goal|null>(null),[notice,setNotice]=useState("");
 const goalTimeZone=goalTimeZoneOverride??timeZone;
 const refresh=useCallback(async(force=true)=>{
  if(!mounted.current)return;
  const startedAt=Date.now();if(!force){if(startedAt-lastFocusRefreshAt.current<400)return;lastFocusRefreshAt.current=startedAt;}
  const fetchId=++latestFetch.current;
  try{const data=await request<{goals:Goal[];schedulerReceipt:GoalReceipt;serviceTickError?:ServiceTickError}>("/api/goals");if(fetchId===latestFetch.current){setGoals(data.goals);setReceipt(data.schedulerReceipt);setTickError(data.serviceTickError??null);}}
  catch(error){if(fetchId===latestFetch.current)onError(error instanceof Error?error.message:"Could not load goals.");}
  finally{if(fetchId===latestFetch.current)setLoading(false);}
 },[onError]);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;latestFetch.current+=1;};},[]);
 useEffect(()=>{
  if(!active)return;
  const initialRefresh=window.setTimeout(()=>{void refresh();},0);
  const onFocus=()=>{void refresh(false);};
  const onVisibility=()=>{if(document.visibilityState==="visible")void refresh(false);};
  window.addEventListener("focus",onFocus);document.addEventListener("visibilitychange",onVisibility);
  return()=>{window.clearTimeout(initialRefresh);window.removeEventListener("focus",onFocus);document.removeEventListener("visibilitychange",onVisibility);latestFetch.current+=1;};
 },[active,refresh]);
 const reset=()=>{setEditing(null);setTitle("");setStep("");setFrequency("weekly");setWeekday(1);setTime("18:00");setGoalTimeZoneOverride(null);setTone("gentle");};
 const edit=(goal:Goal)=>{setEditing(goal);setTitle(goal.title);setStep(goal.nextStep);setFrequency(goal.schedule.type);setWeekday(goal.schedule.weekday??1);setTime(goal.schedule.time);setGoalTimeZoneOverride(goal.timeZone);setTone(goal.tone);};
 const save=async(event:FormEvent)=>{event.preventDefault();if(busy)return;setBusy(true);setNotice("");try{
  const data={title,nextStep:step,tone,timeZone:goalTimeZone,schedule:frequency==="daily"?{type:"daily",time}:{type:"weekly",weekday,time}};
  await request(editing?`/api/goals/${encodeURIComponent(editing.id)}`:"/api/goals",{method:"POST",body:JSON.stringify(editing?{...data,operation:"edit",version:editing.version}:data)});
  if(!mounted.current)return;
  setNotice(editing?"Goal updated.":"Goal saved.");reset();await refresh();
 }catch(error){if(mounted.current)onError(error instanceof Error?error.message:"Could not save that goal.");}finally{if(mounted.current)setBusy(false);}};
 const act=async(goal:Goal,operation:string)=>{if(busy)return;if(operation==="delete"&&!(await confirm("Delete this goal and its check-in history?")))return;setBusy(true);setNotice("");try{await request(`/api/goals/${encodeURIComponent(goal.id)}`,{method:"POST",body:JSON.stringify({operation,version:goal.version,...(operation==="check"?{requestId:crypto.randomUUID()}:{})})});if(!mounted.current)return;setNotice(operation==="done"?"Marked done. Check-ins paused.":operation==="pause"?"Check-ins paused.":operation==="resume"?"Check-ins resumed.":operation==="delete"?"Goal deleted.":operation==="check"?"Check-in sent to Telegram.":"The upcoming check-in was skipped.");await refresh();}catch(error){if(mounted.current){onError(error instanceof Error?error.message:"Could not update that goal.");await refresh();}}finally{if(mounted.current)setBusy(false);}};
 const respond=async(event:FormEvent<HTMLFormElement>,goal:Goal)=>{
  event.preventDefault();if(busy)return;
  const form=event.currentTarget,text=String(new FormData(form).get("reply")||"").trim();if(!text)return;
  setBusy(true);setNotice("");
  try{
   const result=await request<{answer:string}>(`/api/goals/${encodeURIComponent(goal.id)}`,{method:"POST",body:JSON.stringify({operation:"reply",version:goal.version,runId:goal.lastCheckin?.runId??null,text})});
   if(mounted.current){form.reset();setNotice(result.answer);await refresh();}
  }catch(error){if(mounted.current){onError(error instanceof Error?error.message:"Could not save that reply.");await refresh();}}
  finally{if(mounted.current)setBusy(false);}
 };
 return <Card render={<section aria-labelledby="goals-title" />} className="brief-schedule-card goal-panel">
  <div className="brief-schedule-head"><div><h2 id="goals-title">Study goals and commitments</h2><p>Set up or edit a goal here. Pick a small next step and check-in time; check in here or reply on Telegram.</p></div></div>
  <form onSubmit={save} className="goal-form">
   <div className="goal-field"><label htmlFor="goal-title">Goal</label><Input id="goal-title" value={title} maxLength={120} onChange={e=>setTitle(e.target.value)} required disabled={busy} /></div>
   <div className="goal-field"><label htmlFor="goal-step">Next step</label><Input id="goal-step" value={step} maxLength={500} onChange={e=>setStep(e.target.value)} required disabled={busy} /></div>
   <div className="goal-schedule-fields"><div className="goal-field"><label htmlFor="goal-frequency">Frequency</label><select id="goal-frequency" value={frequency} onChange={e=>setFrequency(e.target.value as "daily"|"weekly")} disabled={busy}><option value="weekly">Weekly</option><option value="daily">Daily</option></select></div>
   {frequency==="weekly"&&<div className="goal-field"><label htmlFor="goal-day">Day</label><select id="goal-day" value={weekday} onChange={e=>setWeekday(Number(e.target.value))} disabled={busy}>{days.map((day,index)=><option value={index} key={day}>{day}</option>)}</select></div>}
   <div className="goal-field"><label htmlFor="goal-time">Time</label><Input id="goal-time" type="time" value={time} onChange={e=>setTime(e.target.value)} required disabled={busy} /></div>
   <div className="goal-field"><label htmlFor="goal-time-zone">Check-in time zone</label><Input id="goal-time-zone" value={goalTimeZone} maxLength={100} placeholder="Europe/London" onChange={e=>setGoalTimeZoneOverride(e.target.value)} required disabled={busy} /></div>
   <div className="goal-field"><label htmlFor="goal-tone">Tone</label><select id="goal-tone" value={tone} onChange={e=>setTone(e.target.value as "gentle"|"direct")} disabled={busy}><option value="gentle">Gentle</option><option value="direct">Direct</option></select></div></div>
   <p>Scheduled check-ins use Telegram. Quiet hours use the time zone above.{!deliveryReady||!triggerReady?" Connect Telegram and background delivery in Settings to receive them.":""}</p>
   <div className="goal-actions"><Button type="submit" disabled={busy}>{editing?"Save changes":"Save goal and enable check-ins"}</Button>{editing&&<Button type="button" variant="outline" onClick={reset} disabled={busy}>Cancel editing</Button>}</div>
  </form>
  <p role="status" aria-live="polite">{notice}</p>
  {tickError&&<p role="status">Last full service tick had a failing segment: {tickError.segment} ({tickError.name}, {tickError.category}) at {new Date(tickError.at).toLocaleString(undefined,{timeZone})}. {tickError.skippedRemaining?'The remaining segments were skipped until the database recovers.':'Other segments still ran.'}</p>}
  {receipt&&<p role="status">Last goal-only check: {receipt.completedAt?new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short",timeZone}).format(receipt.completedAt):"in progress"}{receipt.sourcePath?` · ${goalCheckinSource(receipt.sourcePath)}`:""}{receipt.error?` · ${receipt.error}`:receipt.result?` · ${receipt.result.sent??0} sent, ${receipt.result.deferred??0} deferred, ${receipt.result.skipped??0} skipped, ${receipt.result.failed??0} failed, ${receipt.result.uncertain??0} uncertain`:""}</p>}
  {loading?<p>Loading goals…</p>:goals.length===0?<p>No goals yet. Start whenever you’re ready.</p>:<ul className="goal-list">{goals.map(goal=><li key={goal.id}>
   <h3>{goal.title}</h3><p>Next step: {goal.nextStep}</p><p>{goal.status} · {goal.schedule.type}{goal.schedule.type==="weekly"?` on ${days[goal.schedule.weekday??0]}`:""} at {goal.schedule.time} ({goal.timeZone})</p>
   {goal.status==="active"&&goal.jobStatus!=="active"?<p>Check-in schedule needs attention in Settings.</p>:goal.nextCheckAt?<p>Next check-in: {new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short",timeZone:goal.timeZone}).format(goal.nextCheckAt)}</p>:null}
   {goal.lastDelivery&&<p>Last delivery: {goal.lastDelivery}{goal.lastDeliveryError?` · ${goal.lastDeliveryError}`:""}</p>}
   {goal.lastCheckin?<p>Last check-in: {goalCheckinStatus(goal.lastCheckin.status)} · {goalCheckinSource(goal.lastCheckin.sourcePath,goal.lastCheckin.schedulerCredential?.credentialLabel,goal.lastCheckin.schedulerCredential?.caller)}</p>:goal.lastDelivery?<p>Last check-in source: Unknown (historical record).</p>:null}
   {!!goal.recentCheckins?.length&&<details className="goal-checkin-history"><summary>Recent check-in history ({goal.recentCheckins.length})</summary><ol>{goal.recentCheckins.map(checkin=>{const time=checkinTime(checkin.startedAt,goal.timeZone);return <li key={checkin.runId}>{time?<time dateTime={time.dateTime}>{time.label}</time>:"Time unknown"} · {goalCheckinStatus(checkin.status)} · {goalCheckinSource(checkin.sourcePath,checkin.schedulerCredential?.credentialLabel,checkin.schedulerCredential?.caller)}</li>;})}</ol></details>}
   {goal.lastResponse&&<p>Last update: {goal.lastResponse}</p>}
   {goal.status==="active"&&<form key={goal.version+":"+(goal.lastCheckin?.runId??"web")} onSubmit={event=>void respond(event,goal)} className="goal-field">
    <label htmlFor={`goal-reply-${goal.id}`}>How did it go?</label>
    <Input id={`goal-reply-${goal.id}`} name="reply" required maxLength={500} disabled={busy} aria-describedby={`goal-reply-hint-${goal.id}`} />
    <p id={`goal-reply-hint-${goal.id}`}>Try “partly done”, “later” or “next step: read one page”.</p>
    <Button type="submit" variant="outline" disabled={busy}>Send check-in reply</Button>
   </form>}
   <div className="goal-actions"><Button type="button" variant="outline" onClick={()=>edit(goal)} disabled={busy}>Edit</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"delete")} disabled={busy}>Delete</Button>
   {goal.status==="active"?<><Button type="button" variant="outline" onClick={()=>void act(goal,"check")} disabled={busy}>Send check-in now</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"done")} disabled={busy}>Mark done</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"defer")} disabled={busy}>Defer</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"skip")} disabled={busy}>Skip</Button><Button type="button" variant="outline" onClick={()=>void act(goal,"pause")} disabled={busy}>Stop future check-ins</Button><span>Stops the schedule without marking the goal complete; you can resume it later.</span></>:<Button type="button" variant="outline" onClick={()=>void act(goal,"resume")} disabled={busy}>Resume check-ins</Button>}
   </div></li>)}</ul>}
 </Card>;
}
