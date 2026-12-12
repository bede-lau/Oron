"use client";

import {useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {londonCheckTime as londonTime,verifiedTfLSource,type TfLSelection} from './student-read-request';
import {TfLChoices,TfLPanel,useTfLSearch} from './student-tfl-selection';

const searchPolicy={endpoint:'/api/student-workspace/cycle-hire',fallback:'TfL cycle hire could not be checked. Try again.',field:'docks',invalidList:'TfL returned an invalid dock list. Search again.',exclusive:true,strictList:true} as const;
const panelCopy={id:'student-cycle-hire-title',title:'London cycle hire',description:'Search for a location, choose a dock, then check bikes and empty spaces. TfL updates may lag behind this check.',label:'London location or landmark',placeholder:'For example, Waterloo',submit:'Find cycle hire docks',reset:'Start a new location search'};
type Dock=TfLSelection;
type Availability={state:'reported'|'closed';name:string;bikes?:number;freeDocks?:number;reportedAt:number;checkedAt:number;source:string};
function timestamp(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>0;}
const validSource=(value:string)=>verifiedTfLSource(value,/^\/BikePoint\/BikePoints_\d{1,6}$/);

export default function StudentCycleHire(){
 const [selected,setSelected]=useState<Dock|null>(null),[availability,setAvailability]=useState<Availability|null>(null);
 const selectedToken=useRef<string|null>(null);
 const read=useTfLSearch<'availability'>(searchPolicy,()=>{selectedToken.current=null;setSelected(null);setAvailability(null);});
 const {choices:docks,checkedAt:searchCheckedAt,busy,error,setError,cancel,run,inFlight,generation}=read;
 async function chooseDock(dock:Dock){
  if(inFlight())return;
  selectedToken.current=dock.token;setSelected(dock);setAvailability(null);setError('');
  const pending=run<Availability>('availability',{operation:'availability',token:dock.token}),id=generation(),response=await pending;
  if(!response||generation()!==id||selectedToken.current!==dock.token)return;
  const source=typeof response.source==='string'?validSource(response.source):null;
  const validCounts=Number.isSafeInteger(response.bikes)&&Number(response.bikes)>=0&&Number.isSafeInteger(response.freeDocks)&&Number(response.freeDocks)>=0;
  if(!['reported','closed'].includes(response.state)||response.name!==dock.name||!timestamp(response.reportedAt)||!timestamp(response.checkedAt)||response.reportedAt>response.checkedAt+30_000||!source||(response.state==='reported'&&!validCounts)){
   setError('TfL returned invalid cycle dock availability. Check this dock again.');return;
  }
  setAvailability({...response,source});
 }
 return <TfLPanel copy={panelCopy} read={read} showReset={docks.length>0||!!selected}
  retry={selected&&<Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseDock(selected)}>Retry this dock</Button>}>
   {docks.length>0&&!selected&&<TfLChoices region="Cycle hire docks" heading="Choose a dock" choices={docks} disabled={!!busy} choose={chooseDock}
    beforeList={searchCheckedAt!==null&&<p>Dock list checked {londonTime(searchCheckedAt)} London time.</p>}/>}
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
 </TfLPanel>;
}
