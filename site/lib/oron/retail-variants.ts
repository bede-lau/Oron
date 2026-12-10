import type {AssistantReply} from './format';
import {readBounded} from './public-page-watch';

const swish='https://swishbasketball.co.uk';
const hoops='https://hoopsfix.store';
const api='/wp-json/wc/store/v1/products';
const categories={shorts:{id:33,slug:'basketball-shorts'},'t-shirt':{id:14,slug:'t-shirts'},hoodie:{id:62,slug:'hoodies'}} as const;
type Product='shoes'|keyof typeof categories;
type Request={product:Product;uk:boolean;size:string;maxPence:number;inclusive:boolean;brand:string;delivery:boolean};
type Choice={title:string;size:string;pence:number;link:string};
type Data=Record<string,unknown>;
type Result={reply:AssistantReply;status:'evidence_ready'|'needs_input'|'incomplete';pending?:string};
const object=(v:unknown):Data=>v && typeof v==='object'&&!Array.isArray(v)?v as Data:{};
const rows=(v:unknown):Data[]=>Array.isArray(v)?v.map(object):[];
const safeName=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=170&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v);
const asPence=(v:unknown)=>{
  if(typeof v!=='string'||!/^\d{1,5}(?:\.\d{1,2})?$/.test(v))return null;
  const [major,minor='']=v.split('.');
  return Number(major)*100+Number(minor.padEnd(2,'0'));
};
const cap=(pence:number,r:Request)=>pence>0&&(r.inclusive?pence<=r.maxPence:pence<r.maxPence);
const garmentSizes:Record<string,string>={s:'S',small:'S',m:'M',medium:'M',l:'L',large:'L',xl:'XL',xxl:'XXL'};
export type RetailClothingCategory='shorts'|'t-shirt'|'hoodie';
export function retailClothingSize(value:unknown):string|null{
 if(typeof value!=='string')return null;
 const key=value.toLowerCase();return Object.hasOwn(garmentSizes,key)?garmentSizes[key]:null;
}
export function retailClothingCategory(value:unknown):RetailClothingCategory|null{
 const matches=rows(value).flatMap(row=>Object.entries(categories).filter(([,category])=>row.id===category.id&&row.slug===category.slug).map(([name])=>name as RetailClothingCategory));
 return matches.length===1?matches[0]:null;
}
export function safeRetailProductName(value:unknown):value is string{return safeName(value);}
const cash=(pence:number)=>'£'+(pence/100).toFixed(2);
const answer=(summary:string,status:Result['status'],pending?:string):Result=>({reply:{summary,sections:[],sources:[],followUp:null},status,...(pending?{pending}:{})});

function parse(message:string,pending?:string):Request|Result|null {
  let text=message.trim().toLowerCase().replace(/[’]/g,"'").replace(/[.!?]$/,'');
  const intro=/^(?:(?:please |can you |could you )*)(?:find|show|check|compare|look for)(?: me)?\s+/;
  if(intro.test(text))text=text.replace(intro,'');
  else if(pending && pending.length<300 && /^(?:uk\b|(?:in )?size\b|under\b|below\b|up to\b|at most\b|in the uk\b)/.test(text))text=pending+' '+text;
  else return null;
  if(text.length>350)return null;
  const category=/\bbasketball\s+(shoes?|trainers?|shorts|t-shirts?|hoodies?)\b/.exec(text);
  if(!category)return null;
  const product:Product=/^(shoe|trainer)/.test(category[1])?'shoes':category[1]==='shorts'?'shorts':category[1].startsWith('hoodie')?'hoodie':'t-shirt';
  const uk=/\b(?:uk|united kingdom)\b/.test(text);
  const size=product==='shoes'?/\buk\s*(?:shoe )?(?:size\s*)?(\d{1,2}(?:\.5)?)\b/.exec(text)||/\bsize\s+(\d{1,2}(?:\.5)?)\s*uk\b/.exec(text):
    /\b(?:uk\s+)?size\s+(xxl|xl|small|medium|large|s|m|l)\b/.exec(text);
  const budget=/\b(under|below|less than|up to|at most|no more than)\s*£\s*(\d{1,4}(?:\.\d{1,2})?)(?![\d.])/.exec(text);
  const brand=/\b(nike|jordan|adidas|puma|under armour|hoopsfix)\b/.exec(text);
  const delivery=/\b(?:including (?:shipping|delivery)|delivered(?: by (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today))?|by (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today))\b/;
  let remaining=text;
  for(const match of [category,size,budget,brand]) if(match)remaining=remaining.replace(match[0],' ');
  remaining=remaining.replace(delivery,' ').replace(/\b(?:the united kingdom|united kingdom|uk|in stock|in|the|a pair of|a|for|from|retailers?|please)\b/g,' ').replace(/[,;\s]+/g,' ').trim();
  if(remaining)return answer('I can check a basketball shoe in a UK shoe size, or basketball shorts, a T-shirt or a hoodie in a clothing size. I could not verify the extra requirement “'+remaining.slice(0,80)+'” with this catalogue.','needs_input');
  if(!uk||!size||!budget||!asPence(budget[2]))return answer('Please include the UK region, '+(product==='shoes'?'a UK shoe size':'a clothing size such as XL')+' and a pound budget. For example, “'+(product==='shoes'?'UK 9 under £80':'UK size XL under £35')+'”.','needs_input',text);
  return {product,uk,size:product==='shoes'?size[1]:garmentSizes[size[1]],brand:brand?.[1]||'',maxPence:asPence(budget[2])!,inclusive:['at most','up to','no more than'].includes(budget[1]),delivery:delivery.test(text)};
}

