"use client";

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Button} from '@/components/ui/button';

type Plan={title:string;start:number;end:number;agreed:boolean;format?:'online'|'in-person';place?:string};
type Task={title:string;status:'open'|'done';assignee:'you'|'owner'|'member'|'unassigned'};
type Result={revision:string;kind:'answer'|'no-match';plan:Plan|null;tasks:Task[]};

function validResult(value:unknown,revision:string):value is Result{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>,plan=row.plan;
 if(row.revision!==revision||!['answer','no-match'].includes(String(row.kind))||!Array.isArray(row.tasks))return false;
 if(plan!==null&&(!plan||typeof plan!=='object'||Array.isArray(plan)))return false;
 if(plan){
  const item=plan as Record<string,unknown>;
  if(typeof item.title!=='string'||!Number.isSafeInteger(item.start)||!Number.isSafeInteger(item.end)||Number(item.end)<=Number(item.start)||typeof item.agreed!=='boolean'||item.format!==undefined&&!['online','in-person'].includes(String(item.format))||item.place!==undefined&&typeof item.place!=='string')return false;
 }
 if(!row.tasks.every(task=>!!task&&typeof task==='object'&&!Array.isArray(task)&&typeof task.title==='string'&&['open','done'].includes(String((task as Record<string,unknown>).status))&&['you','owner','member','unassigned'].includes(String((task as Record<string,unknown>).assignee))))return false;
 return row.kind==='answer'?!!plan||row.tasks.length>0:plan===null&&row.tasks.length===0;
}

function planTime(start:number,end:number){
 const format=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
 return `${format.format(new Date(start))} – ${format.format(new Date(end))}`;
}

export default function GroupQuestionPanel({groupId,revision}:{groupId:string;revision:string}){
 const [question,setQuestion]=useState(''),[result,setResult]=useState<Result|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const requestId=useRef(0),controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>{requestId.current++;controller.current?.abort();},[]);
 async function ask(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy)return;
  const text=question.trim();if(!text)return;
  const id=++requestId.current,abort=new AbortController();controller.current?.abort();controller.current=abort;
  setResult(null);setError('');setBusy(true);
  try{
   const response=await fetch(`/api/group-coordination/${encodeURIComponent(groupId)}/ask`,{method:'POST',cache:'no-store',signal:abort.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({revision,question:text})});
   const data:unknown=await response.json().catch(()=>null);
   if(!response.ok){const message=data&&typeof data==='object'&&'error' in data&&typeof data.error==='string'?data.error:'The group could not answer this question.';throw Error(message);}
   if(id!==requestId.current||abort.signal.aborted)return;
   if(!validResult(data,revision))throw Error('The answer did not match this group version. Refresh the group and try again.');
   setResult(data);
  }catch(cause){
   if(id===requestId.current&&!abort.signal.aborted)setError(cause instanceof Error?cause.message:'The group could not answer this question.');
  }finally{
   if(id===requestId.current){controller.current=null;setBusy(false);}
  }
 }
 function cancel(){requestId.current++;controller.current?.abort();controller.current=null;setBusy(false);setResult(null);setError('');}
 return <section className="space-y-3" aria-labelledby="group-question-title">
  <h2 id="group-question-title" className="text-lg font-semibold">Ask this group</h2>
  <p id="group-question-scope" className="text-sm">Uses this group’s shared plan and tasks. Only you see the answer.</p>
  <form className="space-y-2" onSubmit={event=>void ask(event)}>
   <label className="block text-sm font-medium" htmlFor="group-question">Your question</label>
   <textarea id="group-question" className="min-w-0 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" rows={3} maxLength={400} value={question} aria-describedby="group-question-scope" disabled={busy} onChange={event=>{setQuestion(event.target.value);setResult(null);setError('');}} />
   <div className="flex flex-wrap gap-2">
    <Button type="submit" disabled={busy||!question.trim()}>{busy?'Asking privately…':'Ask privately'}</Button>
    {busy&&<Button type="button" variant="outline" onClick={cancel}>Cancel request</Button>}
   </div>
  </form>
  {busy&&<p role="status" aria-live="polite">Checking this group’s shared plan and tasks…</p>}
  {error&&<p role="alert">{error}</p>}
  {result&&<section aria-label="Private group answer" aria-live="polite" className="space-y-2">
   <h3 className="font-medium">{result.kind==='no-match'?'No matching group information':'Found in this group'}</h3>
   {result.kind==='no-match'?<p className="text-sm">I couldn’t find an answer in this group’s shared plan or tasks.</p>:<>
    {result.plan&&<div><h4 className="font-medium">Group plan</h4><p>{result.plan.title} · {planTime(result.plan.start,result.plan.end)} · {result.plan.agreed?'Agreed':'Not yet agreed'}{result.plan.format?' · '+(result.plan.format==='online'?'Online':'In person'):''}{result.plan.place?' · '+result.plan.place:''}</p></div>}
    {result.tasks.length>0&&<div><h4 className="font-medium">Shared tasks</h4><ul className="list-inside list-disc">{result.tasks.map((task,index)=><li key={`${task.title}-${index}`}>{task.title} · {task.status==='done'?'Done':'Open'} · {task.assignee==='you'?'Assigned to you':task.assignee==='unassigned'?'Unassigned':task.assignee==='owner'?'Assigned to the group owner':'Assigned to a group member'}</li>)}</ul></div>}
   </>}
  </section>}
 </section>;
}
