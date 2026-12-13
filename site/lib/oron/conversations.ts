import { splitRead } from "./split-read";
import { PRIVACY_REVISION_KIND, privacyRevisionId } from './turn-guard';
import {storedMessageAttachment} from "../../db/message-attachment-sql.ts";
import {isWorkflowResponse,messageConversation,workflowRequestMarker} from "../../db/workflow-history-sql";
import {sourceRevisionSql,type SourceRevisionRef} from './source-revision-proof';
import {sourceExpiryIsCurrentSql} from './source-expiry';
import {wikiRevisionSql} from './wiki-revision';
import {inheritedSourceGuard,messageSourceProofId,messageSourceProofKind} from './inherited-source-proof';
/** Owner-scoped conversation storage. Existing single-stream messages are retained. */
import type { ChatAttachment } from "./attachment-types";
import {getManyRecordRows} from './store';
import { normalizePlainText } from "./format.ts";
import {forgottenContextGuard,forgottenMessageIdsQuery} from "./private-context-guard.ts";
import {signupChangeStatement,type LumaSignupChange,type SignupGuard} from './luma-signup-store';
import {evidenceAnchorScopeSql} from "./evidence-anchor-sql.ts";
import {sourceContextGuard} from "./source-context-guard.ts";
import {TURN_KIND,contextMessagesGuard,currentPrivacyRevisionSql,turnFenceGuard,type ContextMessageRef,type TurnFence} from "./turn-guard.ts";
import {behaviorSuppressionStatement} from "./behavior-suppression.ts";
import {behaviorSuppressionKeys} from "./behavior-semantic.ts";
import {attachCompletionPlan,commitmentSnapshotGuard,type CommitmentSnapshot,type CompletionBinding} from "./commitment-outcome-store.ts";
import {stopWorkflowStatements,type WorkflowStopChange} from "./workflow-store.ts";
import {commitCapturedFollowup,commitmentCaptureGuard,type CommitmentCapture} from "./commitment-capture-store.ts";
import type {RideOutcome} from "./ride-handoff.ts";
import {completedLegacyWorkflowEraseSql,legacyWorkflowOrphanRootSql,legacyWorkflowReadCertificatePrefix,ownerErasePendingSql,
  pendingWorkspaceForgetKind,pendingWorkspaceForgetPrefix,workflowContextAnchorSql,workflowCopyBindingSql} from './workspace-privacy';
/** Validated lineage refs; malformed entries are dropped, never trusted. */
export function readContextMessageRefs(value:unknown):ContextMessageRef[]{
  if(!Array.isArray(value))return [];
  return value.flatMap(item=>item&&typeof item==='object'&&typeof (item as ContextMessageRef).id==='string'&&typeof (item as ContextMessageRef).conversationId==='string'?[{id:(item as ContextMessageRef).id,conversationId:(item as ContextMessageRef).conversationId}]:[]);
}
export type Conversation = { id: string; title: string; preview: string; messageCount: number; createdAt: number; updatedAt: number };
/** Transient connection comparison; never copied into message details. */
export type GoogleConnectionGuard = {field:'googleRefreshToken'|'googleAccessToken';value:string;contactsConnectionId?:string};
export type NotionConnectionGuard = {field:'notionToken';value:string};
export type ConnectionCredentialGuard = GoogleConnectionGuard|NotionConnectionGuard;
export type Message = { privateCalculation?: boolean; privateRide?: boolean; attachments?:ChatAttachment[];attachmentIds?:string[]; memoryIds?:string[];wikiIds?:string[];unscopedContext?:boolean; sourceIds?: string[];gmailMessageIds?:string[];researchResourceUrls?:string[];taskCaptureId?:string;completion?:{checks?:{id:string;status:string}[]}; sourceRevisions?: SourceRevisionRef[]; contextSourceIds?:string[]; id: string; role: string; content: unknown; conversationId: string; createdAt: number; updatedAt: number };
type Row = { id: string; data: string; created_at: number; updated_at: number };
type Cursor = { time: number; id: string };
const decode = <T>(row: Row): T => ({ ...JSON.parse(row.data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at });
const earlierAttachmentExists = `EXISTS (SELECT 1 FROM records earlier WHERE earlier.owner=m.owner AND earlier.kind='message' AND (earlier.data ->> '$.conversationId')=(m.data ->> '$.conversationId') AND earlier.created_at<=m.created_at AND ${storedMessageAttachment('earlier.data')})`;
const latestRideOutcomeQuery = `FROM records WHERE owner=? AND kind='message'
  AND json_extract(data,'$.conversationId')=? AND json_extract(data,'$.role')='assistant'
  AND json_extract(data,'$.privateRide')=1 AND json_type(data,'$.rideOutcome')='object'
  ORDER BY created_at DESC,id DESC LIMIT 1`;
const encodeCursor = (time: number, id: string) => btoa(JSON.stringify({ time, id }));
function cursor(value?: string | null): Cursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(atob(value));
    if (!Number.isSafeInteger(parsed.time) || typeof parsed.id !== "string" || parsed.id.length > 200) throw new Error();
    return parsed;
  } catch { throw new TypeError("The history cursor is invalid."); }
}
export const conversationTitle = (message: string) => message.replace(/\s+/g, " ").trim().slice(0, 80) || "New chat";

function flattenAssistantReply(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const reply = value as Record<string, unknown>;
  if (typeof reply.summary !== "string") return null;

  const parts: string[] = [reply.summary];
  if (Array.isArray(reply.sections)) {
    for (const section of reply.sections) {
      if (!section || typeof section !== "object" || Array.isArray(section)) continue;
      const record = section as Record<string, unknown>;
      if (typeof record.title === "string") parts.push(record.title);
      if (Array.isArray(record.items)) parts.push(...record.items.filter((item): item is string => typeof item === "string"));
    }
  }
  if (Array.isArray(reply.sources)) {
    for (const source of reply.sources) {
      if (!source || typeof source !== "object" || Array.isArray(source)) continue;
      const record = source as Record<string, unknown>;
      if (typeof record.title === "string") parts.push(record.title);
      if (typeof record.url === "string") parts.push(record.url);
    }
  }
  if (typeof reply.followUp === "string") parts.push(reply.followUp);
  return parts.map(normalizePlainText).filter(Boolean).join("\n");
}

function searchContent(message: Message): string {
  if (message.role === "assistant") {
    let content = message.content;
    if (typeof content === "string") {
      const encoded = content;
      try { content = JSON.parse(encoded) as unknown; } catch { return encoded; }
    }
    const flattened = flattenAssistantReply(content);
    if (flattened !== null) return flattened;
  }
  return typeof message.content === "string" ? message.content : JSON.stringify(message.content);
}

/** Durable owner privacy revision: bumped in the same batch as every chat deletion
 * or forget, so offline browser copies written before it can be detected. */
export { PRIVACY_REVISION_KIND, privacyRevisionId } from './turn-guard';
type SourceRevocationFence={sourceId:string;revision:number;generation:string|null;status:'revoking'};
const sourceFenceSql=()=>"EXISTS (SELECT 1 FROM records revoked_source WHERE revoked_source.owner=? AND revoked_source.kind='source' AND revoked_source.id=? AND COALESCE(json_extract(revoked_source.data,'$.revision'),0)=? AND COALESCE(json_extract(revoked_source.data,'$.status'),'')=? AND COALESCE(json_extract(revoked_source.data,'$.revokedConnectionId'),NULL) IS ?)";
const sourceFenceBindings=(owner:string,fence:SourceRevocationFence)=>[owner,fence.sourceId,fence.revision,fence.status,fence.generation] as const;
/** Whole-owner messageCount recount, run inside the same batch right after a message deletion so it counts exactly what that
 * transaction left (no preselected conversation list, so a message appended between the dependency read and the batch is
 * counted). The per-conversation totals come from ONE materialised pass over the owner's messages: the former correlated
 * COUNT(*) read every message row once per conversation (8.0M rows at 20k messages x 400 chats on D1) and only avoided that with
 * the 0002 partial index when the comparison was index-usable; this form reads about 5 rows per message with or without that index.
 * The group key is CAST to TEXT because the original comparison applied records.id's TEXT affinity to the JSON value (a numeric
 * conversationId 1 counted towards conversation '1'); grouping raw JSON values would keep 1 and '1' apart and undercount
 * (docs/memory-read-cost-2026-11-08/recount-equivalence-d1.txt). Conversations with no remaining messages get 0. */
export function messageCountRecount(database:D1Database,owner:string,sourceFence?:SourceRevocationFence,conversationIds:string[]=[]){
  return database.prepare(`WITH g AS MATERIALIZED (SELECT CAST(m.data ->> '$.conversationId' AS TEXT) AS cid,COUNT(*) AS n FROM records m WHERE m.owner=? AND m.kind='message' GROUP BY cid)
    UPDATE records SET data=json_set(data,'$.messageCount',COALESCE((SELECT n FROM g WHERE g.cid=records.id),0)) WHERE owner=? AND kind='conversation'${sourceFence?` AND id IN (SELECT value FROM json_each(?)) AND ${sourceFenceSql()}`:''}`).bind(owner,owner,...(sourceFence?[JSON.stringify(conversationIds),...sourceFenceBindings(owner,sourceFence)]:[]));
}

type EraseGuard = {sql:string;bindings:readonly (string|number|null)[]};

