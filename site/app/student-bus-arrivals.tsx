"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';

const path='/api/student-workspace/bus-arrivals';
type Place={name:string;token:string};
type Stop={name:string;indicator:string;towards:string;token:string};
type Arrival={route:string;destination:string;expectedAt:number};
type ArrivalResult={stop:{name:string;indicator:string;towards:string};arrivals:Arrival[];checkedAt:number;source:string};
type SearchResult={places:Place[];checkedAt:number};
type StopResult={stops:Stop[];checkedAt:number};
type StepRequest='search'|'stops'|'arrivals'|null;
function validPlace(value:unknown):value is Place{
 return !!value&&typeof value==='object'&&typeof (value as Place).name==='string'&&!!(value as Place).name.trim()&&typeof (value as Place).token==='string'&&!!(value as Place).token;
}
function validStop(value:unknown):value is Stop{
 return !!value&&typeof value==='object'&&typeof (value as Stop).name==='string'&&!!(value as Stop).name.trim()&&typeof (value as Stop).indicator==='string'&&typeof (value as Stop).towards==='string'&&typeof (value as Stop).token==='string'&&!!(value as Stop).token;
}
function checkedAt(value:unknown):value is number{return typeof value==='number'&&Number.isFinite(value)&&value>0;}
function formatTime(value:number){return new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/London'}).format(new Date(value));}
function formatChecked(value:number){return new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(value));}
function sourceUrl(value:string){
 try{const url=new URL(value);return url.href===value&&url.origin==='https://api.tfl.gov.uk'&&!url.username&&!url.password&&!url.search&&!url.hash&&/^\/StopPoint\/[A-Z0-9]{5,16}\/Arrivals$/.test(url.pathname)?url.href:null;}catch{return null;}
}
function responseError(message:string){return message||'TfL could not check this location. Try again.';}

