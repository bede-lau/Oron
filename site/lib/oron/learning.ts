import {outcomeRetryCandidates} from '../../db/outcome-retry-sql';
import {sourceRevisionSql} from './source-revision-proof';
import {getManyRecordRows,readRecordRows,getRecordRow,type Data,type StoredRecordRow as Row} from './store';
import {isSourceEligible} from './knowledge.ts';
import {forgottenContextGuard} from './private-context-guard.ts';
import {sourceContextGuard} from './source-context-guard.ts';
export type SkillDefinition={title:string;template:string;maxOutputChars:number;capabilities:['draft_reply'];fixtures:{id:string;input:string;expectedOutput:string;heldOut:boolean}[]};
/** The initial skill engine is deliberately deterministic and has no tools or external side effects. */
export function validateSkill(input:unknown):SkillDefinition{
 const value=input as SkillDefinition;
 if(!value||typeof value.title!=='string'||!value.title.trim()||value.title.length>160||typeof value.template!=='string'||value.template.length>4000||!value.template.includes('{{input}}')||!Number.isInteger(value.maxOutputChars)||value.maxOutputChars<1||value.maxOutputChars>12000)throw new TypeError('Provide a bounded reply template with an {{input}} placeholder.');
 if(!Array.isArray(value.capabilities)||value.capabilities.length!==1||value.capabilities[0]!=='draft_reply')throw new TypeError('Skills cannot gain tools, source access, spending, connector scopes or approval privileges.');
 if(!Array.isArray(value.fixtures)||value.fixtures.length<3||value.fixtures.length>20||!value.fixtures.some(f=>f.heldOut))throw new TypeError('Provide at least three replay fixtures including a held-out case.');
 const ids=new Set<string>();for(const f of value.fixtures){if(!f||typeof f.id!=='string'||!f.id||ids.has(f.id)||typeof f.input!=='string'||f.input.length>4000||typeof f.expectedOutput!=='string'||f.expectedOutput.length>12000||typeof f.heldOut!=='boolean')throw new TypeError('Invalid replay fixture.');ids.add(f.id);}
 return {title:value.title,template:value.template,maxOutputChars:value.maxOutputChars,capabilities:['draft_reply'],fixtures:value.fixtures};
}
export function runSkill(skill:SkillDefinition,input:string){if(typeof input!=='string'||input.length>4000)throw new TypeError('Input exceeds the skill budget.');return skill.template.replaceAll('{{input}}',input).slice(0,skill.maxOutputChars);}
export function evaluateSkill(input:unknown){const skill=validateSkill(input);const runs=skill.fixtures.flatMap(f=>Array.from({length:5},(_,i)=>({fixtureId:f.id,heldOut:f.heldOut,run:i+1,passed:runSkill(skill,f.input)===f.expectedOutput})));return {passed:runs.every(r=>r.passed),runs,pass5:skill.fixtures.filter(f=>runs.filter(r=>r.fixtureId===f.id).every(r=>r.passed)).length/skill.fixtures.length,engine:'deterministic-reply-template-v1'};}
/** Bounded, content-free reason codes for an observation that could not be recorded. */
export type OutcomeFailureCode='invalid_input'|'pair_mismatch'|'context_expired'|'context_forgotten'|'answer_forgotten'|'dependency_changed'|'evidence_changed'|'provenance_changed'|'storage_unavailable';
const RETRYABLE_OUTCOME_FAILURES=new Set<OutcomeFailureCode>(['provenance_changed','storage_unavailable']);
export const OUTCOME_RETRY_LIMIT=3;
export class OutcomeRecordError extends TypeError{readonly code:OutcomeFailureCode;constructor(code:OutcomeFailureCode,message:string){super(message);this.code=code;}}
export function outcomeFailureCode(error:unknown):OutcomeFailureCode{return error instanceof OutcomeRecordError?error.code:error instanceof TypeError?'provenance_changed':'storage_unavailable';}
async function digest(value:string){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');}
/** One stable outcome identity per committed answer, so a retry can never duplicate it. */
export async function outcomeIdForMessage(owner:string,messageId:string){return 'task-outcome-'+(await digest(owner+'\0'+messageId)).slice(0,40);}
export type OutcomeRecordResult={status:'recorded';outcome:Data&{id:string}}|{status:'retryable'|'failed';reason:OutcomeFailureCode};
type ResolveConflict=()=>Promise<(Data&{id:string})|null>;
type Expectations={onConflict:ResolveConflict;memoryRevisions:Map<string,number>;wikiRevisions:Map<string,number>;prompt:Data;answer:Data};
export function learningStore(database:D1Database){
 // Dependency snapshots compare the exact stored row text. Re-serialising parsed
 // JSON can differ byte-for-byte from text written by SQL json functions (e.g.
 // numeric formatting) and would reject an unchanged dependency.
 const snapshots=new WeakMap<object,{data:string;revision?:number;createdAt?:number;updatedAt?:number}>();
 function snapshotRow(row:Row|null,paired=false){
  if(!row)return null;
  const value={...JSON.parse(row.data),id:row.id};
  snapshots.set(value,{data:row.data,revision:row.updated_at,createdAt:paired?row.created_at:undefined});
  return value;
 }
 async function get(owner:string,kind:string,id:string){return snapshotRow(await getRecordRow(database,owner,kind,id));}
 async function guardedSave(owner:string,kind:string,value:Data,id:string,dependencies:{kind:string;record:Data}[],onConflict?:ResolveConflict){
  const refs=dependencies.map(({kind,record})=>{
   const stored=snapshots.get(record);
   if(stored)return {id:record.id,kind,data:stored.data,createdAt:stored.createdAt,updatedAt:stored.updatedAt};
   const data={...record};delete data.id;
   return {id:record.id,kind,data:JSON.stringify(data)};
  });
  const forgetGuard=forgottenContextGuard(owner,refs);
  const now=Date.now(),data={...value};delete data.id;
  const sourceGuard=sourceContextGuard(owner,dependencies.map(dep=>({id:dep.record.id,kind:dep.kind})),now);
  const result=await database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS
      (SELECT 1 FROM records r WHERE r.owner=? AND r.kind=json_extract(ref.value,'$.kind') AND r.id=json_extract(ref.value,'$.id') AND r.data=json_extract(ref.value,'$.data')
        AND (json_type(ref.value,'$.createdAt') IS NULL OR r.created_at=json_extract(ref.value,'$.createdAt'))
        AND (json_type(ref.value,'$.updatedAt') IS NULL OR r.updated_at=json_extract(ref.value,'$.updatedAt'))
        AND (r.kind<>'source' OR (json_extract(r.data,'$.status') IN ('ready','stale')
          AND COALESCE(json_extract(r.data,'$.accessStatus'),'') NOT IN ('revoked','denied','disconnected','forgotten')
          AND (json_extract(r.data,'$.expiresAt') IS NULL OR json_extract(r.data,'$.expiresAt')>?)))
        AND (r.kind<>'task-capture' OR json_extract(r.data,'$.expiresAt')>?)))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN records s
      ON s.owner=? AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
      WHERE s.id IS NULL OR NOT ${sourceRevisionSql('s','ref.value',"json_extract(ref.value,'$.revision')")})
    ${forgetGuard.sql} ${sourceGuard.sql}
    ${onConflict?'ON CONFLICT(id) DO NOTHING':'ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind'}`)
   .bind(id,owner,kind,JSON.stringify(data),now,now,JSON.stringify(refs),owner,now,now,JSON.stringify(value.sourceRevisions||[]),owner,...forgetGuard.bindings,...sourceGuard.bindings).run();
  if(!result.meta.changes&&onConflict){
   // An idempotent retry of an already recorded observation returns that record unchanged.
   const existing=await onConflict();if(existing)return existing;
  }
  if(!result.meta.changes)throw new OutcomeRecordError('provenance_changed','Provenance changed or was forgotten during the operation.');return {...data,id} as Data&{id:string};
 }
 async function dependencies(owner:string,record:Data){
  const refs:{kind:string;record:Data}[]=[];
  const targets:{kind:string;id:string}[]=[];
  for(const [field,kind] of [['sourceIds','source'],['memoryIds','memory'],['wikiIds','wiki-page'],['outcomeIds','task-outcome']] as const){for(const id of field==='sourceIds'?[...new Set([...(record.sourceIds||[]),...(record.sourceRevisions||[]).map((ref:Data)=>ref.id)])]:record[field]||[])targets.push({kind,id});}
  for(let offset=0;offset<targets.length;offset+=4){
   const batch=targets.slice(offset,offset+4);
   const records=(batch.every(target=>target.kind==='source'&&typeof target.id==='string')
    ?await getManyRecordRows(database,owner,'source',batch.map(target=>target.id))
    :await readRecordRows(database,owner,batch.map(({kind,id})=>[kind,id]))).map(row=>snapshotRow(row));
   for(let index=0;index<batch.length;index++){
    const {kind}=batch[index],item=records[index];
    if(!item||(kind==='source'&&!isSourceEligible(item)))throw new OutcomeRecordError('dependency_changed','A referenced '+kind+' was removed, changed or revoked.');
    refs.push({kind,record:item});
   }
  }
  return refs;
 }
 async function list(owner:string,kind:string){return ((await database.prepare('SELECT * FROM records WHERE owner=? AND kind=? ORDER BY updated_at DESC LIMIT 100').bind(owner,kind).all<Row>()).results||[]).map(r=>({...JSON.parse(r.data),id:r.id}));}
 async function recordOutcome(owner:string,input:Data){
  if(typeof input.objective!=='string'||input.objective.length>500||!['success','failure','corrected','rejected'].includes(input.result)||typeof input.observableResult!=='string'||input.observableResult.length>2000)throw new TypeError('Record a bounded task objective and observable result.');
  // Never copy private source bodies or credentials into a lesson ledger.
  const sourceRevisions=Array.isArray(input.sourceRevisions)?input.sourceRevisions.filter((ref:Data)=>ref&&typeof ref.id==='string'&&(typeof ref.revision==='number'||typeof ref.revision==='string')).slice(0,50):[];
  const candidate={objective:input.objective,result:input.result,observableResult:input.observableResult,correction:typeof input.correction==='string'?input.correction.slice(0,2000):null,sourceIds:Array.isArray(input.sourceIds)?input.sourceIds.filter((x:unknown)=>typeof x==='string').slice(0,50):[],memoryIds:Array.isArray(input.memoryIds)?input.memoryIds.filter((x:unknown)=>typeof x==='string').slice(0,50):[],wikiIds:Array.isArray(input.wikiIds)?input.wikiIds.filter((x:unknown)=>typeof x==='string').slice(0,50):[],model:input.model||null,skillVersion:input.skillVersion||null,sourceRevisions,lesson:null};
  candidate.sourceIds=[...new Set([...candidate.sourceIds,...sourceRevisions.map((ref:Data)=>ref.id)])];
  if(input.taskCaptureId)return recordSystemOutcome(owner,{...candidate,taskCaptureId:input.taskCaptureId});
  return guardedSave(owner,'task-outcome',candidate,crypto.randomUUID(),await dependencies(owner,candidate));
 }
 /** Internal observations retain their capture and exact context until the atomic insert. */
 async function recordSystemOutcome(owner:string,input:Data,expect?:Expectations){
  if(typeof input.taskCaptureId!=='string')throw new OutcomeRecordError('invalid_input','A task capture is required for model outcomes.');
  const capture=await get(owner,'task-capture',input.taskCaptureId);
  if(!capture)throw new OutcomeRecordError('context_forgotten','Task context expired or was forgotten.');
  if(capture.expiresAt<=Date.now())throw new OutcomeRecordError('context_expired','Task context expired or was forgotten.');
  if(expect&&capture.conversationId!==input.conversationId)throw new OutcomeRecordError('pair_mismatch','The task capture belongs to another conversation.');
  const {outcomeId,...rest}=input;
  const candidate={...rest,sourceIds:[...new Set([...(capture.sourceIds||[]),...(input.sourceIds||[])])],sourceRevisions:[...(capture.sourceRevisions||[]),...(input.sourceRevisions||[])],memoryIds:[...new Set([...(capture.memoryIds||[]),...(input.memoryIds||[])])],wikiIds:[...new Set([...(capture.wikiIds||[]),...(input.wikiIds||[])])],attachmentIds:capture.attachmentIds||[]};
  const refs=[{kind:'task-capture',record:capture},...await dependencies(owner,candidate)];
  if(input.observableResult?.messageId){const message=expect?.answer??await get(owner,'message',input.observableResult.messageId);if(!message)throw new OutcomeRecordError('answer_forgotten','The answer was forgotten.');refs.push({kind:'message',record:message});}
  if(expect){
   // Bind the answer's ORIGINAL context: every loaded dependency must still be the
   // exact revision the answer recorded, and its exact text is what the atomic
   // insert compares. A changed dependency terminates; it is never re-bound.
   for(const dep of refs){
    const expected=dep.kind==='memory'?expect.memoryRevisions.get(dep.record.id):dep.kind==='wiki-page'?expect.wikiRevisions.get(dep.record.id):undefined;
    if(expected===undefined)continue;
    const stored=snapshots.get(dep.record);
    if(!stored||stored.revision!==expected)throw new OutcomeRecordError('evidence_changed','The answer’s recorded context changed.');
    stored.updatedAt=expected;
   }
   const memories=refs.filter(dep=>dep.kind==='memory').map(dep=>dep.record);
   let evidence:{kind:string;id:string;raw:string}[];
   try{const {filterEligibleAutoMemories,autoMemorySnapshots}=await import('./auto-memory.ts');if((await filterEligibleAutoMemories(owner,memories)).length!==memories.length)throw new Error('ineligible');evidence=await autoMemorySnapshots(owner,memories);}
   catch(error){if(error instanceof OutcomeRecordError)throw error;throw new OutcomeRecordError('evidence_changed','Memory evidence changed or is no longer eligible.');}
   for(const anchor of evidence){const record={id:anchor.id};snapshots.set(record,{data:anchor.raw});refs.push({kind:anchor.kind,record});}
   refs.push({kind:'message',record:expect.prompt});
  }
  return typeof outcomeId==='string'?guardedSave(owner,'task-outcome',candidate,outcomeId,refs,expect?.onConflict??(()=>get(owner,'task-outcome',outcomeId))):guardedSave(owner,'task-outcome',candidate,crypto.randomUUID(),refs);
 }
 type AnswerPair={messageId:string;userMessageId:string;conversationId:string};
 const outboxId=(owner:string,messageId:string)=>digest(owner+'\0'+messageId).then(hash=>'outcome-outbox-'+hash.slice(0,40));
 // The conversation transaction assigns consecutive timestamps. Keep both original
 // row texts and times until the guarded insert, including after a split read.
 async function loadPair(owner:string,pair:AnswerPair,outcomeId?:string){
  const refs:[string,string][]=[['message',pair.messageId],['message',pair.userMessageId]];
  if(outcomeId)refs.push(['task-outcome',outcomeId]);
  const [a,p,recorded]=await readRecordRows(database,owner,refs);
  if(!a||!p)throw new OutcomeRecordError('answer_forgotten','The answer was forgotten.');
  const answer=snapshotRow(a,true) as Data,prompt=snapshotRow(p,true) as Data,existing=snapshotRow(recorded??null);
  if(answer.role!=='assistant'||prompt.role!=='user'||answer.conversationId!==pair.conversationId||prompt.conversationId!==pair.conversationId||
   p.created_at!==a.created_at-1||typeof prompt.content!=='string'||typeof answer.taskCaptureId!=='string'||
   existing&&(existing.observableResult?.messageId!==pair.messageId||existing.conversationId!==pair.conversationId||existing.taskCaptureId!==answer.taskCaptureId))
   throw new OutcomeRecordError('pair_mismatch','The observation does not match its committed answer.');
  return {answer,prompt,existing,outcomeId};
 }
 async function recordForPair(owner:string,pair:AnswerPair,loaded:Awaited<ReturnType<typeof loadPair>>,taskCaptureId:unknown,input:Data){
  const {answer,prompt}=loaded;
  if(answer.taskCaptureId!==taskCaptureId)throw new OutcomeRecordError('pair_mismatch','The capture does not match its answer.');
  const revisions=(value:unknown)=>new Map((Array.isArray(value)?value:[]).flatMap((ref:Data)=>ref&&typeof ref.id==='string'&&typeof ref.updatedAt==='number'?[[ref.id,ref.updatedAt] as [string,number]]:[]));
  const outcomeId=loaded.outcomeId??await outcomeIdForMessage(owner,pair.messageId);
  let created=true;
  const onConflict=async()=>{
   const current=await loadPair(owner,pair,outcomeId);
   const unchanged=(a:Data,b:Data)=>{
    const original=snapshots.get(a),latest=snapshots.get(b);
    return original&&latest&&original.data===latest.data&&original.createdAt===latest.createdAt;
   };
   if(!unchanged(answer,current.answer)||!unchanged(prompt,current.prompt))throw new OutcomeRecordError('pair_mismatch','The messages changed during recording.');
   created=false;
   return current.existing;
  };
  const expect={answer,prompt,onConflict,memoryRevisions:revisions(answer.memoryRevisions),wikiRevisions:revisions(answer.wikiRevisions)};
  const outcome=await recordSystemOutcome(owner,{...input,conversationId:pair.conversationId,taskCaptureId,observableResult:{...(input.observableResult||{}),messageId:pair.messageId},outcomeId},expect);
  return {outcome,created};
 }
 const meta=(value:{model?:unknown;routeReason?:unknown;result?:unknown;taskCaptureId?:unknown})=>({taskCaptureId:typeof value.taskCaptureId==='string'?value.taskCaptureId:null,model:typeof value.model==='string'?value.model.slice(0,80):null,routeReason:typeof value.routeReason==='string'?value.routeReason.slice(0,120):null,result:value.result==='failure'?'failure':'answered'});
 /**
  * First failure creates the identifier-only entry; a repeated initial failure
  * only advances its attempt budget (never resets it) and never revives a terminal
  * or leased entry. No entry is created for an answer that is gone.
  */
 async function bumpOutbox(owner:string,pair:AnswerPair,info:ReturnType<typeof meta>,reason:OutcomeFailureCode){
  const now=Date.now(),id=await outboxId(owner,pair.messageId),terminal=!RETRYABLE_OUTCOME_FAILURES.has(reason);
  const fresh={messageId:pair.messageId,userMessageId:pair.userMessageId,conversationId:pair.conversationId,...info,status:terminal?'failed':'retryable',reason,attempts:1,nextAttemptAt:terminal?null:now+30_000};
  await database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'outcome-outbox',?,?,? WHERE EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='message' AND m.id=? AND json_extract(m.data,'$.role')='assistant')
    ON CONFLICT(id) DO UPDATE SET data=json_set(records.data,'$.attempts',COALESCE(json_extract(records.data,'$.attempts'),0)+1,'$.reason',?,'$.status',CASE WHEN ?=1 OR COALESCE(json_extract(records.data,'$.attempts'),0)+1>=? THEN 'failed' ELSE 'retryable' END,'$.nextAttemptAt',?),updated_at=excluded.updated_at
    WHERE records.owner=excluded.owner AND records.kind='outcome-outbox' AND json_extract(records.data,'$.messageId')=? AND json_extract(records.data,'$.status')='retryable' AND COALESCE(json_extract(records.data,'$.leaseUntil'),0)<?`)
   .bind(id,owner,JSON.stringify(fresh),now,now,owner,pair.messageId,reason,terminal?1:0,OUTCOME_RETRY_LIMIT,now+30_000,pair.messageId,now).run();
  const row=await database.prepare("SELECT json_extract(data,'$.status') AS status FROM records WHERE owner=? AND kind='outcome-outbox' AND id=?").bind(owner,id).first<{status:string}>();
  return row?.status==='retryable'?'retryable' as const:'failed' as const;
 }
 const deleteOutbox=async(owner:string,messageId:string)=>{await database.prepare("DELETE FROM records WHERE owner=? AND kind='outcome-outbox' AND id=?").bind(owner,await outboxId(owner,messageId)).run();};
 const retryInput=(entry:Data,answer:Data,prompt:Data)=>{const content=answer.content as Data|undefined;return {objective:String(prompt.content).slice(0,500),sourceIds:answer.sourceIds||[],memoryIds:answer.memoryIds||[],wikiIds:answer.wikiIds||[],model:entry.model??(typeof answer.model==='string'?answer.model.slice(0,80):null),route:{reason:entry.routeReason??null},selectedSourceIds:null,sourceRevisions:answer.sourceRevisions||[],result:entry.result==='failure'?'failure':'answered',completion:answer.completion??null,exploration:null,observableResult:{citationCount:Array.isArray(content?.sources)?content.sources.length:0,stages:[],retried:true},stages:[],usage:null,inputChars:0,attachmentBytes:0,attachmentIds:answer.attachmentIds||[],droppedContext:{},latencyMs:null,phaseTimings:{},costUsd:null,lesson:null};};
 // Only reconciliation may reuse an existing observation. New observations and
 // claimed retries still require the original capture and all dependency fences.
 async function observePair(owner:string,pair:AnswerPair,input?:Data):Promise<OutcomeRecordResult&{created?:boolean}>{
  let info=input;
  try{
   const loaded=await loadPair(owner,pair,input?undefined:await outcomeIdForMessage(owner,pair.messageId));
   if(loaded.existing)return {status:'recorded',outcome:loaded.existing,created:false};
   const {answer,prompt}=loaded;
   info=input??answer;
   const {outcome,created}=await recordForPair(owner,pair,loaded,info.taskCaptureId,input??retryInput({},answer,prompt));
   await deleteOutbox(owner,pair.messageId).catch(()=>undefined);
   return {status:'recorded',outcome,...(input?{}:{created})};
  }catch(error){
   const reason=outcomeFailureCode(error);
   let status:'retryable'|'failed'='failed';
   if(info&&reason!=='pair_mismatch'&&reason!=='answer_forgotten'){
    try{status=await bumpOutbox(owner,pair,meta({...info,routeReason:info.route?.reason}),reason);}catch{/* Diagnostics cannot change the answer. */}
   }
   try{console.warn('oron.outcome',JSON.stringify({status,reason}));}catch{/* Telemetry is best effort. */}
   return {status,reason};
  }
 }
 const recordAnswerOutcome=(owner:string,input:Data,pair:AnswerPair)=>observePair(owner,pair,input);
 const reconcileAnswerOutcome=(owner:string,pair:AnswerPair)=>observePair(owner,pair);
 /**
  * Fenced release of one claimed outbox lease; a superseded worker's token matches
  * nothing and reports `superseded`. The retry budget is judged from the stored
  * attempt count under the same lease token, never from a caller's pre-claim copy.
  */
 async function releaseOutboxClaim(owner:string,messageId:string,token:string,reason:OutcomeFailureCode):Promise<'retryable'|'failed'|'superseded'>{
  const id=await outboxId(owner,messageId),now=Date.now();
  if(reason==='answer_forgotten'||reason==='pair_mismatch'){const removed=await database.prepare("DELETE FROM records WHERE owner=? AND kind='outcome-outbox' AND id=? AND json_extract(data,'$.leaseToken')=?").bind(owner,id,token).run();return removed.meta.changes?'failed':'superseded';}
  const row=await database.prepare(`UPDATE records SET data=json_set(json_remove(data,'$.leaseToken','$.leaseUntil'),'$.status',CASE WHEN ?=1 AND COALESCE(json_extract(data,'$.attempts'),0)<? THEN 'retryable' ELSE 'failed' END,'$.reason',?,'$.nextAttemptAt',?),updated_at=?
    WHERE owner=? AND kind='outcome-outbox' AND id=? AND json_extract(data,'$.leaseToken')=? RETURNING json_extract(data,'$.status') AS status`)
   .bind(RETRYABLE_OUTCOME_FAILURES.has(reason)?1:0,OUTCOME_RETRY_LIMIT,reason,now+60_000,now,owner,id,token).first<{status:string}>();
  return !row?'superseded':row.status==='retryable'?'retryable':'failed';
 }
 /** Bounded retry of retryable observations. Every fence is rechecked; terminal failures create nothing. */
 async function retryOutcomeOutbox(owner:string,options:{messageId?:string;limit?:number}={}){
  const now=Date.now(),limit=Math.max(1,Math.min(5,options.limit??2));
  const due=`json_extract(data,'$.status')='retryable' AND COALESCE(json_extract(data,'$.attempts'),0)<? AND COALESCE(json_extract(data,'$.nextAttemptAt'),0)<=? AND COALESCE(json_extract(data,'$.leaseUntil'),0)<?`;
  const rows=((await database.prepare(`SELECT id,data FROM records WHERE owner=? AND ${outcomeRetryCandidates} AND ${due} ${options.messageId?"AND json_extract(data,'$.messageId')=?":''} ORDER BY updated_at LIMIT ?`).bind(...(options.messageId?[owner,OUTCOME_RETRY_LIMIT,now,now,options.messageId,limit]:[owner,OUTCOME_RETRY_LIMIT,now,now,limit])).all<{id:string;data:string}>()).results||[]);
  const results:Array<{messageId:string;userMessageId:string}&(OutcomeRecordResult|{status:'superseded';reason:OutcomeFailureCode})>=[];
  for(const row of rows){
   const entry=JSON.parse(row.data) as Data,token=crypto.randomUUID();
   // A unique token fences the claim; the attempt budget only ever grows.
   const claim=await database.prepare(`UPDATE records SET data=json_set(data,'$.attempts',COALESCE(json_extract(data,'$.attempts'),0)+1,'$.leaseToken',?,'$.leaseUntil',?,'$.nextAttemptAt',?),updated_at=? WHERE owner=? AND kind='outcome-outbox' AND id=? AND ${due}`).bind(token,now+60_000,now+60_000,now,owner,row.id,OUTCOME_RETRY_LIMIT,now,now).run();
   if(!claim.meta.changes)continue;
   const pair={messageId:String(entry.messageId),userMessageId:String(entry.userMessageId),conversationId:String(entry.conversationId)};
   try{
    const loaded=await loadPair(owner,pair);
    const {outcome}=await recordForPair(owner,pair,loaded,entry.taskCaptureId,retryInput(entry,loaded.answer,loaded.prompt));
    // The stable outcome now exists, so the entry is obsolete whichever worker holds it.
    await deleteOutbox(owner,pair.messageId);
    results.push({...pair,status:'recorded',outcome});
   }catch(error){
    const reason=outcomeFailureCode(error);
    const status=await releaseOutboxClaim(owner,pair.messageId,token,reason).catch(()=>'failed' as const);
    results.push({...pair,status,reason});
   }
  }
  return results;
 }
 /** Counts only: which reason codes are blocking observations. */
 async function outcomeDiagnostics(owner:string){
  const rows=((await database.prepare("SELECT json_extract(data,'$.status') AS status,json_extract(data,'$.reason') AS reason,count(*) AS count FROM records WHERE owner=? AND kind='outcome-outbox' GROUP BY status,reason").bind(owner).all<{status:string;reason:string;count:number}>()).results||[]);
  return {retryable:rows.filter(row=>row.status==='retryable').reduce((sum,row)=>sum+Number(row.count),0),failed:Object.fromEntries(rows.filter(row=>row.status==='failed').map(row=>[row.reason,Number(row.count)]))};
 }
 async function propose(owner:string,input:Data){const definition=validateSkill(input.definition);const outcomeIds=Array.isArray(input.outcomeIds)?input.outcomeIds:[];if(!outcomeIds.length||outcomeIds.length>20)throw new TypeError('Link a skill proposal to observed task outcomes.');const baseSkill=input.baseSkillId?await get(owner,'skill',input.baseSkillId):null;if(input.baseSkillId&&!baseSkill)throw new TypeError('Base skill not found.');const outcomes=[];for(const id of outcomeIds){const outcome=await get(owner,'task-outcome',id);if(!outcome)throw new TypeError('Outcome not found for this owner.');outcomes.push(outcome);}const candidate={definition,outcomeIds,sourceIds:[...new Set(outcomes.flatMap(o=>o.sourceIds||[]))],memoryIds:[...new Set(outcomes.flatMap(o=>o.memoryIds||[]))],wikiIds:[...new Set(outcomes.flatMap(o=>o.wikiIds||[]))],baseSkillId:baseSkill?.id||null,baseVersion:baseSkill?.version||null,status:'proposed',version:1,lesson:typeof input.lesson==='string'?input.lesson.slice(0,2000):'',evaluation:null};const refs=await dependencies(owner,candidate);return guardedSave(owner,'skill-proposal',candidate,crypto.randomUUID(),refs);}
 async function evaluate(owner:string,id:string){const proposal=await get(owner,'skill-proposal',id);if(!proposal)throw new TypeError('Proposal not found.');if(proposal.status==='promoted')throw new TypeError('Promoted proposals are immutable.');const evaluation=evaluateSkill(proposal.definition);return guardedSave(owner,'skill-proposal',{...proposal,evaluation,status:evaluation.passed?'evaluated':'failed'},id,[{kind:'skill-proposal',record:proposal},...await dependencies(owner,proposal)]);}
 async function promote(owner:string,id:string){
  const proposal=await get(owner,'skill-proposal',id);if(!proposal)throw new TypeError('Proposal not found.');const definition=validateSkill(proposal.definition);const evaluation=evaluateSkill(definition);
  for(const sourceId of proposal.sourceIds||[]){const source=await get(owner,'source',sourceId);if(!source||!isSourceEligible(source))throw new TypeError('A proposal source is missing, expired or revoked.');}
  for(const memoryId of proposal.memoryIds||[])if(!await get(owner,'memory',memoryId))throw new TypeError('A proposal memory was forgotten.');
  for(const wikiId of proposal.wikiIds||[])if(!await get(owner,'wiki-page',wikiId))throw new TypeError('A proposal wiki note was removed.');
  if(proposal.status!=='evaluated'||!proposal.evaluation?.passed||!evaluation.passed)throw new TypeError('Replay evaluation must pass before explicit promotion.');
  const base=proposal.baseSkillId?await get(owner,'skill',proposal.baseSkillId):null;if(proposal.baseSkillId&&(!base||base.version!==proposal.baseVersion))throw new TypeError('The base skill changed. Review a fresh proposal.');
  const claim=await database.prepare("UPDATE records SET data=json_set(data,'$.status','promoting') WHERE owner=? AND kind='skill-proposal' AND id=? AND json_extract(data,'$.status')='evaluated'").bind(owner,id).run();if(!claim.meta.changes)throw new TypeError('Proposal promotion already consumed.');
  try{
  const claimed=await get(owner,'skill-proposal',id);if(!claimed)throw new TypeError('Proposal was forgotten.');const refs=[{kind:'skill-proposal',record:claimed},...await dependencies(owner,claimed),...(base?[{kind:'skill',record:base}]:[])];
  const version=base?base.version+1:1;
  const skill=await guardedSave(owner,'skill',{definition,version,proposalId:id,sourceIds:proposal.sourceIds||[],memoryIds:proposal.memoryIds||[],wikiIds:proposal.wikiIds||[],status:'active',reviewedAt:Date.now(),privileges:['draft_reply'],...(proposal.packageMeta?{packageMeta:proposal.packageMeta}:base?.packageMeta?{packageMeta:base.packageMeta}:{})},base?.id||crypto.randomUUID(),refs);
  await guardedSave(owner,'skill-version',{skillId:skill.id,version,definition,sourceIds:proposal.sourceIds||[],memoryIds:proposal.memoryIds||[],wikiIds:proposal.wikiIds||[],privileges:['draft_reply']},crypto.randomUUID(),[{kind:'skill',record:skill},...await dependencies(owner,skill)]);await guardedSave(owner,'skill-proposal',{...proposal,status:'promoted',skillId:skill.id},id,[{kind:'skill-proposal',record:claimed},{kind:'skill',record:skill},...await dependencies(owner,skill)]);return skill;
  }catch(error){await database.prepare("UPDATE records SET data=json_set(data,'$.status','evaluated') WHERE owner=? AND kind='skill-proposal' AND id=? AND json_extract(data,'$.status')='promoting'").bind(owner,id).run();throw error;}
 }
 async function rollback(owner:string,skillId:string,version:number){
  const skill=await get(owner,'skill',skillId);if(!skill)throw new TypeError('Skill not found.');const previous=(await list(owner,'skill-version')).find(v=>v.skillId===skillId&&v.version===version);if(!previous)throw new TypeError('Skill version not found.');const definition=validateSkill(previous.definition);
  const next=await guardedSave(owner,'skill',{...skill,definition,version:skill.version+1,sourceIds:previous.sourceIds||[],memoryIds:previous.memoryIds||[],wikiIds:previous.wikiIds||[],privileges:['draft_reply'],rollbackFrom:skill.version},skillId,[{kind:'skill',record:skill},{kind:'skill-version',record:previous},...await dependencies(owner,previous)]);
  await guardedSave(owner,'skill-version',{skillId,version:next.version,definition,sourceIds:next.sourceIds,memoryIds:next.memoryIds,wikiIds:next.wikiIds,privileges:['draft_reply'],rollbackFrom:skill.version},crypto.randomUUID(),[{kind:'skill',record:next},...await dependencies(owner,next)]);return next;
 }
 async function execute(owner:string,skillId:string,input:string){const skill=await get(owner,'skill',skillId);if(!skill||skill.status!=='active')throw new TypeError('Active reviewed skill not found.');await dependencies(owner,skill);return {output:runSkill(validateSkill(skill.definition),input),skillId,version:skill.version,capability:'draft_reply'};}
 async function state(owner:string){const [outcomes,proposals,skills,versions,outcomeRecording]=await Promise.all([list(owner,'task-outcome'),list(owner,'skill-proposal'),list(owner,'skill'),list(owner,'skill-version'),outcomeDiagnostics(owner)]);return {outcomes,proposals,skills,versions,outcomeRecording,engine:'deterministic-reply-template-v1'};}
 return {recordOutcome,recordSystemOutcome,recordAnswerOutcome,reconcileAnswerOutcome,retryOutcomeOutbox,releaseOutboxClaim,outcomeDiagnostics,propose,evaluate,promote,rollback,execute,state};
}
