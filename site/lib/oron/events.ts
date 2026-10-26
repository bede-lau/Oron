import {db,type Data} from './store';

/**
 * Typed event registry (B2b). Every notable background outcome is one small, content-free
 * record: a type from the fixed list, a dedupe key, a depth bound for events raised while
 * handling events, and a redacted trace. Nothing here executes; handlers are explicit and
 * a handler that keeps failing parks the event as a dead letter the owner can inspect.
 */
export const EVENT_KIND='event';
export const EVENT_TYPES=[
 'job.run.sent','job.run.failed','job.run.uncertain','job.run.skipped',
 'continuation.rebuilt','telegram.delivery.uncertain','followup.delivery.failed',
 'skill.imported','skill.proposal.created','specialist.completed','mcp.connection.invalidated','voice.transcript.received','provider.failover','browser.observation.recorded',
 'source.revision.changed',
] as const;
export type EventType=typeof EVENT_TYPES[number];
export type EventStatus='recorded'|'handled'|'failed'|'dead_letter';
export const EVENT_LIMITS={maxQueue:500,maxDepth:3,maxAttempts:3,maxTraceEntries:8,maxNoteChars:120,maxKeyChars:200} as const;

export type EventTrace={at:number;status:EventStatus|'attempt';note?:string};
export type EventRecord={id:string;type:EventType;key:string;status:EventStatus;depth:number;parentId?:string;attempts:number;reason?:string;trace:EventTrace[];createdAt:number;updatedAt:number};

const SECRET_PATTERN=/\b(?:sk|rk)-[A-Za-z0-9_-]{20,}|\bghp_[A-Za-z0-9]{20,}|\bgho_[A-Za-z0-9]{20,}|\bxox[baprs]-[A-Za-z0-9-]{10,}|\bAIza[A-Za-z0-9_-]{30,}|\b\d{6,}:[A-Za-z0-9_-]{30,}\b|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|\b(?:bearer|token|password|secret|api[_ -]?key)\b\s*[:=]\s*\S+|https?:\/\/\S+|[\w.+-]+@[\w-]+\.[\w.-]+/gi;
/** Traces never carry payloads: short, redacted, bounded notes only. */
export function redactNote(value:unknown):string|undefined{
 if(typeof value!=='string')return undefined;
 const text=value.replace(SECRET_PATTERN,'[redacted]').replace(/\s+/g,' ').trim();
 return text?text.slice(0,EVENT_LIMITS.maxNoteChars):undefined;
}
export const isEventType=(value:unknown):value is EventType=>typeof value==='string'&&(EVENT_TYPES as readonly string[]).includes(value);
/** Ids carry the owner: records.id is a global primary key, so two owners' identical (type,key) must never collide. */
export const eventId=(owner:string,type:EventType,key:string)=>`event:${owner}:${type}:${key}`;

function decode(row:{id:string;data:string;created_at:number;updated_at:number}):EventRecord{return {...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at};}

export async function readEvent(owner:string,id:string):Promise<EventRecord|null>{
 const row=await db().prepare(`SELECT * FROM records WHERE owner=? AND kind='${EVENT_KIND}' AND id=?`).bind(owner,id).first<{id:string;data:string;created_at:number;updated_at:number}>();
 return row?decode(row):null;
}

/**
 * Record an event once per (type,key). A duplicate is reported, not re-queued. An event raised
 * from a handler carries its parent and depth; past the depth bound it is dead-lettered on arrival.
 */
export async function recordEvent(owner:string,input:{type:EventType;key:string;parentId?:string;note?:unknown;now?:number}):Promise<{event:EventRecord;duplicate:boolean}>{
 if(!isEventType(input.type))throw new TypeError('Unknown event type.');
 const key=String(input.key).slice(0,EVENT_LIMITS.maxKeyChars);
 if(!key)throw new TypeError('An event needs a key.');
 const now=input.now??Date.now();
 const id=eventId(owner,input.type,key);
 const parent=input.parentId?await readEvent(owner,input.parentId):null;
 const depth=parent?parent.depth+1:0;
 const bounded=depth>EVENT_LIMITS.maxDepth;
 const note=redactNote(input.note);
 const body:Omit<EventRecord,'id'|'createdAt'|'updatedAt'>={type:input.type,key,status:bounded?'dead_letter':'recorded',depth,...(parent?{parentId:parent.id}:{}),attempts:0,...(bounded?{reason:'recursion_bound'}:{}),trace:[{at:now,status:bounded?'dead_letter':'recorded',...(note?{note}:{})}]};
 const inserted=await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'${EVENT_KIND}',?,?,?)`).bind(id,owner,JSON.stringify(body),now,now).run();
 if(!inserted.meta.changes)return {event:(await readEvent(owner,id))!,duplicate:true};
 await trimEvents(owner);
 return {event:{...body,id,createdAt:now,updatedAt:now},duplicate:false};
}

/** Keep the registry bounded: drop the oldest terminal events first, then the oldest of the rest. */
async function trimEvents(owner:string){
 const total=Number((await db().prepare(`SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind='${EVENT_KIND}'`).bind(owner).first<{n:number}>())?.n??0);
 const excess=total-EVENT_LIMITS.maxQueue;
 if(excess<=0)return;
 await db().prepare(`DELETE FROM records WHERE owner=? AND kind='${EVENT_KIND}' AND id IN (SELECT id FROM records WHERE owner=? AND kind='${EVENT_KIND}' ORDER BY CASE json_extract(data,'$.status') WHEN 'handled' THEN 0 WHEN 'dead_letter' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, created_at ASC, id ASC LIMIT ?)`).bind(owner,owner,excess).run();
}

async function save(owner:string,event:EventRecord,now:number,expectStatus:EventStatus){
 const {id,createdAt,updatedAt,...body}=event;void createdAt;void updatedAt;
 const result=await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='${EVENT_KIND}' AND id=? AND json_extract(data,'$.status')=?`).bind(JSON.stringify(body),now,owner,id,expectStatus).run();
 return !!result.meta.changes;
}