/** Retire waiting media in the erase's D1 batch, including when only image references exist. */
async function eraseStagedTelegramMedia(database:D1Database,owner:string,guard?:EraseGuard){
  const fence=guard?.sql??'',bindings=guard?.bindings??[];
  const statements=[database.prepare(`DELETE FROM records WHERE owner=? AND kind='telegram-image-ref'${fence}`)
    .bind(owner,...bindings)];
  if(await database.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='telegram_updates'").first()){
    // The row stays as a deduplication tombstone even when no payload remains.
    statements.push(database.prepare(`UPDATE telegram_updates SET status='failed',payload=NULL,updated_at=?
      WHERE payload IS NOT NULL AND status IN ('pending','processing','sending')
      AND (json_type(payload,'$.message.photo') IS NOT NULL OR json_type(payload,'$.message.document') IS NOT NULL
        OR json_type(payload,'$.message.reply_to_message.photo') IS NOT NULL OR json_type(payload,'$.message.reply_to_message.document') IS NOT NULL)${fence}`)
      .bind(Date.now(),...bindings));
  }
  return statements;
}

/** Remove the displayed workflow copies that demonstrably used a message from the erased chat. */
async function workflowOriginEraseStatements(database:D1Database,owner:string,id:string,legacyFenceId?:string){
  const fence = `owner=? AND kind='forget-tombstone' AND json_extract(data,'$.targetKind')='conversation' AND json_extract(data,'$.targetId')=?${legacyFenceId
    ? " AND records.id=? AND json_type(data,'$.legacyWorkflowRepairVersion') IS NULL AND NOT EXISTS (SELECT 1 FROM records live WHERE live.id=?)" : ''}`;
  const fenceBindings=legacyFenceId?[owner,id,legacyFenceId,id]:[owner,id];
  const copyIds = `SELECT saved.value FROM records, json_each(records.data,'$.workflowCopyIds') saved WHERE ${fence}`;
  const anchor = workflowContextAnchorSql;
  const anchorId = `${anchor}->>'$.id'`,anchorHost = `${anchor}->>'$.conversationId'`;
  const liveEdge = `original.owner=run.owner AND original.kind='message' AND ${messageConversation('original.data')}=${anchorHost}`;
  // On older completed erases the exact root no longer exists. Only its saved,
  // well-formed anchor may be absent. A contradictory live row never qualifies.
  const ancestor = legacyFenceId ? `LEFT JOIN records original ON original.id=${anchorId}`
    : `JOIN records original ON original.id=${anchorId} AND ${liveEdge}`;
  const legacyRoots = legacyFenceId ? `AND (${liveEdge} OR (original.id IS NULL AND ${anchorHost}=? AND json_type(${anchor},'$.id')='text' AND ${anchorId}<>''))` : '';
  const repairedCopies = `EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='message' AND m.id IN (${copyIds}))`;
  const guard = {sql:` AND ${repairedCopies}`,bindings:[owner,...fenceBindings]};
  const media = legacyFenceId ? await eraseStagedTelegramMedia(database,owner,guard) : [];
  return [
    // Materialize proven edges before any row is erased. UNION visits each
    // copied message/host once even if the historical graph contains a cycle.
    database.prepare(`WITH RECURSIVE edges AS MATERIALIZED (
      SELECT DISTINCT copy.id,${messageConversation('copy.data')} AS hostId,
        ${anchorId} AS originId,${anchorHost} AS originHostId
      FROM records run JOIN records copy ON ${workflowCopyBindingSql('run','copy')}
      JOIN json_each(run.data,'$.lineage.contextMessageRefs') ref ON ref.type='object'
      ${ancestor}
      WHERE run.owner=? AND run.kind='workflow-run' AND ${messageConversation('run.data')}<>? ${legacyRoots}
    ), copies(id,hostId) AS (
      SELECT id,hostId FROM edges WHERE originHostId=?
      UNION
      SELECT edge.id,edge.hostId FROM copies JOIN edges edge ON edge.originId=copies.id AND edge.originHostId=copies.hostId
    ) UPDATE records SET data=json_set(data,'$.workflowCopyIds',json((
      SELECT json_group_array(value) FROM (
        SELECT value FROM json_each(records.data,'$.workflowCopyIds') UNION SELECT id FROM copies ORDER BY value
      )
    ))) WHERE ${fence} AND EXISTS (SELECT 1 FROM copies)`).bind(owner,id,...(legacyFenceId?[id]:[]),id,...fenceBindings),
    database.prepare(`WITH retired AS MATERIALIZED (
      SELECT m.id,${messageConversation('m.data')} AS hostId FROM records m WHERE m.owner=? AND m.kind='message' AND m.id IN (${copyIds})
    ) UPDATE records AS host SET data=json_set(host.data,
      '$.messageCount',(SELECT COUNT(*) FROM records m WHERE m.owner=host.owner AND m.kind='message'
        AND ${messageConversation('m.data')}=host.id AND m.id NOT IN (SELECT id FROM retired)),
      '$.preview',COALESCE((SELECT CASE
        WHEN m.data->>'$.privateCall'=1 THEN 'Private call handoff'
        WHEN m.data->>'$.privateRide'=1 THEN 'Private ride handoff'
        WHEN m.data->>'$.privateCalculation'=1 THEN 'Private budget calculation'
        WHEN json_type(host.data,'$.preview')='text' AND instr(m.data->>'$.content.summary',host.data->>'$.preview')=1
          AND m.id=(SELECT latest.id FROM records latest WHERE latest.owner=host.owner AND latest.kind='message'
            AND ${messageConversation('latest.data')}=host.id AND latest.data->>'$.role'='assistant'
            ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1)
          THEN host.data->>'$.preview'
        ELSE substr(m.data->>'$.content.summary',1,160) END
        FROM records m WHERE m.owner=host.owner AND m.kind='message' AND ${messageConversation('m.data')}=host.id
          AND m.data->>'$.role'='assistant' AND m.id NOT IN (SELECT id FROM retired)
        ORDER BY m.created_at DESC,m.id DESC LIMIT 1),''))
    WHERE host.owner=? AND host.kind='conversation' AND host.id IN (SELECT hostId FROM retired)`).bind(owner,...fenceBindings,owner),
    database.prepare(`DELETE FROM records WHERE owner=? AND kind='${messageSourceProofKind}'
      AND id IN (SELECT '${messageSourceProofKind}-'||value FROM (${copyIds}))`).bind(owner,...fenceBindings),
    ...media,
    ...(legacyFenceId?[database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,'${PRIVACY_REVISION_KIND}','{"revision":1}',?,? WHERE ${repairedCopies}
      ON CONFLICT(id) DO UPDATE SET data=json_set(records.data,'$.revision',COALESCE(json_extract(records.data,'$.revision'),0)+1),updated_at=excluded.updated_at WHERE records.owner=excluded.owner`)
      .bind(privacyRevisionId(owner),owner,Date.now(),Date.now(),...guard.bindings)]:[]),
    database.prepare(`DELETE FROM records WHERE owner=? AND kind='message' AND id IN (${copyIds})`).bind(owner,...fenceBindings),
    ...(legacyFenceId?[database.prepare(`UPDATE records SET data=json_set(data,'$.legacyWorkflowRepairVersion',1) WHERE ${fence}`).bind(...fenceBindings)]:[]),
  ];
}

/** Repair one already-completed legacy erase per maintenance wake, with no reads on UI paths. */
export async function repairLegacyWorkflowErase(database:D1Database,owner:string,now=Date.now()){
  const key=`legacy-workflow-erase-repair-v1:${owner}`;
  const load=async()=>(await database.prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{value:string}>())?.value??null;
  let window=await load();
  if(window===null){
    await database.prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) VALUES(?,?,?)').bind(key,String(now),now).run();
    window=await load();
  }
  if(window===null||window==='complete')return;
  const cutoff=Number(window);
  if(!Number.isSafeInteger(cutoff))throw new Error('Legacy workflow repair state is invalid.');
  const eligible=`${completedLegacyWorkflowEraseSql('?','records')} AND created_at<=?`;
  const root=await database.prepare(`SELECT id,json_extract(data,'$.targetId') AS targetId FROM records WHERE ${eligible}
    ORDER BY created_at,id LIMIT 1`).bind(owner,cutoff).first<{id:string;targetId:string}>();
  if(root){
    await database.batch(await workflowOriginEraseStatements(database,owner,root.targetId,root.id));
    return;
  }
  await database.prepare(`UPDATE keys SET value='complete',updated_at=? WHERE key=? AND value=?
    AND NOT EXISTS (SELECT 1 FROM records WHERE ${eligible})`).bind(now,key,window,owner,cutoff).run();
}

/** An authenticated projection may finish one already-authorized, positively proved legacy erase. */
export async function repairProvenLegacyWorkflowErase(database:D1Database,owner:string){
  const root=await database.prepare(`SELECT id,targetId FROM (${legacyWorkflowOrphanRootSql('?')})
    WHERE NOT ${ownerErasePendingSql('?')}`).bind(owner,owner).first<{id:string;targetId:string}>();
  if(!root)return;
  await database.batch([
    ...await workflowOriginEraseStatements(database,owner,root.targetId,root.id),
    database.prepare(`INSERT INTO keys(key,value,updated_at)
      SELECT ?,CAST(${currentPrivacyRevisionSql('scope.owner')} AS TEXT),? FROM (SELECT ? AS owner) scope
      WHERE NOT EXISTS (${legacyWorkflowOrphanRootSql('scope.owner')})
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE keys.value<>excluded.value`)
      .bind(legacyWorkflowReadCertificatePrefix+owner,Date.now(),owner),
  ]);
}

export function conversationStore(database: D1Database) {
  const bumpPrivacyRevision = (owner: string,sourceFence?:SourceRevocationFence) => {
    const now=Date.now();
    if(sourceFence)return database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'${PRIVACY_REVISION_KIND}','{"revision":1}',?,? WHERE ${sourceFenceSql()}
      ON CONFLICT(id) DO UPDATE SET data=json_set(records.data,'$.revision',COALESCE(json_extract(records.data,'$.revision'),0)+1),updated_at=excluded.updated_at WHERE records.owner=excluded.owner`).bind(privacyRevisionId(owner),owner,now,now,...sourceFenceBindings(owner,sourceFence));
    return database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'${PRIVACY_REVISION_KIND}','{"revision":1}',?,?)
      ON CONFLICT(id) DO UPDATE SET data=json_set(records.data,'$.revision',COALESCE(json_extract(records.data,'$.revision'),0)+1),updated_at=excluded.updated_at WHERE records.owner=excluded.owner`).bind(privacyRevisionId(owner),owner,now,now);
  };
  async function get(owner: string, id: string) {
    const row = await database.prepare("SELECT * FROM records WHERE owner=? AND kind='conversation' AND id=?").bind(owner, id).first<Row>();
    return row ? decode<Conversation>(row) : null;
  }
  async function ensureLegacy(owner: string) {
    const id = `legacy:${owner}`;
    const marker = `legacy-conversations:${owner}`;
    // Legacy messages can only predate conversation records. The marker avoids a
    // JSON scan on every state read; the batch keeps a concurrent first read from
    // observing a completed marker without the corresponding migration.
    if (await database.prepare("SELECT 1 FROM keys WHERE key=?").bind(marker).first()) return id;
    await database.batch([
      database.prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
        SELECT ?,?,'conversation',json_object('title','Earlier conversation','preview','','messageCount',COUNT(*)),MIN(created_at),MAX(updated_at)
        FROM records WHERE owner=? AND kind='message' AND data ->> '$.conversationId' IS NULL HAVING COUNT(*)>0`).bind(id, owner, owner),
      database.prepare("UPDATE records SET data=json_set(data,'$.conversationId',?) WHERE owner=? AND kind='message' AND data ->> '$.conversationId' IS NULL").bind(id, owner),
      database.prepare("INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)").bind(marker, "complete", Date.now()),
    ]);
    return id;
  }
  /** Insert only if no forget tombstone fences this ID; a deleted conversation is never revived. */
  async function tryCreate(owner: string, id: string, title: string) {
    const now = Date.now();
    await database.prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'conversation',?,?,?
      WHERE NOT EXISTS (SELECT 1 FROM records t WHERE t.owner=? AND t.kind='forget-tombstone' AND json_extract(t.data,'$.targetKind')='conversation' AND json_extract(t.data,'$.targetId')=?)`)
      .bind(id, owner, JSON.stringify({ title, preview: "", messageCount: 0 }), now, now, owner, id).run();
    return get(owner, id);
  }
  async function create(owner: string, id: string = crypto.randomUUID(), title = "New chat") {
    const saved = await tryCreate(owner, id, title);
    if (!saved) throw new TypeError("This conversation could not be created.");
    return saved;
  }
  async function defaultConversation(owner: string) {
    const legacy = await ensureLegacy(owner);
    const pointerKey = `default-conversation:${owner}`;
    // Bounded retry: a chosen identity may be deleted concurrently between lookup and creation.
    for (let attempt = 0; attempt < 4; attempt++) {
      const pointer = (await database.prepare("SELECT value FROM keys WHERE key=?").bind(pointerKey).first<{ value: string }>())?.value;
      const id = pointer || legacy;
      const existing = (await get(owner, id)) || await tryCreate(owner, id, "Assistant activity");
      if (existing) return existing;
      // A deleted default chat keeps its forget tombstone (which fences old turns and
      // captures). Never recreate that ID: compare-and-set a fresh default identity.
      const fresh = `default:${crypto.randomUUID()}`, now = Date.now();
      if (pointer) await database.prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?").bind(fresh, now, pointerKey, pointer).run();
      else await database.prepare("INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)").bind(pointerKey, fresh, now).run();
    }
    throw new TypeError("The default conversation could not be created.");
  }
  async function list(owner: string, before?: string | null) {
    await ensureLegacy(owner);
    const boundary = cursor(before);
    const statement = database.prepare(`SELECT * FROM records WHERE owner=? AND kind='conversation'
      ${boundary ? "AND (updated_at,id)<(?,?)" : ""} ORDER BY updated_at DESC,id DESC LIMIT 51`);
    const rows = (await (boundary ? statement.bind(owner, boundary.time, boundary.id) : statement.bind(owner)).all<Row>()).results || [];
    const hasMore = rows.length > 50;
    const visible = rows.slice(0, 50);
    const last = visible.at(-1);
    return { conversations: visible.map(row => decode<Conversation>(row)), nextCursor: hasMore && last ? encodeCursor(last.updated_at, last.id) : null };
  }
  async function messages(owner: string, id: string, before?: string | null, limit = 40) {
    const conversation = await get(owner, id);
    if (!conversation) return null;
    const boundary = cursor(before);
    const count = Math.max(1, Math.min(limit, 100));
    // The legacy upload annotation depends only on the first attachment time for this conversation.
    const statement = database.prepare(`WITH attachment_cutoff AS (
      SELECT created_at FROM records WHERE owner=? AND kind='message' AND data ->> '$.conversationId'=?
        AND ${storedMessageAttachment('data')} ORDER BY created_at LIMIT 1
      )
      SELECT m.id,m.created_at,m.updated_at,
        CASE WHEN json_type(m.data,'$.unscopedContext') IS NULL AND m.created_at >= (SELECT created_at FROM attachment_cutoff)
          THEN json_set(m.data,'$.unscopedContext',json('true')) ELSE m.data END AS data
      FROM records m WHERE owner=? AND kind='message' AND m.data ->> '$.conversationId'=?
      ${boundary ? "AND (created_at,id)<(?,?)" : ""} ORDER BY created_at DESC,id DESC LIMIT ?`);
    const pagination = boundary ? [boundary.time, boundary.id] : [];
    const rows = (await statement.bind(owner, id, owner, id, ...pagination, count + 1).all<Row>()).results || [];
    const visible = rows.slice(0, count);
    const oldest = visible.at(-1);
    return { conversation, messages: visible.reverse().map(row => decode<Message>(row)), olderCursor: rows.length > count && oldest ? encodeCursor(oldest.created_at, oldest.id) : null };
  }
  async function latestRideOutcome(owner: string, conversationId: string) {
    const row = await database.prepare(`SELECT id,json_extract(data,'$.rideOutcome') AS outcome ${latestRideOutcomeQuery}`)
      .bind(owner,conversationId).first<{id:string;outcome:string}>();
    return row ? {id:row.id,outcome:JSON.parse(row.outcome) as RideOutcome} : null;
  }
  /**
   * `commit` (internal, workflow-only): a head-bound direct request commits its single answer
   * through a transactional claim. The claim is inserted only while the conversation's PRE-PAIR
   * head is still `expectedHead`, no assistant answer exists for `requestId`, and every existing
   * provenance guard holds; the conversation update and BOTH message inserts require that exact
   * winning claim, and the claim is removed in the same batch once both rows exist. A losing or
   * stale caller writes nothing (no partial pair, count or preview drift) and receives null.
   */
  async function append(owner: string, id: string, prompt: string, reply: unknown, details: Record<string, unknown> = {}, attachments: ChatAttachment[] = [], connectionGuard?:ConnectionCredentialGuard, turn?:TurnFence|null, commit?:{requestId:string;expectedHead:string|null}) {
    if (turn && turn.conversationId !== id) return null; // A turn may only commit into its own conversation.
    const now = Date.now();
    const userId = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    const preview = details.privateCall===true ? "Private call handoff" : details.privateRide===true ? "Private ride handoff" : details.privateCalculation===true ? "Private budget calculation" : typeof reply === "object" && reply && "summary" in reply ? String(reply.summary).slice(0, 160) : "";
    const sourceRevisions = JSON.stringify(details.sourceRevisions || []);
    const memoryIds = JSON.stringify(details.memoryIds || []), wikiIds = JSON.stringify(details.wikiIds || []);
    const memoryRevisions=JSON.stringify(details.memoryRevisions||[]),autoMemoryGuards=JSON.stringify(details.autoMemoryGuards||[]);
    // Supplied wiki revisions and checked actions (exact revision + status) are atomic preconditions of this write.
    const wikiRevisions=JSON.stringify(details.wikiRevisions||[]),actionGuards=JSON.stringify(details.actionGuards||[]);
    const commitment=details.commitmentSnapshot as CommitmentSnapshot|undefined;
    const commitmentProof=details.commitmentProofGuard as {sql:string;bindings:(string|number)[];verifiedBinding?:CompletionBinding;selectedTaskActionId?:string}|undefined;
    const verified=commitmentProof?.verifiedBinding;
    if(verified&&(!commitmentProof?.sql.trim()||details.commitmentCompletionPlan
      ||verified.target!==undefined&&(verified.observation||verified.stopTracking)))return null;
    const completionPlan=verified??(details.commitmentCompletionPlan as CompletionBinding|undefined);
    if(completionPlan&&(!commitment||!turn||!['active','snoozed'].includes(commitment.status)))return null;
    const progressGuard=details.workflowProgressGuard as {id:string;updatedAt:number;status:string;privacyRevision:number;conversationId?:string}|undefined;
    if(verified&&verified.target===undefined&&(progressGuard?.status!=='succeeded'||progressGuard.id!==verified.runId))return null;
    // Keep the nested action proof in its own statement under D1's expression limit.
    // The claim lives and is consumed within the same transactional batch as the reply.
    const proofClaimId=commitmentProof?.sql.trim()?`commitment-proof-${assistantId}`:null;
    const proofClaimSql=proofClaimId?` AND EXISTS (SELECT 1 FROM records proof WHERE proof.owner=? AND proof.kind='commitment-proof' AND proof.id=?)`:'';
    const commitmentOrigin=commitment?.originConversationId??id;
    const commitmentGuard=commitmentSnapshotGuard(owner,commitmentOrigin,commitment);
    const lumaChange=details.lumaSignupChange as LumaSignupChange|undefined;
    const lumaGuard=details.lumaSignupGuard as SignupGuard|undefined;
    if(lumaChange&&(!turn||!lumaGuard))return null;
    const capture=details.commitmentCapture as CommitmentCapture|undefined;
    const captureGuard=commitmentCaptureGuard(owner,id,capture,now);
    const workflowStop=details.workflowStopChange as WorkflowStopChange|undefined;
    const telegramPair=workflowStop?.telegram??capture?.telegram??(details.workflowProgressPair??details.commitmentSourcePair) as CommitmentCapture['telegram'];
    if((workflowStop||telegramPair)&&!turn)return null;
    const pairGuard=telegramPair?` AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.telegramChatId')=? AND json_extract(value,'$.telegramUserId')=?)`:'';
    const run=workflowStop?.run??progressGuard;
    const runConversation=run?.conversationId??id;
    if(runConversation!==id&&!turn)return null;
    // A selected watch can be changed from a third chat. Its proof must bind the
    // existing task in its original conversation, never a new cross-chat action.
    const selectedWatch=completionPlan?.target==='google-task-complete'&&!!proofClaimId&&!!completionPlan.actionScope
      &&commitmentProof?.selectedTaskActionId===completionPlan.actionId
      &&(details.ownerCommitmentSelection as {id?:string}|undefined)?.id===commitment?.id;
    if(completionPlan?.target===undefined&&completionPlan?.planScope){
      if(!progressGuard||progressGuard.id!==completionPlan.runId||runConversation!==completionPlan.planScope.conversationId)return null;
    }else if(commitmentOrigin!==id&&!selectedWatch&&(!completionPlan?.target||completionPlan.actionScope?.conversationId!==id
      ||(!completionPlan.stopTracking&&!proofClaimId)))return null;
    const runGuard=run?` AND EXISTS (SELECT 1 FROM records watched WHERE watched.owner=? AND watched.kind='workflow-run'
      AND watched.id=? AND watched.updated_at=? AND json_extract(watched.data,'$.conversationId')=?
      AND json_extract(watched.data,'$.status')=? AND json_extract(watched.data,'$.privacyRevision')=?
      AND json_extract(watched.data,'$.privacyRevision')=${currentPrivacyRevisionSql('watched.owner')})`:'';
    const contextRefs=[
      ...(Array.isArray(details.sourceIds)?details.sourceIds:[]),
      ...(Array.isArray(details.contextSourceIds)?details.contextSourceIds:[]),
      ...(Array.isArray(details.sourceRevisions)?details.sourceRevisions.map((ref)=>ref&&typeof ref==='object'?(ref as {id?:unknown}).id:null):[]),
    ].filter((ref):ref is string=>typeof ref==='string').map(id=>({kind:'source',id}));
    contextRefs.push(...(Array.isArray(details.memoryIds)?details.memoryIds:[]).filter((id):id is string=>typeof id==='string').map(id=>({kind:'memory',id})));
    contextRefs.push(...(Array.isArray(details.wikiIds)?details.wikiIds:[]).filter((id):id is string=>typeof id==='string').map(id=>({kind:'wiki-page',id})));
    if(typeof details.taskCaptureId==='string')contextRefs.push({kind:'task-capture',id:details.taskCaptureId});
    // Recalled/history messages are lineage too: each must still exist in its own
    // conversation at commit, and a forget tombstone on any of them blocks the write.
    const contextMessageRefs=readContextMessageRefs(details.contextMessageRefs);
    contextRefs.push(...contextMessageRefs.map(ref=>({kind:'message',id:ref.id})));
    const forgetGuard=forgottenContextGuard(owner,contextRefs);
    const messageGuard=contextMessagesGuard(owner,contextMessageRefs);
    const sourceGuard=sourceContextGuard(owner,contextRefs,now);
    const inherited=details.inheritedSourceProof;
    const inheritedGuard=inheritedSourceGuard(owner,inherited,now);
    // The inherited proof is admitted once in the append transaction to fit Workerd's expression limit.
    const inheritedClaimId=inheritedGuard.sql?messageSourceProofId(assistantId):null;
    const inheritedClaimSql=inheritedClaimId?` AND EXISTS (SELECT 1 FROM records proof WHERE proof.owner=? AND proof.kind='${messageSourceProofKind}' AND proof.id=?)`:'';
    const inheritedClaimBindings=inheritedClaimId?[owner,inheritedClaimId]:[];
    const receiptProof=inherited===undefined?[]:[JSON.stringify(inherited)];
    // A turn-bound append also requires the caller to still hold the turn fence.
    const fence=turnFenceGuard(owner,turn);
    // The same transaction that appends checks source existence, access, revision and expiry.
    const contactsId=connectionGuard && 'contactsConnectionId' in connectionGuard ? connectionGuard.contactsConnectionId : undefined;
    const contactsClause=contactsId ? " AND json_extract(value,'$.googleConnectionId')=? AND EXISTS (SELECT 1 FROM json_each(json_extract(keys.value,'$.googleScopes')) scope WHERE scope.value IN ('https://www.googleapis.com/auth/contacts','https://www.googleapis.com/auth/contacts.readonly'))" : '';
    const connectionClause=connectionGuard?` AND EXISTS (SELECT 1 FROM keys WHERE key=? ${connectionGuard.field!=='notionToken'?`AND COALESCE(json_extract(value,'$.googleAccessToken'),'')<>''`:''} AND json_extract(value,?)=?${contactsClause})`:'';
    const rideOutcomeHead=typeof details.rideOutcomeHead==='string'?details.rideOutcomeHead:undefined;
    const rideOutcomeGuard=rideOutcomeHead?` AND (SELECT id ${latestRideOutcomeQuery})=?`:'';
    // Keep the SQL expression depth bounded when all transactional guards
    // are present. Separate conjunctions retain the same bind order.
    const provenanceGuard = `AND (NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN records s
      ON s.owner=? AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
      WHERE s.id IS NULL OR json_extract(s.data,'$.status') NOT IN ('ready','stale')
      OR COALESCE(json_extract(s.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten')
      OR NOT ${sourceExpiryIsCurrentSql("json_extract(s.data,'$.expiresAt')",'?')}
      OR NOT ${sourceExpiryIsCurrentSql("json_extract(ref.value,'$.expiresAt')",'?')}
      OR NOT ${sourceRevisionSql('s','ref.value',"json_extract(ref.value,'$.revision')")})
      AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=ref.value))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=json_extract(ref.value,'$.id') AND m.updated_at=json_extract(ref.value,'$.updatedAt')))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records a WHERE a.owner=? AND a.kind=json_extract(ref.value,'$.kind') AND a.id=json_extract(ref.value,'$.id') AND a.data=json_extract(ref.value,'$.raw') AND ${evidenceAnchorScopeSql('a','?')}))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records w WHERE w.owner=? AND w.kind='wiki-page' AND w.id=ref.value))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records w WHERE w.owner=? AND w.kind='wiki-page' AND w.id=json_extract(ref.value,'$.id') AND ${wikiRevisionSql('w','ref.value')}))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records a WHERE a.owner=? AND a.kind='action' AND a.id=json_extract(ref.value,'$.id') AND json_extract(a.data,'$.revision')=json_extract(ref.value,'$.revision') AND json_extract(a.data,'$.status')=json_extract(ref.value,'$.status'))))
      AND (1=1 ${forgetGuard.sql} ${sourceGuard.sql}${connectionClause}${fence.sql}${messageGuard.sql})
      AND (1=1 ${runGuard}${pairGuard}${captureGuard.sql}${commitmentGuard.sql}${proofClaimSql}${lumaGuard?.sql??''}${rideOutcomeGuard}${inheritedClaimSql})`;
    // Both guard families hold together: learned-memory revisions/raw evidence anchors
    // AND turn fence + recalled-message lineage, all in the same statement.
    // Every write in the pair shares the same bound expiry cutoff.
    const provenanceBindings=[sourceRevisions,owner,now,now,memoryIds,owner,memoryRevisions,owner,autoMemoryGuards,owner,now,wikiIds,owner,wikiRevisions,owner,actionGuards,owner,...forgetGuard.bindings,...sourceGuard.bindings,...(connectionGuard?[`settings:${owner}`,'$.'+connectionGuard.field,connectionGuard.value,...(contactsId?[contactsId]:[])]:[]),...fence.bindings,...messageGuard.bindings,...(run?[owner,run.id,run.updatedAt,runConversation,run.status,run.privacyRevision]:[]),...(telegramPair?[`settings:${owner}`,telegramPair.chatId,telegramPair.userId]:[]),...captureGuard.bindings,...commitmentGuard.bindings,...(proofClaimId?[owner,proofClaimId]:[]),...(lumaGuard?.bindings??[]),...(rideOutcomeHead?[owner,id,rideOutcomeHead]:[]),...inheritedClaimBindings];
    const commitId=commit?`wfcommit-${commit.requestId}`:'',nonce=commit?crypto.randomUUID():'';
    const claimSql=commit?` AND EXISTS (SELECT 1 FROM records wc WHERE wc.owner=? AND wc.kind='workflow-commit' AND wc.id=? AND json_extract(wc.data,'$.nonce')=?)`:'';
    const claimBindings=commit?[owner,commitId,nonce]:[];
    const insert = (messageId: string, data: unknown, offset: number) => database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,'message',?,updated_at-?,updated_at-? FROM records WHERE owner=? AND kind='conversation' AND id=? ${provenanceGuard}${claimSql}`)
      .bind(messageId, owner, JSON.stringify(data), offset, offset, owner, id, ...provenanceBindings, ...claimBindings);
    const safeDetails={...details};delete safeDetails.autoMemoryGuards;delete safeDetails.inheritedSourceProof;delete safeDetails.actionGuards;delete safeDetails.workflowProgressGuard;delete safeDetails.workflowProgressPair;delete safeDetails.workflowStopChange;delete safeDetails.commitmentSnapshot;delete safeDetails.commitmentCapture;delete safeDetails.commitmentSourcePair;delete safeDetails.commitmentCompletionPlan;delete safeDetails.commitmentProofGuard;delete safeDetails.lumaSignupChange;delete safeDetails.lumaSignupGuard;delete safeDetails.rideOutcomeHead;
    if(capture)safeDetails.ownerCommitmentSelection={id:capture.draft.id,confirmationId:assistantId,updatedAt:now,expiresAt:now+15*60_000};
    if(commitment&&completionPlan&&safeDetails.ownerCommitmentSelection){
      safeDetails.ownerCommitmentSelection={...safeDetails.ownerCommitmentSelection as object,updatedAt:Math.max(commitment.updatedAt+1,now)};
    }
    const claim=commit?[database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,'workflow-commit',json_object('nonce',?,'conversationId',?),?,? FROM records WHERE owner=? AND kind='conversation' AND id=? ${provenanceGuard}
        AND COALESCE((SELECT h.id FROM records h WHERE h.owner=? AND h.kind='message' AND ${messageConversation('h.data')}=? ORDER BY h.created_at DESC,h.id DESC LIMIT 1),'')=?
        AND NOT EXISTS (SELECT 1 FROM records a WHERE a.owner=? AND a.kind='message' AND ${isWorkflowResponse('a.data')} AND ${workflowRequestMarker('a.data')}=?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind='workflow-commit'`).bind(commitId,owner,nonce,id,now,now,owner,id,...provenanceBindings,owner,id,commit.expectedHead??'',owner,commit.requestId)]:[];
    const proofClaim=proofClaimId&&commitmentProof?[database.prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,'commitment-proof','{}',?,? WHERE 1=1 ${commitmentProof.sql}`)
      .bind(proofClaimId,owner,now,now,...commitmentProof.bindings)]:[];
    const inheritedClaim=inheritedClaimId?[database.prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,'${messageSourceProofKind}',?,?,? WHERE 1=1${inheritedGuard.sql}`)
      .bind(inheritedClaimId,owner,JSON.stringify({conversationId:id,proof:inherited}),now,now,...inheritedGuard.bindings)]:[];
    const results = await database.batch([
      ...proofClaim,
      ...inheritedClaim,
      ...claim,
      database.prepare(`UPDATE records SET data=json_set(data,'$.title',CASE WHEN json_extract(data,'$.title')='New chat' THEN ? ELSE json_extract(data,'$.title') END,
        '$.preview',?,'$.messageCount',COALESCE(json_extract(data,'$.messageCount'),0)+2),updated_at=MAX(updated_at+2,?) WHERE owner=? AND kind='conversation' AND id=? ${provenanceGuard}${claimSql}`)
        .bind(details.privateCall===true?"Call handoff":details.privateRide===true?"Ride handoff":details.privateCalculation===true?"Budget check":conversationTitle(prompt)==='New chat'&&attachments[0]?conversationTitle(attachments[0].name):conversationTitle(prompt), preview, now + 1, owner, id,...provenanceBindings,...claimBindings),
      insert(userId, { sourceIds: details.sourceIds || [], sourceRevisions: details.sourceRevisions || [], memoryIds:details.memoryIds||[], wikiIds:details.wikiIds||[], attachmentIds:details.attachmentIds||attachments.map(a=>a.id),unscopedContext:details.unscopedContext===true||attachments.length>0,attachments, role: "user", content: prompt, conversationId: id,...(details.privateCalculation===true?{privateCalculation:true}:{}),...(details.privateRide===true?{privateRide:true}:{}),...(details.privateCall===true?{privateCall:true}:{}), generatedPrompt:details.generatedPrompt===true,memoryPendingDelivery:details.deferMemoryJob===true }, 1),
      insert(assistantId, { ...safeDetails, sourceIds: details.sourceIds || [], sourceRevisions: details.sourceRevisions || [], memoryIds:details.memoryIds||[], wikiIds:details.wikiIds||[], attachmentIds:details.attachmentIds||attachments.map(a=>a.id),unscopedContext:details.unscopedContext===true||attachments.length>0, role: "assistant", content: reply, conversationId: id }, 0),
      // The turn receipt commits in the same transaction as the message pair, so
      // a saved answer and its terminal request status can never diverge.
      ...(turn?[database.prepare(`UPDATE records SET data=json_set(json_remove(data,'$.leaseUntil'),'$.status','succeeded','$.messageId',?,'$.userMessageId',?,'$.finishedAt',?${receiptProof.length?",'$.inheritedSourceProof',json(?)":''}),updated_at=?
        WHERE owner=? AND kind='${TURN_KIND}' AND id=? AND json_extract(data,'$.conversationId')=? AND json_extract(data,'$.status')='pending' AND json_extract(data,'$.fence')=?
        AND COALESCE(json_extract(data,'$.leaseUntil'),0)>? AND EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='message' AND m.id=?)`).bind(assistantId,userId,now,...receiptProof,now,owner,turn.id,id,turn.fence,now,owner,assistantId)]:[]),
      ...(capture?[commitCapturedFollowup(database,owner,id,capture,assistantId,now)]:[]),
      ...(completionPlan&&commitment?[attachCompletionPlan(database,owner,commitment,completionPlan,assistantId,now,id,!!verified)]:[]),
      ...(lumaChange?[signupChangeStatement(database,owner,lumaChange,assistantId,now)]:[]),
      ...(workflowStop?stopWorkflowStatements(database,owner,id,workflowStop,assistantId,now):[]),
      // Same transaction: our claim never outlives this batch (no stuck claim). After a committed pair,
      // the saved answer itself blocks every later claim for this request.
      ...(commit?[database.prepare(`DELETE FROM records WHERE owner=? AND kind='workflow-commit' AND id=? AND json_extract(data,'$.nonce')=?`).bind(owner,commitId,nonce)]:[]),
      ...(proofClaimId?[database.prepare("DELETE FROM records WHERE owner=? AND kind='commitment-proof' AND id=?").bind(owner,proofClaimId)]:[]),
      // Keep a committed message's proof for history recall after the request receipt is pruned.
      ...(inheritedClaimId?[database.prepare(`DELETE FROM records WHERE owner=? AND kind='${messageSourceProofKind}' AND id=? AND NOT EXISTS (
        SELECT 1 FROM records m WHERE m.owner=? AND m.kind='message' AND m.id=?)`).bind(owner,inheritedClaimId,owner,assistantId)]:[]),
    ]);
    if (!results[proofClaim.length+inheritedClaim.length+claim.length].meta.changes) return null; // Deletion during a model call cannot recreate a chat.
    if(details.privateCalculation!==true&&details.generatedPrompt!==true&&details.deferMemoryJob!==true&&!prompt.startsWith('/'))try{const {enqueueMemoryAnchor,refreshAutoMemory}=await import('./auto-memory');if(await enqueueMemoryAnchor(owner,'message',userId)){const work=refreshAutoMemory(owner,{limit:1,budgetMs:15000}).catch(()=>undefined);try{const workers=await import('cloudflare:workers');workers.waitUntil(work);}catch{void work;}}}catch{/* Backfill retries if queueing is unavailable. */}
    const [conversation, saved] = await Promise.all([
      get(owner, id),
      database.prepare("SELECT created_at FROM records WHERE owner=? AND kind='message' AND id=?").bind(owner, assistantId).first<{ created_at: number }>(),
    ]);
    return conversation && saved ? { id: assistantId, userId, conversation, createdAt: saved.created_at } : null;
  }
  async function remove(owner: string, id: string) {
    if (!await get(owner, id)) return false;
    const cleanupId = crypto.randomUUID();
    const pendingId = pendingWorkspaceForgetPrefix + 'conversation:' + JSON.stringify([owner, id]);
    const now = Date.now();
    // Fence proposal creation/approval before snapshotting behavior rows. If an
    // approval wins before this write, the following query sees and suppresses
    // its memory; if it starts after, proposalLineageGuard rejects the chat ref.
    const liveConversation = "EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='conversation' AND id=?)";
    const target = JSON.stringify({ targetKind: 'conversation', targetId: id });
    // Publish the gate alongside the tombstone. A retry can join a legacy
    // tombstone, and a late concurrent retry cannot gate an already deleted chat.
    await database.batch([
      database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
        SELECT ?,?,'forget-tombstone',?,?,? WHERE ${liveConversation} AND NOT EXISTS (
          SELECT 1 FROM records WHERE owner=? AND kind='forget-tombstone'
          AND json_extract(data,'$.targetKind')='conversation' AND json_extract(data,'$.targetId')=?)`)
        .bind(crypto.randomUUID(), owner, target, now, now, owner, id, owner, id),
      database.prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
        SELECT ?,?,'${pendingWorkspaceForgetKind}',?,?,? WHERE ${liveConversation}`)
        .bind(pendingId, owner, target, now, now, owner, id),
    ]);
    const behaviorRows=(await database.prepare(`SELECT kind,data FROM records WHERE owner=? AND (
      (kind='memory' AND EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(data,'$.behaviorEvidence'),'[]')) e WHERE json_extract(e.value,'$.conversationId')=?))
      OR (kind='memory-proposal' AND json_extract(data,'$.status')='rejected' AND EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(data,'$.behaviorEvidence'),'[]')) e WHERE json_extract(e.value,'$.conversationId')=?))
    )`).bind(owner,id,id).all<{kind:string;data:string}>()).results||[];
    const behaviorKeys=new Set<string>();
    for(const row of behaviorRows){try{const data=JSON.parse(row.data) as Record<string,unknown>;if(typeof data.behaviorKey==='string'&&(row.kind==='memory'||data.status==='rejected'))for(const key of await behaviorSuppressionKeys(data))behaviorKeys.add(key);}catch{/* Ignore malformed private rows during deletion. */}}
    const suppressionStatements=await Promise.all([...behaviorKeys].map(key=>behaviorSuppressionStatement(database,owner,key,'forgotten',now)));
    const statements = [
      ...suppressionStatements,
      database.prepare("DELETE FROM records WHERE owner=? AND kind IN ('memory-conflict','memory-version') AND json_extract(data,'$.memoryId') IN (SELECT m.id FROM records m WHERE m.owner=? AND m.kind='memory' AND (json_extract(m.data,'$.learned.evidence[0].conversationId')=? OR EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(m.data,'$.behaviorEvidence'),'[]')) e WHERE json_extract(e.value,'$.conversationId')=?)))").bind(owner,owner,id,id),
      database.prepare("DELETE FROM records WHERE owner=? AND kind IN ('memory','memory-conflict','memory-version') AND (json_extract(data,'$.learned.evidence[0].conversationId')=? OR json_extract(data,'$.candidateEvidence[0].conversationId')=? OR EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(data,'$.behaviorEvidence'),'[]')) e WHERE json_extract(e.value,'$.conversationId')=?))").bind(owner,id,id,id),
      database.prepare("DELETE FROM records WHERE owner=? AND kind='memory-proposal' AND (json_extract(data,'$.conversationId')=? OR EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(data,'$.behaviorEvidence'),'[]')) e WHERE json_extract(e.value,'$.conversationId')=?))").bind(owner,id,id),
      // Match workflow copies before losing the erased chat's exact message anchors.
      ...await workflowOriginEraseStatements(database,owner,id),
      // Content-free semantic-habit claims anchored to this chat, and its workflow requests/runs.
      database.prepare("DELETE FROM records WHERE owner=? AND kind='behavior-semantic-claim' AND EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(data,'$.anchors'),'[]')) a WHERE json_extract(a.value,'$.conversationId')=?)").bind(owner, id),
      database.prepare(`DELETE FROM records WHERE owner=? AND kind IN ('workflow-request','workflow-run','outcome-outbox','calendar-commitment','calendar-outcome-watch','gmail-decision-watch','${messageSourceProofKind}') AND json_extract(data,'$.conversationId')=?`).bind(owner, id),
      database.prepare("DELETE FROM records WHERE owner=? AND kind='message' AND data ->> '$.conversationId'=?").bind(owner, id),
      database.prepare("DELETE FROM records WHERE owner=? AND kind='continuation-summary' AND json_extract(data,'$.conversationId')=?").bind(owner, id),
      database.prepare("DELETE FROM records WHERE owner=? AND kind='conversation' AND id=?").bind(owner, id),
      // Every request key of the chat becomes a content-free, non-retryable
      // `cancelled` tombstone in the same batch: open turns lose their fence, and a
      // later retry of an old key (e.g. a pending Telegram update re-admitted into
      // the recreated default chat) can neither regenerate nor replay deleted work.
      database.prepare(`UPDATE records SET data=json_set(json_remove(data,'$.leaseUntil','$.messageId','$.userMessageId','$.inheritedSourceProof'),'$.status','cancelled','$.errorCode','conversation_deleted','$.finishedAt',?),updated_at=? WHERE owner=? AND kind='${TURN_KIND}' AND json_extract(data,'$.conversationId')=?`).bind(now, now, owner, id),
      // Unapproved drafts derived from this chat's recalled messages go with it.
      database.prepare("DELETE FROM records WHERE owner=? AND kind='action' AND json_extract(data,'$.conversationId')=? AND (json_type(data,'$.inviteCommitment')='object' OR json_type(data,'$.whatsAppMeeting')='object') AND json_extract(data,'$.status') IN ('draft','approved')").bind(owner, id),
      database.prepare(`DELETE FROM records WHERE owner=? AND kind='action' AND json_extract(data,'$.status') IN ('draft','approved') AND EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(data,'$.contextMessageRefs'),'[]')) ref WHERE json_extract(ref.value,'$.conversationId')=?)`).bind(owner, id),
      ...await eraseStagedTelegramMedia(database,owner),
      bumpPrivacyRevision(owner),
      database.prepare(`DELETE FROM records WHERE owner=? AND kind='${pendingWorkspaceForgetKind}' AND id=?`).bind(owner, pendingId),
    ];
    statements.unshift(database.prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)").bind(cleanupId, owner, "attachment-cleanup", JSON.stringify({ conversationId: id }), now, now));
    await database.batch(statements);
    try {
      const {deleteConversationAttachments}=await import("./attachments");
      await deleteConversationAttachments(owner, id);
      await database.prepare("DELETE FROM records WHERE owner=? AND kind='attachment-cleanup' AND id=?").bind(owner, cleanupId).run();
    } catch { /* The queued tombstone retries on a future authenticated state read. */ }
    return true;
  }
  /** Message IDs whose stored lineage reaches a forget tombstone (bounded; unchecked IDs count as fenced). */
  async function fencedMessageIds(owner:string,ids:readonly string[],max=64){
    const unique=[...new Set(ids)],fenced=new Set(unique.slice(max)),checked=unique.slice(0,max);
    if(!checked.length)return fenced;
    // One combined check covers the common case where nothing is fenced.
    const all=forgottenContextGuard(owner,checked.map(id=>({kind:'message',id})));
    if(await database.prepare(`SELECT 1 AS ok WHERE 1=1 ${all.sql}`).bind(...all.bindings).first())return fenced;
    // Split tagged lineage checks to bound the work in each statement.
    const taggedChunkSize=16;
    for(let offset=0;offset<checked.length;offset+=taggedChunkSize){
      const chunk=checked.slice(offset,offset+taggedChunkSize);
      const query=forgottenMessageIdsQuery(owner,chunk);
      const rows=await database.prepare(query.sql).bind(...query.bindings).all<{id:string}>();
      const matches=new Set((rows.results??[]).map(row=>row.id));
      for(const id of chunk)if(matches.has(id))fenced.add(id);
    }
    return fenced;
  }
  async function attachment(owner:string,attachmentId:string){
    const row=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='message' AND EXISTS (SELECT 1 FROM json_each(records.data,'$.attachments') WHERE json_extract(json_each.value,'$.id')=?) LIMIT 1").bind(owner,attachmentId).first<Row>();
    if(!row)return null;const message=decode<Message>(row);const found=message.attachments?.find(item=>item.id===attachmentId);
    return found?{conversationId:message.conversationId,messageId:message.id,attachment:found}:null;
  }
  async function canReadAttachment(owner:string,messageId:string,conversationId:string,attachmentId:string){
    const live=forgottenContextGuard(owner,[{kind:'message',id:messageId}]);
    return Boolean(await database.prepare(`SELECT 1 FROM records m WHERE m.owner=? AND m.kind='message' AND m.id=?
      AND m.data ->> '$.conversationId'=? AND EXISTS (
        SELECT 1 FROM json_each(m.data,'$.attachments') a WHERE json_extract(a.value,'$.id')=?
      ) ${live.sql}`).bind(owner,messageId,conversationId,attachmentId,...live.bindings).first());
  }
  /** Searches the full persisted message bodies, including old cursor pages. */
  async function search(owner: string, query: string, options: { selectedSourceIds?: string[]; excludeConversationId?: string; onlyConversationId?: string; excludeMessageIds?: string[]; limit?: number; adjacent?: boolean; excludePrivateCalculations?: boolean } = {}) {
    if (typeof query !== "string" || !query.trim() || query.length > 500) throw new TypeError("Search must contain 1 to 500 characters.");
    await ensureLegacy(owner);
    const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [])].slice(0, 12);
    if (!terms.length) return { matches: [] };
    const strict = options.selectedSourceIds !== undefined;
    // Match JavaScript falsiness for persisted JSON, including legacy flags.
    // Arrays and objects extract as nonempty JSON text, even when empty.
    const publicCalculation = "COALESCE(json_extract(m.data,'$.privateCalculation'),0) IN (0,'')";
    const strictSearchClause = `AND (json_type(m.data,'$.unscopedContext') IS NOT NULL OR NOT ${earlierAttachmentExists}) AND COALESCE(json_extract(m.data,'$.unscopedContext'),0)<>1 AND COALESCE(${storedMessageAttachment('m.data')},0)=0 AND CASE json_type(m.data,'$.attachmentIds')
        WHEN 'array' THEN json_array_length(m.data,'$.attachmentIds')=0
        WHEN 'text' THEN CASE WHEN json_valid(json_extract(m.data,'$.attachmentIds')) THEN json(json_extract(m.data,'$.attachmentIds'))='[]' ELSE 0 END
        ELSE json_type(m.data,'$.attachmentIds') IS NULL OR json_type(m.data,'$.attachmentIds')='null' END
      AND json_array_length(m.data,'$.sourceIds')>0 AND NOT EXISTS
        (SELECT 1 FROM json_each(m.data,'$.sourceIds') ref WHERE ref.type<>'text' OR ref.value='' OR ref.value NOT IN (SELECT value FROM json_each(?) WHERE type='text'))`;
    // LIMIT keeps SQLite from flattening the one-row projection into a
    // separate JSON extraction and case fold for every term.
    const body = "lower(json_extract(m.data,'$.content'))";
    const match = terms.length === 1 ? `instr(${body},?)>0`
      : `EXISTS (SELECT 1 FROM (SELECT ${body} AS folded LIMIT 1) WHERE ${terms.map(() => 'instr(folded,?)>0').join(' OR ')})`;
    const rows = (await database.prepare(`SELECT m.* FROM records m
      WHERE m.owner=? AND m.kind='message'
      AND ${match}
      ${options.excludePrivateCalculations ? `AND ${publicCalculation}` : ""}
      AND EXISTS (SELECT 1 FROM records c WHERE c.owner=m.owner AND c.kind='conversation' AND c.id=m.data ->> '$.conversationId')
      ${options.excludeConversationId ? "AND m.data ->> '$.conversationId'<>?" : ""}
      ${options.onlyConversationId ? "AND m.data ->> '$.conversationId'=? AND m.id NOT IN (SELECT value FROM json_each(?))" : ""}
      ${strict ? strictSearchClause : ""}
      ORDER BY created_at DESC,id DESC LIMIT 200`)
      .bind(owner, ...terms, ...(options.excludeConversationId ? [options.excludeConversationId] : []), ...(options.onlyConversationId ? [options.onlyConversationId, JSON.stringify(options.excludeMessageIds ?? [])] : []), ...(strict ? [JSON.stringify(options.selectedSourceIds)] : []))
      .all<Row>()).results || [];
    const ranked = rows.map(row => {
      const message = decode<Message>(row);
      const content = searchContent(message);
      const normalized = content.toLowerCase();
      return { message, content, score: terms.reduce((score, term) => score + (normalized.includes(term) ? 1 : 0), 0) + (normalized.includes(query.toLowerCase()) ? 3 : 0) };
    }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || b.message.createdAt - a.message.createdAt).slice(0, Math.max(1, Math.min(options.limit || 12, 50)));
    // Seek the immediate tuple first. Scope must never skip an ineligible
    // neighbor in favor of a farther one. Keep the original rank across splits.
    const nearest = (before: boolean) => `SELECT n.id FROM records n
      WHERE n.owner=? AND n.kind='message' AND n.data ->> '$.conversationId'=r.chat
        AND (n.created_at,n.id)${before ? '<' : '>'}(r.stamp,r.anchor)
      ORDER BY n.created_at ${before ? 'DESC' : 'ASC'},n.id ${before ? 'DESC' : 'ASC'} LIMIT 1`;
    const matches = [];
    for (let start = 0; start < ranked.length; start += 8) {
      const group = ranked.slice(start, start + 8);
      const parentIds = group.map(item => item.message.conversationId);
      // Keep the parent freshness check separate from candidate selection.
      const parents = parentIds.every(id => typeof id === 'string')
        ? (await getManyRecordRows(database, owner, 'conversation', parentIds)).map(row => row && decode<Conversation>(row))
        : await Promise.all(parentIds.map(id => get(owner, id)));
      const requests = options.adjacent ? group.flatMap(({message},slot) => {
        const role = message.role === 'assistant' ? 'user' : message.role === 'user' ? 'assistant' : null;
        return parents[slot] && role ? [{slot,role,message}] : [];
      }) : [];
      const neighbors = await splitRead(requests, async batch => {
        const values = batch.map(({slot}) => `(${slot},?,?,?,?)`).join(',');
        const bindings = batch.flatMap(({role,message:m}) => [m.conversationId,m.createdAt,m.id,role]);
        const privateFlag = options.excludePrivateCalculations ? `OR NOT (${publicCalculation})` : '';
        const scope = strict ? `AND CASE WHEN json_extract(m.data,'$.role') IS NOT r.role ${privateFlag}
          THEN 0 ELSE (1=1 ${strictSearchClause}) END` : '';
        return (await database.prepare(`WITH requested_neighbors(slot,chat,stamp,anchor,role) AS (VALUES ${values})
          SELECT r.slot,r.role AS counterpart,m.id,m.created_at,m.updated_at,
            CASE WHEN json_type(m.data,'$.unscopedContext') IS NULL AND ${earlierAttachmentExists}
              THEN json_set(m.data,'$.unscopedContext',json('true')) ELSE m.data END AS data
          FROM requested_neighbors r CROSS JOIN records m
          WHERE m.id=CASE r.role WHEN 'user' THEN (${nearest(true)}) ELSE (${nearest(false)}) END
            AND m.owner=? AND m.kind='message' ${scope}`)
          .bind(...bindings,owner,owner,owner,...(strict ? [JSON.stringify(options.selectedSourceIds)] : []))
          .all<Row & {slot:number;counterpart:string}>()).results || [];
      });
      const batch = group.map((item,index) => {
        const conversation = parents[index];
        if (!conversation) return null;
        const lower=item.content.toLowerCase();const phrase=lower.indexOf(query.toLowerCase());const hit=phrase>=0?phrase:Math.min(...terms.map(term=>lower.indexOf(term)).filter(index=>index>=0));const offset=Math.max(0,Number.isFinite(hit)?hit-120:0);
        const neighbor = neighbors.find(row => row.slot === index);
        const message = neighbor && decode<Message>(neighbor);
        const adjacent = neighbor && message && message.role === neighbor.counterpart
          && !(options.excludePrivateCalculations && message.privateCalculation)
          ? {message,content:searchContent(message).slice(0,1200)} : null;
        return { message: item.message, conversation, snippet: (offset?'…':'')+item.content.slice(offset,offset+1200), ...(adjacent ? { adjacent } : {}) };
      });
      matches.push(...batch.filter(item => item !== null));
    }
    return { matches };
  }
  function attachmentCleanupJobs(rows:Row[]){
    return rows.flatMap(row=>{const message=decode<Message>(row);if(!message.attachments?.length)return [];return [{id:crypto.randomUUID(),conversationId:message.conversationId,attachments:message.attachments,messageId:row.id,messageData:row.data}];});
  }
  function cleanupStatements(owner:string,jobs:ReturnType<typeof attachmentCleanupJobs>,sourceFence?:SourceRevocationFence){
    return jobs.map(job=>{
      const data=JSON.stringify({conversationId:job.conversationId,ids:job.attachments.map(a=>a.id)}),now=Date.now();
      if(!sourceFence)return database.prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'attachment-cleanup',?,?,?)").bind(job.id,owner,data,now,now);
      return database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'attachment-cleanup',?,?,? WHERE ${sourceFenceSql()} AND EXISTS (SELECT 1 FROM records message WHERE message.owner=? AND message.kind='message' AND message.id=? AND message.data=?)`).bind(job.id,owner,data,now,now,...sourceFenceBindings(owner,sourceFence),owner,job.messageId,job.messageData);
    });
  }
  async function flushAttachmentJobs(owner:string,jobs:ReturnType<typeof attachmentCleanupJobs>){
    if(!jobs.length)return;
    try{const {deleteChatAttachments}=await import('./attachments');for(const job of jobs){try{await deleteChatAttachments(owner,job.attachments,job.conversationId);await database.prepare("DELETE FROM records WHERE owner=? AND kind='attachment-cleanup' AND id=?").bind(owner,job.id).run();}catch{/* Persisted tombstone is retried on authenticated state reads. */}}}catch{/* Storage runtime unavailable: keep cleanup tombstones. */}
  }
  function deletedMessageProofs(owner:string,ids:string[]) {
    if(!ids.length)return [];
    return [database.prepare(`DELETE FROM records WHERE owner=? AND kind='${messageSourceProofKind}' AND id IN (
      SELECT '${messageSourceProofKind}-'||value FROM json_each(?) wanted WHERE NOT EXISTS (
        SELECT 1 FROM records m WHERE m.owner=? AND m.kind='message' AND m.id=wanted.value
      ))`).bind(owner,JSON.stringify(ids),owner)];
  }
  async function eraseMessageDependencies(
    owner:string, dependency:string, refs:string[], operationId?:string, sourceFence?:SourceRevocationFence,
    retry=0, priorConversationIds:string[]=[]
  ):Promise<{deletedMessages:number;messageIds:string[];conversationIds:string[]}> {
    const parentFence=sourceFence?` AND ${sourceFenceSql()}`:'';
    const fenceBindings=sourceFence?[...sourceFenceBindings(owner,sourceFence)]:[];
    const condition=`owner=? AND kind='message' AND (${dependency})${parentFence}`;
    const bindings=[owner,...refs,...fenceBindings];
    const erasedRows=(await database.prepare(`SELECT * FROM records WHERE ${condition}${sourceFence?' ORDER BY created_at,id LIMIT 30':''}`).bind(...bindings).all<Row>()).results||[];
    const erasedConversationIds=erasedRows.map(row=>(JSON.parse(row.data) as Message).conversationId)
      .filter((id):id is string=>typeof id==='string');
    const affectedConversationIds=[...new Set([...priorConversationIds,...erasedConversationIds])];
    const cleanupJobs=attachmentCleanupJobs(erasedRows);
    const erasedMessageIds=erasedRows.map(row=>row.id);
    const receiptUpdate=operationId?database.prepare(`UPDATE records AS fence SET data=json_set(fence.data,
      '$.messageIds',json((SELECT json_group_array(value) FROM (
        SELECT value FROM json_each(COALESCE(json_extract(fence.data,'$.messageIds'),'[]'))
        UNION SELECT value FROM json_each(?) ORDER BY value
      ))),
      '$.conversationIds',json((SELECT json_group_array(value) FROM (
        SELECT value FROM json_each(COALESCE(json_extract(fence.data,'$.conversationIds'),'[]'))
        UNION SELECT value FROM json_each(?) ORDER BY value
      )))) WHERE fence.owner=? AND fence.kind='forget-tombstone' AND json_extract(fence.data,'$.operationId')=?`)
      .bind(JSON.stringify(erasedMessageIds.toSorted()),JSON.stringify([...new Set(erasedConversationIds)].sort()),owner,operationId):null;
    const previewStatements=sourceFence?erasedRows.flatMap(row=>{const message=JSON.parse(row.data) as Message;if(typeof message.conversationId!=='string')return [];return [database.prepare(`UPDATE records SET data=json_set(data,'$.title','Conversation','$.preview',''),updated_at=? WHERE owner=? AND kind='conversation' AND id=? AND ${sourceFenceSql()} AND EXISTS (SELECT 1 FROM records message WHERE message.owner=? AND message.kind='message' AND message.id=? AND message.data=?)`).bind(Date.now(),owner,message.conversationId,...sourceFenceBindings(owner,sourceFence),owner,row.id,row.data)];}):[database.prepare(`UPDATE records SET data=json_set(data,'$.title','Conversation','$.preview',''),updated_at=? WHERE owner=? AND kind='conversation' AND id IN (SELECT data ->> '$.conversationId' FROM records WHERE ${condition})`).bind(Date.now(),owner,...bindings)];
    const deleteStatements=sourceFence?erasedRows.map(row=>database.prepare(`DELETE FROM records WHERE owner=? AND kind='message' AND id=? AND data=? AND ${sourceFenceSql()}`).bind(owner,row.id,row.data,...sourceFenceBindings(owner,sourceFence))):[database.prepare(`DELETE FROM records WHERE ${condition}`).bind(...bindings)];
    const deleteIndex=previewStatements.length+cleanupJobs.length;
    const result=await database.batch([
      ...previewStatements,
      ...cleanupStatements(owner,cleanupJobs,sourceFence),
      ...deleteStatements,
      ...deletedMessageProofs(owner,erasedMessageIds),
      ...(sourceFence?[]:[messageCountRecount(database,owner)]),
      ...(receiptUpdate?[receiptUpdate]:[]),
      ...await eraseStagedTelegramMedia(database,owner,{sql:parentFence,bindings:fenceBindings}),
      bumpPrivacyRevision(owner,sourceFence),
    ]);
    const deletedMessages=result.slice(deleteIndex,deleteIndex+deleteStatements.length).reduce((total,row)=>total+Number(row?.meta?.changes||0),0);
    let messageIds=erasedMessageIds,conversationIds=erasedConversationIds;
    if(operationId){
      const receipt=await database.prepare(`SELECT
        (SELECT json_group_array(value) FROM (SELECT DISTINCT item.value AS value FROM records f,json_each(f.data,'$.messageIds') item WHERE f.owner=? AND f.kind='forget-tombstone' AND json_extract(f.data,'$.operationId')=? ORDER BY item.value)) AS messageIds,
        (SELECT json_group_array(value) FROM (SELECT DISTINCT item.value AS value FROM records f,json_each(f.data,'$.conversationIds') item WHERE f.owner=? AND f.kind='forget-tombstone' AND json_extract(f.data,'$.operationId')=? ORDER BY item.value)) AS conversationIds`).bind(owner,operationId,owner,operationId).first<{messageIds:string|null;conversationIds:string|null}>();
      messageIds=receipt?.messageIds?JSON.parse(receipt.messageIds) as string[]:[];
      conversationIds=receipt?.conversationIds?JSON.parse(receipt.conversationIds) as string[]:[];
    }
    if(deletedMessages)await flushAttachmentJobs(owner,cleanupJobs);
    if(sourceFence){
      const pending=await database.prepare(`SELECT 1 FROM records WHERE ${condition} LIMIT 1`).bind(...bindings).first();
      if(pending){
        if(retry>=2)throw new Error('Source chat cleanup is still in progress.');
        const resumed=await eraseMessageDependencies(owner,dependency,refs,operationId,sourceFence,retry+1,affectedConversationIds);
        return {deletedMessages:deletedMessages+resumed.deletedMessages,
          messageIds:[...new Set([...messageIds,...resumed.messageIds])],
          conversationIds:[...new Set([...conversationIds,...resumed.conversationIds])]};
      }
      await database.batch([messageCountRecount(database,owner,sourceFence,affectedConversationIds)]);
    }
    return {deletedMessages,messageIds,conversationIds};
  }
  async function forgetSources(owner:string,sourceIds:string[],sourceFence?:SourceRevocationFence,retry=0,priorConversationIds:string[]=[]) {
    if(!sourceIds.length)return {deletedMessages:0};
    const ids=JSON.stringify(sourceIds);
    const dependency = `json_type(data,'$.sourceIds') IS NULL OR EXISTS (SELECT 1 FROM json_each(data,'$.sourceIds') ref WHERE ref.value IN (SELECT value FROM json_each(?)))
      OR EXISTS (SELECT 1 FROM json_each(data,'$.contextSourceIds') ref WHERE ref.value IN (SELECT value FROM json_each(?)))
      OR EXISTS (SELECT 1 FROM json_each(data,'$.sourceRevisions') ref WHERE json_extract(ref.value,'$.id') IN (SELECT value FROM json_each(?)))`;
    const {deletedMessages}=await eraseMessageDependencies(owner,dependency,[ids,ids,ids],undefined,sourceFence,retry,priorConversationIds);
    return {deletedMessages};
  }
  async function forgetDerived(owner:string,ids:string[],field:'memoryIds'|'wikiIds',operationId?:string,sourceFence?:SourceRevocationFence) {
    if(!ids.length)return {deletedMessages:0,messageIds:[],conversationIds:[]};
    const dependency=`json_type(data,'$.${field}') IS NULL OR EXISTS (SELECT 1 FROM json_each(data,'$.${field}') ref WHERE ref.value IN (SELECT value FROM json_each(?)))`;
    return eraseMessageDependencies(owner,dependency,[JSON.stringify(ids)],operationId,sourceFence);
  }
  const forgetMemories=(owner:string,ids:string[],operationId?:string,sourceFence?:SourceRevocationFence)=>forgetDerived(owner,ids,'memoryIds',operationId,sourceFence);
  const forgetWiki=(owner:string,ids:string[],operationId?:string,sourceFence?:SourceRevocationFence)=>forgetDerived(owner,ids,'wikiIds',operationId,sourceFence);
  return { get, ensureLegacy, create, defaultConversation, list, messages, latestRideOutcome, append, remove, search, fencedMessageIds, forgetSources, forgetMemories, forgetWiki, attachment, canReadAttachment };
}
