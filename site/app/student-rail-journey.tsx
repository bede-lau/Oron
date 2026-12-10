"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/rail-journey';
type Station={code:string;name:string};
type SearchResult={stations:Station[];stationIndexDate?:string};
type Journey={kind:'journey';from:Station;to:Station;date:string;time:string;plannerUrl:string;token:string;expires:number};
type FollowUpReview={kind:'follow-up-review';title:string;date:string;time:string;nextDueAt:number;token:string};
type FollowUpReceipt={kind:'follow-up-saved'|'follow-up-conflict';reminder:{id:string;title:string;nextDueAt:number}};
type FollowUpResult=FollowUpReceipt|{kind:'follow-up-reviewable'};
type Side='from'|'to';

function validStation(value:unknown):value is Station{
 return !!value&&typeof value==='object'&&typeof (value as Station).code==='string'&&/^[A-Z0-9]{3}$/.test((value as Station).code)&&typeof (value as Station).name==='string'&&!!(value as Station).name.trim();
}
function validPlannerUrl(value:string,from:string,to:string,date:string,time:string){
 try{
  const url=new URL(value);
  if(url.origin!=='https://www.nationalrail.co.uk'||url.username||url.password||url.pathname!=='/journey-planner/'||url.hash)return null;
  const [year,month,day]=date.split('-');const expected={type:'single',origin:from,destination:to,leavingType:'departing',leavingDate:`${day}${month}${year.slice(-2)}`,leavingHour:time.slice(0,2),leavingMin:time.slice(3,5),adults:'1'};
  const entries=[...url.searchParams.entries()];
  if(entries.length!==Object.keys(expected).length||new Set(entries.map(([key])=>key)).size!==entries.length)return null;
  if(Object.entries(expected).some(([key,expectedValue])=>url.searchParams.get(key)!==expectedValue))return null;
  return url.href;
 }catch{return null;}
}
function formatDate(value:string){
 const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);if(!match)return value;
 const date=new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3]),12));
 return new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'Europe/London'}).format(date);
}
function validReview(value:unknown):value is FollowUpReview{
 if(!value||typeof value!=='object')return false;const row=value as FollowUpReview;
 return row.kind==='follow-up-review'&&typeof row.title==='string'&&typeof row.date==='string'&&typeof row.time==='string'&&Number.isFinite(row.nextDueAt)&&typeof row.token==='string'&&!!row.token;
}

