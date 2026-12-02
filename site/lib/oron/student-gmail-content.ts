import {HttpError} from './auth';
import {studentReadBinding,withStudentReadToken} from './student-google-calendar';
import {parseGmailHeader,withSelectedGmailHeader} from './student-gmail';
import {studentCaptureEnabled,studentGmailContentEnabled,studentGrantCurrent,studentStudyEnabled,type StudentGrant} from './student-workspace';
import {hash} from './student-google-provider';
import {seal,unseal} from './store';

const changed=()=>new HttpError(409,'The selected Inbox message or connection changed. Read the Inbox again.');
const unavailable=()=>new HttpError(502,'Google could not return this message. Try again.');
const maximum=1024*1024;
const calendarProofContext=(g:StudentGrant)=>JSON.stringify(['student-calendar-gmail-proof-v1',g.scope,g.generation]);
const commitmentProofContext=(g:StudentGrant)=>JSON.stringify(['student-gmail-commitment-proof-v1',g.scope,g.generation]);
async function readJson(response:Response){
 if(!response.body)throw unavailable();
 const reader=response.body.getReader();let size=0;const chunks:Uint8Array[]=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>maximum)throw unavailable();chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 try{const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!value||typeof value!=='object'||Array.isArray(value))throw unavailable();return value as Record<string,unknown>;}catch{throw unavailable();}
}
function plain(payload:unknown):string{
 let count=0;
 function visit(value:unknown,depth:number):string|null{
  if(!value||typeof value!=='object'||Array.isArray(value)||depth>8||++count>100)throw unavailable();
  const part=value as Record<string,unknown>;
  if(typeof part.filename==='string'&&part.filename)return null;
  if(Array.isArray(part.headers)&&part.headers.some((h:unknown)=>{if(!h||typeof h!=='object')return false;const v=h as Record<string,unknown>;return typeof v.name==='string'&&v.name.toLowerCase()==='content-disposition'&&typeof v.value==='string'&&/^\s*attachment(?:\s*;|\s*$)/i.test(v.value);}))return null;
  if(part.mimeType==='text/plain'){
   const body=part.body as Record<string,unknown>|undefined;
   if(!body||body.attachmentId!==undefined||typeof body.data!=='string'||body.data.length>140000||!/^[A-Za-z0-9_-]*={0,2}$/.test(body.data))return null;
   try{const raw=atob(body.data.replace(/-/g,'+').replace(/_/g,'/'));if(raw.length>100000)throw unavailable();return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(raw,c=>c.charCodeAt(0)));}catch{throw unavailable();}
  }
  if(typeof part.mimeType!=='string'||!part.mimeType.startsWith('multipart/'))return null;
  if(!Array.isArray(part.parts)||part.parts.length>100)throw unavailable();
  for(const child of part.parts){const text=visit(child,depth+1);if(text!==null)return text;}
  return null;
 }
 const text=visit(payload,0);if(text===null)throw new HttpError(422,'This message has no available plain-text body.');return text;
}
export async function readStudentGmailContent(g:StudentGrant,version:unknown,metadataVersion:unknown,selection:unknown,consent:unknown){
 if(consent!=='read')throw new HttpError(400,'Choose to read this message.');
 const metadata={...g,readService:'gmail' as const},content={...g,readService:'gmail-content' as const};
 const identity=async()=>{const [a,b]=await Promise.all([studentReadBinding(metadata,metadataVersion),studentReadBinding(content,version)]);if(a.sub!==b.sub)throw changed();};
 await identity();
 const result=await withSelectedGmailHeader(g,selection,metadataVersion,async(id,header,check,digest,studySelection)=>withStudentReadToken(content,version,async(access,connected)=>{
  await identity();await check();await connected();
  const url=new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages/'+id);url.search=new URLSearchParams({format:'full',fields:'id,labelIds,internalDate,payload'}).toString();
  let response:Response;try{response=await fetch(url,{headers:{Authorization:'Bearer '+access},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(8000)});}catch{throw unavailable();}
  if(response.status>=300&&response.status<400){await response.body?.cancel();throw unavailable();}
  if(response.status===401||response.status===403||response.status===404){await response.body?.cancel();throw changed();}
  if(!response.ok){await response.body?.cancel();throw unavailable();}
  const mail=await readJson(response);
  if(mail.id!==id||!Array.isArray(mail.labelIds)||!mail.labelIds.includes('INBOX')||mail.labelIds.includes('SPAM')||mail.labelIds.includes('TRASH'))throw changed();
  const fullHeader=await parseGmailHeader(mail,id);if(!fullHeader.header||fullHeader.digest!==digest)throw changed();
  const body=plain(mail.payload);await connected();await check();await identity();
  return {header,body,checkedAt:Date.now(),...(studentStudyEnabled(g.actor)?{studySelection:await studySelection()}:{})};
 }));
 await identity();
 if(!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g))throw changed();
 const publicResult={header:result.header,body:result.body,checkedAt:result.checkedAt};
 const studyOn=studentStudyEnabled(g.actor),calendarOn=studentCaptureEnabled(g.actor);
 if(!studyOn&&!calendarOn)return publicResult;
 const digest=await hash(JSON.stringify([result.header,result.body]));
 const commitmentProof=studyOn&&result.studySelection?await seal(JSON.stringify({generation:g.generation,version,metadataVersion,selection,studySelection:result.studySelection,digest,expires:Date.now()+300000}),commitmentProofContext(g)):undefined;
 const calendarProof=!calendarOn?undefined:await seal(JSON.stringify({generation:g.generation,version,metadataVersion,selection,digest,expires:Date.now()+300000}),calendarProofContext(g));
 await identity();
 if(!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g)||studentStudyEnabled(g.actor)!==!!commitmentProof||studentCaptureEnabled(g.actor)!==!!calendarProof)throw changed();
 return {...publicResult,...(calendarProof?{calendarProof}:{}),...(commitmentProof?{commitmentProof}:{})};
}

