import { readSavedCommitmentOutcome } from './commitment-outcome';
import { commitmentSnapshotGuard } from './commitment-outcome-store';
import { redactCredentials } from './credential-guard';
import type { AssistantReply } from './format';
import { localDateTime } from './schedule-time';
import { db, type RecordItem } from './store';
import { currentPrivacyRevisionSql } from './turn-guard';

const pageSize = 6;
const draftTime = 15 * 60_000;
const defaultDeadline = '9999-12-31';
type Slot = {id:string; confirmationId:string};
type Cursor = {deadline:string; createdAt:number; id:string};
type View = {slots:Slot[]; next:Cursor|null; expiresAt:number};
type Request = {operation:'list'|'more'} | {operation:'status'|'review'; position:number};
type Guard = {sql:string; bindings:(number|string)[]};
type Row = {id:string; data:string; created_at:number; updated_at:number; conversation_id:string; confirmation_id:string; deadline:string};

const response = (summary:string):AssistantReply => ({summary,sections:[],sources:[],followUp:null});
const day = new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const dateStr = (value:string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) ? day.format(new Date(value)) : '';
const titleOf = (title:unknown) => redactCredentials(String(title ?? '')).replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,240) || 'Untitled commitment';

export function commitmentInventoryRequest(message:string):Request|null {
  const text = message.trim().replace(/[.!?]+$/, '');
  const review = /^(?:(?:please|can you|could you) )?(?:reopen|open|show|bring up)(?: me)? (?:the )?(?:(?:pending|linked) )?(?:approval|review|draft) (?:for|on) (?:my )?commitment (?:#\s*)?([1-6])$/i.exec(text);
  if (review) return {operation:'review',position:Number(review[1])};
  const detail = /^(?:(?:please )?(?:show|check|open)(?: me)? (?:the )?(?:status (?:of|for) )?|what(?:’s|'s| is) the status (?:of|for) |status (?:of|for) )?(?:my )?commitment (?:#\s*)?([1-6])(?:[,.]? (?:and )?(?:cite|with|show|include)(?: me)? (?:its |the )?sources?)?$/i.exec(text);
  if (detail) return {operation:'status',position:Number(detail[1])};
  if (/^(?:(?:show|list)(?: me)? )?(?:more|next) (?:open )?commitments$/i.test(text)) return {operation:'more'};
  if (/^(?:please )?(?:(?:show|list|check|tell me)(?: me)? (?:all )?(?:my |the )?(?:open |unfinished |pending |outstanding |saved )?commitments|(?:what|which) (?:are )?(?:my )?(?:open |unfinished |pending |outstanding )?commitments(?: (?:are )?(?:still )?(?:open|unfinished|pending|outstanding))?|what (?:did|have) i promise(?:d)? to do|what commitments do i (?:still )?have|do i have (?:any )?(?:open |unfinished |pending |outstanding )?commitments)$/i.test(text))
    return {operation:'list'};
  return null;
}

const confirmed = `FROM records f
  JOIN records c ON c.owner=f.owner AND c.kind='conversation' AND c.id=json_extract(f.data,'$.commitment.conversationId')
  JOIN records m ON m.owner=f.owner AND m.kind='message' AND json_extract(m.data,'$.conversationId')=c.id
    AND json_extract(m.data,'$.role')='assistant' AND json_extract(m.data,'$.commitmentId')=f.id
    AND (json_extract(f.data,'$.commitment.confirmationMessageId') IS NULL
      OR m.id=json_extract(f.data,'$.commitment.confirmationMessageId'))
  WHERE f.owner=? AND f.kind='followup' AND json_type(f.data,'$.commitment')='object'
    AND (json_extract(f.data,'$.commitment.reviewMessageId') IS NULL OR EXISTS(
      SELECT 1 FROM records r WHERE r.owner=f.owner AND r.kind='message'
        AND r.id=json_extract(f.data,'$.commitment.reviewMessageId')
        AND json_extract(r.data,'$.role')='assistant' AND json_extract(r.data,'$.conversationId')=c.id))`;

const readRow = (row:Row) => ({
  item:{...JSON.parse(row.data), id:row.id, createdAt:row.created_at, updatedAt:row.updated_at} as RecordItem,
  confirmationId:row.confirmation_id,
});
const snapshot = (row:Row, item:RecordItem) => ({id:row.id,updatedAt:row.updated_at,status:String(item.status)});
const joinGuards = (guards:(Guard|null|undefined)[]):Guard => ({
  sql:guards.map(guard=>guard?.sql??'').join(''),
  bindings:guards.flatMap(guard=>guard?.bindings??[]),
});

function originRunGuard(owner:string,run:{id:string;conversationId:string;status:string;updatedAt:number;privacyRevision:number}|undefined):Guard|null {
  if (!run) return null;
  return {
    sql:` AND EXISTS (SELECT 1 FROM records watched WHERE watched.owner=? AND watched.kind='workflow-run'
      AND watched.id=? AND watched.updated_at=? AND json_extract(watched.data,'$.conversationId')=?
      AND json_extract(watched.data,'$.status')=? AND json_extract(watched.data,'$.privacyRevision')=?
      AND json_extract(watched.data,'$.privacyRevision')=${currentPrivacyRevisionSql('watched.owner')})`,
    bindings:[owner,run.id,run.updatedAt,run.conversationId,run.status,run.privacyRevision],
  };
}

export async function commitmentInventoryForTurn(owner:string, request:Request, previous?:View|null) {
  const now=Date.now(), view=previous && Number.isFinite(previous.expiresAt) && previous.expiresAt > now ? previous:null;
  if (request.operation === 'status' || request.operation === 'review') {
    const slot=view?.slots?.[request.position-1];
    if (!slot) return {reply:response('Ask me what commitments are open first')};
    const row=await db().prepare(`SELECT f.id,f.data,f.created_at,f.updated_at,c.id AS conversation_id,m.id AS confirmation_id
      ${confirmed} AND f.id=? AND m.id=?`).bind(owner,slot.id,slot.confirmationId).first<Row>();
    if (!row) return {reply:response('I can’t find that saved commitment. Ask for a fresh list')};
    const match=readRow(row);
    if (request.operation === 'review' && view) {
      const {resolveCommitmentReview}=await import('./commitment-review');
      const pending=await resolveCommitmentReview(owner,match.item,match.confirmationId,view.expiresAt);
      if (!pending) return {reply:response('That commitment has no review waiting for approval')};
      const {action}=pending;
      return {reply:response('Here’s the linked review'),review:pending.ref,guard:pending.guard,provenance:pending.provenance,
        actions:[{id:action.id,revision:action.revision,status:action.status}]};
    }
    const result=await readSavedCommitmentOutcome(owner,row.conversation_id,match);
    const due = dateStr(String(match.item.commitment.deadline ?? ''));
    const reminder = typeof match.item.dueAt === 'number' && match.item.dueAt > 0 && Number.isFinite(match.item.dueAt)
      ? localDateTime(match.item.dueAt,match.item.commitment.timeZone) : null;
    const extra=due?[`Due ${due}`]:[];
    if (reminder) extra.push(`Reminder ${dateStr(reminder.date)} at ${reminder.time}`);
    const provenance=result.provenance;
    return {
      reply:{...result.reply,summary:titleOf(match.item.title)+'\n'+result.reply.summary+(extra.length?'\n'+extra.join('\n'):'')},
      guard:joinGuards([commitmentSnapshotGuard(owner,row.conversation_id,result.snapshot),result.proofGuard,originRunGuard(owner,'run' in result?result.run:undefined)]),
      actions:'actions' in result?result.actions:undefined,
      provenance,
    };
  }

  const cursor=request.operation==='more'?view?.next:null;
  if (request.operation==='more'&&!cursor) return {reply:response(view?'That’s the last page':'Ask me what commitments are open first')};
  const rows=await db().prepare(`WITH eligible AS (
      SELECT f.id,f.data,f.created_at,f.updated_at,c.id AS conversation_id,m.id AS confirmation_id,
        COALESCE(json_extract(f.data,'$.commitment.deadline'),?) AS deadline
      ${confirmed} AND json_extract(f.data,'$.status') IN ('active','snoozed')
      GROUP BY f.id
    )
    SELECT * FROM eligible WHERE (? IS NULL OR (deadline,created_at,id)>(?,?,?))
    ORDER BY deadline ASC,created_at ASC,id ASC LIMIT ?`)
    .bind(defaultDeadline,owner,cursor?.id??null,cursor?.deadline??null,cursor?.createdAt??0,cursor?.id??'',pageSize+1).all<Row>();
  const entries=(rows.results??[]).slice(0,pageSize).map(row=>({row,item:readRow(row).item}));
  const more=(rows.results?.length??0)>pageSize;
  const latest=entries.at(-1)?.row;
  const next=more&&latest?{deadline:latest.deadline,createdAt:latest.created_at,id:latest.id}:null;
  const fresh:View={slots:entries.map(({row})=>({id:row.id,confirmationId:row.confirmation_id})),next,expiresAt:now+draftTime};
  const responseView=entries.length
    ?response(entries.map(({row,item},index)=>{
      const due=row.deadline===defaultDeadline?'':dateStr(row.deadline);
      return `${index+1}. ${titleOf(item.title)}${due?' · due '+due:''}`;
    }).join('\n')+'\n\nSay “show commitment 1” for details'+(more?' or “more commitments” for the next page':''))
    :response(cursor?'That’s the last page':'No open commitments');
  const provenance={contextMessageRefs:entries.flatMap(({row,item})=>{
    const ids=[row.confirmation_id,item.commitment.reviewMessageId].filter((id):id is string=>typeof id==='string');
    return ids.map(id=>({id,conversationId:row.conversation_id}));
  })};
  return {reply:responseView,view:fresh,guard:joinGuards(entries.map(({row,item})=>commitmentSnapshotGuard(owner,row.conversation_id,snapshot(row,item)))),provenance};
}
