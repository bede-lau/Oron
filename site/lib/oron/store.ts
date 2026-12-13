import { env } from 'cloudflare:workers';
import {splitRead} from './split-read';
import { wrapD1, d1DiagnosticActive } from './d1-diagnostic';
export type OronEnv = Cloudflare.Env & {
  ORON_AGENT_RUNTIME_URL?:string;ORON_AGENT_RUNTIME_SECRET?:string;ORON_AGENT_RUNTIME_WEBSITE_ORIGINS?:string;
  OPENAI_API_KEY?:string;TOKEN_ENCRYPTION_KEY?:string;AUTOMATION_SECRET?:string;
  PUBLIC_RESEARCH_MAX_TOOL_CALLS?:string;PUBLIC_RESEARCH_MAX_ROUNDS?:string;PUBLIC_RESEARCH_MAX_OUTPUT_TOKENS?:string;PUBLIC_RESEARCH_TIMEOUT_MS?:string;
  TELEGRAM_WEBHOOK_SECRET?:string;TELEGRAM_WEBHOOK_URL?:string;SITE_ORIGIN?:string;OPENAI_MODEL_FAST?:string;
  OPENAI_MODEL_DEFAULT?:string;PUBLIC_RESEARCH_MODEL?:string;OPENAI_MODEL_REASONING?:string;OPENAI_REASONING_ENABLED?:string;SITE_OWNER_PRIVATE?:string;
  OPENAI_CHAT_SERVICE_TIER?:string;OPENAI_MAX_OUTPUT_COST_USD?:string;OPENAI_TRANSCRIBE_MODEL?:string;
  GENERATION_FALLBACK_USE_PRIMARY_KEY?:string;GENERATION_FALLBACK_API_KEY?:string;GENERATION_FALLBACK_BASE_URL?:string;GENERATION_FALLBACK_MODEL?:string;GENERATION_FALLBACK_USD_PER_MILLION_OUTPUT?:string;
  MODEL_FIRST_ROUTER?:string;ORON_WORKFLOWS_ENABLED?:string;
  GROUP_COORDINATION_PREVIEW?:string;GROUP_COORDINATION_PILOT_PARTICIPANTS?:string;
  TELEGRAM_BOT_TOKEN?:string;TELEGRAM_RICH_REPLIES?:string;SERVICE_TICKS_ENABLED?:string;SCHEDULER_SECRET?:string;D1_QUERY_DIAGNOSTIC?:string;D1_QUERY_DIAGNOSTIC_UNTIL?:string;
  STUDENT_TOPIC_WATCHES_ENABLED?:string;YOUTUBE_DATA_API_KEY?:string;SEC_CONTACT_EMAIL?:string;STUDENT_SEC_FILINGS_PARTICIPANTS?:string;
  STUDENT_DINING_PARTICIPANTS?:string;
  STUDENT_APPOINTMENT_PARTICIPANTS?:string;STUDENT_APPOINTMENT_SANDBOX?:string;APPOINTMENT_SANDBOX?:string;
  STUDENT_CONTACTS_PARTICIPANTS?:string;STUDENT_CONTACTS_PROJECT_NUMBER?:string;STUDENT_CONTACTS_CLIENT_ID?:string;STUDENT_CONTACTS_CLIENT_SECRET?:string;
  GOOGLE_CLIENT_ID?:string;GOOGLE_CLIENT_SECRET?:string;
  COMPUTER_EXECUTOR?:string;COMPUTER_EXECUTOR_URL?:string;COMPUTER_EXECUTOR_SECRET?:string;
};
export const runtime=()=>env as OronEnv;
// Opt-in per-isolate query-family diagnostic (D1_QUERY_DIAGNOSTIC='on'): a cached pass-through proxy; otherwise the binding itself.
export function db(){if(!env.DB)throw new Error('Storage is not ready.');return d1DiagnosticActive(env as OronEnv)?wrapD1(env.DB):env.DB;}
// JSON records and provider responses have heterogeneous schemas; callers validate fields at their boundary.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Data=Record<string,any>;
export type RecordItem=Data & {id:string;createdAt:number;updatedAt:number};
export type StoredRecordRow={id:string;data:string;created_at:number;updated_at:number};
const decodeRecord=(row:StoredRecordRow):RecordItem=>({...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at});
export class RecordNotSavedError extends Error {
 readonly code='record_not_saved';
 constructor(){super('Oron couldn’t save this item. Refresh and try again.');this.name='RecordNotSavedError';}
}
export async function list(owner:string,kind:string,limit=100):Promise<RecordItem[]>{
 const internalSourceFilter=kind==='source'?" AND COALESCE(json_extract(data,'$.internalOnly'),0)<>1":'';
 const r=await db().prepare(`SELECT * FROM records WHERE owner=? AND kind=?${internalSourceFilter} ORDER BY updated_at DESC LIMIT ?`).bind(owner,kind,Math.min(limit,200)).all<StoredRecordRow>();
 return (r.results||[]).map(decodeRecord);
}
/**
 * State hydration needs source status and provenance, never the captured body.
 * Remove the large fields in D1 so they are not transferred to or parsed by the
 * Worker merely to be discarded at the API boundary.
 */
