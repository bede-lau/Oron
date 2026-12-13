import { calendarIdentityKey } from '../../db/calendar-identity-sql';
import type { ActionRecord } from './action-types';

/** Duplicate protection for one owner-scoped Calendar identity, including verified replacements. */
type BookingAlias='booked'|'sibling';
// SQLite equates JSON true with 1 and sorts text after numbers. Check the
// stored JSON types before accepting a receipt or comparing execution times.
const verifiedEvent=(row:BookingAlias|'removal')=>`
  json_extract(${row}.data,'$.status')='succeeded'
  AND json_extract(${row}.data,'$.receipt.provider')='calendar'
  AND json_type(${row}.data,'$.receipt.verified')='true'
  AND json_type(${row}.data,'$.approval.accountId')='text'
  AND COALESCE(trim(json_extract(${row}.data,'$.approval.accountId')),'')<>''
  AND json_type(${row}.data,'$.receipt.externalId')='text'
  AND COALESCE(trim(json_extract(${row}.data,'$.receipt.externalId')),'')<>''`;
const startTime=(row:BookingAlias|'removal')=>`(CASE
  ${row==='removal'?'':`WHEN json_type(${row}.data,'$.executionStartedAt') IS NULL THEN ${row}.updated_at`}
  WHEN json_type(${row}.data,'$.executionStartedAt')='integer' THEN json_extract(${row}.data,'$.executionStartedAt') END)`;

export function verifiedCalendarRemoval(booking:BookingAlias){
 return `COALESCE((
  json_extract(${booking}.data,'$.payload.kind')='calendar'
  AND json_extract(${booking}.data,'$.payload.calendarId')='primary'
  AND ${verifiedEvent(booking)}
  AND ${startTime(booking)} BETWEEN 0 AND 9007199254740991
  AND EXISTS (SELECT 1 FROM records removal WHERE removal.owner=${booking}.owner AND removal.kind='action'
    AND json_extract(removal.data,'$.payload.kind')='calendar-cancel'
    AND ${verifiedEvent('removal')}
    AND json_extract(removal.data,'$.receipt.externalId')=json_extract(${booking}.data,'$.receipt.externalId')
    AND json_type(removal.data,'$.payload.eventId')='text'
    AND json_extract(removal.data,'$.payload.eventId')=json_extract(${booking}.data,'$.receipt.externalId')
    AND json_extract(removal.data,'$.approval.accountId')=json_extract(${booking}.data,'$.approval.accountId')
    AND ${startTime('removal')} BETWEEN ${startTime(booking)} AND 9007199254740991)
 ),0)`;
}

const matchesIdentity=(alias:'sibling'|'booked')=>
 `${calendarIdentityKey(alias+'.data')} IN ('',?) AND json_extract(${alias}.data,'$.eventIdentity.key')=?`;

// D1 may evaluate the removal subquery eagerly inside a boolean expression.
const activeCopy=`CASE json_extract(sibling.data,'$.status')
 WHEN 'draft' THEN 1 WHEN 'approved' THEN 1 WHEN 'executing' THEN 1
 WHEN 'succeeded' THEN NOT ${verifiedCalendarRemoval('sibling')} ELSE 0 END`;

export const activeCalendarSibling=(alias:'sibling')=>`${alias}.owner=? AND ${alias}.kind='action' AND ${alias}.id<>?
 AND ${matchesIdentity(alias)} AND ${activeCopy}`;

// Merge the two ordered ranges before checking JSON. A malformed row after the first
// eligible match must never prevent that match. LIMIT -1 keeps the subquery ordered.
const range=`SELECT *,rowid AS position FROM records WHERE owner=? AND kind='action' AND ${calendarIdentityKey()}=`;
export function firstCalendarSibling(database:D1Database,owner:string,key:string,except=''){
 return database.prepare(`SELECT id,data,created_at,updated_at FROM (
   ${range}? UNION ALL ${range}'' ORDER BY updated_at,position LIMIT -1
  ) sibling WHERE sibling.id<>? AND json_extract(sibling.data,'$.eventIdentity.key')=?
  AND ${activeCopy} LIMIT 1`).bind(owner,key,owner,except,key)
  .first<{id:string;data:string;created_at:number;updated_at:number}>();
}
// This exact pre-claim disposition is also present in legacy stranded rows.
export const CALENDAR_RESERVATION_HELD_MESSAGE='Another approved copy of this event was already being added to your calendar, so this one was not sent. Check that event before trying again.';

export const reservationRecordId=(owner:string,identityKey:string)=>`calendar-reservation:${owner}:${identityKey}`;

export function calendarReservationGuard(owner:string,identityKey:string,actionId:string,revision:number){
 return {sql:` AND EXISTS (SELECT 1 FROM records held WHERE held.owner=? AND held.kind='calendar-reservation' AND held.id=?
  AND json_extract(held.data,'$.actionId')=? AND COALESCE(json_extract(held.data,'$.approvalRevision'),?)=?)`,
  bindings:[owner,reservationRecordId(owner,identityKey),actionId,revision,revision]};
}

/** Release a lost draft claim only while no worker could have sent it. */
export async function releaseUnclaimedCalendarIdentity(database:D1Database,owner:string,identityKey:string,actionId:string,revision:number){
 await database.prepare(`DELETE FROM records WHERE owner=? AND kind='calendar-reservation' AND id=? AND json_extract(data,'$.actionId')=?
  AND (json_type(data,'$.approvalRevision') IS NULL OR json_extract(data,'$.approvalRevision')=?)
  AND NOT EXISTS (SELECT 1 FROM records attempt WHERE attempt.owner=? AND attempt.kind='action' AND attempt.id=?
   AND (json_extract(attempt.data,'$.status') IN ('executing','unknown','succeeded')
     OR json_extract(attempt.data,'$.executionId') IS NOT NULL OR json_type(attempt.data,'$.receipt') IS NOT NULL))`)
  .bind(owner,reservationRecordId(owner,identityKey),actionId,revision,owner,actionId).run();
}

