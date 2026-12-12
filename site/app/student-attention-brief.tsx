"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import type {AttentionBrief} from '@/lib/oron/student-attention-brief';

const invalid=()=>new Error('I couldn’t verify this brief. Ask again for a fresh one.');
const validText=(x:unknown)=>typeof x==='string'&&!!x.trim();
const instant=(x:unknown)=>typeof x==='number'&&Number.isFinite(new Date(x).valueOf());
const timed=(item:{title:string;time:string})=>item&&validText(item.title)&&validText(item.time);
const validState=(value:{state:string})=>value&&['not-requested','not-enabled','unavailable','disconnected','checked'].includes(value.state);

export function parseAttentionBrief(input:unknown):AttentionBrief{
 const brief=input as AttentionBrief;
 if(!brief||!['today','tomorrow'].includes(brief.day)||!validText(brief.timeZone)||!validText(brief.date)||
    !instant(brief.checkedAt)||!Array.isArray(brief.items)||!Array.isArray(brief.overdue)||
    !brief.items.every(item=>timed(item)&&validText(item.kind))||
    !brief.overdue.every(item=>item&&[item.task,item.date,item.time,item.timeZone].every(validText)))throw invalid();
 try{new Intl.DateTimeFormat('en-GB',{timeZone:brief.timeZone});}catch{throw invalid();}
 const {googleCalendar:cal,gmail}=brief;
 if(!validState(cal)||!validState(gmail))throw invalid();
 if(cal.state==='checked'&&(!instant(cal.checkedAt)||typeof cal.partial!=='boolean'||!Array.isArray(cal.events)||cal.events.length>50||!cal.events.every(timed)))throw invalid();
 if(gmail.state==='checked'&&(!instant(gmail.checkedAt)||typeof gmail.partial!=='boolean'||!Array.isArray(gmail.headers)||gmail.headers.length>3||
    !gmail.headers.every(row=>row&&[row.subject,row.from,row.received].every(validText)&&Number.isFinite(Date.parse(row.received)))))throw invalid();
 return brief;
}

function order(time:string){
 if(time==='All day')return -2;
 if(time==='Ongoing')return -1;
 return /^\d\d:\d\d/.test(time)?Number(time.slice(0,2))*60+Number(time.slice(3,5)):1440;
}

function sourceStatus(name:string,state:string){
 if(state==='not-enabled')return name+' isn’t enabled for this workspace.';
 if(state==='disconnected')return name+' isn’t connected.';
 if(state==='unavailable')return name+' couldn’t be checked. Try again in a moment.';
 return name+' hasn’t been checked.';
}

export default function StudentAttentionBrief({brief,refresh,close}:{brief:AttentionBrief;refresh:(calendar:boolean,gmail:boolean)=>void;close:()=>void}){
 const heading=useRef<HTMLHeadingElement>(null);
 const [limit,setLimit]=useState(6);
 const [overdueLimit,setOverdueLimit]=useState(3);
 useEffect(()=>{heading.current?.focus();},[]);
 const {googleCalendar:cal,gmail,day,date,timeZone,overdue}=brief;
 const stamp=(value:number)=>new Intl.DateTimeFormat('en-GB',{timeZone,timeStyle:'short',dateStyle:'medium'}).format(value);
 const events=cal.state==='checked'?cal.events.map(event=>({...event,kind:'Google Calendar'})):[];
 const timeline=[...brief.items,...events].sort((a,b)=>order(a.time)-order(b.time));
 const showGoogle=cal.state==='checked',showMail=gmail.state==='checked';
 const readLabel=showGoogle&&showMail?'Refresh Calendar and Inbox':showGoogle?'Refresh Google Calendar':showMail?'Refresh Gmail headers':'Refresh workspace';
 return <section aria-label="Your private brief" className="min-w-0 space-y-4 rounded-xl border p-4 text-sm">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <h3 ref={heading} tabIndex={-1} className="font-semibold text-base">{day==='today'?'Today':'Tomorrow'} · {date}</h3>
   <Button type="button" variant="ghost" onClick={close}>Close brief</Button>
  </div>
  <p className="text-muted-foreground">{timeZone} · Workspace checked {stamp(brief.checkedAt)}. This brief stays out of chat history.</p>
  {overdue.length>0&&<section aria-label="Overdue commitments" className="space-y-1">
   <h4 className="font-medium">Still overdue · {overdue.length}</h4>
   <ul className="space-y-2">{overdue.slice(0,overdueLimit).map((item,index)=><li className="break-words" key={index}>
    <bdi>{item.task}</bdi><span className="block text-muted-foreground">Due {item.date} at {item.time} {item.timeZone}</span>
   </li>)}</ul>
   {overdue.length>overdueLimit&&<Button type="button" variant="outline" onClick={()=>setOverdueLimit(n=>n+5)}>Show more overdue tasks</Button>}
  </section>}
  <div className="space-y-2">
   <h4 className="font-medium">Schedule</h4>
   {timeline.length?<ol className="divide-y">{timeline.slice(0,limit).map((item,index)=>
    <li key={index} className="flex gap-3 py-2">
     <span className="w-16 shrink-0 tabular-nums">{item.time}</span>
     <div className="min-w-0 break-words"><bdi>{item.title}</bdi><span className="block text-xs text-muted-foreground">{item.kind}</span></div>
    </li>)}</ol>:<p>No entries in the sources checked for this day.</p>}
   {timeline.length>limit&&<Button type="button" variant="outline" onClick={()=>setLimit(n=>n+6)}>Show more events</Button>}
   <p className="text-muted-foreground">{cal.state==='checked'?
    'Primary Google Calendar checked '+stamp(cal.checkedAt)+(cal.partial?'. Only part of the day was returned.':'.'):
    sourceStatus('Google Calendar',cal.state)}</p>
   {cal.state==='disconnected'&&<a className="underline" href="#student-google-calendar">Manage Calendar connection</a>}
  </div>
  <div className="space-y-2">
   <h4 className="font-medium">Recent Inbox · up to 3 headers</h4>
   {gmail.state==='checked'?<>
    <p className="text-muted-foreground">Gmail checked {stamp(gmail.checkedAt)}. These are recent messages, regardless of the selected day.{gmail.partial?' More messages may exist.':''}</p>
    {gmail.headers.length?<ul className="space-y-3">{gmail.headers.map((header,index)=>
     <li key={index} className="break-words">
      <bdi className="font-medium">{header.subject}</bdi>
      <span className="block text-muted-foreground"><bdi>{header.from}</bdi> · {stamp(Date.parse(header.received))}</span>
     </li>)}</ul>:<p>No recent headers returned.</p>}
   </>:<p className="text-muted-foreground">{sourceStatus('Gmail',gmail.state)}</p>}
   {gmail.state==='disconnected'&&<a className="underline" href="#student-gmail">Manage Gmail connection</a>}
  </div>
  <div className="flex flex-wrap gap-2">
   {!showGoogle&&cal.state!=='not-enabled'&&cal.state!=='disconnected'&&<Button type="button" variant="outline" onClick={()=>refresh(true,showMail)}>{showMail?'Check Calendar and refresh Inbox':'Check Google Calendar'}</Button>}
   {!showMail&&gmail.state!=='not-enabled'&&gmail.state!=='disconnected'&&<Button type="button" variant="outline" onClick={()=>refresh(showGoogle,true)}>{showGoogle?'Refresh Calendar and check Inbox':'Check Gmail headers'}</Button>}
   <Button type="button" variant="outline" onClick={()=>refresh(showGoogle,showMail)}>{readLabel}</Button>
  </div>
 </section>;
}
