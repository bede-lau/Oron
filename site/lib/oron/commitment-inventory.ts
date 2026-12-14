import { readSavedCommitmentOutcome } from './commitment-outcome';
import { commitmentSnapshotGuard } from './commitment-outcome-store';
import { redactCredentials } from './credential-guard';
import type { AssistantReply } from './format';
import { forgottenContextGuard } from './private-context-guard';
import { localDateTime } from './schedule-time';
import { db, type RecordItem } from './store';
import { currentPrivacyRevisionSql } from './turn-guard';
import { stripQuotedData } from './workflow-contracts';

const pageSize = 6;
const draftTime = 15 * 60_000;
const defaultDeadline = '9999-12-31';
type Slot = {id:string; confirmationId:string};
type Selection = Slot & {updatedAt:number; expiresAt:number};
type Cursor = {deadline:string; createdAt:number; id:string};
type View = {slots:Slot[]; next:Cursor|null; expiresAt:number};
type Request = {operation:'list'|'more'} | {operation:'status'|'review'; position:number}
  | {operation:'selected_status'|'selected_review'}
  | {operation:'named_status'|'named_review'; title:string; currentChatOnly?:boolean};
type Guard = {sql:string; bindings:(number|string)[]};
type Row = {id:string; data:string; created_at:number; updated_at:number; conversation_id:string; confirmation_id:string; deadline:string};

const response = (summary:string):AssistantReply => ({summary,sections:[],sources:[],followUp:null});
const day = new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const dateStr = (value:string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) ? day.format(new Date(value)) : '';
const titleOf = (title:unknown) => redactCredentials(String(title ?? '')).replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,240) || 'Untitled commitment';

const ordinalPositions:Record<string,number> = { first:1, second:2, third:3, fourth:4, fifth:5, sixth:6 };
const cardinalPositions:Record<string,number> = { one:1, two:2, three:3, four:4, five:5, six:6 };

