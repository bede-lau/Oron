import type {DirectSourceEvidence,DirectSourceProvider} from './direct-source-reply';
import {notionPageIdFromUrl} from './notion-page-reference';

type Request={provider:DirectSourceProvider;artifactName:string|null};
export function directSourceTitleKey(value:string){return value.normalize('NFKC').toLocaleLowerCase('en').replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
export function isCanonicalDirectSourceUrl(value:unknown):value is string{try{if(typeof value!=='string')return false;const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&url.href===value;}catch{return false;}}

/** Bind an explicit artifact name to one canonical, authorized document identity. */
export function resolveDirectSourceEvidence<T extends Pick<DirectSourceEvidence,'id'|'sourceId'|'title'|'url'>>(request:Request,context:T[],sources:Array<{id:string;provider?:unknown}>):{status:'resolved'|'missing'|'ambiguous';sources:T[]}{
 const eligibleIds=new Set(sources.filter(source=>source.provider===request.provider).map(source=>source.id));
 const candidates=context.filter(source=>eligibleIds.has(source.sourceId));
 const pageId=request.provider==='notion'?notionPageIdFromUrl(request.artifactName):null;
 const matched=pageId?candidates.filter(source=>notionPageIdFromUrl(source.url)===pageId):request.artifactName?candidates.filter(source=>typeof source.title==='string'&&directSourceTitleKey(source.title)===directSourceTitleKey(request.artifactName!)):candidates;
 if(!matched.length)return {status:'missing',sources:[]};
 if(matched.some(source=>!isCanonicalDirectSourceUrl(source.url)))return {status:'missing',sources:[]};
 if(request.artifactName&&new Set(matched.map(source=>source.url)).size!==1)return {status:'ambiguous',sources:[]};
 return {status:'resolved',sources:matched};
}
