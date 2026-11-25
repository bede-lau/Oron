import {readBounded} from './public-page-watch';
import type {PublisherFeedItem,PublisherFeedSnapshot} from './publisher-feed';

const issuers={
  AAPL:{name:'Apple',cik:'0000320193'},MSFT:{name:'Microsoft',cik:'0000789019'},
} as const;
export type SecFeedId='sec:AAPL'|'sec:MSFT';
export function isSecId(id:unknown):id is SecFeedId { return id==='sec:AAPL'||id==='sec:MSFT'; }
const tickerFor=(id:SecFeedId)=>id==='sec:AAPL'?'AAPL':'MSFT';
export function filingLabel(id:SecFeedId) {
  const ticker=tickerFor(id);
  return issuers[ticker].name+' ('+ticker+') SEC filings on forms 8-K, 10-Q and 10-K, including amendments';
}
export function filingWatchRequest(query:string):SecFeedId|null {
  const match=/^(Apple|AAPL|Microsoft|MSFT) (?:SEC |company )?filings$/i.exec(query);
  if(!match)return null;
  return /^(?:Apple|AAPL)$/i.test(match[1])?'sec:AAPL':'sec:MSFT';
}
export function filingUrl(id:SecFeedId) {
  return 'https://data.sec.gov/submissions/CIK'+issuers[tickerFor(id)].cik+'.json';
}
type FilingData={cik?:number|string;tickers?:unknown;name?:string;filings?:{recent?:Record<string,unknown>}};

export async function readFilings(id:SecFeedId,email:string|undefined,fetcher=fetch,now=Date.now()):Promise<PublisherFeedSnapshot> {
  if(!email || email.length>180 || !/^[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email))
    throw new Error('SEC filings require a configured operator contact for EDGAR fair access.');
  const ticker=tickerFor(id);
  const issuer=issuers[ticker];
  const feedUrl=filingUrl(id);
  const response=await fetcher(feedUrl,{headers:{Accept:'application/json','User-Agent':'Oron filing reader '+email},redirect:'error',signal:AbortSignal.timeout(10_000)});
  if(!response.ok || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')) {
    await response.body?.cancel();
    throw new Error('The official SEC submissions feed is unavailable.');
  }
  const data=JSON.parse(await readBounded(response,2_000_000)) as FilingData;
  const recent=data.filings?.recent;
  if(String(data.cik).padStart(10,'0')!==issuer.cik || !Array.isArray(data.tickers)||!data.tickers.includes(ticker)||!recent)
    throw new Error('The SEC response does not identify the selected issuer.');
  const {form,acceptanceDateTime,accessionNumber}=recent;
  if(!Array.isArray(form)||!Array.isArray(acceptanceDateTime)||!Array.isArray(accessionNumber)||form.length!==acceptanceDateTime.length||form.length!==accessionNumber.length)
    throw new Error('The SEC returned incomplete filing metadata.');
  const items:PublisherFeedItem[]=[];
  const seen=new Set<string>();
  for(let i=0;i<Math.min(form.length,1000)&&items.length<50;i++) {
    const type=form[i];
    if(typeof type!=='string'||!/^(?:8-K|10-K|10-Q)(?:\/A)?$/.test(type))continue;
    const accession=accessionNumber[i],accepted=acceptanceDateTime[i];
    if(typeof accession!=='string'||!/^\d{10}-\d{2}-\d{6}$/.test(accession)||seen.has(accession)||
       typeof accepted!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(accepted)||!Number.isFinite(Date.parse(accepted))||Date.parse(accepted)>now)
      throw new Error('The SEC returned an unverifiable filing date or accession number.');
    seen.add(accession);
    const path=String(Number(issuer.cik))+'/'+accession.replaceAll('-','')+'/'+accession+'-index.htm';
    items.push({id:accession,publishedAt:new Date(accepted).toISOString(),updatedAt:null,url:'https://www.sec.gov/Archives/edgar/data/'+path,
      title:issuer.name+' ('+ticker+') filed Form '+type,summary:'Accepted '+accepted,publisher:'U.S. Securities and Exchange Commission'});
  }
  return {feedId:id,feedUrl,feedTitle:issuer.name+' ('+ticker+') SEC filings',checkedAt:now,items,coverage:'Latest 50 current, quarterly and annual reports including amendments from the official SEC submissions feed. An issuer may have no new material filings between checks.'};
}
