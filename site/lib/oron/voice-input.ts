import { fetchOpenAI } from './openai-runtime-fetch';
import {db,get,put,runtime,type Data,type RecordItem} from './store';
import {HttpError} from './auth';
import {emitEvent} from './events';

/**
 * Bounded Telegram voice-message ingestion (B6). A voice note becomes a transcript record
 * linked to its update, message and file identity; the transcript is the owner's prompt text
 * and nothing more. Transcripts expire, duplicates of the same file are served from the record,
 * and no transcript can approve, confirm or review an action: those stay on the button flow.
 */
export const VOICE_TRANSCRIPT_KIND='voice-transcript';
export const VOICE_LIMITS={maxBytes:4*1024*1024,maxDurationSec:120,maxTranscriptChars:4_000,retentionMs:7*24*60*60_000,minConfidence:0.6,transcribeTimeoutMs:30_000} as const;
export type VoiceTranscriptStatus='transcribed'|'uncertain'|'rejected';
export type VoiceTranscript=RecordItem&{status:VoiceTranscriptStatus;text:string;confidence:number|null;reason?:string;source:{updateId:number;messageId:number;chatId:string;fileUniqueId:string;durationSec:number;mimeType:string;fileSize:number|null};caption:string|null;expiresAt:number;adapter:string};
export type TranscriptionAdapter={id:string;transcribe:(audio:Uint8Array,mimeType:string,signal:AbortSignal)=>Promise<{text:string;confidence?:number|null}>};
export type VoiceDownload=(fileId:string,limit:number)=>Promise<Uint8Array>;

export const transcriptId=(fileUniqueId:string)=>`voice:${fileUniqueId}`;
const APPROVAL_PHRASE=/^\s*\/?(?:approve|approved|confirm|confirmed|yes(?:,?\s*(?:do it|send it|go ahead|book it))?|go ahead|send it|book it|run it|review)\b/i;
/** Spoken words never count as approval; Oron answers with the button instruction instead. */
export const transcriptLooksLikeApproval=(text:string)=>APPROVAL_PHRASE.test(text);

// Telegram voice notes may arrive as Ogg/Opus, MP3 or M4A. The transcription
// endpoint needs a recognizable container filename even when the MIME is present.
const voiceExtensions = new Map([
 ['audio/ogg','ogg'], ['audio/opus','ogg'], ['audio/mpeg','mp3'], ['audio/mp4','mp4'],
 ['audio/m4a','m4a'], ['audio/x-m4a','m4a'], ['audio/wav','wav'], ['audio/webm','webm'],
]);
const mediaType = (value:string) => value.split(';',1)[0].trim().toLowerCase();

export function openaiTranscriptionAdapter():TranscriptionAdapter{
 return {id:'openai-transcription',async transcribe(audio,mimeType,signal){
  const key=runtime().OPENAI_API_KEY;if(!key)throw new HttpError(503,'Transcription is not configured.');
  const type=mediaType(mimeType), extension=voiceExtensions.get(type);
  if(!extension)throw new HttpError(400,'Unsupported voice format.');
  const form=new FormData();form.append('model',runtime().OPENAI_TRANSCRIBE_MODEL||'gpt-4o-mini-transcribe');form.append('response_format','json');form.append('file',new Blob([audio as BlobPart],{type}),'voice.'+extension);
  const response=await fetchOpenAI('https://api.openai.com/v1/audio/transcriptions',{method:'POST',headers:{Authorization:`Bearer ${key}`},body:form,signal,redirect:'manual'});
  if(response.status>=300&&response.status<400){await response.body?.cancel();throw new HttpError(502,'The voice note could not be transcribed.');}
  if(!response.ok)throw new HttpError(502,'The voice note could not be transcribed.');
  const body=await response.json() as Data;
  return {text:typeof body.text==='string'?body.text:'',confidence:null};
 }};
}

export type VoiceMessageInput={updateId:number;messageId:number;chatId:string;fileId:string;fileUniqueId:string;durationSec:number;mimeType:string;fileSize:number|null;caption?:string|null};

