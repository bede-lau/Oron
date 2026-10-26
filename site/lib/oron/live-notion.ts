import {HttpError} from './auth';
import {directSourceTitleKey} from './direct-source-identity';
import {notionPageIdFromUrl} from './notion-page-reference';
import {isSourceEligible} from './knowledge';
import {NotionClient, ProviderApiError, type SourceDocument} from './providers';
import {get, settings, unseal, type Data, type RecordItem} from './store';
import {normalizeNotionReference} from './source-selection';
import type {NotionConnectionGuard} from './conversations';

const LIVE_TIMEOUT_MS = 8_000;
const MAX_LIVE_CONTENT = 60_000;
const MAX_PAGES = 10;
const MAX_ANCHORS = 3;

export type LiveNotionDocument = {
  id:string; sourceId:string; title:string; url:string; content:string;
  provider:'notion'; capturedAt:string; updatedAt:string|null; partial:false;
  parentRevision:number; pageId:string;
};
export type LiveNotionResult = {
  status:'resolved'|'missing'|'ambiguous'|'unavailable'|'skipped';
  documents:LiveNotionDocument[];
};
type LiveNotionDependencies = {
  getSettings?:(owner:string)=>Promise<Data>;
  getSource?:(owner:string,id:string)=>Promise<RecordItem|null>;
  unsealToken?:(sealed:string,owner:string)=>Promise<string>;
  createClient?:(token:string)=>Pick<NotionClient,'readPage'>&Partial<Pick<NotionClient,'readPageSection'>>;
  now?:()=>number;
};
type SourceSnapshot = {sourceId:string;pageId:string;revision:number;expiresAt:string|number|null};
const connectionGuards = new WeakMap<LiveNotionResult,{fingerprint:string;guard:NotionConnectionGuard}>();

/** Rereads only one page already present in the caller's eligible Notion scope. */
export async function readLiveNotionPage(
  owner:string,
  request:{artifactName?:string|null;sourceIds?:readonly string[];sectionTitle?:string|null},
  sources:RecordItem[],
  injected:LiveNotionDependencies={},
):Promise<LiveNotionResult>{
  if((!request.artifactName&&!request.sourceIds?.length)||request.artifactName&&(!request.artifactName.trim()||request.artifactName.length>160||/[\r\n\0]/.test(request.artifactName))||request.sectionTitle&&(!request.sectionTitle.trim()||request.sectionTitle.length>160||/[\r\n\0]/.test(request.sectionTitle)))return empty('skipped');
  const deps=dependencies(injected);
  const anchors=sources.filter(source=>source.provider==='notion'&&source.connectionMode!=='sites'&&isSourceEligible(source));
  if(anchors.length>200)return empty('unavailable');
  const sourceIds=request.sourceIds?new Set(request.sourceIds):null;
  let candidates=anchors.filter(source=>!sourceIds||sourceIds.has(source.id));
  const exactPageId=notionPageIdFromUrl(request.artifactName);
  if(exactPageId){
    candidates=candidates.filter(source=>selectedPageId(source)===exactPageId);
    candidates.sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id));
    candidates=candidates.slice(0,1);
  }else if(request.artifactName){
    const title=directSourceTitleKey(request.artifactName);
    candidates=candidates.filter(source=>sourceTitles(source).some(candidate=>directSourceTitleKey(candidate)===title));
  }
  if(!candidates.length)return empty('missing');
  if(candidates.length>MAX_ANCHORS)return empty('unavailable');
  const pageIds=candidates.map(source=>selectedPageId(source));
  // Legacy/manual captures can be useful without enough identity to reread the
  // provider. Mark the refresh as skipped so saved evidence keeps its normal path.
  if(pageIds.some(pageId=>!pageId))return empty('skipped');
  if(new Set(pageIds as string[]).size!==candidates.length)return empty('ambiguous');
  if(candidates.length!==1)return empty('ambiguous');

  const source=candidates[0];
  const initial=await snapshot(owner,source,deps);
  const initialConnection=await connectionState(owner,deps);
  if(!initialConnection.sealedToken)return empty('skipped');
  let token:string;
  try{token=await deps.unsealToken(initialConnection.sealedToken,owner);}
  catch{return empty('unavailable');}
  if(!token)return empty('skipped');
  await assertSnapshot(owner,initial,initialConnection.fingerprint,deps);

  let document:SourceDocument;
  try{
    const client=deps.createClient(token);
    if(request.sectionTitle){
      if(!client.readPageSection)return empty('unavailable');
      document=await client.readPageSection(initial.pageId,request.sectionTitle);
    }else document=await client.readPage(initial.pageId);
  }
  catch(error){return providerFailure(error);}
  await assertSnapshot(owner,initial,initialConnection.fingerprint,deps);

  if(!isSamePage(document,initial.pageId)||!document.title.trim()||!canonicalNotionUrl(document.url,initial.pageId)||request.sectionTitle&&directSourceTitleKey(String(document.metadata.sectionTitle??''))!==directSourceTitleKey(request.sectionTitle))return empty('unavailable');
  if(document.metadata.partial===true||document.metadata.truncated===true||document.content.length>MAX_LIVE_CONTENT||document.content.includes('…[truncated]')){
    diagnostic('read','partial_page');return empty('unavailable');
  }
  const live:LiveNotionDocument={
    id:`notion-live:${source.id}:${initial.revision}`,
    sourceId:source.id,
    title:document.title,
    url:document.url,
    content:document.content,
    provider:'notion',
    capturedAt:new Date(deps.now()).toISOString(),
    updatedAt:document.updatedAt,
    partial:false,
    parentRevision:initial.revision,
    pageId:initial.pageId,
  };
  const result:LiveNotionResult={status:'resolved',documents:[live]};
  connectionGuards.set(result,{fingerprint:initialConnection.fingerprint,guard:{field:'notionToken',value:initialConnection.sealedToken}});
  return result;
}

