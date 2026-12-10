"use client";

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Button} from '@/components/ui/button';

type Plan={title:string;start:number;end:number;agreed:boolean;format?:'online'|'in-person';place?:string};
type Task={title:string;status:'open'|'done';assignee:'you'|'owner'|'member'|'unassigned'};
export type GroupAnswerFactsValue={plan:Plan|null;tasks:Task[]};
type Result={revision:string;kind:'answer'|'no-match';plan:Plan|null;tasks:Task[];shareToken?:string};

export function validGroupAnswerFacts(value:unknown):value is GroupAnswerFactsValue{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>,plan=row.plan;
 if(!Array.isArray(row.tasks))return false;
 if(plan!==null&&(!plan||typeof plan!=='object'||Array.isArray(plan)))return false;
 if(plan){
  const item=plan as Record<string,unknown>;
  if(typeof item.title!=='string'||!Number.isSafeInteger(item.start)||!Number.isSafeInteger(item.end)||Number(item.end)<=Number(item.start)||typeof item.agreed!=='boolean'||item.format!==undefined&&!['online','in-person'].includes(String(item.format))||item.place!==undefined&&typeof item.place!=='string')return false;
 }
 if(!row.tasks.every(task=>!!task&&typeof task==='object'&&!Array.isArray(task)&&typeof task.title==='string'&&['open','done'].includes(String((task as Record<string,unknown>).status))&&['you','owner','member','unassigned'].includes(String((task as Record<string,unknown>).assignee))))return false;
 return true;
}
function validResult(value:unknown,revision:string):value is Result{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>;
 if(row.shareToken!==undefined&&(typeof row.shareToken!=='string'||row.shareToken.length<1||row.shareToken.length>4096))return false;
 const kind=row.kind;
 if(row.revision!==revision||(kind!=='answer'&&kind!=='no-match')||!validGroupAnswerFacts(row))return false;
 return kind==='answer'?!!row.plan||row.tasks.length>0:row.plan===null&&row.tasks.length===0;
}

function planTime(start:number,end:number){
 const format=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
 return `${format.format(new Date(start))} – ${format.format(new Date(end))}`;
}
export function GroupAnswerFacts({plan,tasks}:GroupAnswerFactsValue){return <>
 {plan&&<div><h4 className="font-medium">Group plan</h4><p>{plan.title} · {planTime(plan.start,plan.end)} · {plan.agreed?'Agreed':'Not yet agreed'}{plan.format?' · '+(plan.format==='online'?'Online':'In person'):''}{plan.place?' · '+plan.place:''}</p></div>}
 {tasks.length>0&&<div><h4 className="font-medium">Shared tasks</h4><ul className="list-inside list-disc">{tasks.map((task,index)=><li key={`${task.title}-${index}`}>{task.title} · {task.status==='done'?'Done':'Open'} · {task.assignee==='you'?'Assigned to you':task.assignee==='unassigned'?'Unassigned':task.assignee==='owner'?'Assigned to the group owner':'Assigned to a group member'}</li>)}</ul></div>}
</>;}

export default function GroupQuestionPanel({groupId,revision,onShared,hasSharedAnswer}:{groupId:string;revision:string;onShared:()=>Promise<void>;hasSharedAnswer:boolean}){
 const [question,setQuestion]=useState(''),[result,setResult]=useState<Result|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[sharing,setSharing]=useState(false),[shareBusy,setShareBusy]=useState(false),[shareError,setShareError]=useState('');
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
   setResult(data);setSharing(false);setShareError('');
  }catch(cause){
   if(id===requestId.current&&!abort.signal.aborted)setError(cause instanceof Error?cause.message:'The group could not answer this question.');
  }finally{
   if(id===requestId.current){controller.current=null;setBusy(false);}
  }
 }
 function cancel(){requestId.current++;controller.current?.abort();controller.current=null;setBusy(false);setResult(null);setError('');setSharing(false);setShareError('');}
 async function confirmShare(){
  if(!result?.shareToken||shareBusy)return;
  setShareBusy(true);setShareError('');
  try{
   const response=await fetch(`/api/group-coordination/${encodeURIComponent(groupId)}/share-answer`,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:result.shareToken,approved:true})});
   const data:unknown=await response.json().catch(()=>null);
   if(!response.ok){const message=data&&typeof data==='object'&&'error' in data&&typeof data.error==='string'?data.error:'The group answer could not be shared.';throw Error(message);}
   if(!data||typeof data!=='object'||Array.isArray(data)||typeof (data as Record<string,unknown>).id!=='string'||typeof (data as Record<string,unknown>).revision!=='string')throw Error('The group changed before sharing. Refresh the group and ask again.');
   setSharing(false);setResult(null);
   await onShared();
  }catch(cause){setShareError(cause instanceof Error?cause.message:'The group answer could not be shared.');}
  finally{setShareBusy(false);}
 }
 return <section className="space-y-3" aria-labelledby="group-question-title">
  <h2 id="group-question-title" className="text-lg font-semibold">Ask this group</h2>
  <p id="group-question-scope" className="text-sm">Uses this group’s shared plan and tasks. Only you see the answer.</p>
  <form className="space-y-2" onSubmit={event=>void ask(event)}>
   <label className="block text-sm font-medium" htmlFor="group-question">Your question</label>
   <textarea id="group-question" className="min-w-0 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" rows={3} maxLength={400} value={question} aria-describedby="group-question-scope" disabled={busy||shareBusy} onChange={event=>{setQuestion(event.target.value);setResult(null);setError('');setSharing(false);setShareError('');}} />
   <div className="flex flex-wrap gap-2">
    <Button type="submit" disabled={busy||shareBusy||!question.trim()}>{busy?'Asking privately…':'Ask privately'}</Button>
    {busy&&<Button type="button" variant="outline" onClick={cancel}>Cancel request</Button>}
   </div>
  </form>
  {busy&&<p role="status" aria-live="polite">Checking this group’s shared plan and tasks…</p>}
  {error&&<p role="alert">{error}</p>}
  {result&&<section aria-label="Private group answer" aria-live="polite" className="space-y-2">
   <h3 className="font-medium">{result.kind==='no-match'?'No matching group information':'Found in this group'}</h3>
   {result.kind==='no-match'?<p className="text-sm">I couldn’t find an answer in this group’s shared plan or tasks.</p>:<>
    <GroupAnswerFacts plan={result.plan} tasks={result.tasks}/>
   </>}
   {result.kind==='answer'&&result.shareToken&&<div className="space-y-2">
    {!sharing?<Button type="button" variant="outline" onClick={()=>{setSharing(true);setShareError('');}}>Review sharing</Button>:<section aria-label="Review group answer sharing" className="space-y-2 rounded-md border border-border p-3">
     <h4 className="font-medium">Review sharing</h4><p className="text-sm">Current group members can see these facts{result.plan?' until this meeting ends or the board changes.':' until the board changes.'}{hasSharedAnswer?' This replaces the group’s current shared answer.':''}</p><GroupAnswerFacts plan={result.plan} tasks={result.tasks}/>
     {shareError&&<p role="alert">{shareError}</p>}
     <div className="flex flex-wrap gap-2"><Button type="button" disabled={shareBusy} onClick={()=>void confirmShare()}>{shareBusy?'Sharing…':'Share with current group members'}</Button><Button type="button" variant="outline" disabled={shareBusy} onClick={()=>{setSharing(false);setShareError('');}}>Cancel sharing review</Button></div>
    </section>}
   </div>}
  </section>}
 </section>;
}
