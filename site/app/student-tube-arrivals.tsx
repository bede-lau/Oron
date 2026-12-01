"use client";

import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';

const path='/api/student-workspace/tube-arrivals';
type Station={name:string;token:string};
type Arrival={line:string;destination:string;platform:string|null;expectedAt:number;reportedAt:number};
type SearchResult={stations:Station[];checkedAt:number};
type ArrivalResult={station:{name:string};arrivals:Arrival[];checkedAt:number;source:string};
type RequestKind='search'|'arrivals'|null;

function timestamp(value:unknown):value is number{return typeof value==='number'&&Number.isFinite(value)&&value>0;}
function validStation(value:unknown):value is Station{
 return !!value&&typeof value==='object'&&typeof (value as Station).name==='string'&&!!(value as Station).name.trim()&&typeof (value as Station).token==='string'&&!!(value as Station).token;
}
function validArrival(value:unknown):value is Arrival{
 return !!value&&typeof value==='object'&&typeof (value as Arrival).line==='string'&&!!(value as Arrival).line.trim()&&typeof (value as Arrival).destination==='string'&&!!(value as Arrival).destination.trim()&&((value as Arrival).platform===null||typeof (value as Arrival).platform==='string')&&timestamp((value as Arrival).expectedAt)&&timestamp((value as Arrival).reportedAt);
}
function sourceUrl(value:unknown){
 try{const url=new URL(String(value));return url.href===value&&url.origin==='https://api.tfl.gov.uk'&&!url.username&&!url.password&&!url.search&&!url.hash&&/^\/StopPoint\/940GZZLU[A-Z0-9]{3,8}\/Arrivals$/.test(url.pathname)?url.href:null;}catch{return null;}
}
function formatTime(value:number){return new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/London'}).format(new Date(value));}
function formatChecked(value:number){return new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(value));}
function responseError(message:string){return message||'TfL could not check this station. Try again.';}

export default function StudentTubeArrivals(){
 const [query,setQuery]=useState(''),[stations,setStations]=useState<Station[]>([]),[station,setStation]=useState<Station|null>(null),[result,setResult]=useState<ArrivalResult|null>(null),[checked,setChecked]=useState<number|null>(null),[busy,setBusy]=useState<RequestKind>(null),[error,setError]=useState('');
 const serial=useRef(0),active=useRef<AbortController|null>(null),resultFocus=useRef(false),resultHeading=useRef<HTMLHeadingElement>(null);
 function cancel(){serial.current++;active.current?.abort();active.current=null;setBusy(null);}
 function reset(){cancel();setStations([]);setStation(null);setResult(null);setChecked(null);setError('');}
 useEffect(()=>()=>{serial.current++;active.current?.abort();},[]);
 useLayoutEffect(()=>{if(result&&resultFocus.current&&document.activeElement===document.body){resultHeading.current?.focus();}resultFocus.current=false;},[result]);
 async function run<T>(kind:Exclude<RequestKind,null>,body:object):Promise<T|null>{
  cancel();const id=serial.current,controller=new AbortController();active.current=controller;setBusy(kind);setError('');
  try{
   const value=await request<T>(path,{method:'POST',cache:'no-store',signal:controller.signal,body:JSON.stringify(body)});
   if(controller.signal.aborted||serial.current!==id)return null;
   return value;
  }catch(reason){
   if(!controller.signal.aborted&&serial.current===id)setError(responseError(reason instanceof Error?reason.message:''));return null;
  }finally{if(active.current===controller){active.current=null;setBusy(null);}}
 }
 async function search(){
  const value=query.trim();if(value.length<2||value.length>80||busy)return;
  setStations([]);setStation(null);setResult(null);setChecked(null);
  const response=await run<SearchResult>('search',{operation:'search',query:value});
  if(!response)return;
  if(!Array.isArray(response.stations)||!timestamp(response.checkedAt)||response.stations.some(item=>!validStation(item))){setError('TfL returned an invalid station list. Search again.');return;}
  setStations(response.stations.slice(0,8));setChecked(response.checkedAt);
 }
 async function chooseStation(value:Station){
  setStation(value);setResult(null);setChecked(null);
  const response=await run<ArrivalResult>('arrivals',{operation:'arrivals',token:value.token});
  if(!response)return;
  if(!response.station||response.station.name!==value.name||!Array.isArray(response.arrivals)||response.arrivals.length>6||!timestamp(response.checkedAt)||!response.arrivals.every(validArrival)||!sourceUrl(response.source)){
   setError('TfL returned an invalid arrivals result. Check this station again.');return;
  }
  resultFocus.current=true;setResult({...response,arrivals:response.arrivals.slice(0,6)});setChecked(response.checkedAt);
 }
 const searching=busy==='search',checking=busy==='arrivals';
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="student-tube-arrivals-title">
  <h2 id="student-tube-arrivals-title" className="text-lg font-semibold">London Tube arrivals</h2>
  <p>Choose a station to check the next trains.</p>
  <form className="grid gap-3" onSubmit={event=>{event.preventDefault();void search();}}>
   <label>London Underground station<input autoComplete="off" maxLength={80} value={query} onChange={event=>{reset();setQuery(event.target.value);}} placeholder="For example, Bank"/></label>
   <Button type="submit" disabled={query.trim().length<2||!!busy}>{searching?'Searching TfL…':'Find Tube stations'}</Button>
  </form>
  {error&&<div role="alert" className="space-y-2"><p>{error}</p>{station&&<Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStation(station)}>Retry this station</Button>}</div>}
  <div aria-live="polite" aria-atomic="true" className="space-y-3">
   {stations.length>0&&!station&&<section aria-label="London Underground stations" className="space-y-2"><h3 className="font-medium">Choose a station</h3><ul className="grid gap-2">{stations.map(item=><li key={item.token}><Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStation(item)}>{item.name}</Button></li>)}</ul></section>}
   {!searching&&query.trim().length>=2&&!station&&stations.length===0&&!error&&checked!==null&&<p>No Tube stations matched. Try a nearby station name.</p>}
   {checking&&<p role="status">Checking upcoming Tube trains…</p>}
   {result&&station&&<section aria-label="Upcoming Tube arrivals" className="space-y-2">
    <h3 ref={resultHeading} tabIndex={-1} className="font-medium">{result.station.name}</h3>
    {result.arrivals.length>0?<ol className="grid gap-2">{result.arrivals.map((item,index)=><li key={`${item.line}-${item.destination}-${item.expectedAt}-${index}`} className="rounded-md border p-3"><span className="font-semibold">{item.line}</span> to {item.destination}{item.platform?` · ${item.platform}`:''} · <time dateTime={new Date(item.expectedAt).toISOString()}>{formatTime(item.expectedAt)}</time> London time <span className="text-sm">(reported {formatTime(item.reportedAt)} London time)</span></li>)}</ol>:<p>No upcoming Tube predictions are available for this station right now. Check again in a moment.</p>}
    <p>Checked {formatChecked(result.checkedAt)} London time · <a href={sourceUrl(result.source)??undefined} target="_blank" rel="noreferrer">TfL arrivals data</a> · Powered by TfL Open Data.</p>
    <Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStation(station)}>Check this station again</Button>
   </section>}
  </div>
  {(station||stations.length>0)&&<Button type="button" variant="outline" disabled={!!busy} onClick={reset}>Start a new station search</Button>}
 </Card>;
}
