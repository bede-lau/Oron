import {sourceRevisionMatches,sourceRevisionSql,type SourceRevisionRef} from './source-revision-proof';
import {sourceExpiryIsCurrent,sourceExpiryIsCurrentSql} from './source-expiry';
/**
 * Durable, D1-serialized conversation turns shared by native chat, the agent
 * gateway and Telegram.
 *
 * - A turn is admitted once per (owner, request key); the same key with the
 *   same payload fingerprint re-attaches, a changed payload conflicts.
 * - Admission allocates a per-conversation sequence in one SQL statement.
 * - Only the oldest open turn of a conversation can be claimed. A claim bumps a
 *   monotonically increasing fence and sets a lease; every consequential write
 *   (task capture, action draft, final message pair + receipt) re-checks it.
 * - The final message pair and the `succeeded` receipt commit in one batch, so
 *   a saved answer is never re-run: replay rebuilds the receipt from current
 *   records under the same deletion/source-revocation checks as chat.
 * - Waiting is a synchronous foreground poll against D1. Nothing here relies on
 *   process-local timers for durability; an abandoned queued turn expires.
 */
import {HttpError} from './auth';
import {db,get,put,type RecordItem} from './store';
import {normalizeAssistantReply} from './format';
import {isSourceEligible} from './knowledge';
import {readContextMessageRefs,type Conversation} from './conversations';
import type {OronAgentReceipt, OronAgentStage} from './agent-ui-contract';
import type {ChatAttachment} from './attachment-types';
import {TURN_FENCE_LOST_MESSAGE,TURN_KIND,contextMessagesGuard,currentPrivacyRevisionSql,turnFenceGuard,turnRecordId,type TurnFence} from './turn-guard';
import {forgottenContextGuard} from './private-context-guard';
import {autoMemorySnapshots,filterEligibleAutoMemories} from './auto-memory';
import {evidenceAnchorScopeSql} from './evidence-anchor-sql';
import {sourceContextGuard} from './source-context-guard';
import {wikiRevisionSql} from './wiki-revision';
import {inheritedSourceGuard,type InheritedSourceProof} from './inherited-source-proof';
import {reconcileReplayFeedback} from './replay-feedback';
import {legacyWorkflowPreviewLimit,legacyWorkflowReceiptFlags,legacyWorkflowReceiptMaskSql} from './workspace-privacy';

export {turnRecordId,type TurnFence};
export type TurnStatus='queued'|'pending'|'succeeded'|'failed'|'unknown'|'cancelled';
export type TurnChannel='web'|'agent'|'telegram'|'brief'|'scheduled-brief'|'scheduled-job';
export type TurnRecord={conversationId:string;requestHash:string;status:TurnStatus;startedAt:number;privacyRevision?:number;sequence?:number;channel?:string;touchedAt?:number;fence?:number;leaseUntil?:number;finishedAt?:number;messageId?:string;userMessageId?:string;errorCode?:string;inheritedSourceProof?:InheritedSourceProof};
export type TurnReceipt=OronAgentReceipt&{attachments?:ChatAttachment[];userContent?:string};
export type TurnOutcome<T>=
  |{kind:'completed';result:T;conversation:TurnReceipt['conversation'];privacyRevision?:number}
  |{kind:'replayed';receipt:TurnReceipt}
  |{kind:'queued';position:number}
  |{kind:'pending'}
  |{kind:'failed';errorCode?:string}
  |{kind:'unknown'}
  |{kind:'unavailable'};

/** Mutable only so tests can shorten waits; production uses these defaults. */
export const TURN_LIMITS={maxOpenPerConversation:8,leaseMs:10*60_000,abandonMs:45_000,durableAbandonMs:3*60_000,waitMs:25_000,backgroundWaitMs:20_000,pollMs:400,retentionMs:7*24*60*60_000};
/** Channels whose queued turn is re-driven by a durable retry (Telegram update
 * row, scheduled tick) rather than a live browser poll. Such a turn keeps its
 * queue position for longer; if it still is not retried it is cancelled
 * terminally (`queue_expired`), never silently re-queued behind later turns. */
const DURABLE_RETRY_CHANNELS=`('telegram','scheduled-brief')`;
const OPEN=`('queued','pending')`;
const TERMINAL=new Set<TurnStatus>(['succeeded','failed','unknown','cancelled']);
/** Failures that must never be re-queued: retrying would reorder or resurrect work. */
const NON_RETRYABLE=`('queue_expired','conversation_deleted')`;
const encoder=new TextEncoder();

