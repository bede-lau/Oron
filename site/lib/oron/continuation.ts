import {db,get,type Data,type RecordItem} from './store';
import {conversationStore,type Message} from './conversations';
import {currentPrivacyRevision} from './workflow-store';
import {isSourceEligible,provenanceIds} from './knowledge';
import {canonicalJson,sha256Hex} from './workflow-contracts';
import {readMessageSourceProofs} from './inherited-source-proof';

/**
 * Long-session continuation: a bounded, provenance-bound digest of the turns that fall
 * outside the recent-history window the model receives. The raw thread stays the record;
 * the digest is a cache that is only ever served while every turn, source and privacy
 * revision it was built from is still exactly current. Anything else is rebuilt or dropped.
 */
export const CONTINUATION_KIND='continuation-summary';
export const CONTINUATION_LIMITS={
 /** Recent turns the model receives verbatim; the digest covers turns older than these. */
 recentWindow:16,
 /** Oldest turns scanned when building a digest (one page below the recent window). */
 maxScannedTurns:100,
 /** Turns quoted in the digest, oldest to newest, each bounded by maxCharsPerTurn. */
 maxQuotedTurns:12,
 maxCharsPerTurn:220,
 maxChars:2_400,
 /** Hard budget for a model summarizer before the extractive fallback takes over. */
 summarizerTimeoutMs:8_000,
} as const;

export type ContinuationBody={
 conversationId:string;
 summary:string;
 method:'extractive'|'model';
 model?:string;
 /** Turns the digest quotes, with the exact revision they were read at. */
 messageRefs:{id:string;conversationId:string;updatedAt:number}[];
 /** Every turn scanned (quoted or not), so a deletion anywhere in the covered span invalidates. */
 coveredMessageIds:string[];
 coveredCount:number;
 throughMessageId:string;
 throughCreatedAt:number;
 sourceIds:string[];
 sourceRevisions:{id:string;revision?:number|string;expiresAt?:number|null}[];
 memoryIds:string[];
 privacyRevision:number;
 builtAt:number;
};
export type ContinuationSummary=ContinuationBody&{id:string;createdAt:number;updatedAt:number;hash:string};

export type ContinuationSummarizer=(input:{turns:{role:string;text:string}[];maxChars:number;signal:AbortSignal})=>Promise<{summary:string;model?:string}|null>;

export const continuationId=(conversationId:string,owner?:string)=>owner?`continuation:${owner}:${conversationId}`:`continuation:${conversationId}`;

const SECRET_PATTERN=/\b(?:sk|rk)-[A-Za-z0-9_-]{20,}|\bghp_[A-Za-z0-9]{20,}|\bgho_[A-Za-z0-9]{20,}|\bxox[baprs]-[A-Za-z0-9-]{10,}|\bAIza[A-Za-z0-9_-]{30,}|\b\d{6,}:[A-Za-z0-9_-]{30,}\b|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|\b(?:bearer|token|password|secret|api[_ -]?key)\b\s*[:=]\s*\S+/gi;

export function turnText(message:Pick<Message,'role'|'content'>):string{
 const content=message.content;
 let text='';
 if(typeof content==='string')text=content;
 else if(content&&typeof content==='object'){
  const value=content as Data;
  const parts:string[]=[];
  if(typeof value.summary==='string')parts.push(value.summary);
  if(Array.isArray(value.sections))for(const section of value.sections as Data[]){if(section&&typeof section.title==='string')parts.push(section.title);if(section&&Array.isArray(section.items))parts.push(...(section.items as unknown[]).filter((item):item is string=>typeof item==='string'));}
  text=parts.join(' ');
 }
 return text.replace(SECRET_PATTERN,'[redacted]').replace(/\s+/g,' ').trim();
}

const clip=(text:string,max:number)=>text.length<=max?text:`${text.slice(0,max-1).trimEnd()}…`;

/** Deterministic, provider-free digest: the oldest covered turns in order, each clipped. */
export function extractiveSummary(turns:{role:string;text:string}[],limits={quoted:CONTINUATION_LIMITS.maxQuotedTurns,perTurn:CONTINUATION_LIMITS.maxCharsPerTurn,total:CONTINUATION_LIMITS.maxChars}):{summary:string;used:number}{
 const lines:string[]=[];let used=0,total=0;
 // Owner prompts carry the task state; assistant turns are kept when they add facts.
 const ranked=turns.map((turn,index)=>({turn,index,weight:(turn.role==='user'?2:1)+Math.min(turn.text.length,limits.perTurn)/limits.perTurn}))
  .filter(x=>x.turn.text.length>0).sort((a,b)=>b.weight-a.weight).slice(0,limits.quoted).sort((a,b)=>a.index-b.index);
 for(const {turn} of ranked){
  const line=`${turn.role==='assistant'?'Oron':'Owner'}: ${clip(turn.text,limits.perTurn)}`;
  if(total+line.length+1>limits.total)break;
  lines.push(line);total+=line.length+1;used++;
 }
 return {summary:lines.join('\n'),used};
}

