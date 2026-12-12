import {HttpError} from './auth';
import {gmailInlineBody} from './gmail-inline-body';
import {studentReadBinding,withStudentReadToken} from './student-google-calendar';
import {parseGmailHeader,withSelectedGmailHeader} from './student-gmail';
import {readStudentGmailJson} from './student-gmail-read-response';
import {studentCaptureEnabled,studentGmailContentEnabled,studentGrantCurrent,studentStudyEnabled,type StudentGrant} from './student-workspace';
import {hash} from './student-google-provider';
import {seal,unseal} from './store';

const changed=()=>new HttpError(409,'The selected Inbox message or connection changed. Read the Inbox again.');
const unavailable=()=>new HttpError(502,'Google could not return this message. Try again.');
const maximum=1024*1024;
const calendarProofContext=(g:StudentGrant)=>JSON.stringify(['student-calendar-gmail-proof-v1',g.scope,g.generation]);
const commitmentProofContext=(g:StudentGrant)=>JSON.stringify(['student-gmail-commitment-proof-v1',g.scope,g.generation]);
function plain(payload:unknown):string{
 let text:string|null;
 try{text=gmailInlineBody(payload);}catch{throw unavailable();}
 if(text===null)throw new HttpError(422,'This message has no available plain-text body.');
 return text;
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
  const mail=await readStudentGmailJson(response,maximum,unavailable);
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

export type StudentGmailCalendarProof={generation:string|null;version:string;metadataVersion:string;selection:string;digest:string;expires:number};
export type StudentGmailCommitmentProof=StudentGmailCalendarProof&{studySelection:string};
type GmailProofByKind={calendar:StudentGmailCalendarProof;commitment:StudentGmailCommitmentProof};
const proofPolicies={
 calendar:{context:calendarProofContext,enabled:studentCaptureEnabled},
 commitment:{context:commitmentProofContext,enabled:studentStudyEnabled},
};

async function openProof<K extends keyof GmailProofByKind>(g:StudentGrant,proofValue:unknown,kind:K):Promise<GmailProofByKind[K]>{
 const {context,enabled}=proofPolicies[kind];
 if(!enabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g))throw changed();
 let proof:Record<string,unknown>;
 try{
  if(typeof proofValue!=='string'||proofValue.length>10000)throw changed();
  const decoded:unknown=JSON.parse(await unseal(proofValue,context(g)));
  if(!decoded||typeof decoded!=='object'||Array.isArray(decoded))throw changed();
  proof=decoded as Record<string,unknown>;
 }catch{throw changed();}
 if(proof.generation!==g.generation||typeof proof.version!=='string'||typeof proof.metadataVersion!=='string'||typeof proof.selection!=='string'||
  (kind==='commitment'&&typeof proof.studySelection!=='string')||typeof proof.digest!=='string'||typeof proof.expires!=='number'||proof.expires<=Date.now())throw changed();
 return proof as unknown as GmailProofByKind[K];
}

async function verifyProof<K extends keyof GmailProofByKind>(g:StudentGrant,proof:GmailProofByKind[K],kind:K){
 const {enabled}=proofPolicies[kind];
 if(!enabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g))throw changed();
 const source=await readStudentGmailContent(g,proof.version,proof.metadataVersion,proof.selection,'read');
 if(!enabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g)||proof.expires<=Date.now()||await hash(JSON.stringify([source.header,source.body]))!==proof.digest)throw changed();
 return {...proof,header:source.header,body:source.body};
}

/** Opening verifies the local claims before any Calendar capture quota is reserved. */
export const openStudentGmailCalendarProof=(g:StudentGrant,proof:unknown)=>openProof(g,proof,'calendar');
export const openStudentGmailCommitmentProof=(g:StudentGrant,proof:unknown)=>openProof(g,proof,'commitment');
export const verifyStudentGmailCalendarProof=(g:StudentGrant,proof:StudentGmailCalendarProof)=>verifyProof(g,proof,'calendar');
export const verifyStudentGmailCommitmentProof=(g:StudentGrant,proof:StudentGmailCommitmentProof)=>verifyProof(g,proof,'commitment');
