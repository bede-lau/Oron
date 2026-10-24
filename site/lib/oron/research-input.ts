import type {TrustedLinkSeed} from './link-exploration';
export type LinkDocument={id:string;sourceId:string;title?:string;content?:string;url?:string};
type ResearchTurn={role:string;content:unknown;id?:string;conversationId?:string;taskCaptureId?:string;sourceIds?:readonly string[];gmailMessageIds?:readonly string[];researchResourceUrls?:readonly string[]};
type LegacyOutcome = { result?: unknown; taskCaptureId?: unknown; conversationId?: unknown; observableResult?: { messageId?: unknown }; sourceIds?: unknown; completion?: { checks?: unknown }; exploration?: { trace?: unknown } };
type ExplorationTrace = { outcome?: unknown; status?: unknown; bytes?: unknown; truncated?: unknown; url?: unknown };
function researchResourceUrl(value:string):string|null{
 let url:URL;try{url=new URL(value);}catch{return null;}
 const path=url.pathname.split('/').filter(Boolean),resource=path.slice(4).join('/');
 if(url.origin!=='https://github.com'||url.username||url.password||url.search||url.hash||path[2]!=='blob'||!resource||!/(?:config(?:uration)?|architecture|\.(?:ya?ml|toml|ini)\b)/i.test(resource))return null;
 if(/\b(?:generic|blueprint|template|sample|tutorial|demo)\b/i.test(path[1].replace(/[-_]/g,' ')))return null;
 return url.href;
}
/** Only a successful explorer read can create a reusable public URL receipt. */
export function readResearchResourceUrls(pages:readonly {url:string;content:string;truncated:boolean}[]):string[]{
 return [...new Set(pages.filter(page=>page.content.trim()&&!page.truncated).map(page=>researchResourceUrl(page.url)).filter((url):url is string=>!!url))].slice(0,8);
}
/** Upgrade older URL receipts from their recorded successful exploration, never
 * from the old reply's prose or an unverified search citation. */
export function legacyResearchResourceUrls(turn:ResearchTurn,value:unknown):string[]{
 if(!value||typeof value!=='object')return [];
 const outcome=value as LegacyOutcome;
 if(!turn.id||!turn.taskCaptureId||outcome.result!=='answered'||outcome.taskCaptureId!==turn.taskCaptureId||outcome.conversationId!==turn.conversationId||outcome.observableResult?.messageId!==turn.id)return [];
 const outcomeSourceIds=Array.isArray(outcome.sourceIds)?outcome.sourceIds:null;
 if(!outcomeSourceIds||!turn.sourceIds?.every(id=>outcomeSourceIds.includes(id)))return [];
 if(!Array.isArray(outcome.completion?.checks)||!outcome.completion.checks.some((check:unknown)=>typeof check==='object'&&check!==null&&(check as Record<string,unknown>).id==='requested_configuration'&&(check as Record<string,unknown>).status==='satisfied'))return [];
 const trace=Array.isArray(outcome.exploration?.trace)?outcome.exploration.trace:[];
 return readResearchResourceUrls(trace.slice(0,32).filter((entry:unknown):entry is ExplorationTrace=>typeof entry==='object'&&entry!==null).filter(entry=>entry.outcome==='fetched'&&typeof entry.status==='number'&&entry.status>=200&&entry.status<300&&typeof entry.bytes==='number'&&entry.bytes>0&&!entry.truncated&&typeof entry.url==='string').map(entry=>({url:entry.url as string,content:'Recorded successful read',truncated:false})));
}
/** Same-task citations are URL pointers, never reusable factual evidence. The
 * caller passes only current eligible turns; every returned URL is fetched anew. */
