import {HttpError} from './auth';
import {agentRuntimeConfig} from './agent-runtime-client';
import {fetchOpenAI} from './openai-runtime-fetch';
import {originalGmailHeader} from './student-gmail';
import {studentReadBinding} from './student-google-calendar';
import {db,runtime,type Data} from './store';
import {studentGmailEnabled,studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';

const changed=()=>new HttpError(409,'The message or connection changed. Read the Inbox and review again.');
const unavailable=()=>new HttpError(503,'Reply suggestions are unavailable. Please try again.');
const clean=(v:unknown,max:number)=>typeof v==='string'&&v.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(v);
export function gmailDraftSuggestionEnabled(){
 const env=runtime() as Data;
 try{return typeof env.STUDENT_GMAIL_DRAFT_MODEL==='string'&&/^gpt-[a-z0-9][a-z0-9.-]{0,79}$/.test(env.STUDENT_GMAIL_DRAFT_MODEL)&&!!(agentRuntimeConfig(env)||env.OPENAI_API_KEY);}catch{return false;}
}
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
 const now=Date.now(),slot=Math.floor(now/900000),grant=studentMutationGuard(g),connection=await studentReadBinding({...g,readService:'gmail'},input.version);
 const claim=await db().prepare(`INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1${connection.sql}${grant.sql}
  ON CONFLICT(key) DO UPDATE SET value=CASE WHEN json_extract(value,'$.slot')=? THEN json_set(value,'$.count',json_extract(value,'$.count')+1) ELSE excluded.value END,updated_at=excluded.updated_at
  WHERE json_extract(value,'$.slot')<>? OR json_extract(value,'$.count')<8`).bind('student-gmail-suggestion-limit:'+g.scope,JSON.stringify({slot,count:1}),now,...connection.bindings,...grant.bindings,slot,slot).run();
 if(!claim.meta.changes)throw new HttpError(429,'Reply suggestions are unavailable or the limit was reached.');
 await check(g,input.version);
 if(source.expires<=Date.now())throw changed();
 if(signal.aborted)throw new HttpError(499,'That request was cancelled.');
 const env=runtime() as Data;
 let data:Data;
 try{
  const response=await fetchOpenAI('https://api.openai.com/v1/responses',{method:'POST',redirect:'manual',headers:{Authorization:`Bearer ${env.OPENAI_API_KEY??''}`,'Content-Type':'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),body:JSON.stringify({model:env.STUDENT_GMAIL_DRAFT_MODEL,store:false,max_output_tokens:1200,instructions:'Write only a concise plain text email reply using the student’s instructions and optional context. Do not invent facts. Return the reply only.',input:JSON.stringify({instructions:input.instructions,...(input.context===undefined?{}:{context:input.context})})})});
  if(!response.ok||!response.body)throw new Error('provider failure');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>30000){await reader.cancel();throw new Error('response too large');}chunks.push(part.value);}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  data=JSON.parse(new TextDecoder().decode(bytes));
  if(!data||data.status!=='completed'||!Array.isArray(data.output))throw new Error('invalid response');
 }catch{throw new HttpError(502,'Could not generate a reply. Please try again.');}
 const current=await originalGmailHeader(g,input.selection,input.version,false,'draft');
 await check(g,input.version);
 if(source.expires<=Date.now()||current.sourceKey!==source.sourceKey)throw changed();
 if(signal.aborted)throw new HttpError(499,'That request was cancelled.');
 const messages=(data.output as Data[]).filter(item=>item&&item.type==='message');
 const parts=messages.flatMap(item=>Array.isArray(item.content)?item.content as Data[]:[]);
 if(messages.length!==1||parts.length!==1||!parts[0]||parts[0].type!=='output_text'||typeof parts[0].text!=='string')throw new HttpError(502,'Could not generate a reply. Please try again.');
 const body=(parts[0].text as string).trim();
 if(!clean(body,4000)||!body)throw new HttpError(502,'Could not generate a reply. Please try again.');
 return {body};
}
