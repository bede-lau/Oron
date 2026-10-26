import {normalizeNotionReference} from './source-selection';

/** Normalize identity only. Never fetch a supplied URL or expand source scope. */
export function notionPageIdFromUrl(value:unknown):string|null{
 if(typeof value!=='string'||!/^(https:\/\/\S+)$/i.test(value)||value.length>2048)return null;
 try{
  const url=new URL(value);
  const ids=url.pathname.match(/[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/gi);
  if(ids?.length!==1)return null;
  return normalizeNotionReference(value).replace(/-/g,'').toLowerCase();
 }catch{return null;}
}

export function resumeNotionPageQuestion(url:string,pending:unknown):string|null{
 if(!notionPageIdFromUrl(url)||!pending||typeof pending!=='object')return null;
 const value=pending as {request?:unknown;artifactName?:unknown};
 if(typeof value.request!=='string'||typeof value.artifactName!=='string'||!value.artifactName)return null;
 return value.request.replace(value.artifactName,url);
}
