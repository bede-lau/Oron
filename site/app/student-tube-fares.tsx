"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {localDateTime} from '@/lib/oron/schedule-time';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/tube-fares';
const officialFareFinder='https://tfl.gov.uk/fares/find-fares/single-fare-finder';
const observationLifetime=5*60_000;
type Station={name:string;token:string};
type SearchResult={stations:Station[];checkedAt:number};
type Fare={period:'peak'|'off-peak'|'anytime';description:string;pricePence:number;notes:string[]};
type FareRoute={name:string;description:string;validFrom:string;validUntil:string;contactlessOnly:boolean;notes:string[];fares:Fare[]};
type Quote={from:{name:string};to:{name:string};travelDate:string;checkedAt:number;source:string;routes:FareRoute[]};
type Busy='from'|'to'|'quote'|null;

function timestamp(value:unknown):value is number{return typeof value==='number'&&Number.isFinite(value)&&value>0;}
function safeSource(value:unknown):value is string{
 try{const url=new URL(String(value));return url.href===value&&url.protocol==='https:'&&['tfl.gov.uk','api.tfl.gov.uk'].includes(url.hostname)&&!url.username&&!url.password&&!url.hash;}
 catch{return false;}
}
function validStation(value:unknown):value is Station{
 return !!value&&typeof value==='object'&&typeof (value as Station).name==='string'&&!!(value as Station).name.trim()&&typeof (value as Station).token==='string'&&!!(value as Station).token;
}
function validNotes(value:unknown):value is string[]{return Array.isArray(value)&&value.length<=40&&value.every(item=>typeof item==='string'&&item.length<=500);}
function validQuote(value:unknown):value is Quote{
 if(!value||typeof value!=='object')return false;
 const quote=value as Quote;
 return !!quote.from&&typeof quote.from.name==='string'&&!!quote.to&&typeof quote.to.name==='string'
  &&typeof quote.travelDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(quote.travelDate)&&timestamp(quote.checkedAt)&&safeSource(quote.source)
  &&Array.isArray(quote.routes)&&quote.routes.length<=100&&quote.routes.every(route=>!!route&&typeof route.name==='string'&&typeof route.description==='string'
   &&typeof route.validFrom==='string'&&typeof route.validUntil==='string'&&typeof route.contactlessOnly==='boolean'&&validNotes(route.notes)
   &&Array.isArray(route.fares)&&route.fares.length<=20&&route.fares.every(fare=>!!fare&&['peak','off-peak','anytime'].includes(fare.period)
    &&typeof fare.description==='string'&&Number.isSafeInteger(fare.pricePence)&&fare.pricePence>=0&&validNotes(fare.notes)));
}
function formatMoney(pence:number){return new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(pence/100);}
function formatChecked(value:number){return new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(value);}
function observationIsStale(value:number){const now=Date.now();return value>now+30_000||now-value>observationLifetime;}
function formatDate(value:string){
 const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);if(!match)return value;
 return new Intl.DateTimeFormat('en-GB',{dateStyle:'long',timeZone:'Europe/London'}).format(new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3]),12)));
}
function periodLabel(value:Fare['period']){return value==='off-peak'?'Off-peak':value==='peak'?'Peak':'Any time';}
function londonToday(){return localDateTime(Date.now(),'Europe/London').date;}

