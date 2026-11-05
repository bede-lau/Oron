import {db} from './store';
import {EVENT_KIND,EVENT_LIMITS,handleEvent,readEvent,redactNote,type EventRecord,type EventType} from './events';

/**
 * Bounded consumer for the typed event registry (B2b). Only the SELECTED types below have a
 * handler; every other event is record-and-inspect and triggers nothing. Handlers read, cancel,
 * invalidate or write one bounded owner notice. They never send, mutate an external account or
 * approve anything, so a replayed or forged event cannot cause an external effect. A duplicate
 * event is never re-handled (handleEvent only runs for recorded/failed rows), a handler that keeps
 * failing parks the event as a dead letter, and events raised from handlers carry parent/depth.
 */
export const NOTICE_KIND='notice';
export const CONSUMER_LIMITS={perTick:20,maxNotices:50,maxNoticeChars:EVENT_LIMITS.maxNoteChars} as const;
export type EventHandler=(owner:string,event:EventRecord,now:number)=>Promise<string|void>;
type Registry=Partial<Record<EventType,EventHandler>>;

export type Notice={id:string;eventId:string;type:EventType;text:string;status:'open'|'dismissed';createdAt:number;updatedAt:number};
const noticeText:Partial<Record<EventType,string>>={
 'job.run.uncertain':'A scheduled job may not have reached you. Review it in Settings before it runs again; nothing is resent automatically.',
 'telegram.delivery.uncertain':'A Telegram delivery is uncertain. Check the chat before asking Oron to resend.',
 'mcp.connection.invalidated':'A remote MCP connection changed or lost authorization. Review its tools in Settings before Oron uses it again.',
 'followup.delivery.failed':'A follow-up could not be delivered. Check the delivery setup in Settings.',
};

/** One bounded, deduplicated owner notice per event; dismissing it is the owner's review, not a repair. */
export const noticeId=(owner:string,eventId:string)=>`notice:${owner}:${eventId}`;
/** `onlyWhile` makes the insert conditional on current state in the same statement, so a notice is never created for a condition that has just been resolved. */
export async function recordNotice(owner:string,event:EventRecord,text:string,now:number,onlyWhile?:{sql:string;binds:unknown[]}){
 const id=noticeId(owner,event.id);
 const body:Omit<Notice,'id'|'createdAt'|'updatedAt'>={eventId:event.id,type:event.type,text:(redactNote(text)||'').slice(0,CONSUMER_LIMITS.maxNoticeChars),status:'open'};
 const inserted=onlyWhile
  ?await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'${NOTICE_KIND}',?,?,? WHERE EXISTS (${onlyWhile.sql})`).bind(id,owner,JSON.stringify(body),now,now,...onlyWhile.binds).run()
  :await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'${NOTICE_KIND}',?,?,?)`).bind(id,owner,JSON.stringify(body),now,now).run();
 if(inserted.meta.changes){
  const excess=Number((await db().prepare(`SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind='${NOTICE_KIND}'`).bind(owner).first<{n:number}>())?.n??0)-CONSUMER_LIMITS.maxNotices;
  if(excess>0)await db().prepare(`DELETE FROM records WHERE owner=? AND kind='${NOTICE_KIND}' AND id IN (SELECT id FROM records WHERE owner=? AND kind='${NOTICE_KIND}' ORDER BY CASE json_extract(data,'$.status') WHEN 'dismissed' THEN 0 ELSE 1 END,created_at ASC LIMIT ?)`).bind(owner,owner,excess).run();
 }
 return !!inserted.meta.changes;
}
export async function listNotices(owner:string,limit=10):Promise<Notice[]>{
 const rows=(await db().prepare(`SELECT * FROM records WHERE owner=? AND kind='${NOTICE_KIND}' AND json_extract(data,'$.status')='open' ORDER BY created_at DESC LIMIT ?`).bind(owner,Math.min(limit,CONSUMER_LIMITS.maxNotices)).all<{id:string;data:string;created_at:number;updated_at:number}>()).results||[];
 return rows.map(row=>({...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at}));
}
export async function dismissNotice(owner:string,id:string,now=Date.now()){
 const result=await db().prepare(`UPDATE records SET data=json_set(data,'$.status','dismissed'),updated_at=? WHERE owner=? AND kind='${NOTICE_KIND}' AND id=? AND json_extract(data,'$.status')='open'`).bind(now,owner,id).run();
 return !!result.meta.changes;
}

