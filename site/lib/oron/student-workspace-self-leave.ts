import {HttpError} from './auth';
import {seal,unseal} from './store';
import {studentGrantCurrent,type StudentGrant,updateStudentAccess} from './student-workspace';

const ttl=5*60_000;
const scope=(g:StudentGrant)=>JSON.stringify(['student-workspace-self-leave-v1',g.scope,g.generation]);
const stale=()=>new HttpError(409,'This leave review expired or changed. Open it again.');
const valid=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);

export async function studentWorkspaceSelfLeave(g:StudentGrant,input:unknown){
 if(!valid(input)||typeof input.operation!=='string')throw new HttpError(400,'Choose whether to review or leave this workspace.');
 if(input.operation==='review'){
  if(Object.keys(input).length!==1)throw new HttpError(400,'Use the workspace leave review controls.');
  if(!await studentGrantCurrent(g))throw stale();
  const expires=Date.now()+ttl,token=await seal(JSON.stringify({expires}),scope(g));
  if(!await studentGrantCurrent(g))throw stale();
  return {status:'review' as const,token,expires};
 }
 if(input.operation!=='leave'||Object.keys(input).length!==2||typeof input.token!=='string'||input.token.length>10000)throw new HttpError(400,'Use the workspace leave review controls.');
 let proof:unknown;try{proof=JSON.parse(await unseal(input.token,scope(g)));}catch{throw stale();}
 if(!valid(proof)||typeof proof.expires!=='number'||!Number.isFinite(proof.expires)||proof.expires<=Date.now()||!await studentGrantCurrent(g))throw stale();
 if(!await updateStudentAccess(g.owner,g.actor,false,g.generation,true))throw stale();
 return {status:'left' as const};
}
