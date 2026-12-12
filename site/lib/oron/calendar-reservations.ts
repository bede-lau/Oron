/** Duplicate protection for one owner-scoped Calendar identity, including verified replacements. */
type BookingAlias='booked'|'sibling';
export function verifiedCalendarRemoval(booking:BookingAlias){
 return `COALESCE((
  json_extract(${booking}.data,'$.payload.kind')='calendar'
  AND json_extract(${booking}.data,'$.payload.calendarId')='primary'
  AND json_extract(${booking}.data,'$.status')='succeeded'
  AND json_extract(${booking}.data,'$.receipt.provider')='calendar'
  AND json_extract(${booking}.data,'$.receipt.verified')=1
  AND COALESCE(json_extract(${booking}.data,'$.approval.accountId'),'')<>''
  AND COALESCE(json_extract(${booking}.data,'$.receipt.externalId'),'')<>''
  AND EXISTS (SELECT 1 FROM records removal WHERE removal.owner=${booking}.owner AND removal.kind='action'
    AND json_extract(removal.data,'$.payload.kind')='calendar-cancel'
    AND json_extract(removal.data,'$.status')='succeeded'
    AND json_extract(removal.data,'$.receipt.provider')='calendar'
    AND json_extract(removal.data,'$.receipt.verified')=1
    AND json_extract(removal.data,'$.receipt.externalId')=json_extract(${booking}.data,'$.receipt.externalId')
    AND json_extract(removal.data,'$.payload.eventId')=json_extract(${booking}.data,'$.receipt.externalId')
    AND json_extract(removal.data,'$.approval.accountId')=json_extract(${booking}.data,'$.approval.accountId')
    AND json_extract(removal.data,'$.executionStartedAt')>=COALESCE(json_extract(${booking}.data,'$.executionStartedAt'),${booking}.updated_at))
 ),0)`;
}

export const activeCalendarSibling=(alias:'sibling')=>`${alias}.owner=? AND ${alias}.kind='action' AND ${alias}.id<>?
 AND json_extract(${alias}.data,'$.eventIdentity.key')=?
 AND json_extract(${alias}.data,'$.status') IN ('draft','approved','executing','succeeded')
 AND NOT ${verifiedCalendarRemoval(alias)}`;
// This exact pre-claim disposition is also present in legacy stranded rows.
export const CALENDAR_RESERVATION_HELD_MESSAGE='Another approved copy of this event was already being added to your calendar, so this one was not sent. Check that event before trying again.';

export const reservationRecordId=(owner:string,identityKey:string)=>`calendar-reservation:${owner}:${identityKey}`;

export function calendarReservationGuard(owner:string,identityKey:string,actionId:string){
 return {sql:` AND EXISTS (SELECT 1 FROM records held WHERE held.owner=? AND held.kind='calendar-reservation' AND held.id=?
  AND json_extract(held.data,'$.actionId')=?)`,bindings:[owner,reservationRecordId(owner,identityKey),actionId]};
}

/** Release a lost draft claim only while no worker could have sent it. */
export async function releaseUnclaimedCalendarIdentity(database:D1Database,owner:string,identityKey:string,actionId:string){
 await database.prepare(`DELETE FROM records WHERE owner=? AND kind='calendar-reservation' AND id=? AND json_extract(data,'$.actionId')=?
  AND NOT EXISTS (SELECT 1 FROM records attempt WHERE attempt.owner=? AND attempt.kind='action' AND attempt.id=?
   AND json_extract(attempt.data,'$.status') IN ('executing','unknown','succeeded'))`)
  .bind(owner,reservationRecordId(owner,identityKey),actionId,owner,actionId).run();
}

type Reservation={
 identityKey:string;source:string;actionId:string;payloadHash:string;calendarId:string;
 connectionHash:string;accountId?:string;createdAt:number;executionId?:string;
};
type Claim={status:'claimed';executionId:string}|{status:'held'|'mismatch'};