/** Run one explicit handler for a recorded or failed event; bounded attempts, then dead letter. */
export async function handleEvent(owner:string,id:string,handler:(event:EventRecord)=>Promise<void>,now=Date.now()):Promise<EventRecord|null>{
 const event=await readEvent(owner,id);
 if(!event||(event.status!=='recorded'&&event.status!=='failed'))return event;
 const attempts=event.attempts+1;
 const trace=(entries:EventTrace[])=>entries.slice(-EVENT_LIMITS.maxTraceEntries);
 try{
  await handler(event);
  const handled:EventRecord={...event,status:'handled',attempts,trace:trace([...event.trace,{at:now,status:'handled'}])};
  return await save(owner,handled,now,event.status)?handled:await readEvent(owner,id);
 }catch(error){
  const note=redactNote(error instanceof Error?error.message:String(error));
  const dead=attempts>=EVENT_LIMITS.maxAttempts;
  const failed:EventRecord={...event,status:dead?'dead_letter':'failed',attempts,...(dead?{reason:'handler_failed'}:{}),trace:trace([...event.trace,{at:now,status:dead?'dead_letter':'failed',...(note?{note}:{})}])};
  return await save(owner,failed,now,event.status)?failed:await readEvent(owner,id);
 }
}

/** The owner has reviewed a dead letter; it is kept for inspection but no longer counts as open. */
export async function dismissDeadLetter(owner:string,id:string,now=Date.now()){
 const event=await readEvent(owner,id);
 if(!event||event.status!=='dead_letter')return null;
 const handled:EventRecord={...event,status:'handled',reason:'dismissed',trace:[...event.trace,{at:now,status:'handled' as const,note:'dismissed by owner'}].slice(-EVENT_LIMITS.maxTraceEntries)};
 return await save(owner,handled,now,'dead_letter')?handled:null;
}

export async function listDeadLetters(owner:string,limit=10):Promise<EventRecord[]>{
 const rows=(await db().prepare(`SELECT * FROM records WHERE owner=? AND kind='${EVENT_KIND}' AND json_extract(data,'$.status')='dead_letter' ORDER BY updated_at DESC LIMIT ?`).bind(owner,Math.min(limit,50)).all<{id:string;data:string;created_at:number;updated_at:number}>()).results||[];
 return rows.map(decode);
}

export async function eventsSummary(owner:string){
 const rows=(await db().prepare(`SELECT json_extract(data,'$.status') AS status,COUNT(*) AS n FROM records WHERE owner=? AND kind='${EVENT_KIND}' GROUP BY status`).bind(owner).all<{status:EventStatus;n:number}>()).results||[];
 const counts:Record<EventStatus,number>={recorded:0,handled:0,failed:0,dead_letter:0};
 for(const row of rows)if(row.status in counts)counts[row.status]=Number(row.n);
 const total=Object.values(counts).reduce((a,b)=>a+b,0);
 const latest=await db().prepare(`SELECT MAX(updated_at) AS at FROM records WHERE owner=? AND kind='${EVENT_KIND}'`).bind(owner).first<{at:number|null}>();
 return {counts,total,queueLimit:EVENT_LIMITS.maxQueue,latestAt:latest?.at??null};
}

/** Fire-and-forget emission for callers that must never fail because of telemetry. */
export async function emitEvent(owner:string,input:{type:EventType;key:string;parentId?:string;note?:unknown;now?:number}){
 try{return await recordEvent(owner,input);}catch{return null;}
}
export type {Data as EventData};