/** Rechecks selected-page revision and the encrypted Notion credential before use. */
export async function assertLiveNotionConnection(owner:string,result:LiveNotionResult,injected:LiveNotionDependencies={}):Promise<void>{
  const snapshot=connectionGuards.get(result);
  if(result.status!=='resolved'||!snapshot)throw new HttpError(409,'The live Notion page is no longer available. Retry with current source access.');
  const deps=dependencies(injected);
  const source=result.documents[0];
  const current=await deps.getSource(owner,source.sourceId);
  if(!current||!isSourceEligible(current)||current.provider!=='notion'||current.connectionMode==='sites'||selectedPageId(current)!==source.pageId||revision(current)!==source.parentRevision){
    throw new HttpError(409,'A selected Notion page changed during lookup. Retry with current source access.');
  }
  const connection=await connectionState(owner,deps);
  if(connection.fingerprint!==snapshot.fingerprint)throw new HttpError(409,'Notion connection changed during lookup. Retry with current access.');
}

/** Supplies a transient credential comparison to the atomic conversation append. */
export function liveNotionConnectionGuard(result:LiveNotionResult):NotionConnectionGuard|undefined{return connectionGuards.get(result)?.guard;}

/** Returns only a short title immediately before an explicit “section” mention. */
export function requestedNotionSectionTitle(message:string):string|null{
  if(typeof message!=='string'||! /\bsection\b/i.test(message))return null;
  const marker=message.search(/\bsection\b/i);
  const words=message.slice(0,marker).match(/[\p{L}\p{N}][\p{L}\p{N}&’'-]*/gu)??[];
  const ignored=new Set(['a','an','and','are','based','called','can','case','cases','check','contains','could','cover','covered','does','do','eight','five','four','from','in','include','is','listed','list','me','my','name','named','nine','notion','of','on','one','page','please','seven','show','six','tell','ten','the','this','three','to','two','use','uses','used','what','which','within','under','you']);
  const tail=words.slice(-8);
  while(tail.length&&ignored.has(tail[0].toLocaleLowerCase('en')))tail.shift();
  const title=tail.join(' ').trim();
  return title&&title.length<=160?title:null;
}

function sourceTitles(source:RecordItem):string[]{
  const values=[source.title,...(Array.isArray(source.documents)?source.documents.map((document:Data)=>document?.title):[])];
  return [...new Set(values.filter((value):value is string=>typeof value==='string'&&value.trim().length>0&&value!=='Notion page'))];
}
function selectedPageId(source:RecordItem):string|null{
  try{return normalizeNotionReference(source.pageId??source.reference).replace(/-/g,'').toLowerCase();}
  catch{return null;}
}
function revision(source:RecordItem):number{return Number(source.revision||source.syncedAt||source.updatedAt);}
function expired(value:unknown,now:number):boolean{
  if(value===undefined||value===null||value==='')return false;
  const expiry=typeof value==='number'?value:typeof value==='string'?(Date.parse(value)||Number(value)):NaN;
  return !Number.isFinite(expiry)||expiry<=now;
}
async function snapshot(owner:string,source:RecordItem,deps:ReturnType<typeof dependencies>):Promise<SourceSnapshot>{
  const current=await deps.getSource(owner,source.id);
  if(!current||!isSourceEligible(current)||current.provider!=='notion'||current.connectionMode==='sites'||expired(current.expiresAt,deps.now()))throw new HttpError(409,'A selected Notion source changed or expired during lookup.');
  const currentPageId=selectedPageId(current),loadedPageId=selectedPageId(source),currentRevision=revision(current);
  if(!currentPageId||currentPageId!==loadedPageId||!Number.isSafeInteger(currentRevision)||currentRevision<1||currentRevision!==revision(source))throw new HttpError(409,'A selected Notion source changed during lookup.');
  return {sourceId:current.id,pageId:currentPageId,revision:currentRevision,expiresAt:current.expiresAt??null};
}
async function connectionState(owner:string,deps:ReturnType<typeof dependencies>):Promise<{fingerprint:string;sealedToken:string}>{
  const config=await deps.getSettings(owner);
  const sealedToken=typeof config.notionToken==='string'?config.notionToken:'';
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(sealedToken));
  return {fingerprint:Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join(''),sealedToken};
}
async function assertSnapshot(owner:string,initial:SourceSnapshot,fingerprint:string,deps:ReturnType<typeof dependencies>):Promise<void>{
  const current=await deps.getSource(owner,initial.sourceId);
  if(!current||!isSourceEligible(current)||current.provider!=='notion'||current.connectionMode==='sites'||selectedPageId(current)!==initial.pageId||revision(current)!==initial.revision||(current.expiresAt??null)!==initial.expiresAt||expired(current.expiresAt,deps.now()))throw new HttpError(409,'A selected Notion page changed during lookup. Retry with current source access.');
  if((await connectionState(owner,deps)).fingerprint!==fingerprint)throw new HttpError(409,'Notion connection changed during lookup. Retry with current access.');
}
function isSamePage(document:SourceDocument,pageId:string):boolean{
  const canonical=normalizeNotionId(pageId);
  return document.id===`notion:${canonical}`&&document.metadata.pageId===canonical;
}
function normalizeNotionId(pageId:string):string{
  const compact=pageId.replace(/-/g,'').toLowerCase();
  return `${compact.slice(0,8)}-${compact.slice(8,12)}-${compact.slice(12,16)}-${compact.slice(16,20)}-${compact.slice(20)}`;
}
function canonicalNotionUrl(value:string,pageId:string):boolean{
  return value===`https://www.notion.so/${pageId}`;
}
function dependencies(injected:LiveNotionDependencies){
  return {
    getSettings:injected.getSettings??settings,
    getSource:injected.getSource??((owner:string,id:string)=>get(owner,'source',id)),
    unsealToken:injected.unsealToken??unseal,
    createClient:injected.createClient??((token:string)=>new NotionClient(token,{timeoutMs:LIVE_TIMEOUT_MS,maxPages:MAX_PAGES,maxContentChars:MAX_LIVE_CONTENT})),
    now:injected.now??Date.now,
  };
}
function empty(status:LiveNotionResult['status']):LiveNotionResult{return {status,documents:[]};}
function providerFailure(error:unknown):LiveNotionResult{
  diagnostic('read','provider_error',error instanceof ProviderApiError?error.status:0,error instanceof ProviderApiError?'provider_api_error':error instanceof TypeError?'type_error':'other',error instanceof ProviderApiError?error.safeCode:undefined);
  if(error instanceof ProviderApiError&&[401,403,404].includes(error.status))throw new HttpError(409,'Notion access or the selected page changed during lookup.');
  return empty('unavailable');
}
function diagnostic(phase:'read',reason:'partial_page'|'provider_error',status?:number,kind?:'provider_api_error'|'type_error'|'other',code?:string){
  console.info('[oron.live_notion]',{event:'unavailable',phase,reason,...(typeof status==='number'?{status}:{}),...(kind?{kind}:{}),...(code?{code}:{})});
}