export default function StudentRailJourney({canFollowUp=false}:{canFollowUp?:boolean}){
 const [fromQuery,setFromQuery]=useState(''),[toQuery,setToQuery]=useState('');
 const [fromResults,setFromResults]=useState<Station[]>([]),[toResults,setToResults]=useState<Station[]>([]);
 const [from,setFrom]=useState<Station|null>(null),[to,setTo]=useState<Station|null>(null),[indexDate,setIndexDate]=useState('');
 const [date,setDate]=useState(''),[time,setTime]=useState(''),[journey,setJourney]=useState<Journey|null>(null);
 const [followDate,setFollowDate]=useState(''),[followTime,setFollowTime]=useState(''),[followReview,setFollowReview]=useState<FollowUpReview|null>(null),[followReceipt,setFollowReceipt]=useState<FollowUpReceipt|null>(null),[followOpen,setFollowOpen]=useState(false),[uncertain,setUncertain]=useState(false);
 const [busy,setBusy]=useState(''),[error,setError]=useState('');
 const serial=useRef(0),active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 function clearJourney(){setJourney(null);setFollowOpen(false);setFollowReview(null);setFollowReceipt(null);setUncertain(false);setFollowDate('');setFollowTime('');}
 function changed(){serial.current++;active.current?.abort();active.current=null;setBusy('');setError('');clearJourney();}
 async function post<T>(body:object):Promise<T|null>{
  const current=++serial.current;active.current?.abort();const controller=new AbortController();active.current=controller;setBusy(String((body as {operation?:unknown}).operation??''));setError('');
  try{const value=await request<T>(endpoint,{method:'POST',signal:controller.signal,body:JSON.stringify(body)});return serial.current===current?value:null;}
  catch(e){if(serial.current===current&&!controller.signal.aborted)setError(e instanceof Error?e.message:'The rail journey request could not be completed.');return null;}
  finally{if(serial.current===current){active.current=null;setBusy('');}}
 }
 async function search(side:Side){
  const query=(side==='from'?fromQuery:toQuery).trim();if(!query)return;
  const result=await post<SearchResult>({operation:'search',query});if(!result)return;
  if(!Array.isArray(result.stations)||result.stations.length>8||!result.stations.every(validStation)){setError('Station search returned an invalid result. Search again.');return;}
  if(side==='from')setFromResults(result.stations);else setToResults(result.stations);
  setIndexDate(typeof result.stationIndexDate==='string'?result.stationIndexDate:'');
 }
 function editQuery(side:Side,value:string){
  changed();if(side==='from'){setFromQuery(value);setFrom(null);setFromResults([]);}else{setToQuery(value);setTo(null);setToResults([]);}
 }
 function choose(side:Side,station:Station){
  changed();if(side==='from'){setFrom(station);setFromQuery(station.name);setFromResults([]);}else{setTo(station);setToQuery(station.name);setToResults([]);}
 }
 async function preview(){
  if(!from||!to||from.code===to.code||!date||!time||busy)return;
  const result=await post<Journey>({operation:'preview',from:from.code,to:to.code,date,time});if(!result)return;
  const plannerUrl=typeof result.plannerUrl==='string'?validPlannerUrl(result.plannerUrl,from.code,to.code,date,time):null;
  if(result.kind!=='journey'||!validStation(result.from)||!validStation(result.to)||result.from.code!==from.code||result.from.name!==from.name||result.to.code!==to.code||result.to.name!==to.name||result.date!==date||result.time!==time||!plannerUrl||typeof result.token!=='string'||!result.token||!Number.isFinite(result.expires)){
   setError('The rail journey review did not match your selected route and time. Please review it again.');return;
  }
  setJourney({...result,plannerUrl});setFollowOpen(false);setFollowReview(null);setFollowReceipt(null);setUncertain(false);
 }
 async function reviewFollowUp(){
  if(!journey||!followDate||!followTime||busy)return;
  const result=await post<FollowUpReview|FollowUpReceipt>({operation:'reviewFollowUp',token:journey.token,date:followDate,time:followTime});if(!result)return;
  if(result.kind==='follow-up-saved'||result.kind==='follow-up-conflict'){
   if(!result.reminder||typeof result.reminder.id!=='string'||typeof result.reminder.title!=='string'||!Number.isFinite(result.reminder.nextDueAt)){setError('The private reminder receipt was invalid.');return;}
   setFollowReceipt(result);setFollowOpen(false);return;
  }
  if(!validReview(result)||result.date!==followDate||result.time!==followTime){setError('The private reminder review did not match the selected date and time. Please review it again.');return;}
  setFollowReview(result);setFollowOpen(false);setUncertain(false);
 }
 async function followUpAction(operation:'confirmFollowUp'|'followUpStatus'){
  if(!followReview||busy)return;
  const body=operation==='confirmFollowUp'?{operation,token:followReview.token,approved:true}:{operation,token:followReview.token};
  const requestId=serial.current+1,result=await post<FollowUpResult>(body);
  if(!result){if(operation==='confirmFollowUp'&&serial.current===requestId)setUncertain(true);return;}
  if(result.kind==='follow-up-reviewable'){setUncertain(false);return;}
  if((result.kind!=='follow-up-saved'&&result.kind!=='follow-up-conflict')||!result.reminder||typeof result.reminder.id!=='string'||typeof result.reminder.title!=='string'||!Number.isFinite(result.reminder.nextDueAt)){
   setError('The private reminder receipt was invalid. Check Your day before trying again.');if(operation==='confirmFollowUp')setUncertain(true);return;
  }
  setFollowReceipt(result);setFollowReview(null);setUncertain(false);
 }
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-rail-heading">
  <h2 id="student-rail-heading" className="text-lg font-semibold">Plan a rail journey</h2>
  <p>Choose stations and a London date and time to review the journey in National Rail. Oron does not check fares or book tickets.</p>
  {error&&<p role="alert">{error}</p>}
  <form className="grid gap-3" onSubmit={event=>{event.preventDefault();void preview();}}>
   <label htmlFor="student-rail-from">From station</label><span className="flex gap-2"><input id="student-rail-from" required maxLength={80} value={fromQuery} onChange={event=>editQuery('from',event.target.value)}/><Button type="button" variant="outline" disabled={!fromQuery.trim()||!!busy} onClick={()=>void search('from')}>{busy==='search'?'Searching…':'Find station'}</Button></span>
   {fromResults.length>0&&<section aria-label="Origin station matches"><ul>{fromResults.map(station=><li key={station.code}><Button type="button" variant="outline" onClick={()=>choose('from',station)}>{station.name} ({station.code})</Button></li>)}</ul></section>}
   <label htmlFor="student-rail-to">To station</label><span className="flex gap-2"><input id="student-rail-to" required maxLength={80} value={toQuery} onChange={event=>editQuery('to',event.target.value)}/><Button type="button" variant="outline" disabled={!toQuery.trim()||!!busy} onClick={()=>void search('to')}>{busy==='search'?'Searching…':'Find station'}</Button></span>
   {toResults.length>0&&<section aria-label="Destination station matches"><ul>{toResults.map(station=><li key={station.code}><Button type="button" variant="outline" onClick={()=>choose('to',station)}>{station.name} ({station.code})</Button></li>)}</ul></section>}
   {from&&to&&from.code===to.code&&<p role="status">Choose two different stations.</p>}
   {indexDate&&<p>Station data retrieved {formatDate(indexDate)} · <a href="https://naptan.dft.gov.uk/" target="_blank" rel="noreferrer">DfT NaPTAN data</a>, licensed under the <a href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/" target="_blank" rel="noreferrer">Open Government Licence v3.0</a>.</p>}
   <label>Travel date in London <input type="date" required value={date} onChange={event=>{changed();setDate(event.target.value);}}/></label>
   <label>Travel time in London <input type="time" required min="00:00" step={300} value={time} onChange={event=>{changed();setTime(event.target.value);}}/></label><p>National Rail departures use five-minute steps, such as 10:15.</p>
   <Button type="submit" disabled={!from||!to||from.code===to.code||!date||!time||!!busy}>{busy==='preview'?'Preparing review…':'Review journey'}</Button>
  </form>
  {journey&&<section aria-label="Reviewed rail journey" className="space-y-2">
   <h3 className="font-medium">{journey.from.name} to {journey.to.name}</h3>
   <p>{formatDate(journey.date)} at {journey.time} London time</p>
   <p>National Rail opens with one adult. Check railcards and passenger details there. No fare or ticket is confirmed.</p>
   <a href={journey.plannerUrl} target="_blank" rel="noreferrer">Open journey in National Rail</a>
   {canFollowUp&&!followReview&&!followReceipt&&!followOpen&&<Button type="button" variant="outline" onClick={()=>{setFollowDate('');setFollowTime('');setFollowOpen(true);setError('');}}>Plan a private journey follow-up</Button>}
   {canFollowUp&&followOpen&&<form aria-label="Private journey follow-up" className="grid gap-2" onSubmit={event=>{event.preventDefault();void reviewFollowUp();}}>
    <h4 className="font-medium">Plan a private follow-up</h4><p>This saves a reminder for you to check this journey. It does not track changes or buy a ticket.</p>
    <label>Date in London <input type="date" required value={followDate} onChange={event=>setFollowDate(event.target.value)}/></label>
    <label>Time in London <input type="time" required value={followTime} onChange={event=>setFollowTime(event.target.value)}/></label>
    <Button type="submit" disabled={!followDate||!followTime||!!busy}>{busy==='reviewFollowUp'?'Reviewing…':'Review private follow-up'}</Button>
    <Button type="button" variant="outline" disabled={!!busy} onClick={()=>setFollowOpen(false)}>Cancel follow-up</Button>
   </form>}
   {canFollowUp&&followReview&&<section aria-label="Review private journey follow-up" className="space-y-2">
    <h4 className="font-medium">Review private follow-up</h4><p>{followReview.title}</p><p>{formatDate(followReview.date)} at {followReview.time} London time</p>
    {uncertain?<><p role="status">The save response is unclear. Check Your day before trying again.</p><Button type="button" variant="outline" disabled={!!busy} onClick={()=>void followUpAction('followUpStatus')}>Check follow-up status</Button></>:<><Button type="button" disabled={!!busy} onClick={()=>void followUpAction('confirmFollowUp')}>Confirm and save follow-up</Button><Button type="button" variant="outline" disabled={!!busy} onClick={()=>{setFollowReview(null);setError('');}}>Cancel review</Button></>}
   </section>}
   {canFollowUp&&followReceipt&&<section aria-label="Private journey follow-up receipt" role="status"><p>{followReceipt.kind==='follow-up-saved'?'Private follow-up saved in Your day.':'Your day already has a different follow-up for this journey.'}</p><p>{followReceipt.reminder.title}</p><p>{new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(followReceipt.reminder.nextDueAt)} London time</p></section>}
  </section>}
 </Card>;
}