async function json(url:string,fetcher:typeof fetch,body?:string):Promise<unknown>{
  const response=await fetcher(url,{method:body?'POST':'GET',...(body?{body}:{}),headers:{Accept:'application/json','User-Agent':'Oron product lookup (+https://github.com/bede-lau/Oron)',...(body?{'Content-Type':'application/json'}:{})},redirect:'manual',signal:AbortSignal.timeout(8500)});
  if(!response.ok||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();throw new Error('Store catalogue unavailable.');}
  return JSON.parse(await readBounded(response,1_200_000));
}

export function swishVariantUrl(value:unknown):string|null {
  return typeof value==='string'&&/^https:\/\/swishbasketball\.co\.uk\/products\/[a-z0-9-]{1,180}\?variant=[1-9]\d{0,19}$/.test(value)?value:null;
}
export function priceTarget(value:unknown){return typeof value==='string'?asPence(value):null;}
export type PriceTerms={size:string;targetPence:number;productId:string;title:string};
export const ukShoeSize=(v:unknown):v is string=>typeof v==='string'&&/^(?:[1-9]|1\d|20)(?:\.5)?$/.test(v);
export const verifiedTerms=(t:PriceTerms|undefined)=>!!t&&ukShoeSize(t.size)&&Number.isSafeInteger(t.targetPence)&&t.targetPence>0&&t.targetPence<=9999999&&
  /^gid:\/\/shopify\/Product\/[1-9]\d{0,19}$/.test(t.productId)&&safeName(t.title);
const variantQuery='query OronExactVariant($id:ID!) @inContext(country:GB) { localization { country { isoCode } } node(id:$id) { __typename ... on ProductVariant { id availableForSale currentlyNotInStock selectedOptions {name value} price {amount currencyCode} product {id title handle onlineStoreUrl productType} } } }';
export async function readSwishVariant(url:string,size:string,fetcher:typeof fetch,now:number){
  if(!swishVariantUrl(url)||!ukShoeSize(size))throw Error('Choose an exact SwiSh UK size and variant link.');
  const selected=new URL(url),id='gid://shopify/ProductVariant/'+selected.searchParams.get('variant');
  let observed=0;
  const data=object(await json(swish+'/api/2026-10/graphql.json',async(input,init)=>{
    const r=await fetcher(input,{...init,redirect:'manual',credentials:'omit',cache:'no-store'});
    const date=Date.parse(r.headers.get('date')||''),age=r.headers.get('age')??'0';
    if(!Number.isFinite(date)||date>now+60000||!/^\d{1,5}$/.test(age)||Math.max(now-date,Number(age)*1000)>300000){
      await r.body?.cancel();throw Error('The shop price is stale.');
    }
    observed=Math.min(date,now-Number(age)*1000);return r;
  },JSON.stringify({query:variantQuery,variables:{id}})));
  const root=object(data.data),v=object(root.node),product=object(v.product),options=rows(v.selectedOptions),price=object(v.price),pence=asPence(price.amount);
  const title=product.title,productId=product.id;
  if(data.errors||object(object(root.localization).country).isoCode!=='GB'||v.__typename!=='ProductVariant'||v.id!==id||
    product.onlineStoreUrl!==swish+selected.pathname||product.handle!==selected.pathname.slice(10)||typeof productId!=='string'||!/^gid:\/\/shopify\/Product\/[1-9]\d{0,19}$/.test(productId)||
    !safeName(title)||!/^footwear\s*-\s*mens$/i.test(String(product.productType))||!(/\bbasketball\b/i.test(title))||/\b(?:running|lifestyle|casual|retro)\b/i.test(title)||
    options.length!==1||options[0].name!=='UK Shoe Size'||options[0].value!==size||price.currencyCode!=='GBP'||pence===null||pence<=0||
    typeof v.availableForSale!=='boolean'||typeof v.currentlyNotInStock!=='boolean')throw Error('The shop could not verify this exact UK variant.');
  return {pence,title,productId,available:v.availableForSale&&!v.currentlyNotInStock,observed};
}

