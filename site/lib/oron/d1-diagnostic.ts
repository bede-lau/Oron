/**
 * Opt-in D1 query-family diagnostic. Aggregates the execution metadata D1 already returns (rows_read, rows_written,
 * duration) per query family, in isolate memory only. A family key is composed solely of fixed allowlisted enumerations
 * (verb, table, structure, kind); no SQL text, identifier, literal, binding or fingerprint of arbitrary SQL is ever kept. Results and errors pass through untouched, nothing is
 * persisted, and the diagnostic issues no statements of its own. What it cannot see is reported as unmeasured, not zero.
 */
export const D1_DIAGNOSTIC_LIMITS={maxFamilies:64,topFamilies:12,inboxLogIntervalMs:60_000} as const;
export const D1_LOG_SOURCES=['scheduler-tick','service-inbox'] as const;
export type D1LogSource=typeof D1_LOG_SOURCES[number];
export const D1_VERBS=['SELECT','INSERT','UPDATE','DELETE','unknown'] as const;
export const D1_TABLES=['records','keys','telegram_updates','contexts','unknown'] as const;
/** Fixed structural patterns; a statement matches the first one that applies, else 'unknown'. The text is examined and discarded. */
export const D1_STRUCTURES=['pk','key-eq','key-range','owner-kind-json','owner-kind','unknown'] as const;
/** records.kind values this codebase defines; a statement naming any other kind reports 'unknown'. */
export const D1_KINDS=[
 'accountability-goal','action','agent-run','attachment-cleanup','behavior-semantic-claim','behavior-suppression','browser-device','browser-grant','browser-observation',
 'composition-child','composition-parent','continuation-summary','conversation','draft','event','forget-tombstone','goal-checkin-run','inbox-draft','inbox-image-cleanup',
 'job','job-run','mcp-connection','memory','memory-conflict','memory-learning-job','memory-proposal','memory-version','message','notice','outcome-outbox','privacy-revision',
 'provider-receipt','skill-proposal','skill-trace','source','source-document','specialist-child','specialist-fanout','specialist-task','task-outcome','vault-conflict',
 'voice-transcript','watch','whatsapp-meeting-followup','wiki-page','workflow-commit','workflow-request','workflow-run','workflow-template-lifecycle','workflow-template-version',
] as const;
export type D1Family={key:string;verb:typeof D1_VERBS[number];table:typeof D1_TABLES[number];structure:typeof D1_STRUCTURES[number];kind:typeof D1_KINDS[number]|'unknown'|null};
type Totals={count:number;errors:number;metaless:number;rowsRead:number;rowsWritten:number;durationMs:number;maxRowsRead:number;maxDurationMs:number};
export type D1FamilySnapshot=D1Family&Totals;
export type D1DiagnosticSnapshot={
 enabled:boolean;scope:'this-isolate';isolateId:string;since:number|null;overflow:number;
 totals:{calls:number;rowsRead:number;rowsWritten:number;durationMs:number};
 unmeasured:{metalessCalls:number;unlistedBatchStatements:number;otherIsolates:'unknown';otherConsumers:'unknown'};
 families:D1FamilySnapshot[];
};

const UNLISTED_BATCH:D1Family={key:'unlisted-batch',verb:'unknown',table:'unknown',structure:'unknown',kind:null};
const ISOLATE_ID=Math.random().toString(36).slice(2,10);
type Meta={rows_read?:unknown;rows_written?:unknown;duration?:unknown};

const pick=<T extends readonly string[]>(allowed:T,value:string|undefined):T[number]=>value!==undefined&&(allowed as readonly string[]).includes(value)?value as T[number]:'unknown';
/**
 * Classify a statement into the fixed allowlisted vocabulary. The key is composed only of enumeration values, so no
 * statement text, identifier, literal or fingerprint of arbitrary SQL can leave this function; nothing is cached by SQL.
 */
export function familyOf(sql:string):D1Family{
 const verb=pick(D1_VERBS,sql.match(/^\s*([A-Za-z]+)/)?.[1]?.toUpperCase());
 const table=pick(D1_TABLES,sql.match(/\b(?:FROM|INTO|UPDATE|JOIN)\s+([A-Za-z_][A-Za-z0-9_]*)/i)?.[1]);
 const kindWord=sql.match(/\bkind\s*=\s*'([a-z0-9-]+)'/)?.[1];
 const kind=kindWord===undefined?null:pick(D1_KINDS,kindWord);
 const structure:D1Family['structure']=
  table==='records'&&/\bid\s*=\s*\?/.test(sql)&&!/json_extract/.test(sql)?'pk'
  :table==='keys'&&/\bkey\s*=\s*\?/.test(sql)?'key-eq'
  :table==='keys'&&/\bkey\b[^?]{0,40}(?:>=|>|<|<=|LIKE)\s*\?/.test(sql)?'key-range'
  :table==='records'&&/\bowner\s*=\s*\?/.test(sql)&&/json_extract/.test(sql)?'owner-kind-json'
  :table==='records'&&/\bowner\s*=\s*\?/.test(sql)?'owner-kind'
  :'unknown';
 return {key:`${verb}:${table}:${structure}:${kind??'-'}`,verb,table,structure,kind};
}

