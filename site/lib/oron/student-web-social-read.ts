import {HttpError} from './auth';
import {socialLinkTurn,summarizeSocialLink} from './social-link';
import {db,keyGet,seal,unseal} from './store';
import {studentGrantCurrent,studentMutationGuard,studentWebSocialReadGrantEnabled,type StudentGrant} from './student-workspace';

type Link=NonNullable<ReturnType<typeof socialLinkTurn>>;
type Marker={id:string;phase:'review'|'running'|'cancelled'|'complete';expires:number;invitation?:string|null};
type Token={id:string;expires:number;link:Link;invitation?:string|null};
const supported=new Set(['Instagram','Facebook','X','YouTube']);
const conflict=()=>new HttpError(409,'This social read changed. Review the link again.');
const unavailable=()=>new HttpError(404,'Student social reading is unavailable.');
const keyFor=(g:StudentGrant)=>'student-web-social-read:'+g.scope;
const aad=(g:StudentGrant)=>JSON.stringify(g.invitation?[keyFor(g),g.generation,'web',g.invitation]:[keyFor(g),g.generation]);
export async function studentWebSocialRead(g:StudentGrant,input:unknown,signal?:AbortSignal){
 if(!studentWebSocialReadGrantEnabled(g)||!await studentGrantCurrent(g))throw unavailable();
 if(!input||typeof input!=='object'||Array.isArray(input))throw new HttpError(400,'Choose a social read action.');
 const body=input as Record<string,unknown>,key=keyFor(g),guard=studentMutationGuard(g),now=Date.now();
 const current=async(raw:string,expires:number)=>{
  if(signal?.aborted||Date.now()>=expires||!studentWebSocialReadGrantEnabled(g))return false;
  return !!await db().prepare("SELECT 1 WHERE (SELECT value FROM keys WHERE key=?)=? AND ?>round(unixepoch('subsec')*1000)"+guard.sql).bind(key,raw,expires,...guard.bindings).first();
 };
 if(body.operation==='review'){
  if(typeof body.message!=='string'||body.message.length>1200)throw new HttpError(400,'Enter one supported public post link.');
  const link=socialLinkTurn(body.message);
  if(!link||!supported.has(link.platform))throw new HttpError(400,'Enter one supported public post link.');
  const marker:Marker={id:crypto.randomUUID(),phase:'review',expires:now+600_000,...(g.invitation?{invitation:g.invitation}:{})};
  const token=await seal(JSON.stringify({id:marker.id,expires:marker.expires,link,invitation:g.invitation??null}),aad(g));
  const raw=JSON.stringify(marker);
  const saved=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1'+guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(key,raw,now,...guard.bindings).run();
  if(!saved.meta.changes||!await current(raw,marker.expires))throw conflict();
  return {status:'review' as const,token,url:link.url,platform:link.platform,prompt:link.prompt,expires:marker.expires};
 }
 if((body.operation!=='confirm'&&body.operation!=='cancel')||typeof body.token!=='string'||body.token.length>4096||body.token.length<30)throw new HttpError(400,'Choose a social read action.');
 let token:Token;
 try{token=JSON.parse(await unseal(body.token,aad(g))) as Token;}catch{throw conflict();}
 const raw=await keyGet(key);if(!raw)throw conflict();
 const marker=JSON.parse(raw) as Marker;
 if(!token||marker.id!==token.id||marker.expires!==token.expires||marker.expires<=now||(marker.invitation??null)!==(g.invitation??null)||(token.invitation??null)!==(g.invitation??null)||(body.operation==='confirm'?marker.phase!=='review':!['review','running'].includes(marker.phase)))throw conflict();
 const next:Marker={id:marker.id,phase:body.operation==='confirm'?'running':'cancelled',expires:marker.expires,...(marker.invitation?{invitation:marker.invitation}:{})};
 const nextRaw=JSON.stringify(next);
 const saved=await db().prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND json_extract(value,'$.expires')>? AND json_extract(value,'$.invitation') IS ? AND ?>round(unixepoch('subsec')*1000)"+guard.sql).bind(nextRaw,now,key,raw,Date.now(),g.invitation??null,marker.expires,...guard.bindings).run();
 if(!saved.meta.changes)throw conflict();
 if(body.operation==='cancel')return {status:'cancelled' as const};
 const link=token.link;
 if(!link||typeof link.url!=='string'||typeof link.platform!=='string'||typeof link.prompt!=='string')throw conflict();
 const checked=socialLinkTurn(link.url);
 if(!checked||checked.url!==link.url||checked.platform!==link.platform||!supported.has(link.platform))throw conflict();
 const permitted=()=>current(nextRaw,marker.expires);
 if(!await permitted())throw conflict();
 let result:Awaited<ReturnType<typeof summarizeSocialLink>>;
 try{result=await summarizeSocialLink(link,permitted,signal);}catch(error){if(!await permitted())throw conflict();throw error;}
 if(!await permitted())throw conflict();
 const complete=JSON.stringify({...next,phase:'complete'});
 const finished=await db().prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND json_extract(value,'$.expires')>? AND json_extract(value,'$.invitation') IS ? AND ?>round(unixepoch('subsec')*1000)"+guard.sql).bind(complete,Date.now(),key,nextRaw,Date.now(),g.invitation??null,marker.expires,...guard.bindings).run();
 if(!finished.meta.changes||!await current(complete,marker.expires))throw conflict();
 return {status:'complete' as const,reply:result.reply,limitations:result.limitations};
}
