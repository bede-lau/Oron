import {db,keyGet,keySet,runtime} from './store';
import {HttpError} from './auth';

/**
 * Authenticated ingress for the separate scheduler service (B2a). The caller proves possession of
 * SCHEDULER_SECRET with an HMAC over timestamp.nonce.path; the Site rejects skew, replayed nonces
 * and malformed headers with a constant-time compare, and collapses overlapping ticks into one.
 * The ingress only wakes the existing serviceTick; it never chooses what runs or who is notified.
 */
export const SCHEDULER_PATH='/api/scheduler/tick';
export const SCHEDULER_LIMITS={skewSeconds:300,nonceTtlSeconds:900,lockMs:45_000,minSecretChars:32} as const;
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

export async function signSchedulerRequest(secret:string,timestamp:string,nonce:string,path=SCHEDULER_PATH){return await hmacHex(secret,`${timestamp}.${nonce}.${path}`);}

/** Throws 401/403 unless the request is a fresh, correctly signed scheduler tick. Records the nonce so a replay is refused. */
export async function verifySchedulerRequest(headers:Headers,path=SCHEDULER_PATH,now=Date.now()){
 const secret=runtime().SCHEDULER_SECRET||'';
 if(secret.length<SCHEDULER_LIMITS.minSecretChars)throw new HttpError(403,'Scheduler ingress is not enabled on this Site.');
 const timestamp=headers.get('x-oron-timestamp')||'';const nonce=headers.get('x-oron-nonce')||'';
 const auth=headers.get('authorization')||'';
 const presented=auth.startsWith('Oron-HMAC ')?auth.slice('Oron-HMAC '.length).trim():'';
 if(!/^\d{9,11}$/.test(timestamp)||!/^[a-f0-9]{16,64}$/.test(nonce)||!/^[a-f0-9]{64}$/.test(presented))throw new HttpError(401,'Unauthorized');
 const expected=await signSchedulerRequest(secret,timestamp,nonce,path);
 if(!constantTimeEqual(expected,presented))throw new HttpError(401,'Unauthorized');
 const skew=Math.abs(Math.floor(now/1000)-Number(timestamp));
 if(skew>SCHEDULER_LIMITS.skewSeconds)throw new HttpError(401,'Unauthorized');
 const nonceKey=NONCE_PREFIX+nonce;
 if(await keyGet(nonceKey))throw new HttpError(401,'Unauthorized');
 await keySet(nonceKey,String(now));
 await pruneNonces(now);
 return {timestamp:Number(timestamp),nonce};
}

async function pruneNonces(now:number){
 try{await db().prepare('DELETE FROM keys WHERE key LIKE ? AND updated_at<?').bind(NONCE_PREFIX+'%',now-SCHEDULER_LIMITS.nonceTtlSeconds*1000).run();}catch{/* pruning is best-effort */}
}

/** Collapse overlapping ticks: the second caller within the lock window gets a duplicate marker and does no work. */
export async function withTickLock<T>(now:number,work:()=>Promise<T>):Promise<{duplicate:true}|{duplicate:false;result:T}>{
 const held=Number(await keyGet(LOCK_KEY))||0;
 if(held&&now-held<SCHEDULER_LIMITS.lockMs)return {duplicate:true};
 await keySet(LOCK_KEY,String(now));
 try{return {duplicate:false,result:await work()};}
 finally{await keySet(LOCK_KEY,'0');}
}