const totals=new Map<string,D1FamilySnapshot>();
let overflow=0,since:number|null=null,unlistedBatchStatements=0;
const number=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0?value:0;
function record(family:D1Family,meta:Meta|null,elapsedMs:number,failed:boolean){
 try{recordUnsafe(family,meta,elapsedMs,failed);}catch{/* diagnostics never affect callers */}
}
function recordUnsafe(family:D1Family,meta:Meta|null,elapsedMs:number,failed:boolean){
 since??=Date.now();
 if(family===UNLISTED_BATCH)unlistedBatchStatements++;
 let entry=totals.get(family.key);
 if(!entry){
  if(totals.size>=D1_DIAGNOSTIC_LIMITS.maxFamilies){overflow++;return;}
  entry={...family,count:0,errors:0,metaless:0,rowsRead:0,rowsWritten:0,durationMs:0,maxRowsRead:0,maxDurationMs:0};totals.set(family.key,entry);
 }
 entry.count++;if(failed)entry.errors++;
 const duration=meta?number(meta.duration):elapsedMs;
 entry.durationMs+=duration;entry.maxDurationMs=Math.max(entry.maxDurationMs,duration);
 if(meta){const read=number(meta.rows_read),written=number(meta.rows_written);entry.rowsRead+=read;entry.rowsWritten+=written;entry.maxRowsRead=Math.max(entry.maxRowsRead,read);}
 else if(!failed)entry.metaless++;
}
export function snapshotD1Diagnostic(enabled:boolean):D1DiagnosticSnapshot{
 const families=[...totals.values()].map(entry=>({...entry})).sort((a,b)=>b.rowsRead-a.rowsRead||b.count-a.count);
 const sum=(pick:(f:D1FamilySnapshot)=>number)=>families.reduce((acc,f)=>acc+pick(f),0);
 return {
  enabled,scope:'this-isolate',isolateId:ISOLATE_ID,since,overflow,
  totals:{calls:sum(f=>f.count),rowsRead:sum(f=>f.rowsRead),rowsWritten:sum(f=>f.rowsWritten),durationMs:sum(f=>f.durationMs)},
  unmeasured:{metalessCalls:sum(f=>f.metaless),unlistedBatchStatements,otherIsolates:'unknown',otherConsumers:'unknown'},
  families,
 };
}
export function resetD1Diagnostic(){totals.clear();overflow=0;since=null;unlistedBatchStatements=0;}
/** Isolate delta between two snapshots (for a per-tick log line): concurrent requests in the same isolate are included. */
export function diffD1Diagnostic(before:D1DiagnosticSnapshot,after:D1DiagnosticSnapshot){
 const earlier=new Map(before.families.map(f=>[f.key,f]));
 const families=after.families.map(f=>{const b=earlier.get(f.key);return b?{...f,count:f.count-b.count,errors:f.errors-b.errors,metaless:f.metaless-b.metaless,rowsRead:f.rowsRead-b.rowsRead,rowsWritten:f.rowsWritten-b.rowsWritten,durationMs:f.durationMs-b.durationMs}:f;})
  .filter(f=>f.count>0).sort((a,b)=>b.rowsRead-a.rowsRead||b.count-a.count).slice(0,D1_DIAGNOSTIC_LIMITS.topFamilies)
  .map(({key,verb,table,kind,count,errors,metaless,rowsRead,rowsWritten,durationMs})=>({key,verb,table,kind,count,errors,metaless,rowsRead,rowsWritten,durationMs:Math.round(durationMs)}));
 return {
  isolateId:after.isolateId,scope:'isolate-delta' as const,
  totals:{calls:after.totals.calls-before.totals.calls,rowsRead:after.totals.rowsRead-before.totals.rowsRead,rowsWritten:after.totals.rowsWritten-before.totals.rowsWritten,durationMs:Math.round(after.totals.durationMs-before.totals.durationMs)},
  unmeasured:{metalessCalls:after.unmeasured.metalessCalls-before.unmeasured.metalessCalls,unlistedBatchStatements:after.unmeasured.unlistedBatchStatements-before.unmeasured.unlistedBatchStatements,overflow:after.overflow-before.overflow,otherIsolates:'unknown' as const,otherConsumers:'unknown' as const},
  top:families,
 };
}

