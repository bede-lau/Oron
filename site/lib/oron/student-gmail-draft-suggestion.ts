import {HttpError} from './auth';
import {readStudentGmailModelOutput,studentGmailModelEnabled,studentGmailModelText} from './student-gmail-model-response';
import {claimStudentModelSlot} from './student-model-quota';
import {originalGmailHeader} from './student-gmail';
import {studentReadBinding} from './student-google-calendar';
import {db,type Data} from './store';
import {studentGmailEnabled,studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';

const changed=()=>new HttpError(409,'The message or connection changed. Read the Inbox and review again.');
const unavailable=()=>new HttpError(503,'Reply suggestions are unavailable. Please try again.');
const clean=(v:unknown,max:number)=>typeof v==='string'&&v.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(v);
export const gmailDraftSuggestionEnabled=()=>studentGmailModelEnabled('STUDENT_GMAIL_DRAFT_MODEL');
async function check(g:StudentGrant,version:unknown){
 if(!studentGmailEnabled(g.actor)||!await studentGrantCurrent(g))throw changed();
 const connection=await studentReadBinding({...g,readService:'gmail'},version),grant=studentMutationGuard(g);
 const row=await db().prepare('SELECT 1 AS ok WHERE 1=1'+connection.sql+grant.sql).bind(...connection.bindings,...grant.bindings).first();
 if(!row)throw changed();
}
export async function suggestGmailReplyDraft(g:StudentGrant,input:Data,signal:AbortSignal){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['operation','version','selection','instructions','context','consent'].includes(k))||input.operation!=='suggestReplyDraft'||input.consent!=='generate'||!clean(input.instructions,2000)||!(input.instructions as string).trim()||(input.context!==undefined&&!clean(input.context,4000)))throw new HttpError(400,'Enter instructions and optional context to generate a reply.');
 if(!gmailDraftSuggestionEnabled())throw unavailable();
 await check(g,input.version);
 const source=await originalGmailHeader(g,input.selection,input.version,false,'draft');
 await check(g,input.version);
 if(source.expires<=Date.now())throw changed();
 const now=Date.now(),grant=studentMutationGuard(g),connection=await studentReadBinding({...g,readService:'gmail'},input.version);
 if(!await claimStudentModelSlot('student-gmail-suggestion-limit:'+g.scope,now,connection,grant))throw new HttpError(429,'Reply suggestions are unavailable or the limit was reached.');
 await check(g,input.version);
 if(source.expires<=Date.now())throw changed();
 if(signal.aborted)throw new HttpError(499,'That request was cancelled.');
 let output:Data[];
 try{output=await readStudentGmailModelOutput('STUDENT_GMAIL_DRAFT_MODEL',signal,{max_output_tokens:1200,instructions:'Write only a concise plain text email reply using the student’s instructions and optional context. Do not invent facts. Return the reply only.',input:JSON.stringify({instructions:input.instructions,...(input.context===undefined?{}:{context:input.context})})});}catch{throw new HttpError(502,'Could not generate a reply. Please try again.');}
 const current=await originalGmailHeader(g,input.selection,input.version,false,'draft');
 await check(g,input.version);
 if(source.expires<=Date.now()||current.sourceKey!==source.sourceKey)throw changed();
 if(signal.aborted)throw new HttpError(499,'That request was cancelled.');
 const body=studentGmailModelText(output,false);
 if(!clean(body,4000)||!body)throw new HttpError(502,'Could not generate a reply. Please try again.');
 return {body};
}