const shoeQuery=`query OronShoes($next:String) @inContext(country: GB) {
  localization { country { isoCode } }
  collection(handle:"mens-basketball-performance") {
    handle products(first:32,after:$next) { pageInfo { hasNextPage endCursor } nodes {
      title handle onlineStoreUrl productType variants(first:40) { nodes {
        id availableForSale currentlyNotInStock selectedOptions { name value } price { amount currencyCode }
      } }
    } }
  }
}`;

async function shoes(request:Request, fetcher:typeof fetch, maxPages=2) {
  const choices:Choice[]=[];
  let cursor:string|null=null;
  for(let page=0;page<maxPages;page++){
    const response=object(await json(swish+'/api/2026-10/graphql.json',fetcher,JSON.stringify({query:shoeQuery,variables:{next:cursor}})));
    const data=object(response.data),collection=object(data.collection),products=object(collection.products);
    if(response.errors||object(object(data.localization).country).isoCode!=='GB'||collection.handle!=='mens-basketball-performance'||!Array.isArray(products.nodes))throw new Error('Cannot verify UK footwear catalogue.');
    for(const product of rows(products.nodes)) {
      const name=product.title;
      if(!safeName(name)||!(/\bbasketball\b/i.test(name))||/\b(?:running|lifestyle|casual|retro)\b/i.test(name)||!/^footwear\s*-\s*mens$/i.test(String(product.productType))||
        request.brand&&!name.toLowerCase().includes(request.brand)||typeof product.handle!=='string'||!/^[-a-z0-9]{1,180}$/.test(product.handle))continue;
      const link=swish+'/products/'+product.handle;
      if(product.onlineStoreUrl!==link)continue;
      for(const variant of rows(object(product.variants).nodes)) {
        const options=rows(variant.selectedOptions),price=object(variant.price);
        const id=typeof variant.id==='string'?/^gid:\/\/shopify\/ProductVariant\/([1-9]\d{0,19})$/.exec(variant.id):null;
        const pence=asPence(price.amount);
        if(!id||options.length!==1||options[0].name!=='UK Shoe Size'||options[0].value!==request.size||variant.availableForSale!==true||variant.currentlyNotInStock!==false||price.currencyCode!=='GBP'||pence===null||!cap(pence,request))continue;
        choices.push({title:name.trim(),size:'UK '+request.size,pence,link:link+'?variant='+id[1]});
      }
    }
    const info=object(products.pageInfo);
    if(info.hasNextPage!==true||typeof info.endCursor!=='string'||info.endCursor.length>700||info.endCursor===cursor)break;
    cursor=info.endCursor;
  }
  return choices;
}

// A single bounded discovery page, with filtering kept local to the caller's worker.
export async function discoverSwishShoes(size:string,maxPence:number,inclusive:boolean,fetcher:typeof fetch){
 if(!ukShoeSize(size)||!Number.isSafeInteger(maxPence)||maxPence<1||maxPence>9999999)throw Error('Choose a UK shoe size and item budget.');
 const choices=await shoes({product:'shoes',uk:true,size,maxPence,inclusive,brand:'',delivery:false},fetcher,1);
 return [...new Map(choices.sort((a,b)=>a.pence-b.pence||a.title.localeCompare(b.title)).map(p=>[p.link,p])).values()].slice(0,2);
}

