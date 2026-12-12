"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import type {OpenCommitments} from '@/lib/oron/student-open-commitments';

export function parseCommitments(value:unknown):OpenCommitments {
 const result=value as Partial<OpenCommitments>|null;
 if(!result||!['all','person','today','tomorrow','overdue'].includes(result.filter??'')||
    (result.filter==='person'&&(typeof result.person!=='string'||!result.person.trim()))||
    !Array.isArray(result.items)||result.items.length>100||
    result.items.some(item=>!item||typeof item.overdue!=='boolean'||typeof item.person!=='string'||
     [item.id,item.version,item.task,item.date,item.time,item.timeZone].some(field=>typeof field!=='string'||!field.trim())))
   throw new Error('I couldn’t verify your commitments. Ask again to refresh the list.');
 return result as OpenCommitments;
}

export default function OpenCommitmentResults({result,close}:{result:OpenCommitments;close:()=>void}){
 const [limit,setLimit]=useState(5);
 const heading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{heading.current?.focus();},[result]);
 const {items}=result;
 const title=result.filter==='person'?'Open commitments to '+result.person:
  {all:'Unfinished commitments',overdue:'Overdue commitments',today:'Commitments due today',tomorrow:'Commitments due tomorrow'}[result.filter];
 return <section aria-labelledby="open-commitment-heading" className="space-y-3 rounded-xl border p-4">
  <div className="flex items-start justify-between gap-3">
   <h3 id="open-commitment-heading" ref={heading} tabIndex={-1} className="break-words font-semibold">{title} ({items.length})</h3>
   <Button type="button" variant="outline" onClick={close}>Close list</Button>
  </div>
  <p className="text-sm text-muted-foreground">{items.length?'From Your day, earliest deadline first.':'No matching open commitments in Your day.'} {result.filter==='person'&&!items.length?'Try the full name saved on the task. ':''}{result.filter==='today'||result.filter==='tomorrow'?'Matched in your device time zone. Dates below use the saved time zone. ':''}This list stays out of chat history.</p>
  {items.length>0&&<ol className="divide-y">
   {items.slice(0,limit).map(item=><li key={item.id} className="space-y-2 py-3">
    <p className="break-words font-medium">{item.task}</p>
    <p className="break-words text-sm">{item.person&&item.person+' · '}{item.overdue&&<strong>Overdue · </strong>}{item.date} at {item.time} {item.timeZone}</p>
    <Button type="button" variant="outline" aria-label={['Open in Your day: '+item.task,item.person,item.date,item.time,item.timeZone].filter(Boolean).join(', ')} onClick={()=>{
      window.dispatchEvent(new CustomEvent('oron-open-commitment',{detail:{id:item.id,version:item.version}}));
    }}>Open in Your day</Button>
   </li>)}
  </ol>}
  {items.length>limit&&<Button type="button" variant="outline" onClick={()=>setLimit(n=>n+5)}>Show {Math.min(5,items.length-limit)} more</Button>}
 </section>;
}
