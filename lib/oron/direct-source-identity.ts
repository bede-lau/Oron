import type {DirectSourceEvidence,DirectSourceProvider} from './direct-source-reply';

type Request={provider:DirectSourceProvider;artifactName:string|null};
function titleKey(value:string){return value.normalize('NFKC').toLocaleLowerCase('en').replace(/[^\p{L}\p{N}]+/gu,' ').trim();}

/** Bind an explicit artifact name to one canonical, authorized document identity. */
export function resolveDirectSourceEvidence<T extends DirectSourceEvidence>(request:Request,context:T[],sources:Array<{id:string;provider?:unknown}>):{status:'resolved'|'missing'|'ambiguous';sources:T[]}{
 const eligibleIds=new Set(sources.filter(source=>source.provider===request.provider).map(source=>source.id));
 const candidates=context.filter(source=>eligibleIds.has(source.sourceId));
 const matched=request.artifactName?candidates.filter(source=>typeof source.title==='string'&&titleKey(source.title)===titleKey(request.artifactName!)):candidates;
 if(!matched.length)return {status:'missing',sources:[]};
 if(matched.some(source=>{try{const url=new URL(source.url||'');return url.protocol!=='https:'||!!url.username||!!url.password||url.href!==source.url;}catch{return true;}}))return {status:'missing',sources:[]};
 if(request.artifactName&&new Set(matched.map(source=>source.url)).size!==1)return {status:'ambiguous',sources:[]};
 return {status:'resolved',sources:matched};
}
