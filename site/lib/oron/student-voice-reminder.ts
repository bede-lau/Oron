import {db,keyGet,runtime,seal,unseal,type Data} from './store';
import {studentDeliveryBinding,studentDeliveryGuard,type StudentDeliveryBinding} from './student-telegram';
import {studentStudyGrantEnabled,type StudentGrant} from './student-workspace';
import {studentDayTurn} from './student-reminder-brief';
import {studentNotificationPolicy} from './student-notification-preferences';
import {openaiTranscriptionAdapter,transcriptLooksLikeApproval,VOICE_LIMITS} from './voice-input';
import {startsStudentCommitment} from './student-commitment-capture';
import {HttpError} from './auth';

const minute=60_000,day=24*60*minute,maxDuration=60,maxBytes=2*1024*1024;
const consent=(g:StudentGrant)=>'student-voice-consent:'+g.scope;
const guidance='Type “voice reminder” to send your next voice note to OpenAI for transcription. You’ll review the reminder before saving it.';
const commitmentGuidance='Type “voice commitment” to send your next voice note to OpenAI for a private commitment review.';
const unusable='I couldn’t use that voice note. Type a reminder, or type “voice reminder” and send a new Ogg/Opus or M4A/AAC note under one minute.';
type Purpose='reminder'|'commitment';
type Permission={invitation?:string;phase:'armed'|'used'|'cancelled';purpose?:Purpose;link:string;generation:string|null;update:number;opened:number;expires:number;version:string;commitment?:string};
type Download=(id:string,unique:string,declaredSize:number|null,limit:number,stillCurrent:()=>Promise<boolean>)=>Promise<Uint8Array>;
const permissionPurpose=(p:Permission):Purpose=>p.purpose??'reminder';
const commitmentAad=(g:StudentGrant,p:Permission)=>JSON.stringify([g.scope,'student-voice-commitment',p.link,p.version]);
const unavailableCommitment=()=>new HttpError(409,'No voice commitment is ready. Type “voice commitment” in your linked Telegram chat to send a new note.');
function markerGuard(key:string,raw:string,expires:number){
 // The DB clock also fences an authorization expiring while a statement is waiting.
 return {sql:' AND (SELECT value FROM keys WHERE key=?)=? AND round(unixepoch(\'subsec\')*1000)<CAST(? AS INTEGER)',bindings:[key,raw,String(expires)]};
}
async function isCurrent(g:StudentGrant,b:StudentDeliveryBinding,key:string,raw:string,expires:number){
 if(Date.now()>=expires)return false;
 const guard=studentDeliveryGuard(g,b);
 return !!await db().prepare('SELECT 1 AS ok WHERE (SELECT value FROM keys WHERE key=?)=?'+guard.sql).bind(key,raw,...guard.bindings).first();
}
async function openPermission(g:StudentGrant,b:StudentDeliveryBinding,id:number,arm:boolean,purpose:Purpose='reminder'){
 const key=consent(g),raw=await keyGet(key),old:Permission|null=raw?JSON.parse(raw):null,guard=studentDeliveryGuard(g,b);
 if(!arm&&old&&permissionPurpose(old)!==purpose)return null;
 if(old?.link===b.version&&old.update>=id)return null;
 const now=Date.now(),value:Permission={invitation:g.invitation,phase:arm?'armed':'cancelled',purpose,link:b.version,generation:g.generation,update:id,opened:now,expires:now+10*minute,version:crypto.randomUUID()};
 const saved=JSON.stringify(value);
 const write=db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?'+guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
  .bind(key,saved,now,key,raw,...guard.bindings);
 if(!arm)return (await write.run()).meta.changes?'Voice permission cancelled.':null;
 if(purpose==='commitment')return (await write.run()).meta.changes?'Send one voice note within 10 minutes. OpenAI will transcribe it. Review the text in Your day before saving. Type “cancel voice commitment” to cancel.':null;
 // Start a new reminder review even when none existed. An older, slower update
 // cannot populate this cursor or confirm the previous draft after this message.
 const cursor='student-reminder-chat:telegram:'+g.scope;
 const reset=JSON.stringify({version:crypto.randomUUID(),generation:g.generation,channel:b.version,expires:value.expires,update:id,sealed:null});
 const fence=db().prepare("INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?)=? ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE json_extract(keys.value,'$.channel')<>? OR json_extract(keys.value,'$.update')<?")
  .bind(cursor,reset,now,key,saved,b.version,id);
 const [result]=await db().batch([write,fence]);
 return result.meta.changes?'Send one voice note within 10 minutes. OpenAI will transcribe it for a new reminder review. Type “cancel voice reminder” to cancel.':null;
}
function voiceInfo(m:Data){
 const v=m.voice;if(!v||typeof v!=='object'||Array.isArray(v))return null;
 const id=v.file_id,unique=v.file_unique_id,duration=v.duration,size=v.file_size??null;
 const type=typeof v.mime_type==='string'?v.mime_type.split(';',1)[0].trim().toLowerCase():v.mime_type===undefined?'audio/ogg':'';
 const mime=['audio/ogg','audio/opus'].includes(type)?'audio/ogg':['audio/mp4','audio/m4a','audio/x-m4a'].includes(type)?'audio/x-m4a':null;
 if(typeof id!=='string'||!/^[-\w]{1,512}$/.test(id)||typeof unique!=='string'||!/^[-\w]{1,160}$/.test(unique)||!mime||
    !Number.isSafeInteger(duration)||duration<=0||duration>maxDuration||size!==null&&(!Number.isSafeInteger(size)||size<=0||size>maxBytes))return null;
 return {id,unique,duration,size,mime};
}
async function validAudio(bytes:Uint8Array,mime:string,seconds:number){
 if(bytes.length<32||bytes.length>maxBytes)return false;
 const header=new TextDecoder('latin1').decode(bytes.subarray(0,12));
 if(mime==='audio/ogg'?!header.startsWith('OggS'):header.slice(4,8)!=='ftyp')return false;
 const {parseBuffer}=await import('music-metadata');
 const {format}=await parseBuffer(bytes,mime,{duration:true,skipCovers:true,skipPostHeaders:true});
 const duration=format.duration;
 return format.hasAudio===true&&!format.hasVideo&&format.trackInfo.length===1&&
  (mime==='audio/ogg'?format.container==='Ogg'&&format.codec==='Opus':format.trackInfo[0].codecId==='mp4a'&&format.codec?.includes('AAC')===true)&&
  typeof duration==='number'&&Number.isFinite(duration)&&duration>0&&duration<=maxDuration&&Math.abs(duration-seconds)<=2&&
  (format.containerDuration===undefined||Number.isFinite(format.containerDuration)&&format.containerDuration<=maxDuration);
}
async function usage(g:StudentGrant,b:StudentDeliveryBinding,key:string,raw:string,unique:string,now:number){
 const prefix='student-voice-use:'+g.scope+':',hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(g.scope+'|'+unique));
 const file=prefix+Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join(''),guard=studentDeliveryGuard(g,b);
 // A content-free reservation permanently consumes this attempt for one day,
 // even if the transcription times out. Neither audio nor text is cached.
 const insert=db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?)=?'+guard.sql+
  ' AND (SELECT COUNT(*) FROM keys WHERE key GLOB ? AND updated_at>?)<4 AND (SELECT COUNT(*) FROM keys WHERE key GLOB ? AND updated_at>?)<12'+
  ' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE keys.updated_at<=?')
  .bind(file,'1',now,key,raw,...guard.bindings,prefix+'*',now-15*minute,prefix+'*',now-day,now-day);
 return !!(await insert.run()).meta.changes;
}
export async function studentVoiceReminder(g:StudentGrant,b:StudentDeliveryBinding,id:number,m:Data,download:Download):Promise<string|null>{
 if(typeof m.text==='string'){
  if(/^voice reminder[.!]?$/i.test(m.text.trim()))return Date.now()-m.date*1000>10*minute?guidance:openPermission(g,b,id,true);
  if(/^cancel voice reminder[.!]?$/i.test(m.text.trim()))return openPermission(g,b,id,false,'reminder');
  if(/^voice commitment[.!]?$/i.test(m.text.trim()))return !studentStudyGrantEnabled(g)?null:Date.now()-m.date*1000>10*minute?commitmentGuidance:openPermission(g,b,id,true,'commitment');
  if(/^cancel voice commitment[.!]?$/i.test(m.text.trim()))return openPermission(g,b,id,false,'commitment');
  if(/^cancel reminder[.!]?$/i.test(m.text.trim()))await openPermission(g,b,id,false);
  return null;
 }
 const now=Date.now(),key=consent(g),raw=await keyGet(key),p:Permission|null=raw?JSON.parse(raw):null;
 if(!p||p.phase!=='armed'||p.link!==b.version||p.generation!==g.generation||p.invitation!==g.invitation||p.expires<=now||p.update>=id)return guidance;
 const commitment=permissionPurpose(p)==='commitment';
 if(commitment&&!studentStudyGrantEnabled(g))return null;
 const cannotUse=commitment?'I couldn’t use that voice note. '+commitmentGuidance:unusable;
 if(m.date<Math.floor(p.opened/1000)||now-m.date*1000>10*minute||!Number.isSafeInteger(m.message_id)||m.message_id<=0)return guidance;
 const taken=JSON.stringify({...p,phase:'used',update:id,version:crypto.randomUUID()}),guard=studentDeliveryGuard(g,b);
 const claim=await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?'+guard.sql).bind(taken,now,key,raw,...guard.bindings).run();
 if(!claim.meta.changes)return guidance;
 const input=voiceInfo(m);if(!input)return cannotUse;
 if(!runtime().OPENAI_API_KEY)return commitment?'Voice transcription is unavailable. Type the commitment in Your day.':'Voice transcription is unavailable. Type your reminder here.';
 if(!await usage(g,b,key,taken,input.unique,now))return commitment?'This note was already used, or your voice limit was reached. Type the commitment in Your day.':'This note was already used, or your voice limit was reached. Type the reminder instead.';
 const current=async()=> (!commitment||studentStudyGrantEnabled(g))&&await isCurrent(g,b,key,taken,p.expires);
 try{
  const audio=await download(input.id,input.unique,input.size,maxBytes,current);
  if(!await current())return null;
  if(!await validAudio(audio,input.mime,input.duration))return cannotUse;
  if(!await current())return null;
  const digest=await crypto.subtle.digest('SHA-256',audio as BufferSource);
  const fingerprint='student-voice-digest:'+g.scope+':'+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  const charged=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?)=?'+guard.sql+' ON CONFLICT(key) DO UPDATE SET updated_at=excluded.updated_at WHERE keys.updated_at<=?')
   .bind(fingerprint,'1',now,key,taken,...guard.bindings,now-day).run();
  if(!charged.meta.changes)return commitment?'This recording was already used. Type the commitment in Your day or record a different note.':'This recording was already reviewed. Type a new reminder or record a different note.';
  if(!await current())return null;
  const result=await openaiTranscriptionAdapter().transcribe(audio,input.mime,AbortSignal.timeout(VOICE_LIMITS.transcribeTimeoutMs));
  if(!await current())return null;
  const text=result.text.replace(/\s+/g,' ').trim();
  if(!text||text.length>600||result.confidence!=null&&result.confidence<VOICE_LIMITS.minConfidence)return cannotUse;
  if(commitment){
   if(transcriptLooksLikeApproval(text)||!startsStudentCommitment(text))return 'Start the note with “Capture a commitment” or “I promised…”, or type it in Your day.';
   const used=JSON.parse(taken) as Permission;
   const candidate=await seal(JSON.stringify({text,link:b.version,generation:g.generation,expires:p.expires}),commitmentAad(g,used));
   const ready=JSON.stringify({...used,commitment:candidate}),source=markerGuard(key,taken,p.expires);
   const saved=await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?'+guard.sql+source.sql)
    .bind(ready,now,key,taken,...guard.bindings,...source.bindings).run();
   return saved.meta.changes&&studentStudyGrantEnabled(g)&&await isCurrent(g,b,key,ready,p.expires)?'A voice commitment is ready for review in Your day.':null;
  }
  if(transcriptLooksLikeApproval(text))return 'A voice note can only start a reminder. Type “confirm reminder” after reviewing its task, date and time.';
  if(!/^(?:please )?remind me to\b/i.test(text))return 'Start the note with “Remind me to”, or type your reminder here.';
  const policy=await studentNotificationPolicy(g),sourceGuard=markerGuard(key,taken,p.expires);
  const turn=await studentDayTurn(g,text,{binding:b,updateId:id,timeZone:policy.timeZone,sourceGuard});
  if(!await current())return null;
  return turn?.message?turn.message+' To correct what I heard, type “change task to” followed by the full task.':unusable;
 }catch{return await current()?cannotUse:null;}
}
export async function loadStudentVoiceCommitment(g:StudentGrant):Promise<{text:string}>{
 if(!studentStudyGrantEnabled(g))throw new HttpError(404,'Voice commitments are unavailable in this workspace.');
 const key=consent(g),raw=await keyGet(key),p:Permission|null=raw?JSON.parse(raw):null;
 if(!raw||!p||permissionPurpose(p)!=='commitment'||p.phase!=='used'||p.generation!==g.generation||p.invitation!==g.invitation||typeof p.commitment!=='string'||p.expires<=Date.now())throw unavailableCommitment();
 const binding=await studentDeliveryBinding(g);
 if(!binding||binding.version!==p.link||!await isCurrent(g,binding,key,raw,p.expires))throw unavailableCommitment();
 let candidate:unknown;
 try{candidate=JSON.parse(await unseal(p.commitment,commitmentAad(g,p)));}catch{throw unavailableCommitment();}
 if(!candidate||typeof candidate!=='object'||Array.isArray(candidate))throw unavailableCommitment();
 const value=candidate as Record<string,unknown>;
 if(Object.keys(value).some(k=>!['text','link','generation','expires'].includes(k))||typeof value.text!=='string'||value.text.length>600||!startsStudentCommitment(value.text)||value.link!==p.link||value.generation!==g.generation||value.expires!==p.expires)throw unavailableCommitment();
 if(!studentStudyGrantEnabled(g)||!await isCurrent(g,binding,key,raw,p.expires))throw unavailableCommitment();
 return {text:value.text};
}
export const purgeStudentVoiceState=(now:number)=>db().prepare("DELETE FROM keys WHERE (key GLOB 'student-voice-consent:*' AND json_extract(value,'$.expires')<=?) OR ((key GLOB 'student-voice-use:*' OR key GLOB 'student-voice-digest:*') AND updated_at<=?)").bind(now,now-day).run();
