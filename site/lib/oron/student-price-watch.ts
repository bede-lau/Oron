import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {readSwishVariant,verifiedTerms,type PriceTerms} from './retail-variants';

export const gbp=(pence:number)=>'£'+(pence/100).toFixed(2);
export const priceCoverage="Eligible men’s basketball shoes at SwiSh Basketball UK. Item price in GBP, excluding delivery. Only a drop from above your target to at or below it while the exact size is in stock can trigger an alert. The first in-stock check after a stock gap starts a new baseline.";
export const priceDescription=(t:PriceTerms)=>t.title+' · UK '+t.size+' · at or below '+gbp(t.targetPence)+' GBP';
export async function studentVariant(scope:string,url:string,size:string,now:number){
 const lease=await claimMonitorFetch('provider:swish',Date.now(),30000);if(!lease)throw Error('Retailer busy.');
 try{
  if(!await reserveMonitorRead('publisher',Date.now(),scope))throw Error('Retailer allowance reached.');
  const q=await readSwishVariant(url,size,fetch,now);
  if(/https?:\/\/|www\.|@|\b[a-z\d-]+\.[a-z]{2,}\b/i.test(q.title))throw Error('Invalid retailer name.');
  return q;
 }finally{await releaseMonitorFetch('provider:swish',lease);}
}
type Baseline={available:boolean;observed:number;pence:number|null;pricedAt:number|null};
export async function observeStudentPrice(scope:string,url:string,terms:PriceTerms|undefined,raw:string|null,now:number){
 if(!terms||!verifiedTerms(terms))throw Error('Missing price condition.');
 const q=await studentVariant(scope,url,terms.size,now);
 if(q.productId!==terms.productId)throw Error('Merchant product identity changed.');
 const prev:Baseline|null=raw?JSON.parse(raw):null;
 if(prev&&(q.observed<prev.observed||q.observed===prev.observed&&(q.available!==prev.available||(q.available&&q.pence!==prev.pence))))throw Error('Retailer observation predates the previous check.');
 const latest:Baseline={available:q.available,observed:q.observed,pence:q.available?q.pence:prev?.pence??null,pricedAt:q.available?q.observed:prev?.pricedAt??null};
 const label=q.title+' · UK '+terms.size;
 const text=q.available?label+' · '+gbp(q.pence)+' GBP in stock':label+' · unavailable'+(latest.pence===null?'':' · last in-stock price '+gbp(latest.pence)+' GBP at '+new Date(latest.pricedAt!).toISOString().slice(0,16).replace('T',' ')+' UTC');
 const entry={kind:'Observed' as const,id:url,url,title:text,observed:q.observed};
 const crossed=q.available&&prev?.available&&prev.pence!==null&&prev.pence>terms.targetPence&&q.pence<=terms.targetPence;
 const changes=crossed?[{...entry,id:url+'@'+q.observed,title:label+' dropped from '+gbp(prev.pence!)+' to '+gbp(q.pence)+' GBP · target '+gbp(terms.targetPence)+' · item price excluding delivery'}]:[];
 return {baseline:JSON.stringify(latest),changes,latest:[entry],suppressPending:!q.available||q.pence>terms.targetPence};
}