export default function StudentBusArrivals(){
 const [query,setQuery]=useState(''),[places,setPlaces]=useState<Place[]>([]),[place,setPlace]=useState<Place|null>(null),[stops,setStops]=useState<Stop[]>([]),[stop,setStop]=useState<Stop|null>(null);
 const [result,setResult]=useState<ArrivalResult|null>(null),[checked,setChecked]=useState<number|null>(null),[busy,setBusy]=useState<StepRequest>(null),[error,setError]=useState('');
 const serial=useRef(0),active=useRef<AbortController|null>(null);
 function cancel(){serial.current++;active.current?.abort();active.current=null;setBusy(null);}
 function reset(){cancel();setPlaces([]);setPlace(null);setStops([]);setStop(null);setResult(null);setChecked(null);setError('');}
 useEffect(()=>()=>{serial.current++;active.current?.abort();},[]);
 async function run<T>(kind:Exclude<StepRequest,null>,body:object):Promise<T|null>{
  cancel();const id=serial.current,controller=new AbortController();active.current=controller;setBusy(kind);setError('');
  try{
   const value=await request<T>(path,{method:'POST',cache:'no-store',signal:controller.signal,body:JSON.stringify(body)});
   if(controller.signal.aborted||serial.current!==id)return null;
   return value;
  }catch(e){if(!controller.signal.aborted&&serial.current===id)setError(responseError(e instanceof Error?e.message:''));return null;}
  finally{if(active.current===controller){active.current=null;setBusy(null);}}
 }
 async function search(){
  const value=query.trim();if(value.length<2||value.length>80||busy)return;
  setPlaces([]);setPlace(null);setStops([]);setStop(null);setResult(null);setChecked(null);
  const response=await run<SearchResult>('search',{operation:'search',query:value});
  if(!response)return;
  if(!Array.isArray(response.places)||!checkedAt(response.checkedAt)||response.places.some(item=>!validPlace(item))){setError('TfL returned an invalid location list. Try the search again.');return;}
  setPlaces(response.places.slice(0,8));setChecked(response.checkedAt);
 }
 async function choosePlace(value:Place){
  setPlace(value);setStops([]);setStop(null);setResult(null);setChecked(null);
  const response=await run<StopResult>('stops',{operation:'stopOptions',token:value.token});
  if(!response)return;
  if(!Array.isArray(response.stops)||!checkedAt(response.checkedAt)||response.stops.some(item=>!validStop(item))){setError('TfL returned an invalid bus stop list. Search again.');return;}
  setStops(response.stops.slice(0,32));setChecked(response.checkedAt);
 }
 async function chooseStop(value:Stop){
  setStop(value);setResult(null);setChecked(null);
  const response=await run<ArrivalResult>('arrivals',{operation:'arrivals',token:value.token});
  if(!response)return;
  if(!response.stop||typeof response.stop.name!=='string'||typeof response.stop.indicator!=='string'||typeof response.stop.towards!=='string'||!Array.isArray(response.arrivals)||response.arrivals.length>6||!checkedAt(response.checkedAt)||!response.arrivals.every(row=>row&&typeof row.route==='string'&&typeof row.destination==='string'&&checkedAt(row.expectedAt))||!sourceUrl(response.source)){
   setError('TfL returned an invalid arrivals result. Check this stop again.');return;
  }
  setResult({...response,arrivals:response.arrivals.slice(0,6)});setChecked(response.checkedAt);
 }
 function chooseAnotherStop(){cancel();setStop(null);setResult(null);setChecked(null);setError('');}
 const locationBusy=busy==='search',stopsBusy=busy==='stops',arrivalsBusy=busy==='arrivals';
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="student-bus-arrivals-title">
  <h2 id="student-bus-arrivals-title" className="text-lg font-semibold">London bus departures</h2>
  <p>Choose a location, then your boarding stop and direction, to check the next buses.</p>
  <form className="grid gap-3" onSubmit={event=>{event.preventDefault();void search();}}>
   <label>London location or landmark<input autoComplete="off" maxLength={80} value={query} onChange={event=>{reset();setQuery(event.target.value);}} placeholder="For example, King's Cross"/></label>
   <Button type="submit" disabled={query.trim().length<2||!!busy}>{locationBusy?'Searching TfL…':'Find nearby bus stops'}</Button>
  </form>
  {error&&<div role="alert" className="space-y-2"><p>{error}</p>{stop&&<Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStop(stop)}>Retry this stop</Button>}</div>}
  <div aria-live="polite" aria-atomic="true" className="space-y-3">
   {places.length>0&&!place&&<section aria-label="London locations" className="space-y-2"><h3 className="font-medium">Choose a location</h3><ul className="grid gap-2">{places.map(item=><li key={item.token}><Button type="button" variant="outline" disabled={!!busy} onClick={()=>void choosePlace(item)}>{item.name}</Button></li>)}</ul></section>}
   {!locationBusy&&query.trim().length>=2&&!place&&places.length===0&&!error&&checked!==null&&<p>No London locations matched. Try a nearby road, station or landmark.</p>}
   {place&&<section aria-label="Choose a boarding stop" className="space-y-2"><h3 className="font-medium">Boarding stop near {place.name}</h3>
    {stopsBusy?<p>Finding boarding stops…</p>:stops.length===0&&!error?<p>TfL did not list individual bus stops here. Search for a nearby street or landmark.</p>:null}
    {stops.length>0&&!stop&&<ul className="grid gap-2">{stops.map(item=><li key={item.token}><Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStop(item)}>{item.name}{item.indicator?` · ${item.indicator}`:''}{item.towards?` · towards ${item.towards}`:''}</Button></li>)}</ul>}
    {error&&!stop&&<Button type="button" variant="outline" disabled={!!busy} onClick={()=>void choosePlace(place)}>Retry nearby stops</Button>}
   </section>}
   {arrivalsBusy&&<p role="status">Checking upcoming buses…</p>}
   {result&&stop&&<section aria-label="Upcoming bus arrivals" className="space-y-2">
    <h3 className="font-medium">{result.stop.name}{result.stop.indicator?` · ${result.stop.indicator}`:''}</h3>
    {result.stop.towards&&<p>Direction: towards {result.stop.towards}</p>}
    {result.arrivals.length>0?<ol className="grid gap-2">{result.arrivals.map((item,index)=><li key={`${item.route}-${item.expectedAt}-${index}`} className="rounded-md border p-3"><span className="font-semibold">{item.route}</span> to {item.destination} · <time dateTime={new Date(item.expectedAt).toISOString()}>{formatTime(item.expectedAt)}</time> London time</li>)}</ol>:<p>No upcoming bus predictions are available for this stop right now. Check again in a moment.</p>}
    <p>Checked {formatChecked(result.checkedAt)} London time · <a href={sourceUrl(result.source)??undefined} target="_blank" rel="noreferrer">TfL arrivals data</a> · Powered by TfL Open Data.</p>
    <Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStop(stop)}>Check this stop again</Button>
    <Button type="button" variant="outline" disabled={!!busy} onClick={chooseAnotherStop}>Choose another boarding stop</Button>
   </section>}
  </div>
  {(place||places.length>0)&&<Button type="button" variant="outline" disabled={!!busy} onClick={reset}>Start a new location search</Button>}
 </Card>;
}
