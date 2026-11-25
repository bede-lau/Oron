import {db,runtime} from './store';
import {HttpError} from './auth';

/**
 * Authenticated ingress for the separate scheduler service (B2a). The caller proves possession of
 * SCHEDULER_SECRET with an HMAC over timestamp.nonce.path; the Site rejects skew, replayed nonces
 * and malformed headers with a constant-time compare, and collapses overlapping ticks into one.
 * The ingress only wakes the existing serviceTick; it never chooses what runs or who is notified.
 */
export const SCHEDULER_PATH='/api/scheduler/tick';
/** Friendly identity for the credential holder; this is not proof of a process or task name. */
export const SCHEDULER_CREDENTIAL_LABEL='Oron wake-up scheduler credential' as const;
export type SchedulerCaller={automationId?:string;serviceId?:string;deploymentId?:string;replicaId?:string};
const railwayId=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function schedulerCaller(value:unknown):SchedulerCaller|undefined{
 if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
 const fields=Object.entries(value);
 if(!fields.length||fields.some(([key,entry])=>typeof entry!=='string'||(key==='automationId'?!/^[a-z][a-z0-9-]{0,49}$/.test(entry):!['serviceId','deploymentId','replicaId'].includes(key)||!railwayId.test(entry))))return undefined;
 return Object.fromEntries(fields) as SchedulerCaller;
}
export type VerifiedSchedulerRequest={credentialLabel:typeof SCHEDULER_CREDENTIAL_LABEL;timestamp:number;nonce:string;caller?:SchedulerCaller};
export const SCHEDULER_LIMITS={skewSeconds:300,nonceTtlSeconds:900,lockMs:90_000,minSecretChars:32} as const;
const NONCE_PREFIX='scheduler:nonce:';
const LOCK_KEY='scheduler:lock';

async function hmacHex(secret:string,message:string){
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const signature=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(message));
 return Array.from(new Uint8Array(signature),b=>b.toString(16).padStart(2,'0')).join('');
}
function constantTimeEqual(a:string,b:string){
 const x=new TextEncoder().encode(a);const y=new TextEncoder().encode(b);
 let diff=x.length^y.length;for(let i=0;i<Math.max(x.length,y.length);i++)diff|=(x[i]??0)^(y[i]??0);
 return diff===0;
}

export function schedulerEnabled(){const secret=runtime().SCHEDULER_SECRET||'';return secret.length>=SCHEDULER_LIMITS.minSecretChars;}

export async function signSchedulerRequest(secret:string,timestamp:string,nonce:string,path=SCHEDULER_PATH,caller?:string){
 const prefix=timestamp+'.'+nonce+'.'+path;
 return hmacHex(secret,caller?'v2.'+prefix+'.'+caller:prefix);
}

/** Throws 401/403 unless the request is a fresh, correctly signed scheduler tick. Records the nonce so a replay is refused. */
export async function verifySchedulerRequest(headers:Headers,path=SCHEDULER_PATH,now=Date.now()){
 const secret=runtime().SCHEDULER_SECRET||'';
 if(secret.length<SCHEDULER_LIMITS.minSecretChars)throw new HttpError(403,'Scheduler ingress is not enabled on this Site.');
 const timestamp=headers.get('x-oron-timestamp')||'';const nonce=headers.get('x-oron-nonce')||'';
 const auth=headers.get('authorization')||'';
 const rawCaller=headers.get('x-oron-scheduler-caller');
 const scheme=rawCaller!==null?'Oron-HMAC-v2 ':'Oron-HMAC ';
 const presented=auth.startsWith(scheme)?auth.slice(scheme.length).trim():'';
 let caller:SchedulerCaller|undefined;
 if(rawCaller!==null){
  if(rawCaller.length>320)throw new HttpError(401,'Unauthorized');
  try{caller=schedulerCaller(JSON.parse(rawCaller));}catch{/* invalid caller metadata */}
  if(!caller||JSON.stringify(caller)!==rawCaller)throw new HttpError(401,'Unauthorized');
 }
 if(!/^\d{9,11}$/.test(timestamp)||!/^[a-f0-9]{16,64}$/.test(nonce)||!/^[a-f0-9]{64}$/.test(presented))throw new HttpError(401,'Unauthorized');
 const expected=await signSchedulerRequest(secret,timestamp,nonce,path,rawCaller??undefined);
 if(!constantTimeEqual(expected,presented))throw new HttpError(401,'Unauthorized');
 const skew=Math.abs(Math.floor(now/1000)-Number(timestamp));
 if(skew>SCHEDULER_LIMITS.skewSeconds)throw new HttpError(401,'Unauthorized');
 // One statement claims the nonce; a concurrent replay sees changes===0 and is refused.
 const claimed=await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(NONCE_PREFIX+nonce,String(now),now).run();
 if(!claimed.meta.changes)throw new HttpError(401,'Unauthorized');
 await pruneNonces(now);
 return {credentialLabel:SCHEDULER_CREDENTIAL_LABEL,timestamp:Number(timestamp),nonce,...(caller?{caller}:{})};
}

const PRUNE_EVERY_MS=15*60_000,PRUNE_LEASE_MS=60_000;
const PRUNED_KEY=NONCE_PREFIX+'pruned',LEASE_KEY=NONCE_PREFIX+'prune-lease';
/** Nonce pruning runs at most every 15 minutes over the keys primary-key range (never a LIKE scan). A pass holds a 60 second
 *  lease and stamps completion only after the delete, so a crash mid-pass postpones the retry by at most the lease. */
async function pruneNonces(now:number){
 try{
  const last=await db().prepare('SELECT value FROM keys WHERE key=?').bind(PRUNED_KEY).first<{value:string}>();
  if(last&&now-Number(last.value)<PRUNE_EVERY_MS)return;
  const lease=await db().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE ?-CAST(keys.value AS INTEGER)>=?").bind(LEASE_KEY,String(now),now,now,PRUNE_LEASE_MS).run();
  if(!lease.meta.changes)return;
  await db().prepare('DELETE FROM keys WHERE key COLLATE BINARY>=? AND key COLLATE BINARY<? AND key NOT IN (?,?) AND updated_at<?').bind(NONCE_PREFIX,NONCE_PREFIX.slice(0,-1)+String.fromCharCode(NONCE_PREFIX.charCodeAt(NONCE_PREFIX.length-1)+1),PRUNED_KEY,LEASE_KEY,now-SCHEDULER_LIMITS.nonceTtlSeconds*1000).run();
  await db().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(PRUNED_KEY,String(now),now).run();
  await db().prepare("UPDATE keys SET value='0' WHERE key=? AND value=?").bind(LEASE_KEY,String(now)).run();
 }catch{/* pruning is best-effort; an unfinished pass is retried once its lease lapses */}
}

/** Collapse overlapping ticks: acquisition is one conditional upsert, so of two truly concurrent callers exactly one sees changes===1; the other gets a duplicate marker and does no work. */
export async function withTickLock<T>(now:number,work:()=>Promise<T>):Promise<{duplicate:true}|{duplicate:false;result:T}>{
 const lease=String(now)+':'+crypto.randomUUID();
 const acquired=await db().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE CAST(keys.value AS INTEGER)=0 OR ?-CAST(keys.value AS INTEGER)>=?").bind(LOCK_KEY,lease,now,now,SCHEDULER_LIMITS.lockMs).run();
 if(!acquired.meta.changes)return {duplicate:true};
 try{return {duplicate:false,result:await work()};}
 finally{await db().prepare("UPDATE keys SET value='0',updated_at=? WHERE key=? AND value=?").bind(Date.now(),LOCK_KEY,lease).run();}
}
