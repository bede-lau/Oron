import {readBounded} from './public-page-watch';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';

const origin='https://www.gov.uk';
const organisation='/government/organisations/student-loans-company';
export const slcUrl=origin+organisation;
export const slcCoverage='The three most recently published or updated Student Loans Company news stories on GOV.UK. Each alert links to the official article and labels a new publication or a public update. Stories outside this window can be missed.';
const search=origin+'/api/search.json?filter_primary_publishing_organisation=student-loans-company&filter_content_store_document_type=news_story&order=-public_timestamp&count=3&fields=content_id,link,public_timestamp,content_store_document_type';
type Article={id:string;title:string;url:string;published:number;updated:number};
export type StudentNewsChange=Article&{kind:'Published'|'Updated'};
type Seen={id:string;published:number;updated:number};
type Baseline={asOf:number;seen:Seen[]};
const invalid=()=>new Error('GOV.UK could not verify the Student Loans Company news.');
function timestamp(raw:unknown,now:number){
 if(typeof raw!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(raw))throw invalid();
 const time=Date.parse(raw);
 if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,19)!==raw.slice(0,19)||time>now)throw invalid();
 return time;
}

/** Fixed anonymous publisher query. Only an exact GOV.UK news slug can become a Content API path. */
export async function readSlcNews(now:number,read:typeof fetch=fetch,reserve=async()=>true){
 const signal=AbortSignal.timeout(12_000);
 async function json(url:string,limit:number){
  if(!await reserve())throw new Error('The GOV.UK read budget is busy.');
  const res=await read(url,{headers:{Accept:'application/json','User-Agent':'Oron student news monitor'},redirect:'manual',credentials:'omit',signal});
  if(!res.ok||!/^application\/json(?:;|$)/i.test(res.headers.get('content-type')||'')){await res.body?.cancel();throw invalid();}
  return JSON.parse(await readBounded(res,limit));
 }
 const index=await json(search,24_000);
 if(!Array.isArray(index.results)||!Number.isSafeInteger(index.total)||index.total<0||index.results.length!==Math.min(3,index.total))throw invalid();
 const ids=new Set<string>(),paths=new Set<string>(),articles:Article[]=[];
 for(const row of index.results){
  if(!row||typeof row.content_id!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.content_id)||
   typeof row.link!=='string'||row.link.length>300||!/^\/government\/news\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.link)||row.content_store_document_type!=='news_story'||
   ids.has(row.content_id)||paths.has(row.link))throw invalid();
  ids.add(row.content_id);paths.add(row.link);
  const listed=timestamp(row.public_timestamp,now);
  const item=await json(origin+'/api/content'+row.link,256_000);
  if(item.content_id!==row.content_id||item.base_path!==row.link||item.document_type!=='news_story'||item.locale!=='en'||
   !Array.isArray(item.links?.primary_publishing_organisation)||item.links.primary_publishing_organisation.length!==1||
   item.links.primary_publishing_organisation[0]?.base_path!==organisation||
   typeof item.title!=='string'||!item.title.trim()||item.title.length>280||/[<>]|https?:\/\//i.test(item.title)||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(item.title))throw invalid();
  const published=timestamp(item.first_published_at,now),updated=timestamp(item.public_updated_at,now);
  if(updated<published||updated<listed)throw invalid();
  articles.push({id:item.content_id,title:item.title.trim(),url:origin+row.link,published,updated});
 }
 return articles;
}
export async function readStudentSlcNews(scope:string,now:number){
 const lock='provider:gov',nonce=await claimMonitorFetch(lock,Date.now(),60_000);
 if(!nonce)throw new Error('The GOV.UK source is busy.');
 try{return await readSlcNews(now,fetch,()=>reserveMonitorRead('gov',Date.now(),scope));}
 finally{await releaseMonitorFetch(lock,nonce);}
}
export function observeSlcNews(raw:string|null,articles:Article[],now:number) {
 const previous:Baseline=raw?JSON.parse(raw):{asOf:now,seen:[]};
 const seen=new Map(previous.seen.map(item=>[item.id,item])), changes:StudentNewsChange[]=[];
 for(const item of articles){
  const prior=seen.get(item.id);
  if(prior && (prior.published!==item.published||prior.updated>item.updated))throw invalid();
  if(raw && !prior && item.published>previous.asOf)changes.push({...item,kind:'Published'});
  else if(raw && item.updated>item.published && (prior?item.updated>prior.updated:item.updated>previous.asOf)) changes.push({...item,kind:'Updated'});
  seen.delete(item.id);seen.set(item.id,{id:item.id,published:item.published,updated:item.updated});
 }
 const baseline=JSON.stringify({asOf:now,seen:[...seen.values()].slice(-40)} satisfies Baseline);
 return {baseline,changes};
}
export function studentNewsLabel(item:StudentNewsChange) {
 return item.kind+' '+new Date(item.kind==='Published'?item.published:item.updated).toISOString().slice(0,10)+' · '+item.title;
}