function literalCommitmentTitle(message:string, value:unknown) {
  if(typeof value!=='string'||!value.trim()||value.length>240||/[\r\n]/.test(value)||redactCredentials(value)!==value)return null;
  const title=value.trim().normalize('NFC');
  const quotes=[...message.matchAll(/(?<![\p{L}\p{N}])(?:“([^”\r\n]+)”|"([^"\r\n]+)"|‘([^’\r\n]+)’|'([^'\r\n]+)')(?![\p{L}\p{N}])/gu)]
    .map(match=>match.slice(1).find(Boolean)!);
  if(quotes.length)return quotes.length===1&&quotes[0].trim().normalize('NFC').toLowerCase()===title.toLowerCase()?quotes[0].trim():null;
  const escaped=title.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  return new RegExp(String.raw`(?<![\p{L}\p{N}])(${escaped})(?![\p{L}\p{N}])`,'iu').exec(message.normalize('NFC'))?.[1]??null;
}

function explicitPositions(message:string) {
  const text=message.toLowerCase();
  return new Set([
    ...Array.from(text.matchAll(/\b(\d+)(?:st|nd|rd|th)?\b/g),match=>Number(match[1])),
    ...Array.from(text.matchAll(/\b(first|second|third|fourth|fifth|sixth)\b/g),match=>ordinalPositions[match[1]]),
    ...Array.from(text.matchAll(/\b(?:number|item|commitment)\s+(one|two|three|four|five|six)\b/g),match=>cardinalPositions[match[1]]),
  ]);
}

export function commitmentInventoryRequest(message:string, args:Record<string,unknown>):Request|null {
  const {operation,position}=args;
  if(operation==='selected_status'||operation==='selected_review'){
    // A model-selected reference cannot override a literal target or a negation.
    if(position!==null||args.title!==null||/["“”‘\d]|\b(?:other|instead|never|not|don['’]t|unless|if)\b/i.test(message)
      ||explicitPositions(message).size>0||stripQuotedData(message)!==message)return null;
    return {operation};
  }
  if(operation==='named_status'||operation==='named_review'){
    const title=literalCommitmentTitle(message,args.title);
    if(!title||position!==null)return null;
    const directive=stripQuotedData(message.normalize('NFC')).replace(title,' ');
    if(operation==='named_review'&&(!/\b(?:approval|review|draft)\b/i.test(directive)
      ||/\b(?:don['’]t|do not|never|instead of|unless|if)\b/i.test(directive)))return null;
    return {operation,title,currentChatOnly:/\b(?:in|from) (?:this|the current) (?:chat|conversation)\b/i.test(directive)};
  }
  if (operation==='list'||operation==='more') return position===null?{operation}:null;
  if ((operation!=='status'&&operation!=='review')||typeof position!=='number'
    ||!Number.isInteger(position)||position<1||position>pageSize) return null;
  const matches=explicitPositions(message);
  return matches.size===1&&matches.has(position)?{operation,position}:null;
}

export function currentCommitmentSelection(value:unknown, now=Date.now()):Selection|null {
  if(!value||typeof value!=='object')return null;
  const selected=value as Selection;
  return [selected.id,selected.confirmationId].every(id=>typeof id==='string'&&id.length>0&&id.length<=200)
    &&Number.isSafeInteger(selected.updatedAt)&&Number.isSafeInteger(selected.expiresAt)
    &&selected.expiresAt>now&&selected.expiresAt<=now+draftTime?selected:null;
}

export function currentCommitmentInventory(value:unknown, now=Date.now()):View|null {
  if (!value||typeof value!=='object') return null;
  const view=value as View;
  return Number.isFinite(view.expiresAt)&&view.expiresAt>now&&Array.isArray(view.slots)?view:null;
}

const confirmationMatch = (alias:'m'|'candidate') => `${alias}.owner=f.owner AND ${alias}.kind='message'
    AND json_extract(${alias}.data,'$.conversationId')=c.id
    AND json_extract(${alias}.data,'$.role')='assistant'
    AND CAST(json_extract(${alias}.data,'$.commitmentId') AS TEXT)=f.id
    AND (json_extract(f.data,'$.commitment.confirmationMessageId') IS NULL
      OR ${alias}.id=json_extract(f.data,'$.commitment.confirmationMessageId'))`;

// Older unpinned records followed the previous entry point's underlying index order.
// The no-op unary plus keeps named status on the sparse index before sorting.
// Preserve a selected ordinal's receipt even if another legacy receipt is now earlier.
const confirmed = (order?:'creation'|'update') => `FROM records f
  JOIN records c ON c.owner=f.owner AND c.kind='conversation' AND c.id=json_extract(f.data,'$.commitment.conversationId')
  JOIN records m ON ${order ? `m.id=(SELECT candidate.id FROM records candidate WHERE ${confirmationMatch('candidate')}
    AND CAST(json_extract(candidate.data,'$.commitmentId') AS TEXT) IS NOT NULL
    ORDER BY ${order==='creation' ? 'candidate.created_at,candidate.id' : '+candidate.updated_at,candidate.rowid'} LIMIT 1)` : confirmationMatch('m')}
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

async function readEntry(owner:string,row:Row,operation:'status'|'review',expiresAt:number) {
  const match=readRow(row);
  const selection={id:row.id,confirmationId:row.confirmation_id,updatedAt:row.updated_at,expiresAt};
  const refs=[match.confirmationId,match.item.commitment.reviewMessageId]
    .filter((id):id is string=>typeof id==='string').map(id=>({kind:'message',id}));
  const readGuard=forgottenContextGuard(owner,refs);
  if(!await db().prepare('SELECT 1 WHERE 1=1 '+readGuard.sql).bind(...readGuard.bindings).first())
    return {reply:response('That commitment is no longer available')};
  if (operation==='review') {
    const {resolveCommitmentReview}=await import('./commitment-review');
    const pending=await resolveCommitmentReview(owner,match.item,match.confirmationId,expiresAt);
    if (!pending) return {reply:response('That commitment has no review waiting for approval')};
    const {action}=pending;
    return {reply:response('Here’s the linked review'),selection,review:pending.ref,guard:pending.guard,provenance:pending.provenance,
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
    selection,reply:{...result.reply,summary:titleOf(match.item.title)+'\n'+result.reply.summary+(extra.length?'\n'+extra.join('\n'):'')},
    guard:joinGuards([commitmentSnapshotGuard(owner,row.conversation_id,result.snapshot),result.proofGuard,originRunGuard(owner,'run' in result?result.run:undefined)]),
    actions:'actions' in result?result.actions:undefined,
    provenance,
  };
}

const confirmedSlot=(owner:string,slot:Slot)=>db().prepare(`SELECT f.id,f.data,f.created_at,f.updated_at,c.id AS conversation_id,m.id AS confirmation_id
  ${confirmed()} AND f.id=? AND m.id=?`).bind(owner,slot.id,slot.confirmationId).first<Row>();

export async function selectedCommitment(owner:string,slot:Slot) {
  const row=await confirmedSlot(owner,slot);
  return row?readRow(row).item:null;
}

export async function commitmentInventoryForTurn(owner:string, request:Request, previous?:View|null, conversationId?:string, selected?:Selection|null) {
  const now=Date.now(), view=currentCommitmentInventory(previous,now);
  if(request.operation==='selected_status'||request.operation==='selected_review'){
    const choice=currentCommitmentSelection(selected,now);
    if(!choice)return {reply:response('Which commitment do you mean?')};
    const row=await confirmedSlot(owner,choice);
    const review=request.operation==='selected_review';
    if(!row||review&&row.updated_at!==choice.updatedAt)return {reply:response('That commitment changed. Can you pick it again?')};
    return readEntry(owner,row,review?'review':'status',choice.expiresAt);
  }
  if (request.operation==='named_status'||request.operation==='named_review') {
    if(request.currentChatOnly&&!conversationId)return {reply:response('I couldn’t find that commitment in this chat')};
    const origin=request.currentChatOnly?conversationId??null:null;
    const rows=await db().prepare(`SELECT f.id,f.data,f.created_at,f.updated_at,c.id AS conversation_id,m.id AS confirmation_id
      ${confirmed('update')} AND json_extract(f.data,'$.title')=? COLLATE NOCASE AND (? IS NULL OR c.id=?)
      ORDER BY f.id LIMIT 2`).bind(owner,request.title,origin,origin).all<Row>();
    const matches=rows.results??[];
    if(!matches.length)return {reply:response('I couldn’t find a saved commitment with that title')};
    if(matches.length!==1)return {reply:response('More than one commitment has that title. Ask for your open commitments to pick the right one')};
    return readEntry(owner,matches[0],request.operation==='named_review'?'review':'status',now+draftTime);
  }
  if (request.operation==='status'||request.operation==='review') {
    const slot=view?.slots?.[request.position-1];
    if(!view||!slot)return {reply:response('Ask me what commitments are open first')};
    const row=await confirmedSlot(owner,slot);
    if(!row)return {reply:response('I can’t find that saved commitment. Ask for a fresh list')};
    return readEntry(owner,row,request.operation,view.expiresAt);
  }

  const cursor=request.operation==='more'?view?.next:null;
  if (request.operation==='more'&&!cursor) return {reply:response(view?'That’s the last page':'Ask me what commitments are open first')};
  const rows=await db().prepare(`WITH eligible AS (
      SELECT f.id,f.data,f.created_at,f.updated_at,c.id AS conversation_id,m.id AS confirmation_id,
        COALESCE(json_extract(f.data,'$.commitment.deadline'),?) AS deadline
      ${confirmed('creation')} AND json_extract(f.data,'$.status') IN ('active','snoozed')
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