/** The browser composed this request before a chat deletion/forget it has not seen. */
export class TurnPrivacyChangedError extends HttpError {
  code='privacy_changed';
  constructor(){super(409,'Private context changed after this message was written. Review it, then send it again.');}
}

/** The commit may have happened but could not be confirmed. Never re-run. */
export class TurnUncertainError extends HttpError {
  code='attempt_unknown';
  constructor(){super(503,'Oron may have saved this answer, but the result could not be confirmed. Check the conversation before sending again.');}
}

export async function turnFingerprint(value:unknown){
  const digest=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
/** One request fingerprint for native chat and the agent gateway, so a stable key
 * can move between transports. Without files it is byte-identical to the
 * gateway's original hash, keeping existing receipts replayable. */
export async function requestFingerprint(input:{owner:string;conversationId:string;message:string;sourceIds?:string[]|null;web?:boolean;files?:Array<{name:string;type:string;size:number;sha256:string}>}){
  const base={owner:input.owner,conversationId:input.conversationId,message:input.message,sourceIds:input.sourceIds??null,web:input.web===true};
  return turnFingerprint(input.files?.length?{...base,files:input.files}:base);
}
export async function bytesFingerprint(bytes:ArrayBuffer|Uint8Array){
  const digest=await crypto.subtle.digest('SHA-256',bytes as BufferSource);
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

function isRecord(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}
function readTurnValue(value:unknown):TurnRecord|null{
  if(!isRecord(value)||typeof value.conversationId!=='string'||typeof value.requestHash!=='string'||typeof value.startedAt!=='number')return null;
  if(!['queued','pending','succeeded','failed','unknown','cancelled'].includes(String(value.status)))return null;
  if(value.status==='succeeded'&&(typeof value.messageId!=='string'||typeof value.userMessageId!=='string'))return null;
  return value as unknown as TurnRecord;
}
export async function readTurn(owner:string,id:string){return readTurnValue(await get(owner,TURN_KIND,id));}

const sameConversation=(alias:string)=>`${alias}.owner=? AND ${alias}.kind='${TURN_KIND}' AND json_extract(${alias}.data,'$.conversationId')=?`;
const openConversationTurns=(alias:string)=>`${sameConversation(alias)} AND json_extract(${alias}.data,'$.status') IN ${OPEN}`;

/** Expire dead holders and abandoned waiters in one conversation. A holder whose
 * lease expired cannot have committed (commit flips status atomically) and is
 * fenced from committing later, so it is a definite failure. Legacy pending
 * records without a fence predate the atomic commit and become `unknown`. */
async function reconcile(owner:string,conversationId:string,now=Date.now()){
  const database=db();
  await database.batch([
    database.prepare(`UPDATE records SET data=json_set(json_remove(data,'$.leaseUntil'),'$.status','failed','$.errorCode','interrupted','$.finishedAt',?),updated_at=?
      WHERE ${openConversationTurns('records')} AND json_extract(data,'$.status')='pending' AND json_type(data,'$.fence') IS NOT NULL AND COALESCE(json_extract(data,'$.leaseUntil'),0)<?`).bind(now,now,owner,conversationId,now),
    database.prepare(`UPDATE records SET data=json_set(data,'$.status','unknown','$.errorCode','legacy_unconfirmed','$.finishedAt',?),updated_at=?
      WHERE ${openConversationTurns('records')} AND json_extract(data,'$.status')='pending' AND json_type(data,'$.fence') IS NULL AND json_extract(data,'$.startedAt')<?`).bind(now,now,owner,conversationId,now-TURN_LIMITS.leaseMs),
    database.prepare(`UPDATE records SET data=json_set(data,'$.status','failed','$.errorCode','abandoned','$.finishedAt',?),updated_at=?
      WHERE ${openConversationTurns('records')} AND json_extract(data,'$.status')='queued' AND COALESCE(json_extract(data,'$.channel'),'') NOT IN ${DURABLE_RETRY_CHANNELS} AND COALESCE(json_extract(data,'$.touchedAt'),json_extract(data,'$.startedAt'))<?`).bind(now,now,owner,conversationId,now-TURN_LIMITS.abandonMs),
    // Every new turn snapshots the privacy revision at admission. A queued turn whose
    // snapshot is older than a later deletion/forget (any channel) is cancelled, never run.
    database.prepare(`UPDATE records SET data=json_set(data,'$.status','cancelled','$.errorCode','privacy_changed','$.finishedAt',?),updated_at=?
      WHERE ${openConversationTurns('records')} AND json_extract(data,'$.status')='queued' AND json_extract(data,'$.privacyRevision') IS NOT NULL AND json_extract(data,'$.privacyRevision')<>${currentPrivacyRevisionSql('records.owner')}`).bind(now,now,owner,conversationId),
    database.prepare(`UPDATE records SET data=json_set(data,'$.status','failed','$.errorCode','queue_expired','$.finishedAt',?),updated_at=?
      WHERE ${openConversationTurns('records')} AND json_extract(data,'$.status')='queued' AND json_extract(data,'$.channel') IN ${DURABLE_RETRY_CHANNELS} AND COALESCE(json_extract(data,'$.touchedAt'),json_extract(data,'$.startedAt'))<?`).bind(now,now,owner,conversationId,now-TURN_LIMITS.durableAbandonMs),
  ]);
}

export type AdmitInput={owner:string;conversationId:string;key:string;requestHash:string;channel:TurnChannel;
  /** Re-queue a definitely uncommitted failed turn under the same key (Telegram, explicit browser Retry). */
  retryFailed?:boolean;
  /** Optional browser-supplied revision: stale input is refused and an explicit retry is
   * re-authorized at it. Every new turn snapshots the current revision regardless. */
  privacyRevision?:number};
export type AdmittedTurn={id:string;owner:string;conversationId:string;record:TurnRecord};

export async function admitTurn(input:AdmitInput):Promise<AdmittedTurn>{
  const {owner,conversationId,key,requestHash,channel}=input;
  if(!key||key.length>200)throw new HttpError(400,'Invalid request key.');
  const revision=input.privacyRevision;
  if(revision!==undefined&&!Number.isSafeInteger(revision))throw new HttpError(400,'Invalid privacy revision.');
  const revisionClause=revision===undefined?'':` AND ${currentPrivacyRevisionSql('?')}=?`;
  const revisionBindings=revision===undefined?[]:[owner,revision];
  const id=turnRecordId(owner,key);
  const database=db();
  const now=Date.now();
  // Cancellation tombstones are kept (content-free) so a deleted chat's keys can never be re-admitted.
  await database.prepare(`DELETE FROM records WHERE owner=? AND kind='${TURN_KIND}' AND json_extract(data,'$.status') NOT IN ('queued','pending','cancelled') AND updated_at<?`).bind(owner,now-TURN_LIMITS.retentionMs).run();
  await reconcile(owner,conversationId,now);
  const nextSequence=`(SELECT COALESCE(MAX(json_extract(t.data,'$.sequence')),0)+1 FROM records t WHERE ${sameConversation('t')})`;
  const openCount=`(SELECT COUNT(*) FROM records o WHERE ${openConversationTurns('o')})`;
  const inserted=await database.prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'${TURN_KIND}',json_object('conversationId',?,'requestHash',?,'status','queued','startedAt',?,'touchedAt',?,'channel',?,'sequence',${nextSequence},'privacyRevision',${currentPrivacyRevisionSql('?')}),?,?
    WHERE EXISTS (SELECT 1 FROM records c WHERE c.owner=? AND c.kind='conversation' AND c.id=?) AND ${openCount}<?${revisionClause}`)
    .bind(id,owner,conversationId,requestHash,now,now,channel,owner,conversationId,owner,now,now,owner,conversationId,owner,conversationId,TURN_LIMITS.maxOpenPerConversation,...revisionBindings).run();
  let record=await readTurn(owner,id);
  if(!inserted.meta.changes){
    // A cancelled key (discarded, forgotten, deleted chat) is a content-free terminal
    // tombstone: it is never re-admitted, whatever payload arrives later.
    // This also holds when its deleted chat was replaced by a fresh default conversation ID.
    if(record?.status==='cancelled')return {id,owner,conversationId:record.conversationId,record};
    if(!record){
      if(!await get(owner,'conversation',conversationId))throw new HttpError(404,'Conversation not found.');
      if(revision!==undefined&&!await privacyRevisionIs(owner,revision))throw new TurnPrivacyChangedError();
      throw new HttpError(429,'Too many messages are waiting in this conversation. Wait for Oron to catch up.');
    }
    if(record.conversationId!==conversationId||record.requestHash!==requestHash)throw new HttpError(409,'This agent attempt cannot be resumed. Send the message again.');
    if(input.retryFailed&&record.status==='failed'){
      // `failed` is only written when no commit can have happened, and the next
      // claim bumps the fence again, so re-queueing cannot duplicate an answer.
      // An explicit browser retry re-authorizes at the fresh revision the owner confirmed
      // (which must be current). An automatic retry keeps its ORIGINAL snapshot, so a
      // forget since then makes the re-queued turn be cancelled by reconcile before any claim.
      const requeued=await database.prepare(`UPDATE records SET data=json_set(json_remove(data,'$.errorCode','$.finishedAt'),'$.status','queued','$.touchedAt',?,'$.sequence',${nextSequence}${revision===undefined?'':",'$.privacyRevision',?"}),updated_at=?
        WHERE owner=? AND kind='${TURN_KIND}' AND id=? AND json_extract(data,'$.status')='failed' AND COALESCE(json_extract(data,'$.errorCode'),'') NOT IN ${NON_RETRYABLE} AND ${openCount}<?${revisionClause}`)
        .bind(now,owner,conversationId,...(revision===undefined?[]:[revision]),now,owner,id,owner,conversationId,TURN_LIMITS.maxOpenPerConversation,...revisionBindings).run();
      if(!requeued.meta.changes&&revision!==undefined&&!await privacyRevisionIs(owner,revision))throw new TurnPrivacyChangedError();
      record=await readTurn(owner,id)||record;
    }
  }
  if(!record)throw new TurnUncertainError();
  return {id,owner,conversationId,record};
}

async function privacyRevisionIs(owner:string,revision:number){
  const row=await db().prepare(`SELECT ${currentPrivacyRevisionSql('?')} AS revision`).bind(owner).first<{revision:number}>();
  return Number(row?.revision)===revision;
}

async function position(turn:AdmittedTurn,sequence:number){
  const row=await db().prepare(`SELECT COUNT(*) AS count FROM records p WHERE ${openConversationTurns('p')} AND p.id<>? AND (json_extract(p.data,'$.status')='pending' OR (json_extract(p.data,'$.status')='queued' AND json_extract(p.data,'$.sequence')<?))`)
    .bind(turn.owner,turn.conversationId,turn.id,sequence).first<{count:number}>();
  return Number(row?.count)||0;
}

type Acquired={kind:'claimed';fence:TurnFence}|{kind:'queued';position:number}|{kind:'state';record:TurnRecord|null};
async function acquire(turn:AdmittedTurn,options:{waitMs?:number;signal?:AbortSignal;onWaiting?:(position:number)=>void}):Promise<Acquired>{
  const database=db();
  const deadline=Date.now()+(options.waitMs??TURN_LIMITS.waitMs);
  let announced=false;
  for(;;){
    const now=Date.now();
    await reconcile(turn.owner,turn.conversationId,now);
    const claimed=await database.prepare(`UPDATE records SET data=json_set(data,'$.status','pending','$.fence',COALESCE(json_extract(data,'$.fence'),0)+1,'$.leaseUntil',?,'$.touchedAt',?),updated_at=?
      WHERE owner=? AND kind='${TURN_KIND}' AND id=? AND json_extract(data,'$.status')='queued'
      AND NOT EXISTS (SELECT 1 FROM records p WHERE p.owner=records.owner AND p.kind='${TURN_KIND}' AND p.id<>records.id
        AND json_extract(p.data,'$.conversationId')=json_extract(records.data,'$.conversationId')
        AND json_extract(p.data,'$.status') IN ${OPEN}
        AND (json_extract(p.data,'$.status')='pending' OR (json_extract(p.data,'$.status')='queued' AND json_extract(p.data,'$.sequence')<json_extract(records.data,'$.sequence'))))
      RETURNING json_extract(data,'$.conversationId') AS conversationId, json_extract(data,'$.fence') AS fence`)
      .bind(now+TURN_LIMITS.leaseMs,now,now,turn.owner,turn.id).first<{conversationId:string;fence:number}>();
    if(claimed)return {kind:'claimed',fence:{id:turn.id,conversationId:claimed.conversationId,fence:claimed.fence}};
    const record=await readTurn(turn.owner,turn.id);
    if(!record||record.status!=='queued')return {kind:'state',record};
    const ahead=await position(turn,record.sequence??0);
    if(!announced){announced=true;try{options.onWaiting?.(ahead);}catch{/* Observers never change turn state. */}}
    if(Date.now()>=deadline||options.signal?.aborted)return {kind:'queued',position:ahead};
    await database.prepare(`UPDATE records SET data=json_set(data,'$.touchedAt',?) WHERE owner=? AND kind='${TURN_KIND}' AND id=? AND json_extract(data,'$.status')='queued'`).bind(Date.now(),turn.owner,turn.id).run();
    await new Promise(resolve=>setTimeout(resolve,TURN_LIMITS.pollMs));
  }
}

async function finish(owner:string,turn:TurnFence,patch:{status:'failed'|'unknown';errorCode:string}){
  const now=Date.now();
  const result=await db().prepare(`UPDATE records SET data=json_set(json_remove(data,'$.leaseUntil'),'$.status',?,'$.errorCode',?,'$.finishedAt',?),updated_at=?
    WHERE owner=? AND kind='${TURN_KIND}' AND id=? AND json_extract(data,'$.status')='pending' AND json_extract(data,'$.fence')=?`)
    .bind(patch.status,patch.errorCode,now,now,owner,turn.id,turn.fence).run();
  return Boolean(result.meta.changes);
}

/** Owner cancellation of a not-yet-committed turn (discard/forget in the browser).
 * Queued or running turns become a non-retryable `cancelled` tombstone, which also
 * revokes a running holder's fence. A committed or terminal turn is left as is. */
export async function cancelTurn(owner:string,id:string,conversationId:string){
  const now=Date.now();
  // Reserve the key first: a POST whose body is still uploading must find a
  // terminal tombstone at admission instead of being admitted after the cancel.
  await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'${TURN_KIND}',json_object('conversationId',?,'requestHash','','status','cancelled','errorCode','owner_cancelled','startedAt',?,'finishedAt',?),?,?`)
    .bind(id,owner,conversationId,now,now,now,now).run();
  await db().prepare(`UPDATE records SET data=json_set(json_remove(data,'$.leaseUntil'),'$.status','cancelled','$.errorCode','owner_cancelled','$.finishedAt',?),updated_at=?
    WHERE owner=? AND kind='${TURN_KIND}' AND id=? AND json_extract(data,'$.conversationId')=? AND json_extract(data,'$.status') IN ${OPEN}`).bind(now,now,owner,id,conversationId).run();
  return readTurn(owner,id);
}

/** Extends the holder's lease while work is visibly progressing. */
export async function renewTurnLease(owner:string,turn:TurnFence){
  const now=Date.now();
  // An already-expired lease is never revived: the holder must not regain authority.
  await db().prepare(`UPDATE records SET data=json_set(data,'$.leaseUntil',?) WHERE owner=? AND kind='${TURN_KIND}' AND id=? AND json_extract(data,'$.status')='pending' AND json_extract(data,'$.fence')=? AND COALESCE(json_extract(data,'$.leaseUntil'),0)>?`)
    .bind(now+TURN_LIMITS.leaseMs,owner,turn.id,turn.fence,now).run();
}

/** Stable action-draft idempotency key for one turn (fits the 200-char key limit).
 * A re-queued failed turn reuses its draft instead of creating a duplicate. */
export async function turnActionKey(turn:TurnFence){return 'turn-action:'+await turnFingerprint(turn.id);}

/** Insert an owner record only while `turn` still holds its fence (no turn: plain put). */
export async function putUnderTurn(owner:string,kind:string,data:Record<string,unknown>,turn?:TurnFence|null):Promise<RecordItem>{
  if(!turn)return put(owner,kind,data);
  const id=crypto.randomUUID(),now=Date.now(),guard=turnFenceGuard(owner,turn);
  const clean={...data};delete clean.id;delete clean.createdAt;delete clean.updatedAt;
  const result=await db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE 1=1${guard.sql}`)
    .bind(id,owner,kind,JSON.stringify(clean),now,now,...guard.bindings).run();
  if(!result.meta.changes)throw new HttpError(409,TURN_FENCE_LOST_MESSAGE);
  return {...clean,id,createdAt:now,updatedAt:now};
}

/** `ask` options bound to a claimed turn: fenced writes plus lease renewal on progress. */
type StageObserver={onStage?:(stage:OronAgentStage)=>void};
export function turnAskOptions<T extends object>(owner:string,turn:TurnFence,options:T):T&StageObserver&{turn:TurnFence}{
  const observer=(options as StageObserver).onStage;
  return {...options,turn,onStage:(stage:OronAgentStage)=>{
    void renewTurnLease(owner,turn).catch(()=>undefined);
    observer?.(stage);
  }};
}

function stringArray(value:unknown):string[]{return Array.isArray(value)?value.filter((item):item is string=>typeof item==='string'):[];}
function revisions(value:unknown):SourceRevisionRef[]{
  if(!Array.isArray(value))return [];
  return value.flatMap(item=>isRecord(item)&&typeof item.id==='string'?[item as SourceRevisionRef]:[]);
}

/** Reconstruct a terminal receipt from current owner-scoped records. Replay is
 * subject to the same deletion, forget and source-revocation boundaries as chat. */
export async function turnReceipt(owner:string,record:TurnRecord):Promise<TurnReceipt|null>{
  if(record.status!=='succeeded'||!record.messageId||!record.userMessageId)return null;
  const [conversation,user,assistant]=await Promise.all([
    get(owner,'conversation',record.conversationId),
    get(owner,'message',record.userMessageId),
    get(owner,'message',record.messageId),
  ]);
  if(!conversation||!user||!assistant||user.role!=='user'||assistant.role!=='assistant'||user.conversationId!==record.conversationId||assistant.conversationId!==record.conversationId)return null;
  const sourceRevisions=revisions(assistant.sourceRevisions);
  const sourceIds=[...new Set([...stringArray(assistant.sourceIds),...sourceRevisions.map(ref=>ref.id)])];
  const memoryIds=stringArray(assistant.memoryIds),wikiIds=stringArray(assistant.wikiIds);
  const [sources,memories,wiki]=await Promise.all([
    Promise.all(sourceIds.map(id=>get(owner,'source',id))),
    Promise.all(memoryIds.map(id=>get(owner,'memory',id))),
    Promise.all(wikiIds.map(id=>get(owner,'wiki-page',id))),
  ]);
  if(sources.some((source,index)=>!source||!isSourceEligible(source)||(()=>{
    const saved=sourceRevisions.find(ref=>ref.id===sourceIds[index]);
    return saved&&(!sourceRevisionMatches(source,saved)||!sourceExpiryIsCurrent(saved.expiresAt));
  })())||memories.some(item=>!item)||wiki.some(item=>!item))return null;
  // Learned memories: the ORIGINAL revision the answer used must still be current, and
  // each must still be eligible with its exact supporting evidence (anchor/quote/hash/URL);
  // current existence alone is not enough. Raw evidence snapshots are only compared below.
  const memoryRevisionRefs=Array.isArray(assistant.memoryRevisions)?(assistant.memoryRevisions as unknown[]).flatMap(ref=>isRecord(ref)&&typeof ref.id==='string'&&typeof ref.updatedAt==='number'?[{id:ref.id,updatedAt:ref.updatedAt}]:[]):[];
  const wikiRevisionRefs=Array.isArray(assistant.wikiRevisions)?(assistant.wikiRevisions as unknown[]).filter(ref=>isRecord(ref)&&typeof ref.id==='string'&&typeof ref.updatedAt==='number'):[];
  if(memoryRevisionRefs.some(ref=>{const row=memories.find(memory=>memory?.id===ref.id);return !row||row.updatedAt!==ref.updatedAt;}))return null;
  const presentMemories=memories.filter((memory):memory is NonNullable<typeof memory>=>!!memory);
  if((await filterEligibleAutoMemories(owner,presentMemories)).length!==presentMemories.length)return null;
  let evidenceSnapshots:{memoryId:string;kind:string;id:string;raw:string}[];
  try{evidenceSnapshots=await autoMemorySnapshots(owner,presentMemories);}catch{return null;}
  // Every recalled message the answer drew on must still exist in its own conversation.
  const contextMessages=readContextMessageRefs(assistant.contextMessageRefs);
  const lineage=await Promise.all(contextMessages.map(ref=>get(owner,'message',ref.id)));
  if(lineage.some((message,index)=>!message||message.conversationId!==contextMessages[index].conversationId))return null;
  const lineageConversations=await Promise.all([...new Set(contextMessages.map(ref=>ref.conversationId))].map(id=>get(owner,'conversation',id)));
  if(lineageConversations.some(item=>!item))return null;
  // The reads above are separate statements; a forget/deletion can land between
  // them. Re-check every dependency in ONE statement (a consistent snapshot) after
  // reading the content, so a receipt is only disclosed if all of it still stood.
  const derivedRefs=[...memoryIds.map(id=>({kind:'memory',id})),...wikiIds.map(id=>({kind:'wiki-page',id}))];
  const derivedSources=sourceContextGuard(owner,derivedRefs);
  const inheritedSources=inheritedSourceGuard(owner,record.inheritedSourceProof);
  const forget=forgottenContextGuard(owner,[
    ...sourceIds.map(id=>({kind:'source',id})),
    ...derivedRefs,
    ...contextMessages.map(ref=>({kind:'message',id:ref.id})),
    {kind:'message',id:record.messageId},{kind:'message',id:record.userMessageId},
  ]);
  const lineageGuard=contextMessagesGuard(owner,contextMessages);
  const sourceRefs=JSON.stringify(sourceIds.map(id=>sourceRevisions.find(ref=>ref.id===id)??{id}));
  // Check legacy workflow copies and read their host preview in the same closing snapshot
  // as the other proofs. A retained reply can share a host with a retired stored preview.
  const privacyRevision=currentPrivacyRevisionSql('c.owner');
  const legacyWorkflow=legacyWorkflowReceiptMaskSql('c.owner',privacyRevision,'?','c.id',"c.data->>'$.preview'");
  const still=await db().prepare(`SELECT ${legacyWorkflow} AS legacyMask,c.data->'$.preview' AS currentPreview,
    ${privacyRevision} AS privacyRevision FROM records c WHERE c.owner=? AND c.kind='conversation' AND c.id=?
    AND EXISTS (SELECT 1 FROM records u WHERE u.owner=c.owner AND u.kind='message' AND u.id=? AND json_extract(u.data,'$.conversationId')=c.id)
    AND EXISTS (SELECT 1 FROM records a WHERE a.owner=c.owner AND a.kind='message' AND a.id=? AND json_extract(a.data,'$.conversationId')=c.id)
    AND (NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records mr WHERE mr.owner=c.owner AND mr.kind='memory' AND mr.id=json_extract(ref.value,'$.id') AND mr.updated_at=json_extract(ref.value,'$.updatedAt')))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records w WHERE w.owner=c.owner AND w.kind='wiki-page' AND w.id=json_extract(ref.value,'$.id') AND ${wikiRevisionSql('w','ref.value')})))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records ea WHERE ea.owner=c.owner AND ea.kind=json_extract(ref.value,'$.kind') AND ea.id=json_extract(ref.value,'$.id') AND ea.data=json_extract(ref.value,'$.raw') AND ${evidenceAnchorScopeSql('ea')}))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN records s ON s.owner=c.owner AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
      WHERE s.id IS NULL OR json_extract(s.data,'$.status') NOT IN ('ready','stale')
      OR COALESCE(json_extract(s.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten')
      OR NOT ${sourceExpiryIsCurrentSql("json_extract(s.data,'$.expiresAt')")}
      OR NOT ${sourceExpiryIsCurrentSql("json_extract(ref.value,'$.expiresAt')")}
      OR NOT ${sourceRevisionSql('s','ref.value',"json_extract(ref.value,'$.revision')")})
    ${lineageGuard.sql} ${forget.sql} ${derivedSources.sql}${inheritedSources.sql}`)
    .bind(record.messageId,owner,record.conversationId,record.userMessageId,record.messageId,JSON.stringify(memoryRevisionRefs),JSON.stringify(wikiRevisionRefs),JSON.stringify(evidenceSnapshots),sourceRefs,...lineageGuard.bindings,...forget.bindings,...derivedSources.bindings,...inheritedSources.bindings).first<{legacyMask:number;currentPreview:string|null;privacyRevision:number|string|null}>();
  const {reply,fullPreview,previewPrefix,splitPreview}=legacyWorkflowReceiptFlags;
  if(!still||(still.legacyMask&reply))return null;
  try{
    const savedPreview:unknown=still.currentPreview===null?'':JSON.parse(still.currentPreview);
    const preview=typeof savedPreview==='string'?savedPreview:'';
    // Append slices UTF-16 units. The SQL repair slices Unicode code points.
    const utf16Cutoff=preview.length===legacyWorkflowPreviewLimit;
    const retiredPreview=(still.legacyMask&fullPreview)
      || ((still.legacyMask&splitPreview)&&utf16Cutoff)
      || ((still.legacyMask&previewPrefix)&&(utf16Cutoff||[...preview].length===legacyWorkflowPreviewLimit));
    return {
      messageId:record.messageId,
      userMessageId:record.userMessageId,
      conversationId:record.conversationId,
      createdAt:assistant.createdAt,
      reply:normalizeAssistantReply(assistant.content),
      actionIds:stringArray(assistant.actionIds),
      ...(assistant.venueResearch&&typeof assistant.venueResearch==='object'?{venueResearch:assistant.venueResearch as import('./venue-receipt').VenueResearchReceipt}:{}),
      conversation:{...conversation,preview:retiredPreview?'':preview} as Conversation,
      ...(Array.isArray(user.attachments)&&user.attachments.length?{attachments:user.attachments as ChatAttachment[]}:{}),
      ...(typeof user.content==='string'?{userContent:user.content}:{}),
      privacyRevision:Number(still.privacyRevision)||0,
    };
  }catch{return null;}
}

/** A validated terminal replay repairs its committed pair's correction feedback (a crash
 * between the append and its recording leaves no outcome/outbox), using the receipt's exact
 * IDs and the guarded idempotent protocol; the task itself is never re-run. Recovery is
 * awaited, so the receipt is re-validated afterwards: a forget/deletion that landed during
 * recovery must not disclose the stale saved reply. */
async function replayReceipt(owner:string,record:TurnRecord):Promise<TurnReceipt|null>{
  const receipt=await turnReceipt(owner,record);
  if(!receipt)return null;
  await reconcileReplayFeedback(owner,{messageId:receipt.messageId,userMessageId:receipt.userMessageId,conversationId:receipt.conversationId});
  return turnReceipt(owner,record);
}

function errorCode(error:unknown){return error instanceof HttpError?`http_${error.status}`:'agent_failed';}

/** Run work under a claimed fence. If work throws, the D1 turn state decides:
 * a committed answer is replayed, a still-held uncommitted turn becomes a
 * definite failure, anything unreadable is reported as uncertain. */
async function runClaimed<T>(owner:string,turn:TurnFence,work:(turn:TurnFence)=>Promise<T>):Promise<TurnOutcome<T>>{
  try{
    const result=await work(turn);
    // Completion is reported only for a confirmed committed receipt matching
    // this result. Every production `ask` path commits it with its append; any
    // other return is unconfirmed: unblock the conversation, never look successful.
    let current:TurnRecord|null;
    try{current=await readTurn(owner,turn.id);}catch{throw new TurnUncertainError();}
    const resultId=isRecord(result)?result.id:undefined;
    if(current?.status==='succeeded'&&typeof resultId==='string'&&current.messageId===resultId){
      // The first response obeys the same canonical receipt checks as a replay: a
      // forget/deletion right after the append must not let this reply be disclosed.
      let receipt:TurnReceipt|null;
      try{receipt=await turnReceipt(owner,current);}catch{throw new TurnUncertainError();}
      return receipt?{kind:'completed',result,conversation:receipt.conversation,privacyRevision:receipt.privacyRevision}:{kind:'unavailable'};
    }
    if(current?.status==='pending'&&current.fence===turn.fence){try{await finish(owner,turn,{status:'unknown',errorCode:'uncommitted_result'});}catch{/* Lease expiry reconciles it. */}}
    return {kind:'unknown'};
  }catch(error){
    if(error instanceof TurnUncertainError)throw error;
    let current:TurnRecord|null;
    try{current=await readTurn(owner,turn.id);}catch{throw new TurnUncertainError();}
    if(current?.status==='succeeded'){
      let receipt:TurnReceipt|null;
      try{receipt=await replayReceipt(owner,current);}catch{throw new TurnUncertainError();}
      // Saved, but its content or context has since been removed: never disclose it.
      return receipt?{kind:'replayed',receipt}:{kind:'unavailable'};
    }
    if(current?.status==='pending'&&current.fence===turn.fence){
      try{await finish(owner,turn,{status:'failed',errorCode:errorCode(error)});}catch{/* Lease expiry fails it later. */}
    }
    throw error;
  }
}

/** Continue an admitted turn: wait for its predecessors (bounded), then run or replay. */
export async function continueTurn<T>(turn:AdmittedTurn,work:(turn:TurnFence)=>Promise<T>,options:{waitMs?:number;signal?:AbortSignal;onWaiting?:(position:number)=>void}={}):Promise<TurnOutcome<T>>{
  const acquired=await acquire(turn,options);
  if(acquired.kind==='claimed')return runClaimed(turn.owner,acquired.fence,work);
  if(acquired.kind==='queued')return acquired;
  const record=acquired.record;
  if(!record)return {kind:'unavailable'};
  if(record.status==='pending')return {kind:'pending'};
  if(record.status==='failed')return {kind:'failed',errorCode:record.errorCode};
  if(record.status==='unknown')return {kind:'unknown'};
  if(record.status==='cancelled')return {kind:'unavailable'};
  if(TERMINAL.has(record.status)){
    const receipt=await replayReceipt(turn.owner,record);
    return receipt?{kind:'replayed',receipt}:{kind:'unavailable'};
  }
  return {kind:'unknown'};
}

export async function executeTurn<T>(input:AdmitInput&{waitMs?:number;signal?:AbortSignal;onWaiting?:(position:number)=>void},work:(turn:TurnFence)=>Promise<T>){
  return continueTurn(await admitTurn(input),work,input);
}