type Reservation={
 identityKey:string;source:string;actionId:string;payloadHash:string;calendarId:string;
 connectionHash:string;accountId?:string;createdAt:number;executionId?:string;approvalRevision?:number;
};
type Claim={status:'claimed';executionId:string}|{status:'held'|'mismatch'};

/** A later edit cannot have followed an attempt. Once attempted, an action is immutable. */
function superseded(held:Reservation, action:ActionRecord & {calendarBusyBeforeClaim?:boolean}, input:Reservation){
 if(held.identityKey!==input.identityKey)return false;
 const revision=held.approvalRevision;
 const newer=revision!==undefined&&Number.isSafeInteger(revision)&&revision>0&&Number.isSafeInteger(action.revision)&&action.revision>revision;
 const key=action.eventIdentity?.key;
 const unattempted=action.executionId==null&&action.receipt===undefined
  &&['draft','approved','failed','cancelled'].includes(action.status);
 if(action.payload?.kind!=='calendar'){
  return newer&&!!action.payload?.kind&&!key&&(unattempted||!!action.approval?.id&&action.executionId===action.approval.id);
 }
 if(key!==held.identityKey){
  if(!newer||typeof key!=='string'||!key)return false;
  const moved=`calendar-identity:${key}`;
  return unattempted||action.executionId===moved||action.executionId===`${moved}:replacement:${held.actionId}`;
 }
 if(!unattempted)return false;
 if(action.status==='cancelled')return true;
 if(action.status==='failed'&&action.approval===undefined)
  return action.error===CALENDAR_RESERVATION_HELD_MESSAGE||action.calendarBusyBeforeClaim===true;
 return newer&&held.actionId===input.actionId&&action.status==='approved'&&action.revision===input.approvalRevision
  &&action.approval?.hash===input.payloadHash&&action.approval.connectionHash===input.connectionHash;
}

/** Compare the exact hold and prior action again at transfer. Choose the provider ID in that same write. */
export async function reserveCalendarIdentity(database:D1Database,owner:string,input:Reservation):Promise<Claim>{
 const {identityKey,calendarId,accountId,actionId,payloadHash,connectionHash,createdAt}=input;
 const id=reservationRecordId(owner,identityKey);
 const base=`calendar-identity:${identityKey}`, replacementId=`${base}:replacement:${actionId}`;
 const canReplace=calendarId==='primary'&&!!accountId;
 const provedRemoval=`booked.owner=? AND booked.kind='action' AND ${matchesIdentity('booked')}
  AND json_extract(booked.data,'$.approval.accountId')=? AND ${verifiedCalendarRemoval('booked')}`;
 const encode=(executionId:string)=>JSON.stringify({...input,executionId});
 const read=()=>database.prepare(`SELECT data,(SELECT previous.data FROM records previous WHERE previous.owner=records.owner
  AND previous.kind='action' AND previous.id=json_extract(records.data,'$.actionId')) AS previous
  FROM records WHERE owner=? AND kind='calendar-reservation' AND id=?`).bind(owner,id).first<{data:string;previous:string|null}>();
 const winner=(claim:Reservation):Claim=>{
  if(claim.actionId!==actionId)return {status:'held'};
  if(claim.payloadHash!==payloadHash||claim.calendarId!==calendarId||claim.connectionHash!==connectionHash
    ||claim.approvalRevision!==undefined&&claim.approvalRevision!==input.approvalRevision)return {status:'mismatch'};
  return {status:'claimed',executionId:claim.executionId??base};
 };
 const row=await read();
 const held:Reservation|null=row&&JSON.parse(row.data);
 if(row&&!held)return {status:'held'};
 if(held&&row&&!(row.previous&&superseded(held,JSON.parse(row.previous),input))){
  if(held.actionId===actionId||!canReplace||held.calendarId!=='primary'||held.accountId!==accountId)return winner(held);
  const replaced=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='calendar-reservation' AND id=? AND data=?
   AND EXISTS (SELECT 1 FROM records booked WHERE booked.id=? AND ${provedRemoval})`)
   .bind(encode(replacementId),createdAt,owner,id,row.data,held.actionId,owner,identityKey,identityKey,accountId!).run();
  if(replaced.meta.changes)return {status:'claimed',executionId:replacementId};
 }else{
  const acquired=await database.prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
   SELECT ?,?,'calendar-reservation',CASE WHEN ? AND EXISTS (SELECT 1 FROM records booked WHERE ${provedRemoval})
    THEN ? ELSE ? END,?,? WHERE true
   ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at
   WHERE records.owner=excluded.owner AND records.kind='calendar-reservation' AND records.data=?
    AND EXISTS (SELECT 1 FROM records previous WHERE previous.owner=records.owner AND previous.kind='action'
      AND previous.id=json_extract(records.data,'$.actionId') AND previous.data=?)
   RETURNING data`).bind(id,owner,Number(canReplace),owner,identityKey,identityKey,accountId??'',encode(replacementId),encode(base),
    createdAt,createdAt,row?.data??null,row?.previous??null).first<{data:string}>();
  if(acquired)return winner(JSON.parse(acquired.data));
 }
 const latest=await read();
 return latest?winner(JSON.parse(latest.data)):{status:'held'};
}