export function selectPriorResearchLinks(turns:readonly ResearchTurn[],documents:readonly LinkDocument[]):TrustedLinkSeed[]{
 if(!documents.length)return [];
 const sourceId=documents[0].sourceId;
 if(documents.some(doc=>doc.sourceId!==sourceId))return [];
 const messageIds=new Set(documents.map(doc=>doc.id.replace(/^gmail:/,'')));
 const candidates:TrustedLinkSeed[]=[];
 for(const turn of [...turns.slice(-8)].reverse()){
  if(turn.role!=='assistant'||!Array.isArray(turn.sourceIds)||!turn.sourceIds.includes(sourceId)||!Array.isArray(turn.gmailMessageIds)||!turn.gmailMessageIds.length||!Array.isArray(turn.researchResourceUrls))continue;
  const previous=new Set(turn.gmailMessageIds);
  if(previous.size!==messageIds.size||[...previous].some(id=>!messageIds.has(id)))continue;
  // These are receipts from a successful, non-truncated read, not URLs inferred
  // from assistant prose. Requiring the model to have cited every receipt would
  // make a verified configuration unavailable to a later same-task re-read.
  for(const receipt of turn.researchResourceUrls){
   const url=researchResourceUrl(receipt);
   if(!url)continue;
   candidates.push({url,sourceId,label:'Prior same-task public document; re-read required'});
  }
 }
 const seen=new Set<string>();
 return candidates.sort((a,b)=>Number(/config|\.(?:ya?ml|toml|ini)\b/i.test(new URL(b.url).pathname.split('/').slice(5).join('/')))-Number(/config|\.(?:ya?ml|toml|ini)\b/i.test(new URL(a.url).pathname.split('/').slice(5).join('/')))).filter(seed=>{if(seen.has(seed.url))return false;seen.add(seed.url);return true;}).slice(0,2);
}
const DANGEROUS=/\b(?:unsubscribe|opt[-_]?out|sign[-_]?out|logout|delete|remove|reset|verify[-_]?email|confirm[-_]?rsvp|accept[-_]?invite|cancel[-_]?registration)\b/i;
const PRIVATE_HOST=/^(?:mail\.google\.com|accounts\.google\.com|drive\.google\.com|docs\.google\.com|discord(?:app)?\.com|t\.me|api\.telegram\.org)$/i;
const RESEARCH=/\b(?:resources?|prepar(?:e|ation)|docs?|documentation|readme|architecture|config|model|challenge|hackathon|builders?|guide|overview|learn|video|github|setup|hack|build)\b/i;
/** Only link destinations from freshly read authorized documents; never model-invented URLs. */
export function selectResearchLinks(documents:LinkDocument[],question:string,maxSeeds=4):TrustedLinkSeed[]{
 const topic=[...new Set(question.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g)||[])].filter(t=>!['gmail','email','emails','search','find','what','which','please','from','with','that','this','your','recent','about','check','current','question','links'].includes(t));
 const candidates:Array<TrustedLinkSeed&{score:number}>=[];
 for(const doc of documents){
  const content=doc.content||'';
  const relevance=topic.filter(term=>(doc.title||'').toLowerCase().includes(term)).length;
  for(const match of content.matchAll(/https:\/\/[^\s<>"\u0000-\u0020]+/g)){
   const raw=match[0].replace(/[),.;\]}]+$/g,'').replace(/&amp;/g,'&');
   let url:URL;try{url=new URL(raw);}catch{continue;}
   if(url.username||url.password||url.port||PRIVATE_HOST.test(url.hostname)||DANGEROUS.test(url.pathname+' '+url.search))continue;
   const label=content.slice(Math.max(0,(match.index||0)-80),match.index).split('\n').at(-1)||'';
   if(DANGEROUS.test(label)||/\b(?:discord|sign up|create.{0,15}account|unsubscribe|view event|directions)\b/i.test(label))continue;
   const directResource=/\b(?:hack page|getting started|resources?|prepar\w*|guides?|overview|reference|documentation|example|config\w*|architecture|challenge|repo(?:sitory)?)\b/i.test(label);
   const score=relevance+(RESEARCH.test(url.pathname)?4:0)+(directResource?12:RESEARCH.test(label)?2:0)+(url.hostname==='github.com'?6:0);
   if(score<2)continue;
   url.hash='';if(url.hostname==='luma.com'||url.hostname==='tokensand.com')url.search='';
   candidates.push({url:url.href,sourceId:doc.sourceId,documentId:doc.id,label:doc.title?.slice(0,120),score});
  }
 }
 const seen=new Set<string>();return candidates.sort((a,b)=>b.score-a.score).filter(c=>{if(seen.has(c.url))return false;seen.add(c.url);return true;}).slice(0,Math.max(0,Math.min(6,maxSeeds))).map(candidate=>({url:candidate.url,sourceId:candidate.sourceId,documentId:candidate.documentId,label:candidate.label}));
}
export function wantsLinkedResearch(question:string){return /\b(?:links?|resources?|repo(?:sitory)?|documentation|config(?:uration)?|which\s+(?:\w+\s+){0,2}model|what\s+(?:\w+\s+){0,3}model|model\s+to\s+use|setup|requirements?)\b/i.test(question);}
/** Receipts retain origin/path only; opaque mail tracking identifiers are transient. */
export function publicTraceUrl(value:string){try{const u=new URL(value);if(u.username||u.password)return '[invalid link]';u.search='';u.hash='';const parts=u.pathname.split('/').filter(Boolean);const article=(u.hostname==='www.vastdata.com'||u.hostname==='vastdata.com')&&parts.length===2&&parts[0]==='blog';const opaque=parts.some((part,index)=>/%[0-9A-F]{2}/i.test(part)||part.length>=40&&!(article&&index===parts.length-1&&/^[a-z]{1,24}(?:-[a-z]{1,24}){3,}$/.test(part)));if(u.hostname==='luma.link'||u.pathname.length>160||opaque)u.pathname='/[private-link]';return u.href;}catch{return '[invalid link]';}}
/** A separate public worker receives only canonical URLs of pages already read. */
export function publicDiscoveryQuestion(pages:Array<{url:string;content:string}>):string|null{
 const publicUrls=[...new Set(pages.filter(p=>p.content.trim()).map(p=>publicTraceUrl(p.url)).filter(url=>url.startsWith('https://')&&!url.includes('[private-link]')&&!url.startsWith('https://api.github.com/')))];
 const owners=[...new Set(publicUrls.flatMap(value=>{const u=new URL(value),parts=u.pathname.split('/').filter(Boolean);return u.hostname==='github.com'&&parts.length>=2&&/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(parts[0])&&!['topics','search','users','orgs'].includes(parts[0])?[parts[0]]:[];}))].slice(0,3);
 const priority=(value:string)=>{const u=new URL(value);return u.hostname.endsWith('vastdata.com')&&u.pathname.startsWith('/blog/')?5:u.hostname==='github.com'?4:u.hostname==='tokensand.com'?3:u.hostname==='luma.com'?0:2;};
 const urls=publicUrls.sort((a,b)=>priority(b)-priority(a)).slice(0,3);
 if(!urls.length)return null;
 const focus=owners.length?' Start with these focused searches derived from already-read public repository URLs: '+owners.map(owner=>'site:github.com/'+owner+' (hackathon OR builders OR challenge) (config OR model OR video)').join('; ')+'.':'';
 return 'Find the organizer-specific project repository and authoritative configuration for these already-read public event/project resources: '+urls.join(' ')+'.'+focus+' Spend the limited search calls finding the event repository, not reopening event overviews. Report exact supplied model identifiers and roles when present; distinguish a reasoning model from an embedding model. Generic blueprints are context only. Verify the decisive configuration file and cite its exact URL. State unavailable details as unknown. This is public research only; do not sign in, register, send messages or perform actions.';
}
