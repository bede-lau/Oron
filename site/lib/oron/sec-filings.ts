import {db} from './store';
import {readBounded} from './public-page-watch';
import type {PublisherFeedItem,PublisherFeedSnapshot} from './publisher-feed';

const issuers={
  AAPL:{name:'Apple',cik:'0000320193'},MSFT:{name:'Microsoft',cik:'0000789019'},
} as const;
export type SecIssuer=keyof typeof issuers;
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
export const secIssuerPage=(issuer:SecIssuer)=>'https://www.sec.gov/edgar/browse/?CIK='+issuers[issuer].cik+'&owner=exclude';
export const secContactReady=(email:unknown):email is string=>typeof email==='string'&&email.length<=180&&/^[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email);
const admissionKey='provider:sec-filings:admission';
type DispatchGuard={sql:string;bindings:(string|null)[];stillEnrolled:()=>boolean};
async function admitSecRead(guard?:DispatchGuard){
  // One durable gate across student lookups, owner chat and watches. Four starts per
  // UTC second allow at most eight in a rolling second straddling two buckets.
  // Redeem only within the reserved second, immediately before dispatch.
  const now=Date.now(),second=Math.floor(now/1000);
  const row=JSON.stringify({second,count:1,blockedUntil:0});
  const result=await db().prepare(`INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1${guard?.sql??''} ON CONFLICT(key) DO UPDATE SET
    value=json_set(keys.value,'$.second',?,'$.count',CASE WHEN json_extract(keys.value,'$.second')=? THEN json_extract(keys.value,'$.count')+1 ELSE 1 END),updated_at=excluded.updated_at
    WHERE json_extract(keys.value,'$.blockedUntil')<=? AND (json_extract(keys.value,'$.second')<? OR (json_extract(keys.value,'$.second')=? AND json_extract(keys.value,'$.count')<4))`)
    .bind(admissionKey,row,now,...(guard?.bindings??[]),second,second,now,second,second).run();
  if(!result.meta.changes)throw new Error('The SEC filing reader is temporarily busy.');
  return second;
}
async function deferSecReads(response:Response){
  const now=Date.now(),retry=response.headers.get('Retry-After')?.trim()??'';
  const deadline=/^\d+$/.test(retry)?now+Number(retry)*1000:Date.parse(retry);
  const until=Math.max(now+60_000,Number.isSafeInteger(deadline)?deadline:0);
  await db().prepare("UPDATE keys SET value=json_set(value,'$.blockedUntil',max(json_extract(value,'$.blockedUntil'),?)),updated_at=? WHERE key=?").bind(until,now,admissionKey).run();
}
type FilingItem=PublisherFeedItem&{form:string;publishedAt:string};
type FilingsSnapshot=Omit<PublisherFeedSnapshot,'items'>&{items:FilingItem[]};
type FilingData={cik?:number|string;tickers?:unknown;name?:string;filings?:{recent?:Record<string,unknown>}};

export async function readFilings(id:SecFeedId,email:string|undefined,fetcher?:typeof fetch,now=Date.now(),guard?:DispatchGuard):Promise<FilingsSnapshot> {
  if(!secContactReady(email))
    throw new Error('SEC filings require a configured operator contact for EDGAR fair access.');
  const ticker=tickerFor(id);
  const issuer=issuers[ticker];
  const feedUrl=filingUrl(id);
  if(!fetcher){
    const ticket=await admitSecRead(guard);
    if(ticket!==Math.floor(Date.now()/1000)||(guard&&!guard.stillEnrolled()))throw new Error('The SEC filing admission expired.');
  }
  const response=await (fetcher??fetch)(feedUrl,{credentials:'omit',headers:{Accept:'application/json','User-Agent':'Oron filing reader '+email},redirect:'error',signal:AbortSignal.timeout(10_000)});
  if(!response.ok || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')) {
    await response.body?.cancel();
    if(!fetcher&&!response.ok)await deferSecReads(response);
    throw new Error('The official SEC submissions feed is unavailable.');
  }
  const data=JSON.parse(await readBounded(response,2_000_000)) as FilingData;
  const recent=data.filings?.recent;
  if((typeof data.cik!=='string'&&typeof data.cik!=='number')||!/^\d{1,10}$/.test(String(data.cik))||String(data.cik).padStart(10,'0')!==issuer.cik || !Array.isArray(data.tickers)||!data.tickers.includes(ticker)||!recent)
    throw new Error('The SEC response does not identify the selected issuer.');
  const {form,acceptanceDateTime,accessionNumber}=recent;
  if(!Array.isArray(form)||!Array.isArray(acceptanceDateTime)||!Array.isArray(accessionNumber)||form.length!==acceptanceDateTime.length||form.length!==accessionNumber.length)
    throw new Error('The SEC returned incomplete filing metadata.');
  const items:FilingItem[]=[];
  const seen=new Set<string>();
  for(let i=0;i<form.length;i++) {
    const type=form[i];
    if(typeof type!=='string'||!type.trim()||type!==type.trim())throw new Error('The SEC returned invalid filing metadata.');
    if(!/^(?:8-K|10-K|10-Q)(?:\/A)?$/.test(type))continue;
    const accession=accessionNumber[i],accepted=acceptanceDateTime[i];
    if(typeof accession!=='string'||!/^\d{10}-\d{2}-\d{6}$/.test(accession)||seen.has(accession)||
       typeof accepted!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(accepted)||!Number.isFinite(Date.parse(accepted))||new Date(accepted).toISOString().slice(0,19)!==accepted.slice(0,19)||Date.parse(accepted)>now)
      throw new Error('The SEC returned an unverifiable filing date or accession number.');
    seen.add(accession);
    const path=String(Number(issuer.cik))+'/'+accession.replaceAll('-','')+'/'+accession+'-index.htm';
    items.push({id:accession,form:type,publishedAt:new Date(accepted).toISOString(),updatedAt:null,url:'https://www.sec.gov/Archives/edgar/data/'+path,
      title:issuer.name+' ('+ticker+') filed Form '+type,summary:'Accepted '+accepted,publisher:'U.S. Securities and Exchange Commission'});
  }
  items.sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)||b.id.localeCompare(a.id));
  return {feedId:id,feedUrl,feedTitle:issuer.name+' ('+ticker+') SEC filings',checkedAt:now,items:items.slice(0,50),coverage:'Latest 50 current, quarterly and annual reports including amendments from the official SEC submissions feed. An issuer may have no new material filings between checks.'};
}