export async function ingestVoiceMessage(owner:string,input:VoiceMessageInput,deps:{download:VoiceDownload;adapter:TranscriptionAdapter;now?:number}):Promise<VoiceTranscript>{
 const now=deps.now??Date.now();
 if(!/^[A-Za-z0-9_-]{1,120}$/.test(input.fileUniqueId))throw new HttpError(400,'Invalid voice message identity.');
 const id=transcriptId(input.fileUniqueId);
 const existing=await get(owner,VOICE_TRANSCRIPT_KIND,id) as VoiceTranscript|null;
 if(existing&&existing.expiresAt>now)return existing;
 const caption=typeof input.caption==='string'&&input.caption.trim()?input.caption.trim().slice(0,500):null;
 const source={updateId:input.updateId,messageId:input.messageId,chatId:input.chatId,fileUniqueId:input.fileUniqueId,durationSec:input.durationSec,mimeType:input.mimeType,fileSize:input.fileSize};
 const base={source,caption,expiresAt:now+VOICE_LIMITS.retentionMs,adapter:deps.adapter.id};
 const reject=async(reason:string)=>await put(owner,VOICE_TRANSCRIPT_KIND,{...base,status:'rejected',text:'',confidence:null,reason},id) as VoiceTranscript;
 if(!Number.isFinite(input.durationSec)||input.durationSec<=0||input.durationSec>VOICE_LIMITS.maxDurationSec)return reject(`Voice notes up to ${VOICE_LIMITS.maxDurationSec} seconds are supported.`);
 if(input.fileSize!==null&&input.fileSize>VOICE_LIMITS.maxBytes)return reject('That voice note is too large.');
 if(!voiceExtensions.has(mediaType(input.mimeType)))return reject('Unsupported voice format.');
 let audio:Uint8Array;
 try{audio=await deps.download(input.fileId,VOICE_LIMITS.maxBytes);}catch{return reject('The voice note could not be downloaded.');}
 if(audio.byteLength>VOICE_LIMITS.maxBytes)return reject('That voice note is too large.');
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),VOICE_LIMITS.transcribeTimeoutMs);
 let text='',confidence:number|null=null,failed=false;
 try{const result=await deps.adapter.transcribe(audio,input.mimeType,controller.signal);text=String(result.text||'').replace(/\s+/g,' ').trim().slice(0,VOICE_LIMITS.maxTranscriptChars);confidence=typeof result.confidence==='number'?result.confidence:null;}
 catch{failed=true;}
 finally{clearTimeout(timer);}
 const uncertain=failed||!text||(confidence!==null&&confidence<VOICE_LIMITS.minConfidence);
 const record=await put(owner,VOICE_TRANSCRIPT_KIND,{...base,status:uncertain?'uncertain':'transcribed',text:uncertain&&failed?'':text,confidence,...(uncertain?{reason:failed?'Transcription failed.':!text?'Nothing was heard in the voice note.':'The transcription was not confident enough to act on.'}:{})},id) as VoiceTranscript;
 await emitEvent(owner,{type:'voice.transcript.received',key:id,note:record.status,now});
 return record;
}

/** Prompt text for the chat turn: transcript (plus caption) only when confident; never an approval. */
export function voicePromptFor(transcript:VoiceTranscript):{kind:'prompt';text:string}|{kind:'approval_refused'}|{kind:'unusable';reason:string}{
 if(transcript.status!=='transcribed')return {kind:'unusable',reason:transcript.reason||'The voice note could not be used.'};
 if(transcriptLooksLikeApproval(transcript.text))return {kind:'approval_refused'};
 return {kind:'prompt',text:transcript.caption?`${transcript.caption}\n\nVoice note: ${transcript.text}`:transcript.text};
}

export async function purgeExpiredTranscripts(owner:string,now=Date.now()){
 const result=await db().prepare(`DELETE FROM records WHERE owner=? AND kind='${VOICE_TRANSCRIPT_KIND}' AND json_extract(data,'$.expiresAt')<=?`).bind(owner,now).run();
 return result.meta.changes;
}

/** Owner-visible recent voice notes: status, text and linkage only; expired ones are omitted. */
export async function listVoiceTranscripts(owner:string,now=Date.now(),limit=20){
 const rows=(await db().prepare(`SELECT id,data,created_at FROM records WHERE owner=? AND kind='${VOICE_TRANSCRIPT_KIND}' AND json_extract(data,'$.expiresAt')>? ORDER BY created_at DESC LIMIT ?`).bind(owner,now,Math.min(limit,50)).all<{id:string;data:string;created_at:number}>()).results||[];
 return rows.map(row=>{const data=JSON.parse(row.data) as Omit<VoiceTranscript,'id'|'createdAt'|'updatedAt'>;return {id:row.id,status:data.status,text:data.text,confidence:data.confidence,reason:data.reason??null,caption:data.caption,durationSec:data.source.durationSec,messageId:data.source.messageId,receivedAt:row.created_at,expiresAt:data.expiresAt};});
}
