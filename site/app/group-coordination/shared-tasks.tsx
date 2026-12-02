"use client";

import type {FormEvent} from 'react';
import {Button} from '@/components/ui/button';
import type {GroupTaskOperation,SharedTask} from '@/lib/oron/group-tasks';

const inputClass='min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm';
const completionNoteInputClass='block w-full min-w-0 max-w-full rounded-md border border-border bg-background px-3 py-2 text-sm';
type Props={tasks:SharedTask[];joined:string[];actor:string;owner:boolean;busy:boolean;change:(op:GroupTaskOperation)=>Promise<boolean>};
function taskStatus(task:SharedTask,actor:string){
 if(task.status==='done')return task.completion?.by?'Completed by '+(task.completion.by===actor?'you':task.completion.by):task.ownership&&task.assignee?'Completed by '+(task.assignee===actor?'you':task.assignee):'Completed';
 if(task.ownership?.state==='offered')return task.ownership.to===actor?task.ownership.from+' invited you to own this task.':'Awaiting an answer from '+task.ownership.to;
 if(task.assignee)return task.assignee===actor?'Assigned to you':'Assigned to '+task.assignee;
 return task.ownership?.state==='declined'?'Invitation declined. This task is unassigned.':'Unassigned';
}
export default function SharedTasks({tasks,joined,actor,owner,busy,change}:Props){
 const optionList=<><option value={actor}>I’ll own this task</option>{joined.filter(id=>id!==actor).map(id=><option value={id} key={id}>Invite {id}</option>)}</>;
 function focusRow(taskId:string,origin:Element|null){
  window.requestAnimationFrame(()=>{
   if(document.activeElement===document.body||document.activeElement===origin)document.getElementById('shared-task-'+taskId)?.focus();
  });
 }
 async function submit(event:FormEvent<HTMLFormElement>,task?:SharedTask){
  event.preventDefault();const form=event.currentTarget,data=new FormData(form),participant=String(data.get('participant'));
  const op:GroupTaskOperation=task?{operation:'offer-task',taskId:task.id,participant}:{operation:'add-task',title:String(data.get('title')??''),participant};
  if(await change(op))form.reset();
 }
 async function complete(event:FormEvent<HTMLFormElement>,task:SharedTask){
  event.preventDefault();const form=event.currentTarget,note=String(new FormData(form).get('completionNote')??''),origin=document.activeElement;
  const op:GroupTaskOperation={operation:'complete-task',taskId:task.id,...(note.trim()?{completionNote:note}:{})};
  if(await change(op)){form.reset();focusRow(task.id,origin);}
 }
 async function withdrawCompletionNote(task:SharedTask,trigger:HTMLButtonElement){
  if(await change({operation:'withdraw-task-completion-note',taskId:task.id}))focusRow(task.id,trigger);
 }
 async function release(taskId:string,trigger:HTMLButtonElement){
  if(await change({operation:'release-task',taskId}))focusRow(taskId,trigger);
 }
 return <section className="space-y-3" aria-label="Shared tasks">
  <h2 className="text-lg font-semibold">Shared tasks</h2>
  {!tasks.length?<p>No shared tasks yet.</p>:<ul className="divide-y divide-border">
   {tasks.map(task=>{
    const invite=task.ownership?.state==='offered'?task.ownership:null;
    return <li key={task.id} id={'shared-task-'+task.id} aria-label={task.title} tabIndex={-1} className="space-y-2 py-3">
     <p className="break-words font-medium">{task.title}</p><p className="text-sm text-muted-foreground">{taskStatus(task,actor)}</p>
     {task.status==='done'&&task.completion?.note&&<><p className="text-sm text-muted-foreground">Completion note</p><p className="break-words whitespace-pre-wrap">{task.completion.note}</p>{task.completion.by===actor&&<Button variant="outline" disabled={busy} onClick={event=>void withdrawCompletionNote(task,event.currentTarget)}>Withdraw completion note</Button>}</>}
     {task.status==='open'&&<div className="flex flex-wrap gap-2">
      {invite?.to===actor&&<>
       <Button disabled={busy} onClick={()=>void change({operation:'accept-task',taskId:task.id})}>Accept task</Button>
       <Button variant="outline" disabled={busy} onClick={()=>void change({operation:'decline-task',taskId:task.id})}>Decline task</Button></>}
      {invite?.from===actor&&<Button variant="outline" disabled={busy} onClick={()=>void change({operation:'withdraw-task-offer',taskId:task.id})}>Withdraw task invitation</Button>}
      {(task.assignee===actor||owner&&!task.ownership)&&<form className="flex flex-wrap items-end gap-2" onSubmit={event=>void complete(event,task)}>
       <div className="min-w-0 w-full max-w-full space-y-1 sm:w-auto"><label className="block text-sm" htmlFor={'completion-note-'+task.id}>Completion note</label><input id={'completion-note-'+task.id} type="text" name="completionNote" maxLength={240} className={completionNoteInputClass} disabled={busy}/><p className="text-xs text-muted-foreground">Joined members can see this note.</p></div>
       <Button variant="outline" disabled={busy} type="submit" aria-label={'Mark '+task.title+' done'}>Mark done</Button></form>}
      {task.assignee===actor&&<Button variant="outline" disabled={busy} onClick={event=>void release(task.id,event.currentTarget)}>Give up ownership</Button>}
      {!invite&&!task.assignee&&<form className="flex flex-wrap gap-2" onSubmit={e=>void submit(e,task)}>
       <label className="space-x-2">Proposed owner <select disabled={busy} className={inputClass} name="participant">{optionList}</select></label>
       <Button variant="outline" disabled={busy} type="submit">Propose ownership</Button></form>}
     </div>}
    </li>;
   })}
  </ul>}
  <form className="space-y-2" onSubmit={e=>void submit(e)}>
   <label className="block space-x-2 text-sm font-medium">Task to share <input name="title" required maxLength={180} className={inputClass} disabled={busy}/></label>
   <label className="block space-x-2">Task owner <select name="participant" className={inputClass} disabled={busy}>{optionList}</select></label>
   <Button type="submit" disabled={busy}>Add task</Button>
  </form>
 </section>;
}