const noticeHandler:EventHandler=async(owner,event,now)=>{const text=noticeText[event.type];if(!text)return;await recordNotice(owner,event,text,now);return 'notice';};
/** The run may be acknowledged between the event write and this handler: the notice is inserted only while the run (event key) is still uncertain, in one statement. */
const jobRunUncertain:EventHandler=async(owner,event,now)=>{
 const created=await recordNotice(owner,event,noticeText['job.run.uncertain']!,now,{sql:"SELECT 1 FROM records WHERE owner=? AND kind='job-run' AND id=? AND json_extract(data,'$.status')='uncertain'",binds:[owner,event.key]});
 return created?'notice':'resolved';
};

/** A changed or revoked source invalidates every continuation digest that quoted it and cancels live specialist reads of that slice. */
const sourceChanged:EventHandler=async(owner,event)=>{
 const sourceId=event.key.split(':')[0];
 if(!sourceId)return;
 const source=await db().prepare(`SELECT json_extract(data,'$.revision') AS revision FROM records WHERE owner=? AND kind='source' AND id=?`).bind(owner,sourceId).first<{revision:number|null}>();
 const digests=await db().prepare(`DELETE FROM records WHERE owner=? AND kind='continuation-summary' AND EXISTS (SELECT 1 FROM json_each(json_extract(records.data,'$.sourceIds')) WHERE json_each.value=?)`).bind(owner,sourceId).run();
 let cancelled=0;
 try{const {cancelChildrenForSource}=await import('./specialists');cancelled=await cancelChildrenForSource(owner,sourceId,source?'The source changed during the read.':'The source was removed.');}catch{/* specialist children are optional */}
 return `digests ${digests.meta.changes}, children ${cancelled}`;
};

/** An invalidated or auth-expired connection raises an owner notice; in-flight tool calls are fenced by callRemoteTool's revision check, and no specialist slice names a connection. */
const connectionInvalidated:EventHandler=async(owner,event,now)=>{
 await recordNotice(owner,event,noticeText['mcp.connection.invalidated']!,now);
 return 'notice';
};

/** The selected inputs. Adding a type here is a reviewed code change, never a runtime setting. */
export const SELECTED_HANDLERS:Readonly<Registry>=Object.freeze({
 'source.revision.changed':sourceChanged,
 'mcp.connection.invalidated':connectionInvalidated,
 'job.run.uncertain':jobRunUncertain,
 'telegram.delivery.uncertain':noticeHandler,
 'followup.delivery.failed':noticeHandler,
});
export const isSelectedEvent=(type:string):type is EventType=>type in SELECTED_HANDLERS;

export type ConsumeResult={considered:number;handled:number;failed:number;deadLetters:number;skipped:number;types:Record<string,number>};

/** Consume open selected events, oldest first and bounded per tick. Unselected events are left as inspectable records. */
export async function consumeEvents(owner:string,options:{now?:number;limit?:number;handlers?:Registry}={}):Promise<ConsumeResult>{
 const now=options.now??Date.now();
 const handlers=options.handlers??SELECTED_HANDLERS;
 const selected=Object.keys(handlers);
 const result:ConsumeResult={considered:0,handled:0,failed:0,deadLetters:0,skipped:0,types:{}};
 if(!selected.length)return result;
 const placeholders=selected.map(()=>'?').join(',');
 const rows=(await db().prepare(`SELECT id FROM records WHERE owner=? AND kind='${EVENT_KIND}' AND json_extract(data,'$.status') IN ('recorded','failed') AND json_extract(data,'$.type') IN (${placeholders}) ORDER BY created_at ASC, id ASC LIMIT ?`).bind(owner,...selected,Math.min(options.limit??CONSUMER_LIMITS.perTick,CONSUMER_LIMITS.perTick)).all<{id:string}>()).results||[];
 for(const row of rows){
  const before=await readEvent(owner,row.id);
  if(!before){result.skipped++;continue;}
  result.considered++;
  const handler=handlers[before.type];
  if(!handler||before.depth>EVENT_LIMITS.maxDepth){result.skipped++;continue;}
  const after=await handleEvent(owner,row.id,async event=>{const note=await handler(owner,event,now);if(note)event.trace.push({at:now,status:'attempt',note:redactNote(note)});},now);
  result.types[before.type]=(result.types[before.type]||0)+1;
  if(after?.status==='handled')result.handled++;else if(after?.status==='dead_letter')result.deadLetters++;else if(after?.status==='failed')result.failed++;else result.skipped++;
 }
 return result;
}

