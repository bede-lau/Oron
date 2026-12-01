'use client';

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/gmail-label';
type Header={subject:string;from:string;received:string};
type Label={name:string;selection:string;applied?:boolean;system?:boolean};
type Review={header:Header;label:string;account:string};
type View={phase:'select'|'review'|'oauth'|'ready'|'checking'|'applied'|'uncertain';revision:string;header?:Header;account?:string;labels?:Label[];checkedAt?:number;review?:Review;canCheck?:boolean};
const post=<T,>(body:object)=>request<T>(endpoint,{method:'POST',body:JSON.stringify(body)});

function HeaderDetails({header}:{header:Header}){
 return <dl className="grid gap-1"><dt className="font-medium">Subject</dt><dd><bdi>{header.subject}</bdi></dd><dt className="font-medium">From</dt><dd><bdi>{header.from}</bdi></dd><dt className="font-medium">Received</dt><dd><time dateTime={header.received}>{new Date(header.received).toLocaleString()}</time></dd></dl>;
}

export function GmailMessageLabel({selection,version}:{selection:string;version:string}){
 const [view,setView]=useState<View>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[localUncertain,setLocalUncertain]=useState(false);
 const serial=useRef(0);
 useEffect(()=>()=>{serial.current++;},[]);
 async function run(operation:'open'|'review'|'authorize'|'apply'|'check'|'cancel'|'choose',labelSelection?:string){
  if(busy)return;
  if(operation==='cancel'&&view?.phase==='select'){setView(undefined);setLocalUncertain(false);setError('');return;}
  const current=++serial.current;setBusy(true);setError('');
  try{
   const body=operation==='open'?{operation,version,selection}:operation==='review'?{operation,version,selection,revision:view?.revision,labelSelection}:operation==='apply'?{operation,version,selection,revision:view?.revision,approved:true}:{operation,version,selection,revision:view?.revision};
   const value=await post<View&{url?:string}>(body);
   if(serial.current!==current)return;
   if(operation==='authorize'&&typeof value.url==='string'){window.location.assign(value.url);return;}
   if(operation==='cancel'){setView(undefined);setLocalUncertain(false);return;}
   setLocalUncertain(false);setView(value);
  }catch(e){if(serial.current===current){if(operation==='apply'){setLocalUncertain(true);setView(currentView=>currentView?{...currentView,phase:'uncertain',canCheck:true}:currentView);}setError(e instanceof Error?e.message:'Could not update this Gmail label action.');}}
  finally{if(serial.current===current)setBusy(false);}
 }
 const review=view?.review;
 if(!view)return <div className="mt-2 grid gap-1"><Button type="button" variant="outline" disabled={busy} onClick={()=>void run('open')}>Use a Gmail label</Button>{error&&<p role="alert">{error}</p>}</div>;
 return <section className="mt-2 grid gap-2" aria-label="Apply a Gmail label">
  <h4 className="font-medium">Apply a Gmail label</h4>
  {view.phase==='select'&&<><p>Choose one of your existing Gmail labels for this selected message.</p>{view.header&&<HeaderDetails header={view.header}/>} {view.account&&<p>Google account ending in <bdi>{view.account}</bdi>.</p>}{typeof view.checkedAt==='number'&&Number.isFinite(view.checkedAt)&&<p>Labels checked <time dateTime={new Date(view.checkedAt).toISOString()}>{new Date(view.checkedAt).toLocaleString()}</time>.</p>}
   <ul className="grid gap-1">{(view.labels??[]).map(label=><li key={label.selection}><Button type="button" variant="outline" disabled={busy||label.applied||label.system} aria-label={`Use Gmail label ${label.name}`} onClick={()=>void run('review',label.selection)}>{label.name}{label.applied?' (already applied)':label.system?' (system label unavailable)':''}</Button></li>)}</ul>
  </>}
  {(view.phase==='review'||view.phase==='ready')&&review&&<><p>Review the exact Gmail change before it is applied.</p><HeaderDetails header={review.header}/><dl className="grid gap-1"><dt className="font-medium">Label</dt><dd><bdi>{review.label}</bdi></dd><dt className="font-medium">Google account</dt><dd><bdi>{review.account}</bdi></dd></dl><p>This adds the existing label to this message. It does not send, remove, or change any email text.</p>{view.phase==='review'?<Button type="button" disabled={busy} onClick={()=>void run('authorize')}>Authorize Gmail label access</Button>:<Button type="button" disabled={busy} onClick={()=>void run('apply')}>Apply this Gmail label</Button>}</>}
  {view.phase==='oauth'&&<><p>Google asks for Gmail modification access. Oron uses it only for this reviewed label addition after your final approval.</p><Button type="button" disabled={busy} onClick={()=>void run('authorize')}>Authorize Gmail label access</Button></>}
  {view.phase==='checking'&&<><p role="status">Checking the saved Gmail label…</p>{view.canCheck&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void run('check')}>Check label status</Button>}</>}
  {view.phase==='applied'&&<><p role="status">Gmail label applied to this selected message.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>void run('choose')}>Use another Gmail label</Button></>}
  {view.phase==='uncertain'&&<><p role="alert">We couldn’t confirm that Gmail applied the label. Check its current status before taking any other action.</p>{view.canCheck&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void run(localUncertain?'open':'check')}>Check label status</Button>}</>}
  {['select','review','oauth','ready'].includes(view.phase)&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void run('cancel')}>Cancel label action</Button>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
