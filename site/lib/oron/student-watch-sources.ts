import {HttpError} from './auth';
import {agentRuntimeConfig} from './agent-runtime-client';
import {runtime,type Data} from './store';
import {studentGrantCurrent,studentWatchGrantEnabled,type StudentGrant} from './student-workspace';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {researchWeb} from './web-research';
import {canonicalPublicSearchUrl} from './public-search-watch';
import {publicWatchUrl} from './public-page-watch';

const unavailable=()=>new HttpError(404,'Student public watches unavailable.');
async function allowed(g:StudentGrant){if(!studentWatchGrantEnabled(g)||!await studentGrantCurrent(g))throw unavailable();}
function topic(input:Data){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['query','consent'].includes(k))||input.consent!=='search-public'||typeof input.query!=='string')throw new HttpError(400,'Enter a public topic and choose to search public sources.');
 const q=input.query.trim();
 if(q.length<3||q.length>200||/[\u0000-\u001f\u007f]/.test(q)||/(?:https?:\/\/|www\.|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\b(?:api[-_ ]?key|password|secret|access[-_ ]?token|private[-_ ]?key)\s*[:=]\s*["\x27]?[a-z0-9_+\/.=-]{4,}|\b(?:authorization\s*:\s*)?bearer\s+[a-z0-9_+\/.=-]{8,}|\b(?:sk|pk|ghp|github_pat)-[a-z0-9_-]{8,}|\bghp_[a-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(q))throw new HttpError(400,'Use a short public topic without links, email addresses or credentials.');
 return q;
}
export function safeStudentWatchLead(raw:string){
 try{
  const url=new URL(canonicalPublicSearchUrl(raw)),host=url.hostname.toLowerCase().replace(/\.$/,'');
  if(host.startsWith('[')||/^\d+(?:\.\d+){3}$/.test(host)||!host.includes('.')||['localhost','local','internal','test','example','invalid','onion'].some(s=>host===s||host.endsWith('.'+s)))return null;
  const path=decodeURIComponent(url.pathname);
  if(/[\u0000-\u001f\u007f]/.test(path)||/(?:^|[\/._-])(?:login|signin|sign-in|logout|checkout|payment|unsubscribe|register|delete|oauth|token)(?:[\/._-]|$)/i.test(path))return null;
  if([...url.searchParams.keys()].some(k=>/(?:token|secret|password|auth|session|signature|credential|api.?key|code)/i.test(k)))return null;
  return url.href;
 }catch{return null;}
}
export async function findStudentWatchSources(g:StudentGrant,input:Data,signal?:AbortSignal){
 await allowed(g);const query=topic(input);
 let configured=false;try{configured=!!(agentRuntimeConfig(runtime())||runtime().OPENAI_API_KEY);}catch{}
 if(!configured)throw new HttpError(503,'Public source search is not configured.');
 const leaseId='student-watch-sources:'+g.scope,lease=await claimMonitorFetch(leaseId,Date.now(),35_000);
 if(!lease)throw new HttpError(429,'A public source search is already running. Try again shortly.');
 try{
  if(!await reserveMonitorRead('search',Date.now(),g.scope))throw new HttpError(429,'Public source search is busy. Try again shortly.');
  await allowed(g);
  let research;
  try{research=await researchWeb(query,signal,undefined,{maxTotalToolCalls:6,maxOutputTokens:1600,timeoutMs:25_000},{goal:'broad_public_search'});}
  catch{await allowed(g);throw new HttpError(502,'Public source search is unavailable. Try again shortly.');}
  await allowed(g);
  const results:{title:string;url:string;watchable:boolean}[]=[],seen=new Set<string>();
  for(const citation of research.citations){
   // Both published pages declare the same canonical link. Discovery cannot fetch
   // candidates before review, so keep this alias exact and local to watch setup.
   const lead=safeStudentWatchLead(citation.url);
   const url=lead==='https://www.gov.uk/student-finance/overview'?'https://www.gov.uk/student-finance':lead;
   if(!url||seen.has(url))continue;seen.add(url);
   let watchable=false;try{publicWatchUrl(url);watchable=true;}catch{}
   const raw=citation.title.trim(),title=!raw||/[\u0000-\u001f\u007f]/.test(raw)||/\b(?:ignore (?:all |previous |prior )?instructions|system prompt|developer message|reveal (?:the )?(?:secret|password))\b/i.test(raw)?new URL(url).hostname:raw.slice(0,160);
   results.push({title,url,watchable});if(results.length===8)break;
  }
  return {results,checkedAt:research.retrievedAt,partial:!!research.partialReason||(research.citations.length>0&&results.length===0)};
 }finally{await releaseMonitorFetch(leaseId,lease);}
}
