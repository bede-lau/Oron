"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/cycle-hire';
type Dock={name:string;token:string};
type SearchResult={docks:Dock[];checkedAt:number};
type Availability={state:'reported'|'closed';name:string;bikes?:number;freeDocks?:number;reportedAt:number;checkedAt:number;source:string};
type RequestKind='search'|'availability'|null;
function timestamp(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>0;}
function validDock(value:unknown):value is Dock{return !!value&&typeof value==='object'&&typeof (value as Dock).name==='string'&&!!(value as Dock).name.trim()&&typeof (value as Dock).token==='string'&&!!(value as Dock).token;}
function validSource(value:string){
 try{const url=new URL(value);return url.href===value&&url.origin==='https://api.tfl.gov.uk'&&!url.username&&!url.password&&!url.search&&!url.hash&&/^\/BikePoint\/BikePoints_\d{1,6}$/.test(url.pathname)?url.href:null;}catch{return null;}
}
function londonTime(value:number){return new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(value));}

export default function StudentCycleHire(){
 const [query,setQuery]=useState(''),[docks,setDocks]=useState<Dock[]>([]),[selected,setSelected]=useState<Dock|null>(null),[searchCheckedAt,setSearchCheckedAt]=useState<number|null>(null);
 const [availability,setAvailability]=useState<Availability|null>(null),[busy,setBusy]=useState<RequestKind>(null),[error,setError]=useState('');
 const serial=useRef(0),active=useRef<AbortController|null>(null),inFlight=useRef(false),selectedToken=useRef<string|null>(null);
 function cancel(){serial.current++;inFlight.current=false;active.current?.abort();active.current=null;setBusy(null);}
 function clear(){cancel();selectedToken.current=null;setDocks([]);setSelected(null);setSearchCheckedAt(null);setAvailability(null);setError('');}
 useEffect(()=>()=>{serial.current++;inFlight.current=false;active.current?.abort();},[]);
 async function run<T>(kind:Exclude<RequestKind,null>,body:object):Promise<T|null>{
  if(inFlight.current)return null;
  cancel();const id=serial.current,controller=new AbortController();active.current=controller;inFlight.current=true;setBusy(kind);setError('');
  try{
   const value=await request<T>(endpoint,{method:'POST',cache:'no-store',signal:controller.signal,body:JSON.stringify(body)});
   if(controller.signal.aborted||serial.current!==id)return null;
   return value;
  }catch(reason){if(!controller.signal.aborted&&serial.current===id)setError(reason instanceof Error?reason.message:'TfL cycle hire could not be checked. Try again.');return null;}
  finally{if(active.current===controller){active.current=null;inFlight.current=false;setBusy(null);}}
 }
 async function search(){
  const value=query.trim();if(value.length<2||value.length>80||inFlight.current)return;
  clear();
  const pending=run<SearchResult>('search',{operation:'search',query:value}),id=serial.current,response=await pending;
  if(!response||serial.current!==id||query.trim()!==value)return;
  if(!Array.isArray(response.docks)||response.docks.length>8||!timestamp(response.checkedAt)||response.docks.some(dock=>!validDock(dock))){setError('TfL returned an invalid dock list. Search again.');return;}
  setDocks(response.docks);setSearchCheckedAt(response.checkedAt);
 }
 async function chooseDock(dock:Dock){
  if(inFlight.current)return;
  selectedToken.current=dock.token;setSelected(dock);setAvailability(null);setError('');
  const pending=run<Availability>('availability',{operation:'availability',token:dock.token}),id=serial.current,response=await pending;
  if(!response||serial.current!==id||selectedToken.current!==dock.token)return;
  const source=typeof response.source==='string'?validSource(response.source):null;
  const validCounts=Number.isSafeInteger(response.bikes)&&Number(response.bikes)>=0&&Number.isSafeInteger(response.freeDocks)&&Number(response.freeDocks)>=0;
  if(!['reported','closed'].includes(response.state)||response.name!==dock.name||!timestamp(response.reportedAt)||!timestamp(response.checkedAt)||response.reportedAt>response.checkedAt+30_000||!source||(response.state==='reported'&&!validCounts)){
   setError('TfL returned invalid cycle dock availability. Check this dock again.');return;
  }
  setAvailability({...response,source});
 }
 function changeQuery(value:string){clear();setQuery(value);}
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="student-cycle-hire-title">
  <h2 id="student-cycle-hire-title" className="text-lg font-semibold">London cycle hire</h2>
  <p>Search for a location, choose a dock, then check bikes and empty spaces. TfL updates may lag behind this check.</p>
  <form className="grid gap-3" onSubmit={event=>{event.preventDefault();void search();}}>
   <label>London location or landmark<input autoComplete="off" maxLength={80} value={query} onChange={event=>changeQuery(event.target.value)} placeholder="For example, Waterloo"/></label>
   <Button type="submit" disabled={query.trim().length<2||!!busy}>{busy==='search'?'Searching TfL…':'Find cycle hire docks'}</Button>
  </form>
  {error&&<div role="alert" className="space-y-2"><p>{error}</p>{selected&&<Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseDock(selected)}>Retry this dock</Button>}</div>}
  <div aria-live="polite" aria-atomic="true" className="space-y-3">
   {docks.length>0&&!selected&&<section aria-label="Cycle hire docks" className="space-y-2"><h3 className="font-medium">Choose a dock</h3>{searchCheckedAt!==null&&<p>Dock list checked {londonTime(searchCheckedAt)} London time.</p>}<ul className="grid gap-2">{docks.map(dock=><li key={dock.token}><Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseDock(dock)}>{dock.name}</Button></li>)}</ul></section>}
   {selected&&!availability&&busy==='availability'&&<p role="status">Checking {selected.name}…</p>}
   {availability&&selected&&<section aria-label="Cycle dock availability" className="space-y-2">
    <h3 className="font-medium">{availability.name}</h3>
    {availability.state==='closed'?<p role="status">This dock is closed. TfL has not reported available bike or space counts for a usable dock.</p>:<dl className="grid grid-cols-[auto_1fr] gap-x-3"><dt>Bikes available</dt><dd>{availability.bikes}</dd><dt>Empty spaces</dt><dd>{availability.freeDocks}</dd></dl>}
    <p>TfL last reported these dock details <time dateTime={new Date(availability.reportedAt).toISOString()}>{londonTime(availability.reportedAt)}</time> London time.</p>
    <p>Checked <time dateTime={new Date(availability.checkedAt).toISOString()}>{londonTime(availability.checkedAt)}</time> London time. Source updates may be older than the check.</p>
    <p><a href={availability.source} target="_blank" rel="noreferrer">TfL BikePoint data</a> · Powered by TfL Open Data.</p>
    <Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseDock(selected)}>Check this dock again</Button>
    <Button type="button" variant="outline" disabled={!!busy} onClick={()=>{cancel();selectedToken.current=null;setSelected(null);setAvailability(null);setError('');}}>Choose another dock</Button>
   </section>}
   {!busy&&searchCheckedAt!==null&&docks.length===0&&!error&&<p>No cycle hire docks matched. Try a nearby street or landmark.</p>}
  </div>
  {(docks.length>0||selected)&&<Button type="button" variant="outline" disabled={!!busy} onClick={clear}>Start a new location search</Button>}
 </Card>;
}
