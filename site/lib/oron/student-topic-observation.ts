import {searchStructuredWeb} from './structured-web-search';
import {structuredSnapshot} from './public-structured-snapshot';
import {qualifySearchWatchItem,changedSearchWatchItems,type SearchWatchSnapshot} from './public-search-watch';
import {planWebRetrieval} from './retrieval-strategy';
import {safeStudentWatchLead} from './student-watch-sources';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';

export async function observeStudentTopic(scope:string,query:string,raw:string|null,startedAt:number,now:number,permit:()=>Promise<boolean>){
 const key='student-topic:'+scope,lease=await claimMonitorFetch(key,Date.now(),30_000);
 if(!lease)throw Error('Public search busy');
 try{
  if(!await reserveMonitorRead('search',Date.now(),scope))throw Error('Public search busy');
  if(!await permit())throw Error('Topic watch changed');
  const plan=planWebRetrieval(query),maxToolCalls=Math.min(6,Math.max(2,plan.firstRoundToolCalls));
  const result=await searchStructuredWeb(query,{maxToolCalls,maxOutputTokens:1600,timeoutMs:18_000});
  if(result.items.some(item=>!safeStudentWatchLead(item.sourceUrl)))throw Error('Unsafe public search result');
  if(result.status!=='completed'||/candidate\(s\).*rejected|Only the first \d+ structured candidates/i.test(result.limitation||''))throw Error('Partial public search');
  const snapshot=structuredSnapshot(result,query);
  const baselineStart=raw?Math.floor(startedAt/86_400_000)*86_400_000:0;
  if(!snapshot.items.length||!snapshot.items.some(item=>qualifySearchWatchItem(item,query,baselineStart,now).eligible))throw Error('No qualifying public search results');
  const previous:SearchWatchSnapshot|null=raw?JSON.parse(raw):null;
  if(previous&&previous.query!==query)throw Error('Topic baseline changed');
  const changes=previous?changedSearchWatchItems(previous.items,snapshot.items,query,baselineStart,now).changed:[];
  // Search rankings can omit a source temporarily. Keep a bounded, recency-ordered
  // history so a returning unchanged item does not become a new match.
  const seen=new Map((previous?.items??[]).map(item=>[item.id,item]));
  for(const item of snapshot.items){seen.delete(item.id);seen.set(item.id,item);}
  const baseline={...snapshot,items:[...seen.values()].slice(-200)};
  return {baseline:JSON.stringify(baseline),changes:changes.slice(0,8).map(item=>({kind:'Topic' as const,id:item.id,url:item.url,title:item.title,observed:now}))};
 }finally{await releaseMonitorFetch(key,lease);}
}
