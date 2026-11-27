"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {addLocalDays,localDateTime} from '@/lib/oron/schedule-time';
import {directLines,timetableLines,timetablePlanner,timetableStations,type TimetableLine,type TimetableResult} from '@/lib/oron/tube-timetable-menu';
import {request} from './oron-shared';

export default function StudentTubeTimetable(){
  const [from,setFrom]=useState(''),[to,setTo]=useState(''),[line,setLine]=useState<TimetableLine|''>('');
  const [date,setDate]=useState(''),[time,setTime]=useState(''),[when,setWhen]=useState('depart');
  const [reply,setReply]=useState<TimetableResult|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const lines=directLines(from,to);
  function reset(){
    active.current?.abort();active.current=null;setReply(null);setError('');setBusy(false);
  }
  async function lookup(){
    if(!line||busy)return;
    reset();const controller=new AbortController();active.current=controller;setBusy(true);
    try{
      const result=await request<TimetableResult>('/api/student-workspace/tube-timetable',{method:'POST',signal:controller.signal,
        body:JSON.stringify({from,to,line,date,time,when,consent:true})});
      if(!controller.signal.aborted)setReply(result);
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'The timetable could not be checked.');}
    finally{if(active.current===controller){active.current=null;setBusy(false);}}
  }
  const stationOptions=Object.entries(timetableStations).sort((a,b)=>a[1].localeCompare(b[1])).map(([id,name])=><option key={id} value={id}>{name} Underground</option>);
  return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="student-tube-title">
    <h2 id="student-tube-title" className="text-lg font-semibold">Direct Tube timetable</h2>
    <p>Check a scheduled journey between selected central London stations on the Bakerloo or Jubilee line.</p>
    <form className="grid gap-3" onChange={reset} onSubmit={e=>{e.preventDefault();void lookup();}}>
      <label>From station <select required value={from} onChange={e=>{setFrom(e.target.value);setLine('');}}><option value="">Choose station</option>{stationOptions}</select></label>
      <label>To station <select required value={to} onChange={e=>{setTo(e.target.value);setLine('');}}><option value="">Choose station</option>{stationOptions}</select></label>
      <label>Tube line <select required value={line} onChange={e=>setLine(e.target.value as TimetableLine)}><option value="">Choose line</option>{lines.map(id=><option value={id} key={id}>{timetableLines[id]}</option>)}</select></label>
      {from&&to&&!lines.length&&<p role="status">{from===to?'Choose two different stations.':'This station pair has no direct route on the listed lines.'}</p>}
      <label>Travel date in London <input type="date" required onFocus={e=>{
        const today=localDateTime(Date.now(),'Europe/London').date;
        e.currentTarget.min=today;e.currentTarget.max=addLocalDays(today,7);
      }} value={date} onChange={e=>setDate(e.target.value)}/></label>
      <label>Time constraint <select value={when} onChange={e=>setWhen(e.target.value)}><option value="depart">Depart at or after</option><option value="arrive">Arrive by</option></select></label>
      <label>London time (05:00 to 23:00) <input type="time" required min="05:00" max="23:00" value={time} onChange={e=>setTime(e.target.value)}/></label>
      <p>Checking sends the selected line and station IDs to TfL. Your selection stays out of your workspace history.</p>
      <Button type="submit" disabled={!line||!date||!time||busy}>{busy?'Checking timetable…':'Check TfL timetable'}</Button>
    </form>
    {error&&<p role="alert">{error}</p>}
    <div aria-live="polite" aria-atomic="true">{reply&&<section aria-label="Tube timetable result" className="space-y-2">
      <h3>{timetableStations[reply.from]} to {timetableStations[reply.to]} · {timetableLines[reply.line]}</h3>
      <p>{reply.date} · London time{reply.pattern?' · '+reply.pattern:''}</p>
      <p>{reply.message}</p>
      {reply.rows.length>0&&<ul>{reply.rows.map(row=><li key={row.depart+row.arrive}>Depart {row.depart} · Arrive {row.arrive}</li>)}</ul>}
      <p>{reply.source?'TfL data checked':'Request checked'} {new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(reply.checkedAt)} London time{reply.source&&<> · <a href={reply.source} rel="noreferrer">TfL timetable data</a> · Powered by TfL Open Data</>}</p>
    </section>}</div>
    <a href={timetablePlanner} rel="noreferrer">TfL Journey Planner for transfers, fares and service changes</a>
  </Card>;
}
