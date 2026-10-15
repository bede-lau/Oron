import {HttpError} from './auth';
import {validateRepo} from './github';
import {normalizeNotionReference,normalizeSourceSelection} from './source-selection';
import type {Data} from './store';

const providers=['gmail','drive','calendar','github','notion'] as const;
export const onboardingTools=[
 {name:'oron_check_connections',description:'Verify the private owner’s saved connections and return connection status only.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'oron_import_source',description:'Import a bounded read-only source using saved connections. Returns source metadata only. Retries reuse the saved import.',inputSchema:{type:'object',properties:{provider:{type:'string',enum:providers},title:{type:'string',maxLength:160},reference:{type:'string',maxLength:1024,description:'GitHub owner/repo or repository URL; Notion page URL or ID. Required for GitHub and Notion only.'},limit:{type:'integer',minimum:1,maximum:20},query:{type:'string',maxLength:200,description:'Optional Gmail search only.'}},required:['provider'],additionalProperties:false}}
];
export function noArguments(value:unknown){if(value===undefined)return;if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length)throw new HttpError(400,'This tool accepts an empty arguments object only.');}
function text(value:unknown,label:string,max:number){if(typeof value!=='string'||value.length>max||/[\r\n\0]/.test(value)||!value.trim())throw new HttpError(400,`Invalid ${label}.`);return value.trim();}
export function normalizeImportArguments(value:unknown):Data{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new HttpError(400,'Source arguments must be an object.');
 const args=value as Record<string,unknown>;
 if(Object.keys(args).some(key=>!['provider','title','reference','limit','query'].includes(key)))throw new HttpError(400,'Unknown source argument.');
 if(typeof args.provider!=='string'||!providers.includes(args.provider as typeof providers[number]))throw new HttpError(400,'Choose a supported read-only source provider.');
 const provider=args.provider;const limit=args.limit===undefined?10:args.limit;
 if(!Number.isInteger(limit)||Number(limit)<1||Number(limit)>20)throw new HttpError(400,'Import limit must be between 1 and 20.');
 if(args.query!==undefined&&provider!=='gmail')throw new HttpError(400,'Only Gmail accepts a query.');
 if(args.reference!==undefined&&!['github','notion'].includes(provider))throw new HttpError(400,'Only GitHub and Notion accept a reference.');
 const result:Data={provider};if(args.title!==undefined)result.title=text(args.title,'source title',160);
 try{
  if(provider==='github'){
   let reference=text(args.reference,'repository reference',1024);
   if(/^https?:/i.test(reference)){const url=new URL(reference);if(url.protocol!=='https:'||url.hostname!=='github.com'||url.username||url.password||url.port||url.search||url.hash)throw new TypeError('Use a GitHub repository URL or owner/repo.');reference=url.pathname.replace(/^\//,'').replace(/\/$/,'');}
   result.repo=validateRepo(reference).fullName.toLowerCase();
  }
  if(provider==='notion')result.pageId=normalizeNotionReference(text(args.reference,'Notion reference',1024)).replaceAll('-','').toLowerCase();
  result.selection=normalizeSourceSelection(provider,{limit,...(args.query===undefined?{}:{query:text(args.query,'Gmail query',1000)})});
 }catch(error){if(error instanceof HttpError)throw error;throw new HttpError(400,error instanceof Error?error.message:'Invalid source selection.');}
 return result;
}
function stable(value:unknown):string{if(Array.isArray(value))return JSON.stringify(value);if(value&&typeof value==='object')return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,v])=>JSON.stringify(key)+':'+stable(v)).join(',')+'}';return JSON.stringify(value);}
// Notion reads have a page/request budget; the UI's unused item limit must not duplicate a page.
function identity(source:Data){let reference=source.repo??source.pageId??'';try{if(source.provider==='github')reference=validateRepo(reference).fullName.toLowerCase();if(source.provider==='notion')reference=normalizeNotionReference(reference).replaceAll('-','').toLowerCase();const selection=normalizeSourceSelection(source.provider,source.selection??{});return stable({provider:source.provider,reference,selection:source.provider==='notion'?{}:selection});}catch{return '';}}
export function sourceMetadata(source:Data){const result:Data={};for(const key of ['id','provider','title','status','documentCount','partial','coverage','syncedAt'])if(source[key]!==undefined)result[key]=source[key];return result;}
export type OnboardingDependencies={
 check:(owner:string)=>Promise<unknown>;sources:(owner:string)=>Promise<Data[]>;create:(owner:string,input:Data)=>Promise<Data>;sync:(owner:string,id:string)=>Promise<Data>;
 lookup:(key:string)=>Promise<string|null>;claim:(key:string)=>Promise<boolean>;remember:(key:string,id:string)=>Promise<void>;
};
async function dependencies():Promise<OnboardingDependencies>{
 const [{checkIntegrations},{createSource,syncSource},{db,keyGet,keySet}]=await Promise.all([import('./integrations'),import('./sources'),import('./store')]);
 return {check:checkIntegrations,create:createSource,sync:syncSource,lookup:keyGet,remember:keySet,
  claim:async key=>!!(await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(key,'pending:'+Date.now(),Date.now()).run()).meta.changes,
  sources:async owner=>{const rows=await db().prepare("SELECT id,json_remove(data,'$.content','$.documents','$.captureKey','$.links') AS data FROM records WHERE owner=? AND kind='source'").bind(owner).all<{id:string;data:string}>();return (rows.results??[]).map(row=>({...JSON.parse(row.data),id:row.id}));}};
}
export async function runOnboardingTool(owner:string,name:string,args:unknown,injected?:OnboardingDependencies):Promise<unknown>{
 if(name==='oron_check_connections'){noArguments(args);return (injected??await dependencies()).check(owner);}
 if(name!=='oron_import_source')throw new HttpError(404,'Tool not found.');
 // Validate the entire primitive contract before acquiring an import claim or writing anything.
 const input=normalizeImportArguments(args);const fingerprint=identity(input);
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(fingerprint));
 const key='mcp-import:'+owner+':'+Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
 const deps=injected??await dependencies();const prior=await deps.lookup(key);const sources=await deps.sources(owner);
 const pending=prior?.startsWith('pending:')||prior==='pending';
 const matches=sources.filter(source=>identity(source)===fingerprint);
 // A registry entry intentionally survives source deletion, preventing automatic resurrection.
 const source=pending?matches[0]:prior?sources.find(source=>source.id===prior):matches[0];
 if(pending&&!source)throw new HttpError(409,'This import is running or was interrupted. Review Sources before importing again.');
 if(prior&&!source)throw new HttpError(409,'This source was removed. Import it explicitly in Sources.');
 if(matches.some(item=>['revoked','forgotten'].includes(item.status)||['revoked','denied','disconnected','forgotten'].includes(item.accessStatus)))throw new HttpError(409,'Restore source access explicitly in Sources.');
 if(source){
  if(['revoked','forgotten'].includes(source.status)||['revoked','denied','disconnected','forgotten'].includes(source.accessStatus))throw new HttpError(409,'Restore source access explicitly in Sources.');
  // Only recover an interrupted syncing record after the original read has had time to finish.
  if(source.status==='syncing'&&(!pending||Date.now()-Number(prior?.slice(8))<600000||!Number.isFinite(Number(prior?.slice(8)))))throw new HttpError(409,'This source is still syncing.');
  await deps.remember(key,source.id);
  return sourceMetadata(source.status==='ready'?source:await deps.sync(owner,source.id));
 }
 if(!await deps.claim(key))throw new HttpError(409,'This import is already running.');
 try{const created=await deps.create(owner,input);await deps.remember(key,created.id);return sourceMetadata(created);}
 catch(error){
  // createSource persists before fetching. Remember that failed record so retries refresh it.
  const failed=(await deps.sources(owner)).find(source=>identity(source)===fingerprint);if(failed)await deps.remember(key,failed.id);
  throw error;
 }
}
