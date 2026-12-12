import type {ChatGPTUser} from '@/app/chatgpt-auth';
import {HttpError} from './auth';
import {acceptedStudentInvitation,studentAdmissionGuard,studentInvitationConsentVersion as consentVersion,studentInvitationKind,validStudentActor} from './student-admission';
import {db,keyGet,seal,unseal} from './store';
import {studentEnrolled,studentWorkspace,studentWorkspaceAccessKey,studentWorkspaceScope} from './student-workspace';

const features=['Private journal','Private memory','Web chat','Study goals and reminders'];
const lifetime=24*60*60_000;
const dbNow="round(unixepoch('subsec')*1000)";
const notAvailable=()=>new HttpError(409,'This invitation is unavailable. Check the signed-in account or ask the owner for a new code.');
const invalid=()=>new HttpError(400,'Use the student invitation controls.');
const ownerOnly=()=>new HttpError(403,'Student invitations are available only to the Site owner.');

type Invitation={
 status:'pending'|'accepted'|'declined'|'cancelled'|'superseded';
 expiresAt:number;
 emailCipher:string;
 actor?:string;
 acceptedAt?:number;
 consentVersion?:string;
};

function object(value:unknown):Record<string,unknown>|null{
 return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
}
function keys(input:Record<string,unknown>,fields:string[]){
 return Object.keys(input).length===fields.length&&fields.every(field=>Object.hasOwn(input,field));
}
function email(value:unknown){
 if(typeof value!=='string')return null;
 const normalized=value.trim().toLowerCase();
 return normalized.length<=254&&/^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+\.[^\s@\u0000-\u001f\u007f]+$/u.test(normalized)?normalized:null;
}
function emailContext(owner:string,id:string){return JSON.stringify(['student-workspace-invitation',owner,id]);}
function hex(bytes:Uint8Array){return Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');}
async function inviteId(code:string){
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code));
 return 'student-invitation:'+hex(new Uint8Array(hash));
}
async function load(owner:string,id:string){
 const row=await db().prepare('SELECT data FROM records WHERE id=? AND owner=? AND kind=?').bind(id,owner,studentInvitationKind).first<{data:string}>();
 return row?{raw:row.data,data:JSON.parse(row.data) as Invitation}:null;
}
async function ownerView(owner:string,id:string,invite:Invitation){
 return {id,email:await unseal(invite.emailCipher,emailContext(owner,id)),
  status:invite.status==='pending'&&invite.expiresAt<=Date.now()?'expired':invite.status,expiresAt:invite.expiresAt,
  ...(invite.status==='accepted'&&invite.actor?{actor:invite.actor}:{})};
}
function studentView(invite:Invitation,status:'pending'|'accepted'|'declined'){
 return {status,expiresAt:invite.expiresAt,consentVersion,features};
}

export async function manageStudentInvitations(user:ChatGPTUser,input?:unknown){
 const owner=user.userId;
 if(await keyGet('owner')!==owner)throw ownerOnly();
 if(input===undefined){
  const rows=await db().prepare(`SELECT id,data FROM records WHERE owner=? AND kind=?
    ORDER BY CASE WHEN json_extract(data,'$.status')='pending' AND json_extract(data,'$.expiresAt')>${dbNow} THEN 0
     WHEN json_extract(data,'$.status')='accepted' THEN 1 ELSE 2 END,
    updated_at DESC LIMIT 160`).bind(owner,studentInvitationKind).all<{id:string;data:string}>();
  const invitations=await Promise.all(rows.results.map(row=>ownerView(owner,row.id,JSON.parse(row.data))));
  if(await keyGet('owner')!==owner)throw ownerOnly();
  return {invitations};
 }
 const body=object(input);if(!body)throw invalid();
 if(body.operation==='create'&&keys(body,['operation','email'])){
  const recipient=email(body.email);
  if(!recipient||recipient===email(user.email))throw new HttpError(400,'Enter a student’s account email.');
  const code=hex(crypto.getRandomValues(new Uint8Array(24))),id=await inviteId(code),now=Date.now();
  const invitation:Invitation={status:'pending',expiresAt:now+lifetime,emailCipher:await seal(recipient,emailContext(owner,id))};
  const result=await db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
   SELECT ?,?,?,?,?,? WHERE (SELECT value FROM keys WHERE key='owner')=?
   AND (SELECT COUNT(*) FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.status')='pending'
    AND json_extract(data,'$.expiresAt')>${dbNow})<64`)
   .bind(id,owner,studentInvitationKind,JSON.stringify(invitation),now,now,owner,owner,studentInvitationKind).run();
  if(!result.meta.changes)throw new HttpError(409,'The pilot invitation limit was reached or owner access changed.');
  return {invitation:await ownerView(owner,id,invitation),code};
 }
 if(body.operation!=='cancel'||!keys(body,['operation','id'])||typeof body.id!=='string'||!/^student-invitation:[a-f0-9]{64}$/.test(body.id))throw invalid();
 const existing=await load(owner,body.id);
 if(existing?.data.status!=='pending')throw notAvailable();
 const next:Invitation={...existing.data,status:'cancelled'};
 const result=await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=?
   AND (SELECT value FROM keys WHERE key='owner')=? AND json_extract(data,'$.expiresAt')>${dbNow}`)
  .bind(JSON.stringify(next),Date.now(),owner,studentInvitationKind,body.id,existing.raw,owner).run();
 if(!result.meta.changes)throw notAvailable();
 return {invitation:await ownerView(owner,body.id,next)};
}

