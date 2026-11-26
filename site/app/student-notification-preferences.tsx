"use client";

import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import type {StudentNotificationPreferences} from '@/lib/oron/student-notification-preferences';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/notification-preferences';
const commonZones=['UTC','Europe/London','Europe/Paris','America/New_York','America/Chicago','America/Denver','America/Los_Angeles','Asia/Kolkata','Asia/Tokyo','Australia/Sydney'];
export default function StudentQuietHours(){
 const [saved,setSaved]=useState<StudentNotificationPreferences|null>(null);
 const [start,setStart]=useState('22:00'),[end,setEnd]=useState('07:00'),[zone,setZone]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 function show(prefs:StudentNotificationPreferences){
  setSaved(prefs);setStart(prefs.quietHours.start);setEnd(prefs.quietHours.end);setZone(prefs.timeZone??'');
 }
 useEffect(()=>{
  const controller=new AbortController();
  request<StudentNotificationPreferences>(endpoint,{signal:controller.signal}).then(prefs=>{
   if(!controller.signal.aborted)show(prefs);
  }).catch(()=>{if(!controller.signal.aborted)setError('Could not load your quiet hours.');});
  return ()=>controller.abort();
 },[]);
 async function submit(write:boolean){
  if(busy||write&&!saved)return;
  setBusy(true);setError('');setNotice('');
  try{
   const next=await request<StudentNotificationPreferences>(endpoint,write?{method:'POST',body:JSON.stringify({quietHours:{start,end},timeZone:zone.trim()||null,version:saved!.version,grantVersion:saved!.grantVersion})}:undefined);
   show(next);setNotice(write?'Quiet hours saved.':'Quiet hours refreshed.');
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not update your quiet hours.');}
  finally{setBusy(false);}
 }
 return <section aria-labelledby="student-quiet-title" className="space-y-2">
  <h3 id="student-quiet-title" className="font-semibold">Notification quiet hours</h3>
  <p>Quiet hours delay enabled Telegram study check-ins, reminders and watch alerts. Reminders keep their scheduled times.</p>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {saved&&<form onSubmit={e=>{e.preventDefault();void submit(true);}} className="space-y-2">
   <label className="block">Quiet hours start <input type="time" required value={start} onChange={e=>setStart(e.target.value)}/></label>
   <label className="block">Quiet hours end <input type="time" required value={end} onChange={e=>setEnd(e.target.value)}/></label>
   <p>{start===end?'Matching times turn quiet hours off.':start>end?'This window runs overnight.':'This window begins and ends on the same day.'}</p>
   <label className="block">Delivery timezone <input list="student-delivery-zones" value={zone} maxLength={100} placeholder="Use schedule timezone" aria-describedby="student-zone-hint" onChange={e=>setZone(e.target.value)}/></label>
   <datalist id="student-delivery-zones">{commonZones.map(z=><option value={z} key={z}/>)}</datalist>
   <p id="student-zone-hint">Leave blank to use each goal or reminder’s timezone. Watches default to Europe/London.</p>
   <Button type="submit" disabled={busy}>Save quiet hours</Button>
  </form>}
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void submit(false)}>Refresh quiet hours</Button>
 </section>;
}