export default function StudentTubeFares(){
 const [today,setToday]=useState(londonToday);
 const [travelDate,setTravelDate]=useState(today);
 const [fromQuery,setFromQuery]=useState(''),[toQuery,setToQuery]=useState('');
 const [fromResults,setFromResults]=useState<Station[]>([]),[toResults,setToResults]=useState<Station[]>([]);
 const [from,setFrom]=useState<Station|null>(null),[to,setTo]=useState<Station|null>(null);
 const [fromChecked,setFromChecked]=useState<number|null>(null),[toChecked,setToChecked]=useState<number|null>(null);
 const [quote,setQuote]=useState<Quote|null>(null),[busy,setBusy]=useState<Busy>(null),[error,setError]=useState(''),[stale,setStale]=useState(false);
 const serial=useRef(0),active=useRef<AbortController|null>(null);
 function cancel(){serial.current++;active.current?.abort();active.current=null;setBusy(null);}
 function clearQuote(){setQuote(null);}
 function resetFrom(){cancel();setFrom(null);setFromResults([]);setFromChecked(null);clearQuote();setError('');}
 function resetTo(){cancel();setTo(null);setToResults([]);setToChecked(null);clearQuote();setError('');}
 useEffect(()=>()=>{serial.current++;active.current?.abort();},[]);
 useEffect(()=>{
  if(!quote)return;
  const observedNow=Date.now();
  const delay=Math.max(0,quote.checkedAt+observationLifetime-observedNow);
  const timer=setTimeout(()=>setStale(true),delay);
  return()=>clearTimeout(timer);
 },[quote]);
 async function run<T>(kind:Exclude<Busy,null>,body:object):Promise<T|null>{
  cancel();const id=serial.current,controller=new AbortController();active.current=controller;setBusy(kind);setError('');
  try{
   const result=await request<T>(endpoint,{method:'POST',cache:'no-store',signal:controller.signal,body:JSON.stringify(body)});
   if(controller.signal.aborted||serial.current!==id)return null;
   return result;
  }catch(reason){
   if(!controller.signal.aborted&&serial.current===id)setError(reason instanceof Error?reason.message:'TfL fare information could not be checked. Try again.');
   return null;
  }finally{if(active.current===controller){active.current=null;setBusy(null);}}
 }
 async function search(side:'from'|'to'){
  const query=(side==='from'?fromQuery:toQuery).trim();if(query.length<2||query.length>80||busy)return;
  if(side==='from'){setFrom(null);setFromResults([]);setFromChecked(null);}else{setTo(null);setToResults([]);setToChecked(null);}
  clearQuote();
  const result=await run<SearchResult>(side,{operation:'search',query});if(!result)return;
  if(!Array.isArray(result.stations)||result.stations.length>100||!timestamp(result.checkedAt)||!result.stations.every(validStation)
   ||new Set(result.stations.map(station=>station.token)).size!==result.stations.length){setError('TfL returned an invalid station list. Search again.');return;}
  if(side==='from'){setFromResults(result.stations);setFromChecked(result.checkedAt);}else{setToResults(result.stations);setToChecked(result.checkedAt);}
 }
 function choose(side:'from'|'to',station:Station){
  cancel();clearQuote();setError('');
  if(side==='from'){setFrom(station);setFromQuery(station.name);setFromResults([]);setFromChecked(null);}
  else{setTo(station);setToQuery(station.name);setToResults([]);setToChecked(null);}
 }
 async function lookup(currentDate:string){
  if(!from||!to||from.token===to.token||!travelDate||busy)return;
  clearQuote();
  setToday(currentDate);
  if(travelDate<currentDate){
   setTravelDate(currentDate);
   setError('The date has changed in London. Check the updated travel date before looking up fares.');
   return;
  }
  const result=await run<Quote>('quote',{operation:'quote',fromToken:from.token,toToken:to.token,travelDate});if(!result)return;
  if(!validQuote(result)||result.from.name!==from.name||result.to.name!==to.name||result.travelDate!==travelDate){setError('TfL’s fare result did not match your exact stations and travel date. Check the stations and try again.');return;}
  setStale(observationIsStale(result.checkedAt));setQuote(result);
 }
 function checkFares(){void lookup(londonToday());}
 function editDate(value:string){cancel();clearQuote();setTravelDate(value);setError('');}
 function stationMatches(results:Station[]){
  const counts=new Map<string,number>();for(const station of results)counts.set(station.name,(counts.get(station.name)??0)+1);
  const seen=new Map<string,number>();
  return results.map(station=>{
   const occurrence=(seen.get(station.name)??0)+1;seen.set(station.name,occurrence);
   return <li key={station.token}><Button type="button" variant="outline" disabled={!!busy} onClick={()=>choose(results===fromResults?'from':'to',station)}>
    {station.name}{(counts.get(station.name)??0)>1?` · matching station ${occurrence}`:''}
   </Button></li>;
  });
 }
 const same=!!from&&!!to&&from.name.trim().toLocaleLowerCase()===to.name.trim().toLocaleLowerCase();
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-tube-fares-title">
  <div className="space-y-1">
   <h2 id="student-tube-fares-title" className="text-lg font-semibold">Tube fare finder</h2>
   <p>Choose the exact stations and travel date before checking adult pay as you go single fares.</p>
  </div>
  <form className="grid gap-4" onSubmit={event=>{event.preventDefault();checkFares();}}>
   <fieldset className="grid gap-2">
    <legend className="font-medium">From station</legend>
    <label htmlFor="student-tube-fare-from">Search TfL stations</label>
    <div className="flex flex-wrap gap-2"><input id="student-tube-fare-from" className="min-w-0 flex-1" autoComplete="off" maxLength={80} value={fromQuery} onChange={event=>{resetFrom();setFromQuery(event.target.value);}} placeholder="For example, King's Cross"/>
     <Button type="button" variant="outline" disabled={fromQuery.trim().length<2||!!busy} onClick={()=>void search('from')}>{busy==='from'?'Searching…':'Find origin'}</Button></div>
    {from&&<p role="status">Origin selected: <strong>{from.name}</strong> <Button type="button" variant="outline" disabled={!!busy} onClick={resetFrom}>Change origin</Button></p>}
    {fromResults.length>0&&<section aria-label="Origin station matches"><p>Choose the exact station:</p><ul className="grid gap-2">{stationMatches(fromResults)}</ul></section>}
    {fromChecked!==null&&fromResults.length===0&&!from&&!error&&<p role="status">No origin stations matched. Try another station name.</p>}
   </fieldset>
   <fieldset className="grid gap-2">
    <legend className="font-medium">To station</legend>
    <label htmlFor="student-tube-fare-to">Search TfL stations</label>
    <div className="flex flex-wrap gap-2"><input id="student-tube-fare-to" className="min-w-0 flex-1" autoComplete="off" maxLength={80} value={toQuery} onChange={event=>{resetTo();setToQuery(event.target.value);}} placeholder="For example, Stratford"/>
     <Button type="button" variant="outline" disabled={toQuery.trim().length<2||!!busy} onClick={()=>void search('to')}>{busy==='to'?'Searching…':'Find destination'}</Button></div>
    {to&&<p role="status">Destination selected: <strong>{to.name}</strong> <Button type="button" variant="outline" disabled={!!busy} onClick={resetTo}>Change destination</Button></p>}
    {toResults.length>0&&<section aria-label="Destination station matches"><p>Choose the exact station:</p><ul className="grid gap-2">{stationMatches(toResults)}</ul></section>}
    {toChecked!==null&&toResults.length===0&&!to&&!error&&<p role="status">No destination stations matched. Try another station name.</p>}
   </fieldset>
   {same&&<p role="status">These selections have the same station name. Choose a different origin or destination.</p>}
   <label htmlFor="student-tube-fare-date">Travel date in London<input id="student-tube-fare-date" type="date" min={today} required value={travelDate} onChange={event=>editDate(event.target.value)}/></label>
   <p>Station searches and selected station identifiers go to TfL. Oron checks your travel date locally and does not send it to TfL. Nothing is saved in your workspace.</p>
   <Button type="submit" disabled={!from||!to||same||!travelDate||!!busy}>{busy==='quote'?'Checking fares…':'Check TfL fares'}</Button>
  </form>
  {error&&<p role="alert">{error}</p>}
  {quote&&<section aria-label="Tube fare result" aria-live="polite" aria-atomic="true" className="space-y-4 rounded-xl border p-4">
   <div><h3 className="font-semibold">{quote.from.name} to {quote.to.name}</h3><p>Adult pay as you go · Single journey · {formatDate(quote.travelDate)}</p></div>
   {stale&&<div role="status" className="rounded-md border p-3"><p>This fare check is more than five minutes old. Check again before relying on it. Station selections can expire; if the refresh fails, search for both stations again.</p><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={!!busy} onClick={checkFares}>Refresh fares</Button><Button type="button" variant="outline" disabled={!!busy} onClick={()=>{resetFrom();resetTo();}}>Choose stations again</Button></div></div>}
   {quote.routes.length===0?<p>No fare routes were returned for these stations and this date. Try TfL’s fare finder for another route or ticket type.</p>:
    <div className="space-y-3">{quote.routes.map((route,index)=><article key={`${route.name}-${route.validFrom}-${index}`} className="space-y-2 rounded-lg border p-3">
     <h4 className="font-medium">{route.name}</h4>
     {route.description&&<p>{route.description}</p>}
     <p className="text-sm text-muted-foreground">Fare applies from {formatDate(route.validFrom)} up to but not including {formatDate(route.validUntil)}.</p>
     {route.contactlessOnly&&<p>Contactless payment only for this route.</p>}
     {route.fares.length>0?<ul className="grid gap-2">{route.fares.map((fare,fareIndex)=><li key={`${fare.period}-${fare.description}-${fareIndex}`} className="rounded-md bg-muted/40 p-3">
      <p><span className="font-medium">{periodLabel(fare.period)}</span> · <span className="font-semibold">{formatMoney(fare.pricePence)}</span> single fare</p>
      {fare.description&&<p className="text-sm">{fare.description}</p>}
      {fare.notes.length>0&&<ul className="list-disc pl-5 text-sm">{fare.notes.map((note,noteIndex)=><li key={noteIndex}>{note}</li>)}</ul>}
     </li>)}</ul>:<p>No adult single fare values were returned for this route.</p>}
     {route.notes.length>0&&<ul className="list-disc pl-5 text-sm">{route.notes.map((note,noteIndex)=><li key={noteIndex}>{note}</li>)}</ul>}
    </article>)}</div>}
   <p className="text-sm">Checked {formatChecked(quote.checkedAt)} London time · <a href={quote.source} target="_blank" rel="noreferrer">TfL fare source</a> · Powered by TfL Open Data.</p>
   <p className="text-sm">These are adult pay as you go single prices for route pricing, not an exact time or itinerary. Alternative fares can require validated interchanges. Discounts, daily caps and other ticket types are not included. Check times, eligibility and discounts with <a href={officialFareFinder} target="_blank" rel="noreferrer">TfL’s Single Fare Finder</a>.</p>
  </section>}
 </Card>;
}
