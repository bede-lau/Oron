import {HttpError} from './auth';
import {containsCredential} from './credential-guard';
import type {Data} from './store';

type Ownership={state:'offered';from:string;to:string}|{state:'accepted'|'declined'|'unassigned'};
type Completion={by:string;note?:string};
export type SharedTask={id:string;title:string;assignee:string|null;status:'open'|'done';ownership?:Ownership;completion?:Completion};
export type GroupTaskOperation=
 |{operation:'add-task';title:string;participant?:string}
 |{operation:'offer-task';taskId:string;participant:string}
 |{operation:'complete-task';taskId:string;completionNote?:string}
 |{operation:'withdraw-task-completion-note';taskId:string}
 |{operation:'accept-task'|'decline-task'|'withdraw-task-offer'|'release-task';taskId:string};

const missing=()=>new HttpError(404,'Task not found or unavailable to you.');
function validatedCompletionNote(value:unknown):string|undefined{
 if(typeof value!=='string')throw new HttpError(400,'Enter a plain completion note of up to 240 characters.');
 if(Array.from(value).length>240||/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value))throw new HttpError(400,'Enter a plain completion note of up to 240 characters without account secrets.');
 const note=value.trim();
 if(containsCredential(note))throw new HttpError(400,'Enter a plain completion note of up to 240 characters without account secrets.');
 return note||undefined;
}
function propose(task:SharedTask,actor:string,participant:unknown,joined:string[]){
 if(typeof participant!=='string'||!joined.includes(participant))throw new HttpError(400,'Choose a joined group member.');
 if(actor===participant){task.assignee=actor;task.ownership={state:'accepted'};return;}
 task.assignee=null;task.ownership={state:'offered',from:actor,to:participant};
}
export function changeSharedTask(tasks:SharedTask[],actor:string,owner:string,joined:string[],body:Data){
 if(!joined.includes(actor))throw missing();
 if(['actor','assignee','owner','status','ownership','completion','completionBy','completedBy','completionAuthor','author','authorId','by'].some(k=>k in body))throw new HttpError(400,'Use your own group account for this task.');
 if(body.operation!=='complete-task'&&'completionNote' in body)throw new HttpError(400,'Add a completion note only when completing a task.');
 if(body.operation==='complete-task'&&Object.keys(body).some(key=>!['operation','taskId','completionNote','revision'].includes(key)))throw new HttpError(400,'Review the task completion note.');
 if(body.operation==='withdraw-task-completion-note'&&Object.keys(body).some(key=>!['operation','taskId','revision'].includes(key)))throw new HttpError(400,'Choose only the task completion note to withdraw.');
 if(body.operation==='add-task'){
  if(tasks.length>=40)throw new HttpError(409,'This group has reached its task limit.');
  if(typeof body.title!=='string'||!body.title.trim()||body.title.length>180||/[\u0000-\u001f\u007f]/.test(body.title))throw new HttpError(400,'Enter a task title of up to 180 characters.');
  const task:SharedTask={id:crypto.randomUUID(),title:body.title.trim(),assignee:null,status:'open'};
  propose(task,actor,body.participant===undefined?actor:body.participant,joined);
  tasks.push(task);return;
 }
 const task=tasks.find(item=>item.id===body.taskId);
 if(!task)throw missing();
 const ownership=task.ownership;
 if(body.operation==='withdraw-task-completion-note'){
  if(task.status!=='done'||task.completion?.by!==actor||!task.completion.note)throw missing();
  delete task.completion.note;return;
 }
 if(task.status!=='open')throw missing();
 if(body.operation==='release-task'){
  if(task.assignee!==actor)throw missing();
  task.assignee=null;task.ownership={state:'unassigned'};return;
 }
 if(body.operation==='complete-task'){
  // Historical tasks predate invitations and retain the original board-owner controls.
  if(task.assignee!==actor&&(ownership!==undefined||actor!==owner))throw missing();
  let note:string|undefined;
  if('completionNote' in body)note=validatedCompletionNote(body.completionNote);
  task.status='done';task.completion={by:actor,...(note?{note}:{})};return;
 }
 if(body.operation==='offer-task'){
  if(task.assignee||ownership?.state==='offered')throw new HttpError(409,'This task already has an owner or an open invitation.');
  propose(task,actor,body.participant,joined);return;
 }
 if(ownership?.state!=='offered')throw missing();
 if(body.operation==='withdraw-task-offer'){
  if(ownership.from!==actor)throw missing();
  task.ownership={state:'unassigned'};return;
 }
 if(ownership.to!==actor||!joined.includes(ownership.from))throw missing();
 if(body.operation==='accept-task'){task.assignee=actor;task.ownership={state:'accepted'};return;}
 if(body.operation==='decline-task'){task.ownership={state:'declined'};return;}
 throw new HttpError(400,'Choose a supported task action.');
}
export function releaseMemberTasks(tasks:SharedTask[],actor:string){
 for(const task of tasks){
  if(task.completion?.by===actor)delete task.completion;
  if(task.ownership?.state==='offered'&&(task.ownership.from===actor||task.ownership.to===actor)){
   task.ownership={state:'unassigned'};
  }
  if(task.assignee===actor&&(task.status==='open'||task.ownership)){
   task.assignee=null;
   if(task.ownership&&task.status==='open')task.ownership={state:'unassigned'};
  }
 }
}
