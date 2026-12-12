"use client";

import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {londonCheckTime as formatChecked,londonTime as formatTime,readTimestamp as checkedAt,validTfLSelection,verifiedTfLSource,type TfLSelection} from './student-read-request';
import {TfLChoiceList,TfLChoices,TfLPanel,useTfLSearch} from './student-tfl-selection';

const searchPolicy={endpoint:'/api/student-workspace/bus-arrivals',fallback:'TfL could not check this location. Try again.',field:'places',invalidList:'TfL returned an invalid location list. Try the search again.'} as const;
const panelCopy={id:'student-bus-arrivals-title',title:'London bus departures',description:'Choose a location, then your boarding stop and direction, to check the next buses.',label:'London location or landmark',placeholder:"For example, King's Cross",submit:'Find nearby bus stops',reset:'Start a new location search'};
type Place=TfLSelection;
type Stop={name:string;indicator:string;towards:string;token:string};
type Arrival={route:string;destination:string;expectedAt:number};
type ArrivalResult={stop:{name:string;indicator:string;towards:string};arrivals:Arrival[];checkedAt:number;source:string};
type StopResult={stops:Stop[];checkedAt:number};
function validStop(value:unknown):value is Stop{
 return validTfLSelection(value)&&'indicator' in value&&typeof value.indicator==='string'&&'towards' in value&&typeof value.towards==='string';
}
const sourceUrl=(value:string)=>verifiedTfLSource(value,/^\/StopPoint\/[A-Z0-9]{5,16}\/Arrivals$/);

export default function StudentBusArrivals(){
 const [place,setPlace]=useState<Place|null>(null),[stops,setStops]=useState<Stop[]>([]),[stop,setStop]=useState<Stop|null>(null),[result,setResult]=useState<ArrivalResult|null>(null);
 const read=useTfLSearch<'stops'|'arrivals'>(searchPolicy,()=>{setPlace(null);setStops([]);setStop(null);setResult(null);});
 const {query,choices:places,checkedAt:searchedAt,busy,error,setError,cancel,run}=read;
 async function choosePlace(value:Place){
  setPlace(value);setStops([]);setStop(null);setResult(null);
  const response=await run<StopResult>('stops',{operation:'stopOptions',token:value.token});
  if(!response)return;
  if(!Array.isArray(response.stops)||!checkedAt(response.checkedAt)||response.stops.some(item=>!validStop(item))){setError('TfL returned an invalid bus stop list. Search again.');return;}
  setStops(response.stops.slice(0,32));
 }
 async function chooseStop(value:Stop){
  setStop(value);setResult(null);
  const response=await run<ArrivalResult>('arrivals',{operation:'arrivals',token:value.token});
  if(!response)return;
  if(!response.stop||typeof response.stop.name!=='string'||typeof response.stop.indicator!=='string'||typeof response.stop.towards!=='string'||!Array.isArray(response.arrivals)||response.arrivals.length>6||!checkedAt(response.checkedAt)||!response.arrivals.every(row=>row&&typeof row.route==='string'&&typeof row.destination==='string'&&checkedAt(row.expectedAt))||!sourceUrl(response.source)){
   setError('TfL returned an invalid arrivals result. Check this stop again.');return;
  }
  setResult({...response,arrivals:response.arrivals.slice(0,6)});
 }
 function chooseAnotherStop(){cancel();setStop(null);setResult(null);setError('');}
 const stopsBusy=busy==='stops';
 return <TfLPanel copy={panelCopy} read={read} showReset={!!place||places.length>0}
  retry={stop&&<Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStop(stop)}>Retry this stop</Button>}>
   {places.length>0&&!place&&<TfLChoices region="London locations" heading="Choose a location" choices={places} disabled={!!busy} choose={choosePlace}/>}
   {busy!=='search'&&query.trim().length>=2&&!place&&places.length===0&&!error&&searchedAt!==null&&<p>No London locations matched. Try a nearby road, station or landmark.</p>}
   {place&&<section aria-label="Choose a boarding stop" className="space-y-2"><h3 className="font-medium">Boarding stop near {place.name}</h3>
    {stopsBusy?<p>Finding boarding stops…</p>:stops.length===0&&!error?<p>TfL did not list individual bus stops here. Search for a nearby street or landmark.</p>:null}
    {stops.length>0&&!stop&&<TfLChoiceList choices={stops} disabled={!!busy} choose={chooseStop}
     label={item=><>{item.name}{item.indicator?` · ${item.indicator}`:''}{item.towards?` · towards ${item.towards}`:''}</>}/>}
    {error&&!stop&&<Button type="button" variant="outline" disabled={!!busy} onClick={()=>void choosePlace(place)}>Retry nearby stops</Button>}
   </section>}
   {busy==='arrivals'&&<p role="status">Checking upcoming buses…</p>}
   {result&&stop&&<section aria-label="Upcoming bus arrivals" className="space-y-2">
    <h3 className="font-medium">{result.stop.name}{result.stop.indicator?` · ${result.stop.indicator}`:''}</h3>
    {result.stop.towards&&<p>Direction: towards {result.stop.towards}</p>}
    {result.arrivals.length>0?<ol className="grid gap-2">{result.arrivals.map((item,index)=><li key={`${item.route}-${item.expectedAt}-${index}`} className="rounded-md border p-3"><span className="font-semibold">{item.route}</span> to {item.destination} · <time dateTime={new Date(item.expectedAt).toISOString()}>{formatTime(item.expectedAt)}</time> London time</li>)}</ol>:<p>No upcoming bus predictions are available for this stop right now. Check again in a moment.</p>}
    <p>Checked {formatChecked(result.checkedAt)} London time · <a href={sourceUrl(result.source)??undefined} target="_blank" rel="noreferrer">TfL arrivals data</a> · Powered by TfL Open Data.</p>
    <Button type="button" variant="outline" disabled={!!busy} onClick={()=>void chooseStop(stop)}>Check this stop again</Button>
    <Button type="button" variant="outline" disabled={!!busy} onClick={chooseAnotherStop}>Choose another boarding stop</Button>
   </section>}
 </TfLPanel>;
}
