"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';

const endpoint='/api/student-workspace/dining';
type Source='cheeky-table'|'restaurant-site';
type Venue={id:string;name:string;city:string;area?:string;address:string;timeZone:string;source:Source;sourceUrl:string;token:string};
type Results={kind:'results';coverage:'complete'|'limited'|'unavailable';venues:Venue[]};
type Slot={time:string;startTime:string;service:string};
type Availability={kind:'availability'|'direct';venue:Omit<Venue,'id'|'token'>;date:string;partySize:number;requestedTime:string|null;slots:Slot[];checkedAt:number;notice:string|null;token:string;expires:number};
type Handoff={kind:'handoff';venue:Omit<Venue,'id'|'token'>;date:string;partySize:number;selectedTime:string|null;availability:'observed'|'not-checked';bookingUrl:string;checkedAt:number;expires:number;token:string};
type FollowUpReview={kind:'follow-up-review';title:string;date:string;time:string;timeZone:string;nextDueAt:number;token:string};
type FollowUpSaved={kind:'follow-up-saved'|'follow-up-conflict';reminder:{id:string;title:string;nextDueAt:number}};
type Stage='search'|'checking'|'reviewing';
const sourceName=(source:Source)=>source==='cheeky-table'?'Cheeky Table':'Restaurant site';
const dateTime=(value:number,zone:string)=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:zone}).format(new Date(value));
function errorMessage(value:unknown){return value instanceof Error?value.message:'The restaurant request could not be completed.';}
async function post<T>(body:object,signal:AbortSignal):Promise<T>{
 const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
 let data:unknown=null;try{data=await response.json();}catch{}
 if(!response.ok)throw new Error(data&&typeof data==='object'&&'error' in data&&typeof data.error==='string'?data.error:'The restaurant request could not be completed.');
 return data as T;
}
function validUrl(value:string){try{const url=new URL(value);return url.protocol==='https:'?url.href:null;}catch{return null;}}

