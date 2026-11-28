"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {tubeLines,tubeStatusPage,type TubeLine} from '@/lib/oron/tube-lines';

type TubeStatus={line:TubeLine;label:string;observedAt:number;url:string};
class StatusRequestError extends Error{
 constructor(readonly status:number,message:string){super(message);}
}
async function readStatus(line:TubeLine,signal:AbortSignal):Promise<TubeStatus>{
 const response=await fetch('/api/student-workspace/tube-status',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({line}),signal});
 const body=await response.json().catch(()=>({})) as Partial<TubeStatus>&{error?:string};
 if(!response.ok)throw new StatusRequestError(response.status,body.error||'TfL status could not be checked.');
 if(body.line!==line||typeof body.label!=='string'||typeof body.observedAt!=='number'||!Number.isFinite(body.observedAt)||body.observedAt<=0||body.url!==tubeStatusPage){
  throw new Error('TfL returned an invalid status result. Try again.');
 }
 return body as TubeStatus;
}
export default function StudentTubeLineStatus(){
 const [line,setLine]=useState<TubeLine|''>(''),[result,setResult]=useState<TubeStatus|null>(null),[expired,setExpired]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const generation=useRef(0),active=useRef<AbortController|null>(null);
 function clear(){generation.current++;active.current?.abort();active.current=null;setResult(null);setExpired(false);setError('');setBusy(false);}
 useEffect(()=>()=>{generation.current++;active.current?.abort();},[]);
 useEffect(()=>{
  if(!result)return;
  const serial=generation.current,timer=setTimeout(()=>{if(generation.current===serial)setExpired(true);},Math.max(0,result.observedAt+5*60_000-Date.now()));return ()=>clearTimeout(timer);
 },[result]);
 async function check(){
  if(!line||busy)return;
  clear();const serial=generation.current,controller=new AbortController();active.current=controller;setBusy(true);
  try{
   const next=await readStatus(line,controller.signal);
   if(serial===generation.current&&!controller.signal.aborted){setExpired(next.observedAt+5*60_000<=Date.now());setResult(next);}
  }catch(e){
   if(serial!==generation.current||controller.signal.aborted)return;
   if(e instanceof StatusRequestError&&[401,403,404].includes(e.status)){
    generation.current++;active.current=null;setLine('');setResult(null);setExpired(false);setBusy(false);setError('TfL line status is unavailable for this workspace.');
   }else setError(e instanceof Error?e.message:'TfL status could not be checked. Try again.');
  }finally{if(serial===generation.current&&active.current===controller){active.current=null;setBusy(false);}}
 }
 const status=result&&result.line===line?result:null;
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="student-tube-status-heading">
  <h2 id="student-tube-status-heading" className="text-lg font-semibold">Tube line status</h2>
  <p>Check one TfL line when you need it. This does not create a watch or send notifications.</p>
  <label>TfL line<select value={line} onChange={e=>{clear();setLine(e.target.value as TubeLine| '');}}>
   <option value="">Choose a line</option>{Object.entries(tubeLines).map(([id,name])=><option key={id} value={id}>{name}</option>)}
  </select></label>
  <Button type="button" disabled={!line||busy} onClick={()=>void check()}>{busy?'Checking TfL…':'Check selected line status'}</Button>
  {error&&<p role="alert">{error}</p>}
  <div aria-live="polite" aria-atomic="true">{status&&<section aria-label="Tube line status result" className="space-y-2">
   <h3>{status.label}</h3>
   <p>{expired?'Expired observation · check again for current status':'Observed'} {new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(status.observedAt))} London time</p>
   <a href={status.url} target="_blank" rel="noreferrer">TfL service status</a><p>Powered by TfL Open Data.</p>
  </section>}</div>
  <p className="text-sm text-muted-foreground">Status is current for up to five minutes after its observation time. A new check is always started by you.</p>
 </Card>;
}