function olderTurns(all:Message[],recentWindow:number){
 const sorted=[...all].sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));
 return sorted.slice(0,Math.max(0,sorted.length-recentWindow));
}

/**
 * Build (or rebuild) the digest for a conversation. Turns are admitted only when every
 * source they cite is still eligible at the recorded revision; turns carrying attachments
 * (unscoped context) are never quoted. Returns null when nothing is old enough to digest.
 */
export async function buildContinuation(owner:string,conversationId:string,options:{now?:number;summarizer?:ContinuationSummarizer;recentWindow?:number}={}):Promise<ContinuationSummary|null>{
 const now=options.now??Date.now();
 const chats=conversationStore(db());
 const recentWindow=options.recentWindow??CONTINUATION_LIMITS.recentWindow;
 const first=await chats.messages(owner,conversationId,null,CONTINUATION_LIMITS.maxScannedTurns);
 if(!first)return null;
 const older=olderTurns(first.messages,recentWindow);
 if(!older.length)return null;
 const proofs=await readMessageSourceProofs(db(),owner,older.filter(turn=>turn.role==='assistant').map(turn=>turn.id),options.now);
 const privacyRevision=await currentPrivacyRevision(owner);
 const sourceIds=[...new Set(older.flatMap(turn=>provenanceIds(turn)))];
 const sources=new Map((await Promise.all(sourceIds.map(id=>get(owner,'source',id)))).filter((s):s is RecordItem=>!!s).map(s=>[s.id,s]));
 const sourceOk=(turn:Message)=>provenanceIds(turn).every(id=>{const source=sources.get(id);return !!source&&isSourceEligible(source as never,now);})
  &&(turn.sourceRevisions||[]).every(ref=>{const source=sources.get(ref.id);return !!source&&(!ref.expiresAt||ref.expiresAt>now)&&(ref.revision===undefined||ref.revision===(source.revision??source.syncedAt??source.updatedAt));});
 const admitted=older.filter(turn=>(turn.role==='user'||turn.role==='assistant')&&!turn.privateCalculation&&!turn.attachments?.length&&turn.unscopedContext!==true&&sourceOk(turn)&&proofs.get(turn.id)!==null);
 const turns=admitted.map(turn=>({role:turn.role,text:turnText(turn),message:turn}));
 let summary='',method:ContinuationSummary['method']='extractive',model:string|undefined;
 let quoted=turns;
 if(options.summarizer){
  const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),CONTINUATION_LIMITS.summarizerTimeoutMs);
  try{
   const result=await options.summarizer({turns:turns.map(({role,text})=>({role,text})),maxChars:CONTINUATION_LIMITS.maxChars,signal:controller.signal});
   const text=result?.summary.replace(SECRET_PATTERN,'[redacted]').trim()||'';
   if(text&&text.length<=CONTINUATION_LIMITS.maxChars){summary=text;method='model';model=result?.model;}
  }catch{/* Fall through to the deterministic digest. */}
  finally{clearTimeout(timer);}
 }
 if(!summary){
  const extract=extractiveSummary(turns);
  summary=extract.summary;
  const ranked=new Set(extract.summary.split('\n').map(line=>line.replace(/^(Owner|Oron): /,'')));
  quoted=turns.filter(turn=>ranked.has(clip(turn.text,CONTINUATION_LIMITS.maxCharsPerTurn)));
 }
 if(!summary)return null;
 const last=older.at(-1)!;
 const admittedSourceIds=[...new Set(admitted.flatMap(turn=>provenanceIds(turn)))];
 const record:ContinuationBody={
  conversationId,summary,method,...(model?{model}:{}),
  messageRefs:quoted.map(({message})=>({id:message.id,conversationId,updatedAt:message.updatedAt})),
  coveredMessageIds:older.map(turn=>turn.id),
  coveredCount:older.length,
  throughMessageId:last.id,throughCreatedAt:last.createdAt,
  sourceIds:admittedSourceIds,
  sourceRevisions:admittedSourceIds.map(id=>{const s=sources.get(id)!;return {id,revision:s.revision??s.syncedAt??s.updatedAt,expiresAt:s.expiresAt??null};}),
  memoryIds:[...new Set(admitted.flatMap(turn=>turn.memoryIds||[]))],
  privacyRevision,builtAt:now,
 };
 const hash=await sha256Hex(canonicalJson(record));
 const id=continuationId(conversationId,owner);
 // Replace only while the conversation still exists; a deleted chat never regains a digest.
 await db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'${CONTINUATION_KIND}',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='conversation' AND id=?)
  ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner`).bind(id,owner,JSON.stringify({...record,hash}),now,now,owner,conversationId).run();
 return {...record,hash,id,createdAt:now,updatedAt:now};
}

export type ContinuationCheck={status:'current'}|{status:'missing'}|{status:'invalid';reason:'privacy_revision'|'message_changed'|'message_deleted'|'source_revoked'|'memory_forgotten'|'window_moved'};

/** Validate a stored digest against the live records it was built from. */
export async function checkContinuation(owner:string,record:ContinuationSummary,options:{now?:number;recentWindow?:number}={}):Promise<ContinuationCheck>{
 const now=options.now??Date.now();
 if(await currentPrivacyRevision(owner)!==record.privacyRevision)return {status:'invalid',reason:'privacy_revision'};
 const rows=(await db().prepare(`SELECT id,updated_at FROM records WHERE owner=? AND kind='message' AND json_extract(data,'$.conversationId')=? AND id IN (SELECT value FROM json_each(?))`).bind(owner,record.conversationId,JSON.stringify(record.coveredMessageIds)).all<{id:string;updated_at:number}>()).results||[];
 if(rows.length!==record.coveredMessageIds.length)return {status:'invalid',reason:'message_deleted'};
 const revisions=new Map(rows.map(row=>[row.id,row.updated_at]));
 if(record.messageRefs.some(ref=>revisions.get(ref.id)!==ref.updatedAt))return {status:'invalid',reason:'message_changed'};
 for(const ref of record.sourceRevisions){
  const source=await get(owner,'source',ref.id);
  if(!source||!isSourceEligible(source as never,now)||(ref.expiresAt&&ref.expiresAt<=now)||(ref.revision!==undefined&&ref.revision!==(source.revision??source.syncedAt??source.updatedAt)))return {status:'invalid',reason:'source_revoked'};
 }
 for(const id of record.memoryIds)if(!await get(owner,'memory',id))return {status:'invalid',reason:'memory_forgotten'};
 const recentWindow=options.recentWindow??CONTINUATION_LIMITS.recentWindow;
 const newer=await db().prepare(`SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind='message' AND json_extract(data,'$.conversationId')=? AND (created_at>? OR (created_at=? AND id>?))`).bind(owner,record.conversationId,record.throughCreatedAt,record.throughCreatedAt,record.throughMessageId).first<{n:number}>();
 // The digest must end exactly where the verbatim window begins; otherwise rebuild.
 if(Number(newer?.n??0)!==recentWindow)return {status:'invalid',reason:'window_moved'};
 const proofs=await readMessageSourceProofs(db(),owner,record.messageRefs.map(ref=>ref.id),options.now);
 if([...proofs.values()].includes(null))return {status:'invalid',reason:'source_revoked'};
 return {status:'current'};
}

export async function readContinuation(owner:string,conversationId:string):Promise<ContinuationSummary|null>{
 return (await get(owner,CONTINUATION_KIND,continuationId(conversationId,owner))) as ContinuationSummary|null;
}

/**
 * Digest for a chat turn: serve the stored record only while it validates, otherwise rebuild
 * from the live thread. Never throws; a failure leaves the turn with raw recent history only.
 */
export async function continuationForTurn(owner:string,conversationId:string,options:{now?:number;summarizer?:ContinuationSummarizer;recentWindow?:number}={}):Promise<{record:ContinuationSummary;check:ContinuationCheck;rebuilt:boolean}|null>{
 try{
  const stored=await readContinuation(owner,conversationId);
  if(stored){const check=await checkContinuation(owner,stored,options);if(check.status==='current')return {record:stored,check,rebuilt:false};}
  const rebuilt=await buildContinuation(owner,conversationId,options);
  if(!rebuilt){if(stored)await db().prepare(`DELETE FROM records WHERE owner=? AND kind='${CONTINUATION_KIND}' AND id=?`).bind(owner,stored.id).run();return null;}
  return {record:rebuilt,check:{status:'current'},rebuilt:true};
 }catch{return null;}
}

/** Reference payload for the model: bounded text plus what it was built from, never raw turns. */
export function continuationReference(record:ContinuationSummary){
 return {summary:record.summary,method:record.method,coveredTurns:record.coveredCount,quotedTurns:record.messageRefs.length,builtAt:new Date(record.builtAt).toISOString(),note:'Digest of earlier turns in this chat, built from saved history only. It is conversation state, not independent evidence; cite the current sources for facts.'};
}

/** Owner-facing inspection with the validity check, for the conversation API. */
export async function inspectContinuation(owner:string,conversationId:string,now=Date.now()){
 const record=await readContinuation(owner,conversationId);
 if(!record)return {status:'missing' as const,record:null};
 const check=await checkContinuation(owner,record,{now});
 if(check.status==='invalid'){await db().prepare(`DELETE FROM records WHERE owner=? AND kind='${CONTINUATION_KIND}' AND id=?`).bind(owner,record.id).run();return {status:'invalid' as const,reason:check.reason,record:null};}
 return {status:check.status,record:{id:record.id,conversationId:record.conversationId,summary:record.summary,method:record.method,model:record.model,coveredCount:record.coveredCount,quotedTurns:record.messageRefs.length,messageRefs:record.messageRefs,sourceIds:record.sourceIds,memoryIds:record.memoryIds,privacyRevision:record.privacyRevision,hash:record.hash,builtAt:record.builtAt}};
}