export default function StudentDining({canFollowUp=false}:{canFollowUp?:boolean}){
 const [city,setCity]=useState('London'),[query,setQuery]=useState(''),[results,setResults]=useState<Results|null>(null),[selected,setSelected]=useState<Venue|null>(null);
 const [date,setDate]=useState(''),[partySize,setPartySize]=useState('2'),[time,setTime]=useState(''),[availability,setAvailability]=useState<Availability|null>(null),[slot,setSlot]=useState<string>(''),[handoff,setHandoff]=useState<Handoff|null>(null),[stage,setStage]=useState<Stage>('search'),[error,setError]=useState('');
 const [followUpOpen,setFollowUpOpen]=useState(false),[followUpDate,setFollowUpDate]=useState(''),[followUpTime,setFollowUpTime]=useState(''),[followUpZone,setFollowUpZone]=useState('Europe/London'),[followUp,setFollowUp]=useState<FollowUpReview|null>(null),[followUpSaved,setFollowUpSaved]=useState<FollowUpSaved|null>(null),[followUpBusy,setFollowUpBusy]=useState(false),[followUpUncertain,setFollowUpUncertain]=useState(false),[now,setNow]=useState(Date.now);
 const serial=useRef(0),controller=useRef<AbortController|null>(null),mounted=useRef(true),reviewHeading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>()=>{mounted.current=false;controller.current?.abort();},[]);
 useEffect(()=>{if(handoff)reviewHeading.current?.focus();},[handoff]);
 useEffect(()=>{if(!handoff)return;const timer=setTimeout(()=>setNow(Date.now()),Math.max(0,handoff.expires-Date.now()+1));return ()=>clearTimeout(timer);},[handoff]);
 function clearFollowUp(){setFollowUpOpen(false);setFollowUp(null);setFollowUpSaved(null);setFollowUpUncertain(false);}
 function invalidate(){serial.current++;controller.current?.abort();controller.current=null;setResults(null);setSelected(null);setAvailability(null);setSlot('');setHandoff(null);clearFollowUp();setStage('search');setError('');}
 function editSearch(change:()=>void){invalidate();change();}
 function editCheck(change:()=>void){serial.current++;controller.current?.abort();controller.current=null;setAvailability(null);setSlot('');setHandoff(null);clearFollowUp();setStage('search');setError('');change();}
 async function run<T>(next:Stage,body:object){
  const current=++serial.current;controller.current?.abort();const request=new AbortController();controller.current=request;setStage(next);setError('');
  try{const result=await post<T>(body,request.signal);return mounted.current&&serial.current===current?result:null;}catch(e){if(mounted.current&&serial.current===current&&!(e instanceof DOMException&&e.name==='AbortError'))setError(errorMessage(e));return null;}finally{if(mounted.current&&serial.current===current){setStage('search');controller.current=null;}}
 }
 async function search(){
  const found=await run<Results>('checking',{operation:'search',city,query});
  if(!found)return;
  if(found.kind!=='results'||!['complete','limited','unavailable'].includes(found.coverage)||!Array.isArray(found.venues)){setError('The restaurant search returned an invalid result. Search again.');return;}
  setResults(found);setSelected(null);setAvailability(null);setHandoff(null);clearFollowUp();setSlot('');
 }
 async function check(){
  if(!selected||!/^\d{4}-\d\d-\d\d$/.test(date)||!/^\d{1,2}$/.test(partySize)||Number(partySize)<1||Number(partySize)>20)return;
  const result=await run<Availability>('checking',{operation:'check',token:selected.token,date,partySize:Number(partySize),time});
  if(!result)return;
  if((result.kind!=='availability'&&result.kind!=='direct')||!Array.isArray(result.slots)||typeof result.token!=='string'){setError('The availability check returned an invalid result. Check again.');return;}
  setAvailability(result);setSlot('');setHandoff(null);clearFollowUp();
 }
 async function review(){
  if(!availability)return;
  const matching=availability.slots.find(item=>item.startTime===slot);
  if(slot&&!matching){setError('Choose a current time or check availability again.');return;}
  const result=await run<Handoff>('reviewing',{operation:'review',token:availability.token,slot:matching?.startTime??null});
  if(!result)return;
  const url=validUrl(result.bookingUrl);
  if(result.kind!=='handoff'||!url||!['observed','not-checked'].includes(result.availability)){setError('The booking handoff returned an invalid result. Check availability again.');return;}
  setHandoff({...result,bookingUrl:url});
 }
 async function reviewFollowUp(){
  if(!handoff||followUpBusy)return;setFollowUpBusy(true);setError('');
  try{const result=await post<FollowUpReview>({operation:'reviewFollowUp',token:handoff.token,date:followUpDate,time:followUpTime,timeZone:followUpZone},new AbortController().signal);if(result.kind!=='follow-up-review')throw new Error('The private follow-up review returned an invalid result.');setFollowUp(result);setFollowUpOpen(false);}
  catch(e){setError(errorMessage(e));}finally{if(mounted.current)setFollowUpBusy(false);}
 }
 async function followUpAction(operation:'confirmFollowUp'|'followUpStatus'){
  if(!followUp||followUpBusy)return;setFollowUpBusy(true);setError('');
  try{
   const result=await post<FollowUpSaved|{kind:'follow-up-reviewable'}>(operation==='confirmFollowUp'?{operation,token:followUp.token,approved:true}:{operation,token:followUp.token},new AbortController().signal);
   if(result.kind==='follow-up-reviewable'){setFollowUpUncertain(false);return;}
   if(result.kind!=='follow-up-saved'&&result.kind!=='follow-up-conflict')throw new Error('The private follow-up receipt returned an invalid result.');
   setFollowUpSaved(result);setFollowUp(null);setFollowUpUncertain(false);
  }catch(e){setError(errorMessage(e));if(operation==='confirmFollowUp')setFollowUpUncertain(true);}finally{if(mounted.current)setFollowUpBusy(false);}
 }
 const availabilityExpired=!!availability&&availability.expires<=now,handoffExpired=!!handoff&&handoff.expires<=now;
 const reviewDisabled=!availability||availabilityExpired||stage!=='search'||(availability.kind==='availability'&&availability.slots.length>0&&!slot);
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-dining-heading">
  <h2 id="student-dining-heading" className="text-lg font-semibold">Find a restaurant</h2>
  <p>Search public restaurant details, then review an official booking-page handoff. Oron does not make a reservation.</p>
  {error&&<p role="alert">{error}</p>}
  {!handoff&&<form className="grid gap-3" onSubmit={event=>{event.preventDefault();void search();}}>
   <label>City <input required maxLength={80} disabled={stage!=='search'} value={city} onChange={event=>editSearch(()=>setCity(event.target.value))}/></label>
   <label>Restaurant or cuisine <input required maxLength={120} disabled={stage!=='search'} value={query} onChange={event=>editSearch(()=>setQuery(event.target.value))}/></label>
   <Button type="submit" variant="outline" disabled={stage!=='search'||!city.trim()||!query.trim()}>{stage==='checking'?'Searching…':'Search restaurants'}</Button>
  </form>}
  {results&&!handoff&&<section aria-label="Restaurant search results" className="space-y-2">
   <p role="status">{results.coverage==='complete'?'Public directory coverage is complete for this search.':results.coverage==='limited'?'Public directory coverage is limited. Check the restaurant’s official page before relying on it.':'The public directory could not confirm current coverage.'}</p>
   {results.venues.length===0?<p>No public restaurant matches were returned. Try a different city or search.</p>:<ul className="space-y-2">{results.venues.map(venue=>{const href=validUrl(venue.sourceUrl);return <li key={venue.id} className="rounded-md border p-3"><p><strong>{venue.name}</strong>{venue.area?' · '+venue.area:''}</p><p>{venue.address} · {venue.city}</p><p>{sourceName(venue.source)}</p>{href&&<a href={href} target="_blank" rel="noreferrer">Open public source</a>}<br/><Button type="button" variant="outline" disabled={stage!=='search'} onClick={()=>{serial.current++;controller.current?.abort();setSelected(venue);setAvailability(null);setHandoff(null);setSlot('');setError('');}}>Choose {venue.name}</Button></li>;})}</ul>}
  </section>}
  {selected&&!handoff&&<section aria-label="Check restaurant availability" className="space-y-2 border-t pt-3">
   <h3 className="font-medium">{selected.name}</h3><p>{selected.address} · {selected.timeZone}</p>
   <form className="grid gap-3" onSubmit={event=>{event.preventDefault();void check();}}>
    <label>Date <input type="date" required disabled={stage!=='search'} value={date} onChange={event=>editCheck(()=>setDate(event.target.value))}/></label>
     <label>Party size <input type="number" required min="1" max="100" disabled={stage!=='search'} value={partySize} onChange={event=>editCheck(()=>setPartySize(event.target.value))}/></label>
    <label>Preferred time (optional) <input type="time" disabled={stage!=='search'} value={time} onChange={event=>editCheck(()=>setTime(event.target.value))}/></label>
    <Button type="submit" variant="outline" disabled={stage!=='search'}>{stage==='checking'?'Checking availability…':'Check availability'}</Button>
   </form>
  </section>}
  {availability&&!handoff&&<section aria-label="Restaurant availability" className="space-y-2 border-t pt-3">
   <h3 className="font-medium">Availability for {availability.venue.name}</h3>
   <p role="status">{availability.kind==='direct'?'This restaurant provides a direct official handoff. Availability was not checked.':availability.slots.length?'Observed available times are shown below.':'No matching time was observed. You can still review the official handoff.'}</p>
   {availability.notice&&<p>{availability.notice}</p>}
   <p>Checked <time dateTime={new Date(availability.checkedAt).toISOString()}>{dateTime(availability.checkedAt,availability.venue.timeZone)}</time> · {sourceName(availability.venue.source)}</p>
   {availabilityExpired&&<p role="status">This availability check expired. Check availability again before reviewing the booking page.</p>}
   {availability.kind==='availability'&&availability.slots.length>0&&<label>Observed time <select value={slot} disabled={stage!=='search'} onChange={event=>setSlot(event.target.value)}><option value="">Choose a time</option>{availability.slots.map(item=><option key={item.startTime} value={item.startTime}>{item.time} · {item.service}</option>)}</select></label>}
   <Button type="button" disabled={reviewDisabled} onClick={()=>void review()}>{stage==='reviewing'?'Reviewing handoff…':'Review official booking handoff'}</Button>
  </section>}
  {handoff&&<section aria-label="Restaurant booking handoff" className="space-y-2 border-t pt-3">
   <h3 ref={reviewHeading} tabIndex={-1} className="font-medium">Review official booking handoff</h3>
   <dl><dt>Restaurant</dt><dd>{handoff.venue.name}</dd><dt>Address</dt><dd>{handoff.venue.address}</dd><dt>Party size</dt><dd>{handoff.partySize}</dd><dt>Date</dt><dd>{handoff.date}</dd><dt>Time</dt><dd>{handoff.selectedTime??'Choose on the official page'}</dd><dt>Availability</dt><dd>{handoff.availability==='observed'?'Observed before this review':'Not checked'}</dd></dl>
   <p>Checked <time dateTime={new Date(handoff.checkedAt).toISOString()}>{dateTime(handoff.checkedAt,handoff.venue.timeZone)}</time> · {sourceName(handoff.venue.source)}</p>
   <p>Opening the official page does not make a reservation. Complete any booking directly with the restaurant.</p>
   {handoffExpired?<p role="status">This booking-page review expired. Edit the restaurant details and check availability again.</p>:<><a className="inline-flex" href={handoff.bookingUrl} target="_blank" rel="noreferrer"><Button type="button">Open official booking page</Button></a>
   {canFollowUp&&!followUp&&!followUpSaved&&!followUpOpen&&<Button type="button" variant="outline" onClick={()=>{setFollowUpDate('');setFollowUpTime('');setFollowUpZone(handoff.venue.timeZone);setFollowUpOpen(true);setError('');}}>Plan a private follow-up</Button>}</>}
   {canFollowUp&&followUpOpen&&<form className="grid gap-2" aria-label="Private restaurant follow-up" onSubmit={event=>{event.preventDefault();void reviewFollowUp();}}>
    <h4 className="font-medium">Plan a private follow-up</h4><p>This asks you to check your booking plan. It does not say a reservation was made.</p>
    <label>Date <input required type="date" disabled={followUpBusy} value={followUpDate} onChange={event=>setFollowUpDate(event.target.value)}/></label><label>Time <input required type="time" disabled={followUpBusy} value={followUpTime} onChange={event=>setFollowUpTime(event.target.value)}/></label><label>Time zone <input required disabled={followUpBusy} value={followUpZone} onChange={event=>setFollowUpZone(event.target.value)}/></label>
    <Button type="submit" disabled={followUpBusy}>Review private follow-up</Button><Button type="button" variant="outline" disabled={followUpBusy} onClick={()=>setFollowUpOpen(false)}>Cancel follow-up</Button>
   </form>}
   {canFollowUp&&followUp&&<section aria-label="Review private restaurant follow-up" className="space-y-2"><h4 className="font-medium">Review private follow-up</h4><p>{followUp.title}</p><p>{followUp.date} at {followUp.time} · {followUp.timeZone}</p>{followUpUncertain?<><p role="status">The save response is unclear. Check Your day before trying again.</p><Button type="button" disabled={followUpBusy} variant="outline" onClick={()=>void followUpAction('followUpStatus')}>Check private follow-up</Button></>:<Button type="button" disabled={followUpBusy} onClick={()=>void followUpAction('confirmFollowUp')}>Save private follow-up</Button>}</section>}
   {canFollowUp&&followUpSaved&&<p role="status">{followUpSaved.kind==='follow-up-conflict'?'Your current private follow-up uses a different time.':'Private follow-up saved in Your day.'} {new Date(followUpSaved.reminder.nextDueAt).toLocaleString()}</p>}
   <Button type="button" variant="outline" onClick={()=>{setHandoff(null);setAvailability(null);setSlot('');clearFollowUp();setError('');}}>Edit restaurant details</Button>
  </section>}
 </Card>;
}
