import {HttpError} from './auth';
import type {Data} from './store';

type Ownership={state:'offered';from:string;to:string}|{state:'accepted'|'declined'|'unassigned'};
export type SharedTask={id:string;title:string;assignee:string|null;status:'open'|'done';ownership?:Ownership};
export type GroupTaskOperation=
 |{operation:'add-task';title:string;participant?:string}
 |{operation:'offer-task';taskId:string;participant:string}
 |{operation:'accept-task'|'decline-task'|'withdraw-task-offer'|'complete-task'|'release-task';taskId:string};

const missing=()=>new HttpError(404,'Task not found or unavailable to you.');
function propose(task:SharedTask,actor:string,participant:unknown,joined:string[]){
 if(typeof participant!=='string'||!joined.includes(participant))throw new HttpError(400,'Choose a joined group member.');
 if(actor===participant){task.assignee=actor;task.ownership={state:'accepted'};return;}
 task.assignee=null;task.ownership={state:'offered',from:actor,to:participant};
}
export function changeSharedTask(tasks:SharedTask[],actor:string,owner:string,joined:string[],body:Data){
 if(!joined.includes(actor))throw missing();
 if(['actor','assignee','owner','status','ownership'].some(k=>k in body))throw new HttpError(400,'Use your own group account for this task.');
 if(body.operation==='add-task'){
  if(tasks.length>=40)throw new HttpError(409,'This group has reached its task limit.');
  if(typeof body.title!=='string'||!body.title.trim()||body.title.length>180||/[\u0000-\u001f\u007f]/.test(body.title))throw new HttpError(400,'Enter a task title of up to 180 characters.');
  const task:SharedTask={id:crypto.randomUUID(),title:body.title.trim(),assignee:null,status:'open'};
  propose(task,actor,body.participant===undefined?actor:body.participant,joined);
  tasks.push(task);return;
 }
 const task=tasks.find(item=>item.id===body.taskId);
 if(!task||task.status!=='open')throw missing();
 const ownership=task.ownership;
 if(body.operation==='release-task'){
  if(task.assignee!==actor)throw missing();
  task.assignee=null;task.ownership={state:'unassigned'};return;
 }
 if(body.operation==='complete-task'){
  // Historical tasks predate invitations and retain the original board-owner controls.
  if(task.assignee!==actor&&(ownership!==undefined||actor!==owner))throw missing();
  task.status='done';return;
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
  if(task.ownership?.state==='offered'&&(task.ownership.from===actor||task.ownership.to===actor)){
   task.ownership={state:'unassigned'};
  }
  if(task.assignee===actor&&(task.status==='open'||task.ownership)){
   task.assignee=null;
   if(task.ownership&&task.status==='open')task.ownership={state:'unassigned'};
  }
 }
}