export async function resolveStudentInvitation(user:ChatGPTUser,input:unknown){
 const body=object(input);if(!body||typeof body.code!=='string'||body.code.length>64)throw invalid();
 const {operation}=body,code=body.code.trim().toLowerCase();
 if(!/^[a-f0-9]{48}$/.test(code))throw invalid();
 if(operation==='accept'){
  if(!keys(body,['operation','code','consentVersion'])||body.consentVersion!==consentVersion)throw invalid();
 }else if((operation!=='preview'&&operation!=='decline')||!keys(body,['operation','code']))throw invalid();
 const owner=await keyGet('owner'),recipient=email(user.email);
 if(!owner||owner===user.userId||!recipient||studentEnrolled(user.userId)||!validStudentActor(user.userId))throw notAvailable();
 const id=await inviteId(code),stored=await load(owner,id);
 if(!stored||await unseal(stored.data.emailCipher,emailContext(owner,id))!==recipient)throw notAvailable();
 const {data}=stored;

 // A response lost after consent can be retried by the exact actor, including after the original expiry.
 if(data.status==='accepted'&&data.actor===user.userId&&operation!=='decline'){
  const workspace=await studentWorkspace(user.userId);
  if(workspace.mode==='student'&&workspace.grant.invitation===id)return studentView(data,'accepted');
 }
 if(data.status==='declined'&&data.actor===user.userId&&operation!=='accept')return studentView(data,'declined');
 if(data.status!=='pending'||data.expiresAt<=Date.now())throw notAvailable();
 if(operation==='preview'){
  if(await keyGet('owner')!==owner)throw notAvailable();
  return studentView(data,'pending');
 }
 const status=operation==='accept'?'accepted':'declined',now=Date.now();
 const next:Invitation={...data,status,actor:user.userId,...(status==='accepted'?{acceptedAt:now,consentVersion}:{})};
 const claim=`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=?
  AND (SELECT value FROM keys WHERE key='owner')=? AND json_extract(data,'$.expiresAt')>${dbNow}`;
 const claimBindings=[JSON.stringify(next),now,owner,studentInvitationKind,id,stored.raw,owner];
 const previous=status==='accepted'?await acceptedStudentInvitation(owner,user.userId):null;
 const accessKey=previous&&previous!==id?studentWorkspaceAccessKey(await studentWorkspaceScope(owner,user.userId)):null;
 const withdrawn=accessKey?await keyGet(accessKey):null;
 let result;
 if(accessKey&&previous&&withdrawn?.startsWith('left:')){
  // Only a fresh acceptance can replace a voluntary withdrawal. The batch rotates
  // the same workspace's access and archives the old receipt as one transaction.
  const existing=studentAdmissionGuard(owner,user.userId,previous),accepted=studentAdmissionGuard(owner,user.userId,id);
  const active='active:'+crypto.randomUUID();
  const [claimed,activated,retired]=await db().batch([
   db().prepare(claim+" AND (SELECT value FROM keys WHERE key=?)=?"+existing.sql)
    .bind(...claimBindings,accessKey,withdrawn,...existing.bindings),
   db().prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND (SELECT value FROM keys WHERE key='owner')=?"+accepted.sql)
    .bind(active,now,accessKey,withdrawn,owner,...accepted.bindings),
   db().prepare(`UPDATE records SET data=json_set(data,'$.status','superseded'),updated_at=?
    WHERE id=? AND owner=? AND kind=? AND (SELECT value FROM keys WHERE key=?)=?
    AND json_extract(data,'$.status')='accepted' AND json_extract(data,'$.actor')=?`+accepted.sql)
    .bind(now,previous,owner,studentInvitationKind,accessKey,active,user.userId,...accepted.bindings),
  ]);
  if(claimed.meta.changes&&(!activated.meta.changes||!retired.meta.changes))throw notAvailable();
  result=claimed;
 }else{
  result=await db().prepare(claim+` AND (?='declined' OR (
   (SELECT COUNT(*) FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.status')='accepted')<64
   AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind=?
    AND json_extract(data,'$.status')='accepted' AND json_extract(data,'$.actor')=?)))`)
   .bind(...claimBindings,status,owner,studentInvitationKind,owner,studentInvitationKind,user.userId).run();
 }
 if(!result.meta.changes){
  const current=await load(owner,id);
  if(current?.data.status!==status||current.data.actor!==user.userId)throw notAvailable();
 }
 if(await keyGet('owner')!==owner)throw notAvailable();
 if(status==='accepted'){
  const workspace=await studentWorkspace(user.userId);
  if(workspace.mode!=='student'||workspace.grant.invitation!==id)throw notAvailable();
 }
 return studentView(next,status);
}