const metaOf=(result:unknown):Meta|null=>{try{return result&&typeof result==='object'&&'meta' in result&&(result as {meta?:unknown}).meta&&typeof (result as {meta:unknown}).meta==='object'?(result as {meta:Meta}).meta:null;}catch{return null;}};
const clock=()=>{try{return typeof performance!=='undefined'?performance.now():Date.now();}catch{return 0;}};
const realStatements=new WeakMap<object,{statement:D1PreparedStatement;family:D1Family}>();

function wrapStatement(statement:D1PreparedStatement,family:D1Family):D1PreparedStatement{
 const timed=async<T>(call:()=>Promise<T>,withMeta:boolean):Promise<T>=>{
  const started=clock();
  try{const result=await call();record(family,withMeta?metaOf(result):null,clock()-started,false);return result;}
  catch(error){record(family,null,clock()-started,true);throw error;}
 };
 const wrapped={
  bind:(...values:unknown[])=>wrapStatement(statement.bind(...values),family),
  run:()=>timed(()=>statement.run(),true),
  all:()=>timed(()=>statement.all(),true),
  first:(column?:string)=>timed(()=>column===undefined?statement.first():statement.first(column),false),
  raw:(options?:{columnNames?:boolean})=>timed(()=>options===undefined?statement.raw():statement.raw(options as {columnNames:true}),false),
 } as unknown as D1PreparedStatement;
 realStatements.set(wrapped,{statement,family});
 return wrapped;
}

const wrappers=new WeakMap<D1Database,D1Database>();
/** A proxy that overrides only prepare and batch; every other member reaches the real binding unchanged. */
export function wrapD1(binding:D1Database):D1Database{
 const existing=wrappers.get(binding);if(existing)return existing;
 const prepare=(sql:string)=>{const statement=binding.prepare(sql);let family=UNLISTED_BATCH;try{family=familyOf(sql);}catch{/* unknown family */}return wrapStatement(statement,family);};
 const batch=async<T=unknown>(statements:D1PreparedStatement[]):Promise<D1Result<T>[]>=>{
  const parts=statements.map(item=>realStatements.get(item)??{statement:item,family:UNLISTED_BATCH});
  const started=clock();
  try{
   const results=await binding.batch<T>(parts.map(part=>part.statement));
   const share=(clock()-started)/Math.max(1,parts.length);
   parts.forEach((part,index)=>record(part.family,metaOf(results[index]),share,false));
   return results;
  }catch(error){const share=(clock()-started)/Math.max(1,parts.length);parts.forEach(part=>record(part.family,null,share,true));throw error;}
 };
 const proxy=new Proxy(binding,{get(target,property,receiver){
  if(property==='prepare')return prepare;
  if(property==='batch')return batch;
  const value=Reflect.get(target,property,receiver);
  return typeof value==='function'?value.bind(target):value;
 }});
 wrappers.set(binding,proxy);return proxy;
}

/**
 * Bounded per-isolate log line per source. Each source keeps its own checkpoint (last snapshot and time), so a line is
 * the isolate delta since that source's previous line, never a global total: isolates recycle, the two sources overlap
 * each other and the owner view when one isolate serves both, concurrent requests are mixed in, first/raw rows and other
 * Workers are unmeasured. Never throws and issues no statements.
 */
const checkpoints=new Map<D1LogSource,{snapshot:D1DiagnosticSnapshot;at:number}>();
export function maybeLogD1Delta(source:D1LogSource,minIntervalMs:number,log:(line:string)=>void=line=>console.log('Oron d1 families',line),now=Date.now()){
 try{
  const current=snapshotD1Diagnostic(true);
  const previous=checkpoints.get(source);
  if(!previous){checkpoints.set(source,{snapshot:current,at:now});return false;}
  if(now-previous.at<minIntervalMs)return false;
  const delta=diffD1Diagnostic(previous.snapshot,current);
  checkpoints.set(source,{snapshot:current,at:now});
  if(delta.totals.calls<=0)return false;
  log(JSON.stringify({source,...delta,windowMs:Math.max(0,now-previous.at),overlaps:{otherSource:'possible',ownerView:'possible',concurrentRequests:'included'},globalTotal:false}));
  return true;
 }catch{return false;}
}
export function resetD1LogCheckpoints(){checkpoints.clear();}
