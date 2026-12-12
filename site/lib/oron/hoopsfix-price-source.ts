import {readBounded} from './public-page-watch';
import {retailClothingCategory,retailClothingSize,safeRetailProductName} from './retail-variants';

const origin='https://hoopsfix.store';
const products=origin+'/wp-json/wc/store/v1/products';
const maxAgeMs=5*60_000;
const maxFutureMs=60_000;
const slugPattern='[a-z0-9](?:[a-z0-9-]{0,178}[a-z0-9])?';
const sizePattern='s|m|l|xl|xxl';
const watchUrlPattern=new RegExp('^https://hoopsfix\\.store/product/('+slugPattern+')/\\?attribute_pa_size=('+sizePattern+')$');

export type HoopsfixVariantIdentity={productId:string;variantId:string};
export type HoopsfixPriceObservation=HoopsfixVariantIdentity&{title:string;available:boolean;pence:number;observed:number};
type Data=Record<string,unknown>;
const object=(value:unknown):Data=>value&&typeof value==='object'&&!Array.isArray(value)?value as Data:{};
const rows=(value:unknown):Data[]=>Array.isArray(value)?value.map(object):[];

function idString(value:unknown):string|null{
 if(typeof value==='number'&&Number.isSafeInteger(value)&&value>0)return String(value);
 if(typeof value==='string'&&/^[1-9]\d*$/.test(value)&&Number.isSafeInteger(Number(value))&&String(Number(value))===value)return value;
 return null;
}
function inputId(value:unknown):value is string{return typeof value==='string'&&idString(value)===value;}
function exactSize(value:unknown):string|null{return retailClothingSize(value);}
function selectedSize(parent:Data,size:string){
 const matches=rows(parent.variations).filter(variation=>{
  const attributes=rows(variation.attributes);
  return attributes.length===1&&attributes[0].name==='Size'&&exactSize(attributes[0].value)===size;
 });
 if(matches.length!==1)return null;
 return idString(matches[0].id);
}
function checkedUrl(value:unknown){
 if(typeof value!=='string')return null;
 const match=watchUrlPattern.exec(value);
 return match&&exactSize(match[2])?{url:value,slug:match[1],urlSize:exactSize(match[2])!}:null;
}
export function hoopsfixVariantUrl(value:unknown):string|null{return checkedUrl(value)?.url??null;}

async function publicJson(url:string,fetcher:typeof fetch,now:number,maxBytes:number){
 const response=await fetcher(url,{method:'GET',headers:{Accept:'application/json','User-Agent':'Oron price monitor (+https://github.com/bede-lau/Oron)'},credentials:'omit',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(8500)});
 if(response.redirected||response.status>=300&&response.status<400||!response.ok||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')){
  await response.body?.cancel();throw Error('Hoopsfix could not verify a fresh public variant.');
 }
 const date=Date.parse(response.headers.get('date')||''),age=response.headers.get('age')??'0';
 if(!Number.isFinite(date)||date>now+maxFutureMs||!/^\d{1,5}$/.test(age)||Math.max(now-date,Number(age)*1000)>maxAgeMs){
  await response.body?.cancel();throw Error('Hoopsfix returned a stale or invalid observation.');
 }
 let body:string;
 try{body=await readBounded(response,maxBytes);}catch{throw Error('Hoopsfix returned an unreadable public response.');}
 let value:unknown;
 try{value=JSON.parse(body);}catch{throw Error('Hoopsfix returned invalid public JSON.');}
 return {value,observed:Math.min(date,now-Number(age)*1000)};
}

function verifiedPrice(child:Data,url:string,size:string,identity:HoopsfixVariantIdentity,expectedTitle?:string):HoopsfixPriceObservation{
 const childId=idString(child.id),parentId=idString(child.parent),price=object(child.prices);
 const title=child.name,variant=child.variation;
 const normalizedVariation=typeof variant==='string'?variant.replace(/^Size:\s*/,''):null;
 if(childId!==identity.variantId||parentId!==identity.productId||child.type!=='variation'||child.permalink!==url||
    child.is_password_protected!==false||!safeRetailProductName(title)||expectedTitle!==undefined&&title!==expectedTitle||exactSize(normalizedVariation)!==size||
    typeof child.is_in_stock!=='boolean'||typeof child.is_purchasable!=='boolean'||typeof child.is_on_backorder!=='boolean'||
    price.currency_code!=='GBP'||price.currency_minor_unit!==2||typeof price.price!=='string'||!/^\d{1,7}$/.test(price.price)||
    !Number.isSafeInteger(Number(price.price))||Number(price.price)<=0)
  throw Error('Hoopsfix changed the reviewed product, size, availability or price. Review the variant again.');
 return {productId:identity.productId,variantId:identity.variantId,title,available:child.is_in_stock&&child.is_purchasable&&!child.is_on_backorder,pence:Number(price.price),observed:0};
}

function canonicalRequest(url:string,size:string){
 const parsed=checkedUrl(url),canonical=exactSize(size);
 if(!parsed||!canonical||parsed.urlSize!==canonical)throw Error('Choose an exact public Hoopsfix variant URL and clothing size.');
 return {...parsed,size:canonical};
}

export async function reviewHoopsfixVariant(url:string,size:string,fetcher:typeof fetch,now:number):Promise<HoopsfixPriceObservation>{
 const request=canonicalRequest(url,size),parentUrl=new URL(products);
 parentUrl.searchParams.set('slug',request.slug);parentUrl.searchParams.set('per_page','2');
 const parentResponse=await publicJson(parentUrl.href,fetcher,now,1_200_000);
 if(!Array.isArray(parentResponse.value)||parentResponse.value.length!==1)throw Error('Hoopsfix could not verify one exact public product.');
 const parent=object(parentResponse.value[0]),productId=idString(parent.id),category=retailClothingCategory(parent.categories);
 if(!productId||parent.slug!==request.slug||parent.permalink!==origin+'/product/'+request.slug+'/'||parent.type!=='variable'||
    parent.is_password_protected!==false||parent.status!==undefined&&parent.status!=='publish'||!safeRetailProductName(parent.name)||!category)
  throw Error('Hoopsfix could not verify the exact published product and category.');
 const variantId=selectedSize(parent,request.size);
 if(!variantId)throw Error('Hoopsfix could not verify one exact variant for this size.');
 const identity={productId,variantId};
 const childResponse=await publicJson(products+'/'+variantId,fetcher,now,200_000);
 const observation=verifiedPrice(object(childResponse.value),request.url,request.size,identity,parent.name);
 return {...observation,observed:Math.min(parentResponse.observed,childResponse.observed)};
}

export async function readHoopsfixVariant(url:string,size:string,identity:HoopsfixVariantIdentity,fetcher:typeof fetch,now:number):Promise<HoopsfixPriceObservation>{
 const request=canonicalRequest(url,size);
 if(!identity||!inputId(identity.productId)||!inputId(identity.variantId))throw Error('The saved Hoopsfix product identity is invalid. Review the variant again.');
 const childResponse=await publicJson(products+'/'+identity.variantId,fetcher,now,200_000);
 const observation=verifiedPrice(object(childResponse.value),request.url,request.size,identity);
 return {...observation,observed:childResponse.observed};
}
