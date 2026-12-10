import {hoopsfixVariantUrl,readHoopsfixVariant,reviewHoopsfixVariant} from './hoopsfix-price-source';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {readSwishVariant,swishVariantUrl,ukShoeSize,verifiedTerms,type PriceTerms as SwishTerms} from './retail-variants';

type SwishPriceTerms=SwishTerms&{merchant?:undefined;variantId?:undefined};
type HoopsfixPriceTerms=SwishTerms&{merchant:'hoopsfix';variantId:string};
export type PriceTerms=SwishPriceTerms|HoopsfixPriceTerms;
type Quote={pence:number;title:string;productId:string;available:boolean;observed:number};
type Merchant='swish'|'hoopsfix';

export const gbp=(pence:number)=>'£'+(pence/100).toFixed(2);
export const priceCoverage='Item price in GBP, excluding delivery. An alert needs a fresh in-stock price drop from above the target to at or below it. The first in-stock check after a stock gap starts a new baseline.';
const garmentSize=/^(?:S|M|L|XL|XXL)$/;
const id=(value:unknown)=>typeof value==='string'&&/^[1-9]\d{0,15}$/.test(value)&&Number.isSafeInteger(Number(value));
const protectedTitle=(title:string)=>/https?:\/\/|www\.|@|\b[a-z\d-]+\.[a-z]{2,}\b/i.test(title);
export const priceVariantUrl=(value:unknown)=>swishVariantUrl(value)??hoopsfixVariantUrl(value);
export const priceMerchantName=(url:string)=>hoopsfixVariantUrl(url)?'Hoopsfix UK':'SwiSh Basketball UK';
export function priceSizeMatches(url:string,size:unknown):size is string{
 if(typeof size!=='string')return false;
 return hoopsfixVariantUrl(url)?garmentSize.test(size)&&new URL(url).searchParams.get('attribute_pa_size')===size.toLowerCase():!!swishVariantUrl(url)&&ukShoeSize(size);
}
const priceLabel=(terms:PriceTerms,title=terms.title)=>title+' · '+(terms.merchant==='hoopsfix'?'UK size ':'UK ')+terms.size;
export const priceDescription=(t:PriceTerms)=>priceLabel(t)+' · at or below '+gbp(t.targetPence)+' GBP';

export function verifiedPriceTerms(url:string,terms:PriceTerms|undefined):terms is PriceTerms{
 if(!terms||!priceSizeMatches(url,terms.size))return false;
 if(!hoopsfixVariantUrl(url))return terms.merchant===undefined&&terms.variantId===undefined&&verifiedTerms(terms);
 return terms.merchant==='hoopsfix'&&id(terms.productId)&&id(terms.variantId)&&terms.variantId!==terms.productId&&
  Number.isSafeInteger(terms.targetPence)&&terms.targetPence>0&&terms.targetPence<=9999999&&
  typeof terms.title==='string'&&terms.title.trim().length>0&&terms.title.length<=170&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(terms.title)&&!protectedTitle(terms.title);
}

async function readRetail<T>(scope:string,merchant:Merchant,read:(fetcher:typeof fetch)=>Promise<T>):Promise<T>{
 const key='provider:'+merchant,lease=await claimMonitorFetch(key,Date.now(),30000);
 if(!lease)throw Error('Retailer busy.');
 try{
  return await read(async(input,init)=>{
   if(!await reserveMonitorRead('publisher',Date.now(),scope))throw Error('Retailer allowance reached.');
   return fetch(input,init);
  });
 }finally{await releaseMonitorFetch(key,lease);}
}

export async function reviewStudentPrice(scope:string,url:string,size:string,targetPence:number,now:number){
 const merchant=hoopsfixVariantUrl(url)?'hoopsfix':'swish';
 const {terms,quote}=await readRetail<{terms:PriceTerms;quote:Quote}>(scope,merchant,async fetcher=>{
  if(merchant==='hoopsfix'){
   const quote=await reviewHoopsfixVariant(url,size,fetcher,now);
   return {terms:{merchant,size,targetPence,productId:quote.productId,variantId:quote.variantId,title:quote.title},quote};
  }
  const quote=await readSwishVariant(url,size,fetcher,now);
  return {terms:{size,targetPence,productId:quote.productId,title:quote.title},quote};
 });
 if(!verifiedPriceTerms(url,terms)||protectedTitle(quote.title))throw Error('Invalid retailer terms.');
 return {terms,quote};
}
type Baseline={available:boolean;observed:number;pence:number|null;pricedAt:number|null};
export async function observeStudentPrice(scope:string,url:string,terms:PriceTerms|undefined,raw:string|null,now:number){
 if(!verifiedPriceTerms(url,terms))throw Error('Missing price condition.');
 const q=terms.merchant==='hoopsfix'
  ?await readRetail(scope,'hoopsfix',fetcher=>readHoopsfixVariant(url,terms.size,terms,fetcher,now))
  :await readRetail(scope,'swish',fetcher=>readSwishVariant(url,terms.size,fetcher,now));
 if(q.productId!==terms.productId||protectedTitle(q.title))throw Error('Merchant product identity changed.');
 const prev:Baseline|null=raw?JSON.parse(raw):null;
 if(prev&&(q.observed<prev.observed||q.observed===prev.observed&&(q.available!==prev.available||(q.available&&q.pence!==prev.pence))))throw Error('Retailer observation predates the previous check.');
 const latest:Baseline={available:q.available,observed:q.observed,pence:q.available?q.pence:prev?.pence??null,pricedAt:q.available?q.observed:prev?.pricedAt??null};
 const label=priceLabel(terms,q.title);
 const text=q.available?label+' · '+gbp(q.pence)+' GBP in stock':label+' · unavailable'+(latest.pence===null?'':' · last in-stock price '+gbp(latest.pence)+' GBP at '+new Date(latest.pricedAt!).toISOString().slice(0,16).replace('T',' ')+' UTC');
 const entry={kind:'Observed' as const,id:url,url,title:text,observed:q.observed};
 const crossed=q.available&&prev?.available&&prev.pence!==null&&prev.pence>terms.targetPence&&q.pence<=terms.targetPence;
 const changes=crossed?[{...entry,id:url+'@'+q.observed,title:label+' dropped from '+gbp(prev.pence!)+' to '+gbp(q.pence)+' GBP · target '+gbp(terms.targetPence)+' · item price excluding delivery'}]:[];
 return {baseline:JSON.stringify(latest),changes,latest:[entry],suppressPending:!q.available||q.pence>terms.targetPence};
}