export async function listSourceMetadata(owner:string,limit=100):Promise<RecordItem[]>{
 const r=await db().prepare("SELECT id,json_remove(data,'$.content','$.captureKey') AS data,created_at,updated_at FROM records WHERE owner=? AND kind='source' AND COALESCE(json_extract(data,'$.internalOnly'),0)<>1 ORDER BY updated_at DESC LIMIT ?").bind(owner,Math.min(limit,200)).all<StoredRecordRow>();
 return (r.results||[]).map(decodeRecord);
}
export function getRecordRow(database:D1Database,owner:string,kind:string,id:string){
 return database.prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,kind,id).first<StoredRecordRow>();
}
export async function get(owner:string,kind:string,id:string):Promise<RecordItem|null>{
 const row=await getRecordRow(db(),owner,kind,id);
 return row?decodeRecord(row):null;
}
/** Snapshot group boundaries before any await, including when a large response must split. */
export async function getRecordGroups(owner:string,...groups:[string,readonly string[]][]):Promise<(RecordItem|null)[][]>{
 const keys=groups.map(([kind,ids])=>ids.map(id=>[kind,id] as const));
 const rows=await readRecordRows(db(),owner,keys.flat());
 let offset=0;
 return keys.map(group=>group.map(()=>{const row=rows[offset++];return row?decodeRecord(row):null;}));
}
/** Positional reads with the original stored text for atomic dependency comparisons. */
export async function readRecordRows(database:D1Database,owner:string,input:readonly (readonly [string,string])[]):Promise<(StoredRecordRow|null)[]>{
 const requested=input.map(([kind,id])=>[kind,id] as const);
 // Only a combined response can split. Never retry a failed individual record.
 if(requested.length>48||requested.some(([,id])=>typeof id!=='string'))
  return Promise.all(requested.map(async ([kind,id])=>getRecordRow(database,owner,kind,id)));
 return splitRead(requested,async refs=>{
  if(refs.length===1)return [await getRecordRow(database,owner,...refs[0])];
  const slots=refs.map((_,i)=>'('+i+',?,?)').join(',');
  const {results}=await database.prepare(`WITH requested_groups(pos,kind,id) AS (VALUES ${slots})
   SELECT wanted.pos,r.id,r.data,r.created_at,r.updated_at FROM requested_groups wanted
   CROSS JOIN records r ON r.id=wanted.id WHERE r.owner=? AND r.kind=wanted.kind`)
   .bind(...refs.flat(),owner).all<StoredRecordRow&{pos:number}>();
  const bySlot=new Map(results.map(row=>[row.pos,row]));
  return refs.map((_,i)=>bySlot.get(i)??null);
 });
}
/** Load positional row snapshots for one owner and kind, including exact stored JSON for guards. */
export async function getManyRecordRows(database:D1Database,owner:string,kind:string,ids:readonly string[]):Promise<(StoredRecordRow|null)[]>{
 if(ids.length===1)return [await getRecordRow(database,owner,kind,ids[0])];
 const requested=ids.slice(),distinct=[...new Set(requested)],rows=new Map<string,StoredRecordRow>();
 // Match the bounded source-document reads and leave room for owner and kind bindings.
 const groupSize=70;
 for(let start=0;start<distinct.length;start+=groupSize){
  const group=distinct.slice(start,start+groupSize),valueRows=group.map(()=>'(?)').join(',');
  // Drive record lookups from the requested IDs. A filtered IN can scan the owner/kind index.
  const {results}=await database.prepare(`WITH requested_record_ids(id) AS (VALUES ${valueRows})
   SELECT r.id,r.data,r.created_at,r.updated_at FROM requested_record_ids wanted
   CROSS JOIN records r ON r.id=wanted.id WHERE r.owner=? AND r.kind=?`)
   .bind(...group,owner,kind).all<StoredRecordRow>();
  for(const row of results)rows.set(row.id,row);
 }
 return requested.map(id=>rows.get(id)??null);
}
export async function getMany(owner:string,kind:string,ids:readonly string[]):Promise<(RecordItem|null)[]>{
 if(!ids.length)return [];
 // Untyped legacy references retain the single-read binding and coercion behavior.
 if(ids.some(id=>typeof id!=='string'))return Promise.all(ids.map(id=>get(owner,kind,id)));
 return (await getManyRecordRows(db(),owner,kind,ids)).map(row=>row?decodeRecord(row):null);
}
export async function put(owner:string,kind:string,data:Data,id=crypto.randomUUID()):Promise<RecordItem>{
 const now=Date.now();const clean={...data};delete clean.id;delete clean.createdAt;delete clean.updatedAt;
 const result=await db().prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind').bind(id,owner,kind,JSON.stringify(clean),now,now).run();
 // A collision outside this owner and kind is safely refused by SQL. Surface
 // the absence of a write without revealing the owner or kind of the other row.
 if(result.meta?.changes===0)throw new RecordNotSavedError();
 return {...clean,id,createdAt:now,updatedAt:now};
}
export async function remove(owner:string,kind:string,id:string){await db().prepare('DELETE FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,kind,id).run();}
export async function keyGet(key:string){return (await db().prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{value:string}>())?.value??null;}
export async function keySet(key:string,value:string){await db().prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(key,value,Date.now()).run();}
export async function settings(owner:string){const v=await keyGet('settings:'+owner);return v?JSON.parse(v) as Data:{};}
export async function saveSettings(owner:string,data:Data){await keySet('settings:'+owner,JSON.stringify(data));}

/** Atomically replace only explicit top-level settings fields. */
export async function saveSettingsFields(owner:string,fields:Data){
 const values=Object.entries(fields);
 if(!values.length)return;
 const bindings=values.flatMap(([field,value])=>['$.'+JSON.stringify(field),JSON.stringify(value)]);
 const setters=values.map(()=> '?,json(?)').join(',');
 const key='settings:'+owner;
 await db().prepare(`INSERT INTO keys(key,value,updated_at)
  SELECT ?,json_set(COALESCE((SELECT value FROM keys WHERE key=?),'{}'),${setters}),?
  ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
  .bind(key,key,...bindings,Date.now()).run();
}

function bytes(s:string){return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
function base64(b:Uint8Array){let out='';for(const x of b)out+=String.fromCharCode(x);return btoa(out);}
async function aesKey(){const k=runtime().TOKEN_ENCRYPTION_KEY;if(!k)throw new Error('Private storage is not configured.');return crypto.subtle.importKey('raw',bytes(k),{name:'AES-GCM'},false,['encrypt','decrypt']);}
export async function seal(value:string,owner:string){const iv=crypto.getRandomValues(new Uint8Array(12));const encoded=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(owner)},await aesKey(),new TextEncoder().encode(value));return base64(iv)+'.'+base64(new Uint8Array(encoded));}
export async function unseal(value:string|undefined,owner:string){if(!value)return '';const [a,b]=value.split('.');return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(a),additionalData:new TextEncoder().encode(owner)},await aesKey(),bytes(b)));}
export async function capture(owner:string,sourceId:string,content:string,revision?:number){
 const bucket=runtime().BUCKET;if(!bucket)return null;
 const version=Number.isSafeInteger(revision)&&Number(revision)>=0?`r${Number(revision)}/`:'';
 const key=`captures/${owner}/${sourceId}/${version}${Date.now()}-${crypto.randomUUID()}.txt`;await bucket.put(key,content,{httpMetadata:{contentType:'text/plain'}});return key;
}

export async function deleteCaptures(owner:string,sourceId:string,throughRevision?:number){
 const bucket=runtime().BUCKET;if(!bucket)return;
 let cursor:string|undefined;
 do{const page=await bucket.list({prefix:`captures/${owner}/${sourceId}/`,cursor,limit:1000});const deletable=page.objects.map(x=>x.key).filter(key=>{if(throughRevision===undefined)return true;const match=key.match(/\/r(\d+)\//);return !match||Number(match[1])<=throughRevision;});if(deletable.length)await bucket.delete(deletable);cursor=page.truncated?page.cursor:undefined;}while(cursor);
}