export type StudentGmailCommitmentProof={generation:string|null;version:string;metadataVersion:string;selection:string;studySelection:string;digest:string;expires:number};
export async function openStudentGmailCommitmentProof(g:StudentGrant,proofValue:unknown):Promise<StudentGmailCommitmentProof>{
 if(!studentStudyEnabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g))throw changed();
 let proof:Record<string,unknown>;
 try{
  if(typeof proofValue!=='string'||proofValue.length>10000)throw changed();
  const decoded:unknown=JSON.parse(await unseal(proofValue,commitmentProofContext(g)));
  if(!decoded||typeof decoded!=='object'||Array.isArray(decoded))throw changed();
  proof=decoded as Record<string,unknown>;
 }catch{throw changed();}
 if(proof.generation!==g.generation||typeof proof.version!=='string'||typeof proof.metadataVersion!=='string'||typeof proof.selection!=='string'||typeof proof.studySelection!=='string'||typeof proof.digest!=='string'||typeof proof.expires!=='number'||proof.expires<=Date.now())throw changed();
 return proof as unknown as StudentGmailCommitmentProof;
}
export async function verifyStudentGmailCommitmentProof(g:StudentGrant,proof:StudentGmailCommitmentProof){
 if(!studentStudyEnabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g))throw changed();
 const source=await readStudentGmailContent(g,proof.version,proof.metadataVersion,proof.selection,'read');
 if(!studentStudyEnabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g)||proof.expires<=Date.now()||await hash(JSON.stringify([source.header,source.body]))!==proof.digest)throw changed();
 return {...proof,header:source.header,body:source.body};
}

export type StudentGmailCalendarProof={generation:string|null;version:string;metadataVersion:string;selection:string;digest:string;expires:number};
/** Validates signed claims locally before reserving the capture quota. */
export async function openStudentGmailCalendarProof(g:StudentGrant,proofValue:unknown):Promise<StudentGmailCalendarProof>{
 if(!studentCaptureEnabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g))throw changed();
 let proof:Record<string,unknown>;
 try{
  if(typeof proofValue!=='string'||proofValue.length>10000)throw changed();
  const decoded:unknown=JSON.parse(await unseal(proofValue,calendarProofContext(g)));
  if(!decoded||typeof decoded!=='object'||Array.isArray(decoded))throw changed();
  proof=decoded as Record<string,unknown>;
 }catch{throw changed();}
 if(proof.generation!==g.generation||typeof proof.version!=='string'||typeof proof.metadataVersion!=='string'||typeof proof.selection!=='string'||typeof proof.digest!=='string'||typeof proof.expires!=='number'||proof.expires<=Date.now())throw changed();
 return proof as unknown as StudentGmailCalendarProof;
}
/** Reopens and compares the exact plaintext previously returned for explicit review. */
export async function verifyStudentGmailCalendarProof(g:StudentGrant,proof:StudentGmailCalendarProof){
 if(!studentCaptureEnabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g))throw changed();
 const source=await readStudentGmailContent(g,proof.version,proof.metadataVersion,proof.selection,'read');
 if(!studentCaptureEnabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g)||proof.expires<=Date.now()||await hash(JSON.stringify([source.header,source.body]))!==proof.digest)throw changed();
 return {...proof,header:source.header,body:source.body};
}
