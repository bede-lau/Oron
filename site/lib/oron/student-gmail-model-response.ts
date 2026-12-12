import { readBoundedBodyBytes } from './bounded-response-bytes';
import {agentRuntimeConfig} from './agent-runtime-client';
import {fetchOpenAI} from './openai-runtime-fetch';
import {runtime,type Data} from './store';

type Setting='STUDENT_GMAIL_DRAFT_MODEL'|'STUDENT_GMAIL_SUMMARY_MODEL';

export function studentGmailModelEnabled(setting:Setting){
 const env=runtime() as Data;
 try{return typeof env[setting]==='string'&&/^gpt-[a-z0-9][a-z0-9.-]{0,79}$/.test(env[setting])&&!!(agentRuntimeConfig(env)||env.OPENAI_API_KEY);}catch{return false;}
}

/** Keeps the summary adapter's stricter UTF-8 and stream cleanup policy. */
export async function readStudentGmailModelOutput(setting:Setting,signal:AbortSignal,body:{max_output_tokens:number;instructions:string;input:string}){
 const env=runtime() as Data,strict=setting==='STUDENT_GMAIL_SUMMARY_MODEL';
 const response=await fetchOpenAI('https://api.openai.com/v1/responses',{method:'POST',redirect:'manual',headers:{Authorization:`Bearer ${env.OPENAI_API_KEY??''}`,'Content-Type':'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),body:JSON.stringify({model:env[setting],store:false,...body})});
 if(!response.ok||!response.body){if(strict)await response.body?.cancel();throw new Error('provider failure');}
 const bytes=await readBoundedBodyBytes(response.body,30000,()=>new Error('response too large'),strict?'cancel-always':'cancel-on-overflow');
 const data=JSON.parse(new TextDecoder('utf-8',{fatal:strict}).decode(bytes)) as Data;
 if(!data||data.status!=='completed'||!Array.isArray(data.output))throw new Error('invalid response');
 return data.output as Data[];
}

export function studentGmailModelText(output:Data[],strict:boolean){
 if(strict&&output.some(item=>!item||!['reasoning','message'].includes(item.type as string)))return null;
 const messages=output.filter(item=>item&&item.type==='message');
 if(messages.length!==1)return null;
 const parts=messages[0].content;
 if(!Array.isArray(parts)||parts.length!==1||parts[0]?.type!=='output_text'||typeof parts[0].text!=='string')return null;
 return parts[0].text.trim();
}
