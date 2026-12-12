import {db,keyGet,seal,unseal} from './store';
import {hash,randomSecret} from './student-google-provider';

export type GoogleReviewSnapshot<T>={raw:string|null;entry:T|null};
type Guard={sql:string;bindings:unknown[]|((now:number)=>unknown[])};

export async function loadGoogleReview<T>(key:string):Promise<GoogleReviewSnapshot<T>>{
 const raw=await keyGet(key);
 return {raw,entry:raw?JSON.parse(raw) as T:null};
}

export async function openGoogleReview<T>(sealed:string|undefined,purpose:string):Promise<T>{
 return JSON.parse(await unseal(sealed,purpose)) as T;
}

export async function storeGoogleReview<T>(key:string,previous:string|null,entry:T,denied:()=>Error,guards:readonly Guard[],updatedAt?:number){
 const raw=JSON.stringify(entry),now=updatedAt??Date.now();
 const result=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?'+guards.map(guard=>guard.sql).join('')+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
  .bind(key,raw,now,key,previous,...guards.flatMap(guard=>typeof guard.bindings==='function'?guard.bindings(now):guard.bindings)).run();
 if(!result.meta.changes)throw denied();
 return {entry,raw};
}

export function googleCallbackCode(url:URL,denied:()=>Error){
 const code=url.searchParams.get('code');
 if(!code||code.length>4096||url.searchParams.getAll('code').length!==1)throw denied();
 return code;
}

export function googleWriteConfigurationWitness(config:{client:string;secret:string;project:string;ownerProject:string;scope:string;redirect:string}){
 return hash(JSON.stringify([config.client,config.secret,config.project,config.ownerProject,config.scope,config.redirect]));
}

export async function gmailWriteProof(key:string,revision:string,expires:number,context:string){
 const state=await seal(JSON.stringify({key,revision,expires}),context);
 return {state,nonce:randomSecret(),verifier:randomSecret()};
}

export async function gmailWriteCallbackInput(url:URL,context:string,prefix:string,denied:()=>Error){
 const state=url.searchParams.get('state');
 try{
  if(!state||state.length>3000||url.searchParams.getAll('state').length!==1)throw denied();
  const code=googleCallbackCode(url,denied),proof=await openGoogleReview<{key?:unknown;expires:number}>(state,context);
  if(typeof proof.key!=='string'||!proof.key.startsWith(prefix)||proof.expires<=Date.now())throw denied();
  return {state,code,key:proof.key};
 }catch{throw denied();}
}