/** A replacement requires an exact unattempted hold or verified provider removal. */
export async function reserveCalendarIdentity(database:D1Database,owner:string,input:Reservation):Promise<Claim>{
 const {identityKey,calendarId,accountId,actionId,payloadHash,connectionHash,createdAt}=input;
 const id=reservationRecordId(owner,identityKey);
 const base=`calendar-identity:${identityKey}`;
 const replacementId=`${base}:replacement:${actionId}`;
 const canReplace=calendarId==='primary'&&!!accountId;
 const provedRemoval=`booked.owner=? AND booked.kind='action' AND json_extract(booked.data,'$.eventIdentity.key')=?
  AND json_extract(booked.data,'$.approval.accountId')=? AND ${verifiedCalendarRemoval('booked')}`;
 const hasHistory=canReplace&&await database.prepare(`SELECT 1 FROM records booked WHERE ${provedRemoval} LIMIT 1`).bind(owner,identityKey,accountId!).first();
 const executionId=hasHistory?replacementId:base;
 const reservationData=JSON.stringify({...input,executionId});
 const insert=()=>database.prepare("INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'calendar-reservation',?,?,? WHERE NOT EXISTS (SELECT 1 FROM records WHERE id=?)")
  .bind(id,owner,reservationData,createdAt,createdAt,id).run();
 if((await insert()).meta.changes)return {status:'claimed',executionId};

 const unattemptedHolder=`EXISTS (SELECT 1 FROM records previous WHERE previous.owner=records.owner
  AND previous.kind='action' AND previous.id=json_extract(records.data,'$.actionId')
  AND json_extract(previous.data,'$.payload.kind')='calendar'
  AND json_extract(previous.data,'$.eventIdentity.key')=json_extract(records.data,'$.identityKey')
  AND json_extract(records.data,'$.identityKey')=?
  AND json_extract(previous.data,'$.executionId') IS NULL
  AND (json_extract(previous.data,'$.status')='cancelled' OR (
   json_extract(previous.data,'$.status')='failed'
   AND json_extract(previous.data,'$.error')=?
   AND json_type(previous.data,'$.approval') IS NULL AND json_type(previous.data,'$.receipt') IS NULL)))`;
 const readHeld=()=>database.prepare(`SELECT data,${unattemptedHolder} AS reclaimable FROM records
  WHERE owner=? AND kind='calendar-reservation' AND id=?`).bind(identityKey,CALENDAR_RESERVATION_HELD_MESSAGE,owner,id).first<{data:string;reclaimable:number}>();
 const sameClaim=(reservation:Reservation):Claim=>{
  if(reservation.payloadHash!==payloadHash||reservation.calendarId!==calendarId||reservation.connectionHash!==connectionHash)
   return {status:'mismatch'};
  return {status:'claimed',executionId:reservation.executionId??base};
 };
 // A concurrent transfer may already have assigned this exact action its hold.
 const readWinningClaim=async():Promise<Claim>=>{
  const latest=await readHeld();
  const winner=latest?JSON.parse(latest.data) as Reservation:null;
  return winner?.actionId===actionId?sameClaim(winner):{status:'held'};
 };
 let held=await readHeld();
 if(!held){
  // The previous claimant may release its reservation between the insert and the read.
  if((await insert()).meta.changes)return {status:'claimed',executionId};
  held=await readHeld();
 }
 const current=held?JSON.parse(held.data) as Reservation:null;
 if(!held||!current)return {status:'held'};
 if(current.actionId===actionId)return sameClaim(current);
 if(held.reclaimable){
  // A stale worker from the cancelled approval may release its reservation before this CAS.
  // Insert if it does, or replace only the exact observed holder while it is still provably unattempted.
  const reclaimed=await database.prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES (?,?,'calendar-reservation',?,?,?)
   ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at
   WHERE records.owner=excluded.owner AND records.kind='calendar-reservation' AND records.data=? AND ${unattemptedHolder}`)
   .bind(id,owner,reservationData,createdAt,createdAt,held.data,identityKey,CALENDAR_RESERVATION_HELD_MESSAGE).run();
  if(reclaimed.meta.changes)return {status:'claimed',executionId};
  return readWinningClaim();
 }
 if(!canReplace||current.calendarId!=='primary'||current.accountId!==accountId)return {status:'held'};
 const replaced=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='calendar-reservation' AND id=? AND data=?
  AND EXISTS (SELECT 1 FROM records booked WHERE booked.id=? AND ${provedRemoval})`)
  .bind(JSON.stringify({...input,executionId:replacementId}),createdAt,owner,id,held.data,current.actionId,owner,identityKey,accountId!).run();
 return replaced.meta.changes?{status:'claimed',executionId:replacementId}:readWinningClaim();
}