async function clothing(request:Request,fetcher:typeof fetch) {
  if(request.product==='shoes')throw new Error('Choose clothing.');
  const category=categories[request.product];
  const parents=await json(hoops+api+'?category='+category.id+'&per_page=8',fetcher);
  if(!Array.isArray(parents))throw new Error('Cannot verify clothing catalogue.');
  const choices:Choice[]=[];
  for(const parent of rows(parents).slice(0,8)){
    if(parent.type!=='variable'||!Number.isSafeInteger(parent.id)||!safeName(parent.name)||request.brand&&!parent.name.toLowerCase().includes(request.brand)||
      !rows(parent.categories).some(c=>c.id===category.id&&c.slug===category.slug)||typeof parent.slug!=='string'||!/^[-a-z0-9]{1,150}$/.test(parent.slug))continue;
    const link=hoops+'/product/'+parent.slug+'/';
    if(parent.permalink!==link)continue;
    const variations=rows(parent.variations).filter(v=>{const attrs=rows(v.attributes);return attrs.length===1&&attrs[0].name==='Size'&&typeof attrs[0].value==='string'&&garmentSizes[attrs[0].value.toLowerCase()]===request.size;});
    if(variations.length!==1||!Number.isSafeInteger(variations[0].id)||Number(variations[0].id)<1)continue;
    const selected=variations[0], sizeValue=String(rows(selected.attributes)[0].value);
    const child=object(await json(hoops+api+'/'+selected.id,fetcher)),price=object(child.prices);
    const variantUrl=link+'?attribute_pa_size='+encodeURIComponent(sizeValue);
    if(child.id!==selected.id||child.parent!==parent.id||child.type!=='variation'||child.name!==parent.name||
      child.permalink!==variantUrl||typeof child.variation!=='string'||garmentSizes[child.variation.replace(/^Size: /,'').toLowerCase()]!==request.size||
      child.is_in_stock!==true||child.is_purchasable!==true||child.is_on_backorder!==false||
      price.currency_code!=='GBP'||price.currency_minor_unit!==2||typeof price.price!=='string'||!/^\d{1,7}$/.test(price.price)||!cap(Number(price.price),request))continue;
    choices.push({title:parent.name,size:request.size,pence:Number(price.price),link:variantUrl});
  }
  return choices;
}

export function isRetailVariantTurn(message:string,pending?:string){
 return parse(message,pending)!==null;
}

export async function retailVariants(message:string,pending?:string,fetcher=fetch,now=Date.now(),reserve?:()=>Promise<boolean>):Promise<Result|null> {
  const request=parse(message,pending);
  if(!request||'reply' in request)return request;
  const footwear=request.product==='shoes';
  const source=footwear?'SwiSh Basketball’s UK men’s basketball-performance collection':'Hoopsfix’s UK '+request.product+' catalogue';
  try {
    if(reserve && !await reserve())return answer('The retail source is busy. Please retry shortly.','incomplete');
    const choices=await (footwear?shoes(request,fetcher):clothing(request,fetcher));
    const top=[...new Map(choices.sort((a,b)=>a.pence-b.pence||a.title.localeCompare(b.title)).map(p=>[p.link,p])).values()].slice(0,4);
    const timing=new Date(now).toISOString().slice(0,16).replace('T',' ')+' UTC';
    const scope='Checked '+source+' at '+timing+'. '+(footwear?'Up to 64 products and 40 sizes per product were checked.':'Up to eight products were checked.');
    if(!top.length)return answer('I found no verified, in-stock '+(footwear?'UK '+request.size:'size '+request.size)+' match '+(request.inclusive?'at or below ':'under ')+cash(request.maxPence)+'. '+scope,'incomplete');
    const summary=request.delivery?'These in-stock variants meet the item-price limit. Delivery cost and arrival remain unverified.':'These in-stock variants meet your size and item-price limit. Delivery cost and arrival are unverified.';
    return {status:request.delivery?'incomplete':'evidence_ready',reply:{summary,sections:[{title:'Available variants',items:top.map(p=>p.title+' · '+p.size+' · '+cash(p.pence)+' GBP')},{title:'Source',items:[scope]}],sources:top.map(p=>({title:p.title+' · '+p.size,url:p.link})),followUp:null}};
  } catch { return answer('The retailer could not verify UK stock and a GBP price for this variant. Please try again later.','incomplete'); }
}
