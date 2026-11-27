"use client";

import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';

type Participant={tubeTimetable?:boolean;grocery?:boolean;actor:string;active:boolean;generation:string|null;studyGoals:boolean;telegram:boolean;publicWatches?:boolean;healthImport?:boolean;spendingLedger?:boolean;calendarCapture?:boolean};
type Roster={participants:Participant[]};
const endpoint='/api/student-workspace-access';

export default function StudentAccess(){
 const [roster,setRoster]=useState<Participant[]>([]);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 useEffect(()=>{
  const controller=new AbortController();
  request<Roster>(endpoint,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted)setRoster(data.participants);})
   .catch(()=>{if(!controller.signal.aborted)setError('Student access settings are unavailable.');});
  return ()=>controller.abort();
 },[]);
 async function change(person:Participant){
  if(busy)return;
  setBusy(true);setError('');
  try{
   const next=await request<Roster>(endpoint,{method:'POST',body:JSON.stringify({actor:person.actor,generation:person.generation,active:!person.active})});
   setRoster(next.participants);
  }catch{
   setError('The access change could not be confirmed. Check the current status before trying again.');
   try{setRoster((await request<Roster>(endpoint)).participants);}catch{/* Preserve the previously displayed roster. */}
  }finally{setBusy(false);}
 }
 if(!roster.length&&!error)return null;
 return <Card className="space-y-3 p-4">
  <h3 className="font-semibold">Student workspace access</h3>
  {roster.length>0&&<p className="text-sm">Manage the private features listed for each student. Restoring access lets the student reopen their saved work.</p>}
  {roster.map(person=><div key={person.actor} className="flex flex-wrap items-center justify-between gap-2">
   <span>{person.actor} · {person.telegram?'Journal, study goals and private Telegram':person.studyGoals?'Journal and in-app study goals':'Journal'}{person.publicWatches?', public watches':''}{person.healthImport?', Apple Health import':''}{person.spendingLedger?', spending ledger':''}{person.calendarCapture?', attachment calendar files':''}{person.grocery?', reviewed grocery basket':''}{person.tubeTimetable?', direct Tube timetable':''} · {person.active?'Active':'Revoked'}</span>
   <Button type="button" variant="outline" disabled={busy} aria-label={(person.active?'Revoke ':'Restore ')+person.actor} onClick={()=>void change(person)}>{person.active?'Revoke access':'Restore access'}</Button>
  </div>)}
  {error&&<p role="alert">{error}</p>}
 </Card>;
}
