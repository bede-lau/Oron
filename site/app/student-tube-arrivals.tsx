"use client";

import {useLayoutEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {londonCheckTime as formatChecked,londonTime as formatTime,readTimestamp as timestamp,verifiedTfLSource,type TfLSelection} from './student-read-request';
import {TfLChoices,TfLPanel,useTfLSearch} from './student-tfl-selection';

const searchPolicy={endpoint:'/api/student-workspace/tube-arrivals',fallback:'TfL could not check this station. Try again.',field:'stations',invalidList:'TfL returned an invalid station list. Search again.'} as const;
const panelCopy={id:'student-tube-arrivals-title',title:'London Tube arrivals',description:'Choose a station to check the next trains.',label:'London Underground station',placeholder:'For example, Bank',submit:'Find Tube stations',reset:'Start a new station search'};
type Station=TfLSelection;
type Arrival={line:string;destination:string;platform:string|null;expectedAt:number;reportedAt:number};
type ArrivalResult={station:{name:string};arrivals:Arrival[];checkedAt:number;source:string};

function validArrival(value:unknown):value is Arrival{
 return !!value&&typeof value==='object'&&typeof (value as Arrival).line==='string'&&!!(value as Arrival).line.trim()&&typeof (value as Arrival).destination==='string'&&!!(value as Arrival).destination.trim()&&((value as Arrival).platform===null||typeof (value as Arrival).platform==='string')&&timestamp((value as Arrival).expectedAt)&&timestamp((value as Arrival).reportedAt);
}
const sourceUrl=(value:unknown)=>verifiedTfLSource(value,/^\/StopPoint\/940GZZLU[A-Z0-9]{3,8}\/Arrivals$/);

export default function StudentTubeArrivals(){
 const [station,setStation]=useState<Station|null>(null),[result,setResult]=useState<ArrivalResult|null>(null);
 const read=useTfLSearch<'arrivals'>(searchPolicy,()=>{setStation(null);setResult(null);});
 const {query,choices:stations,checkedAt,busy,error,setError,run}=read;
 const resultFocus=useRef(false),resultHeading=useRef<HTMLHeadingElement>(null);
 useLayoutEffect(()=>{if(result&&resultFocus.current&&document.activeElement===document.body){resultHeading.current?.focus();}resultFocus.current=false;},[result]);
 async function chooseStation(value:Station){
  setStation(value);setResult(null);
  const response=await run<ArrivalResult>('arrivals',{operation:'arrivals',token:value.token});
  if(!response)return;
  if(!response.station||response.station.name!==value.name||!Array.isArray(response.arrivals)||response.arrivals.length>6||!timestamp(response.checkedAt)||!response.arrivals.every(validArrival)||!sourceUrl(response.source)){
   setError('TfL returned an invalid arrivals result. Check this station again.');return;
  }
  resultFocus.current=true;setResult({...response,arrivals:response.arrivals.slice(0,6)});
 }
 return <TfLPanel copy={panelCopy} read={read} showReset={!!station||stations.length>0}
  retry={station&&<Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStation(station)}>Retry this station</Button>}>
   {stations.length>0&&!station&&<TfLChoices region="London Underground stations" heading="Choose a station" choices={stations} disabled={!!busy} choose={chooseStation}/>}
   {busy!=='search'&&query.trim().length>=2&&!station&&stations.length===0&&!error&&checkedAt!==null&&<p>No Tube stations matched. Try a nearby station name.</p>}
   {busy==='arrivals'&&<p role="status">Checking upcoming Tube trains…</p>}
   {result&&station&&<section aria-label="Upcoming Tube arrivals" className="space-y-2">
    <h3 ref={resultHeading} tabIndex={-1} className="font-medium">{result.station.name}</h3>
    {result.arrivals.length>0?<ol className="grid gap-2">{result.arrivals.map((item,index)=><li key={`${item.line}-${item.destination}-${item.expectedAt}-${index}`} className="rounded-md border p-3"><span className="font-semibold">{item.line}</span> to {item.destination}{item.platform?` · ${item.platform}`:''} · <time dateTime={new Date(item.expectedAt).toISOString()}>{formatTime(item.expectedAt)}</time> London time <span className="text-sm">(reported {formatTime(item.reportedAt)} London time)</span></li>)}</ol>:<p>No upcoming Tube predictions are available for this station right now. Check again in a moment.</p>}
    <p>Checked {formatChecked(result.checkedAt)} London time · <a href={sourceUrl(result.source)??undefined} target="_blank" rel="noreferrer">TfL arrivals data</a> · Powered by TfL Open Data.</p>
    <Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStation(station)}>Check this station again</Button>
   </section>}
 </TfLPanel>;
}
