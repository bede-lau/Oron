import {isSecId,filingLabel} from './sec-filings';
import {readBounded} from './public-page-watch';
import type {PublisherFeedItem, PublisherFeedSnapshot} from './publisher-feed';

export type QuoteCurrency = 'USD' | 'GBP';
export type FxFeedId = `ecb:fx:${string}`;
type Direction = 'above' | 'below';
const dayMs = 86_400_000;
const series = (currency:QuoteCurrency) => 'EXR.D.'+currency+'.EUR.SP00.A';
export const fxSourceUrl = (currency:QuoteCurrency) => 'https://data.ecb.europa.eu/data/datasets/EXR/'+series(currency);
export const ecbNewsId = 'ecb:news';
const rateId = /^ecb:fx:(USD|GBP):(above|below):((?:0|[1-9]\d{0,2})(?:\.\d{1,6})?)$/;
const localCalendar = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});

export function isFxId(input:unknown):input is FxFeedId {
  return typeof input==='string' && rateId.test(input) && Number(input.split(':')[4])>0;
}
export function fxTerms(id:FxFeedId) {
  const fields=rateId.exec(id);
  if (!fields || Number(fields[3])<=0) throw new Error('Choose a positive reference rate for EUR/USD or EUR/GBP.');
  return {currency:fields[1] as QuoteCurrency,direction:fields[2] as Direction,threshold:Number(fields[3])};
}
export function marketWatchRequest(query:string) {
  if (/^(?:ECB|European Central Bank) (?:market |press )?(?:news|releases)$/i.test(query)) return ecbNewsId;
  const hit=/^EUR\s*\/\s*(USD|GBP)(?: (?:ECB )?reference rate)?(?: (?:goes|rises|falls|drops|moves))? (above|below) ((?:0|[1-9]\d{0,2})(?:\.\d{1,6})?)(?: (USD|GBP))?$/i.exec(query);
  if (hit && (!hit[4] || hit[4].toUpperCase()===hit[1].toUpperCase())) {
    const id='ecb:fx:'+hit[1].toUpperCase()+':'+hit[2].toLowerCase()+':'+hit[3];
    if(isFxId(id))return id;
  }
  if (/^(?:AAPL|Apple|MSFT|Microsoft) (?:share |stock )?(?:price |shares? )?(?:(?:rises?|falls?|drops?|goes?) )?(?:above|below|under|over)\b/i.test(query)) throw new Error('Equity price alerts need a verified share-quote source. This watch supports ECB EUR/USD and EUR/GBP reference rates, or Apple and Microsoft SEC filings.');
  if (/^EUR\s*\/\s*(?:USD|GBP)\b/i.test(query)) throw new Error('Choose above or below and a positive rate in the quoted currency, for example EUR/USD above 1.10 USD.');
  return null;
}
export function marketLabel(id:unknown) {
  if (isSecId(id)) return filingLabel(id);
  if (id===ecbNewsId) return 'European Central Bank press releases, speeches and interviews';
  if (!isFxId(id)) return null;
  const {currency,direction,threshold}=fxTerms(id);
  return 'the ECB EUR/'+currency+' daily reference rate crossing '+direction+' '+threshold+' '+currency+' per EUR';
}
export function marketLookup(message:string) {
  const match=/^(?:(?:what is|what’s|what's|show me|show|check|get) (?:the )?(?:latest |current )?)?(?:ECB )?EUR\s*\/\s*(USD|GBP)(?: (?:ECB )?(?:reference |exchange )?rate)?[?.!]?$/i.exec(message.trim());
  return match?.[1].toUpperCase() as QuoteCurrency|undefined;
}

// TARGET closes on weekends, New Year, Good Friday, Easter Monday, May Day and Christmas/Boxing Day.
function easterSunday(year:number) {
  const a=year%19, b=Math.floor(year/100), c=year%100;
  const h=(19*a+b-Math.floor(b/4)-Math.floor((b-Math.floor((b+8)/25)+1)/3)+15)%30;
  const l=(32+2*(b%4)+2*Math.floor(c/4)-h-c%4)%7;
  const n=h+l-7*Math.floor((a+11*h+22*l)/451)+114;
  return Date.UTC(year,Math.floor(n/31)-1,n%31+1);
}
function publicationDay(timestamp:number) {
  const date=new Date(timestamp);
  const weekday=date.getUTCDay();
  const monthDay=date.toISOString().slice(5,10);
  const easter=easterSunday(date.getUTCFullYear());
  return weekday!==0 && weekday!==6 && !['01-01','05-01','12-25','12-26'].includes(monthDay)
    && timestamp!==easter-2*dayMs && timestamp!==easter+dayMs;
}
function publicationWindow(now:number) {
  const parts=Object.fromEntries(localCalendar.formatToParts(now).map(p=>[p.type,p.value]));
  const today=parts.year+'-'+parts.month+'-'+parts.day;
  const midnight=Date.parse(today+'T00:00:00Z');
  const open=publicationDay(midnight);
  const due=open && (Number(parts.hour)*60+Number(parts.minute)>=16*60+30);
  let expected=due?midnight:midnight-dayMs;
  while (!publicationDay(expected)) expected-=dayMs;
  return {today,open,expected:new Date(expected).toISOString().slice(0,10)};
}

export async function readFxRate(currency:QuoteCurrency, fetcher=fetch, now=Date.now()) {
  const path='https://data-api.ecb.europa.eu/service/data/EXR/D.'+currency+'.EUR.SP00.A?lastNObservations=1&format=csvdata';
  const response=await fetcher(path,{headers:{Accept:'text/csv'},redirect:'manual',signal:AbortSignal.timeout(10_000)});
  if(response.status>=300&&response.status<400){await response.body?.cancel();throw new Error('ECB returned a redirect.');}
  if (!response.ok || !/^(?:text\/csv|application\/vnd\.sdmx\.data\+csv|application\/csv)(?:;|$)/i.test(response.headers.get('content-type')||'')) {
    await response.body?.cancel();
    throw new Error('The ECB reference series is unavailable. Try a later check.');
  }
  const lines=(await readBounded(response,24_000)).trim().split(/\r?\n/);
  // The first nine SDMX columns are plain series dimensions, observation date, value and status.
  const prefix='KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS';
  if(lines.length!==2 || (lines[0]!==prefix && !lines[0].startsWith(prefix+',')))throw new Error('The ECB returned an unsupported reference series.');
  const [key,freq,quote,base,type,suffix,asOf,value,status]=lines[1].split(',',9);
  const timestamp=Date.parse(asOf+'T00:00:00Z');
  const window=publicationWindow(now);
  if(key!==series(currency)||freq!=='D'||quote!==currency||base!=='EUR'||type!=='SP00'||suffix!=='A'||status!=='A'||
     !/^\d{4}-\d{2}-\d{2}$/.test(asOf)||!Number.isFinite(timestamp)||new Date(timestamp).toISOString().slice(0,10)!==asOf||
     !publicationDay(timestamp)||asOf>window.today||!/^\d{1,3}(?:\.\d{1,8})?$/.test(value)||Number(value)<=0)
    throw new Error('The ECB did not return a verified observation for EUR/'+currency+'.');
  const stale=asOf<window.expected;
  const state=stale?'Stale reference rate. The expected observation is missing.':!window.open?
    'The TARGET publication calendar is closed today.':asOf===window.today?'The ECB has published today’s reference rate.':'The next working-day publication is pending.';
  return {currency,asOf,value,stale,state,source:fxSourceUrl(currency),checkedAt:now};
}

export async function fxSnapshot(id:FxFeedId,fetcher=fetch):Promise<PublisherFeedSnapshot> {
  const {currency,direction,threshold}=fxTerms(id);
  const rate=await readFxRate(currency,fetcher);
  if(rate.stale) throw new Error('The ECB rate as of '+rate.asOf+' is stale. Threshold checks will resume on a fresh observation.');
  const hit=direction==='above'?Number(rate.value)>threshold:Number(rate.value)<threshold;
  const pair='EUR/'+currency;
  const summary=rate.state+' Daily ECB reference rate for information; trading prices vary.';
  const observation:PublisherFeedItem={id:'fx:'+rate.asOf+':'+(hit?'hit':'clear')+':'+rate.value,
    title:pair+' reference rate '+rate.value+' '+currency+' per EUR · as of '+rate.asOf+' · threshold '+direction+' '+threshold,
    summary,url:rate.source,publishedAt:null,updatedAt:null,publisher:'European Central Bank'};
  return {feedId:id,feedTitle:pair+' '+direction+' '+threshold+' '+currency+' per EUR',feedUrl:rate.source,checkedAt:rate.checkedAt,items:[observation],coverage:summary};
}
export function evaluateFx(previous:Set<string>, items:PublisherFeedItem[]) {
  const before=[...previous].at(-1);
  const current=items[0];
  const old=before?.split(':');
  const next=current?.id.split(':');
  if(!next || old && old[1]>next[1])return {baseline:[...previous],fresh:[]};
  return {baseline:[current.id],fresh:old?.[2]==='clear' && next[2]==='hit'?[current]:[]};
}
