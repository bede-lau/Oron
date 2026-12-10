import assert from 'node:assert/strict';
import test from 'node:test';
import {hoopsfixVariantUrl,readHoopsfixVariant,reviewHoopsfixVariant} from '../lib/oron/hoopsfix-price-source.ts';
import {retailClothingSize} from '../lib/oron/retail-variants.ts';

const now=Date.parse('2026-12-10T12:00:00Z');
const slug='hoopsfix-casual-short-wraparound';
const url='https://hoopsfix.store/product/'+slug+'/?attribute_pa_size=xl';
const parentId=503,variantId=508,title='Hoopsfix Casual Short Wraparound';
const api='https://hoopsfix.store/wp-json/wc/store/v1/products';
const parentUrl=api+'?slug='+slug+'&per_page=2';
const identity={productId:String(parentId),variantId:String(variantId)};
const headers=(age='0',date=new Date(now).toUTCString())=>({'Content-Type':'application/json','Date':date,'Age':age});
const parent=(change:Record<string,unknown>={})=>({id:parentId,slug,permalink:'https://hoopsfix.store/product/'+slug+'/',type:'variable',status:'publish',is_password_protected:false,name:title,
 categories:[{id:33,slug:'basketball-shorts'}],variations:[{id:variantId,attributes:[{name:'Size',value:'XL'}]}],...change});
const child=(change:Record<string,unknown>={})=>({id:variantId,parent:parentId,type:'variation',permalink:url,name:title,variation:'Size: XL',is_password_protected:false,
 is_in_stock:true,is_purchasable:true,is_on_backorder:false,prices:{currency_code:'GBP',currency_minor_unit:2,price:'2999'},...change});
type Reply={body:unknown;headers?:Record<string,string>;status?:number;contentType?:string};
function source(replies:{parent?:Reply;child?:Reply}={}){
 const calls:{url:string;init?:RequestInit}[]=[];
 const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>{
  const address=String(input);calls.push({url:address,init});
  const result:Reply|null=address===parentUrl?replies.parent??{body:[parent()],headers:headers()}:
   address===api+'/'+variantId?replies.child??{body:child(),headers:headers()}:null;
  if(!result)throw Error('Unexpected address '+address);
  if(result.status&&result.status>=300&&result.status<400)return new Response(JSON.stringify(result.body),{status:result.status,headers:{...headers(),location:'https://redirect.example/private',...(result.headers??{})}});
  return new Response(JSON.stringify(result.body),{status:result.status??200,headers:{...headers(),...(result.headers??{}),'Content-Type':result.contentType??'application/json'}});
 };
 return {fetcher:fetcher as typeof fetch,calls};
}

test('Hoopsfix URL accepts only canonical public product and known lower-size variants',()=>{
 assert.equal(retailClothingSize('XL'),'XL');assert.equal(retailClothingSize('toString'),null);assert.equal(retailClothingSize('constructor'),null);
 assert.equal(hoopsfixVariantUrl(url),url);
 for(const invalid of [
  'http://hoopsfix.store/product/'+slug+'/?attribute_pa_size=xl',
  'https://www.hoopsfix.store/product/'+slug+'/?attribute_pa_size=xl',
  'https://hoopsfix.store/products/'+slug+'/?attribute_pa_size=xl',
  'https://hoopsfix.store/product/'+slug+'/?attribute_pa_size=XL',
  'https://hoopsfix.store/product/'+slug+'/?attribute_pa_size=small',
  'https://hoopsfix.store/product/'+slug+'/?attribute_pa_size=xl&foo=1',
  'https://hoopsfix.store/product/'+slug+'/?foo=1&attribute_pa_size=xl',
  'https://hoopsfix.store/product/'+slug+'/?attribute_pa_size=xl#details',
  'https://hoopsfix.store/product/'+slug+'%2fother/?attribute_pa_size=xl',
 ])assert.equal(hoopsfixVariantUrl(invalid),null,invalid);
});

test('review verifies exact public parent, one canonical size and its child using two bounded reads',async()=>{
 const f=source(),result=await reviewHoopsfixVariant(url,'XL',f.fetcher,now);
 assert.deepEqual(result,{...identity,title,available:true,pence:2999,observed:Date.parse(headers().Date)});
 assert.deepEqual(f.calls.map(call=>call.url),[parentUrl,api+'/'+variantId]);
 for(const call of f.calls){
  assert.equal(call.init?.method,'GET');assert.equal(call.init?.credentials,'omit');assert.equal(call.init?.redirect,'manual');assert.equal(call.init?.cache,'no-store');
  assert.equal(new Headers(call.init?.headers).get('accept'),'application/json');assert.equal(new Headers(call.init?.headers).get('cookie'),null);
  assert.ok(call.init?.signal instanceof AbortSignal);
 }
});

test('saved monitor reads only the exact child and binds its saved parent, size and permalink',async()=>{
 const f=source(),result=await readHoopsfixVariant(url,'xl',identity,f.fetcher,now);
 assert.deepEqual(result,{...identity,title,available:true,pence:2999,observed:Date.parse(headers().Date)});
 assert.deepEqual(f.calls.map(call=>call.url),[api+'/'+variantId]);
 const mismatch=source({child:{body:child({parent:504}),headers:headers()}});
 await assert.rejects(readHoopsfixVariant(url,'XL',identity,mismatch.fetcher,now),/changed the reviewed product/);
 assert.equal(mismatch.calls.length,1);
});

test('review rejects ambiguous, private, unpublished, wrong-category and mismatched variants before reading a child',async()=>{
 const badParents=[
  [parent(),parent()],
  [parent({status:'draft'})],
  [parent({is_password_protected:true})],
  [parent({categories:[{id:99,slug:'basketball-shorts'}]})],
  [parent({slug:'different-slug'})],
  [parent({permalink:'https://hoopsfix.store/product/'+slug})],
  [parent({variations:[{id:variantId,attributes:[{name:'Size',value:'XL'}]},{id:509,attributes:[{name:'Size',value:'xl'}]}]})],
  [parent({variations:[{id:Number.MAX_SAFE_INTEGER+1,attributes:[{name:'Size',value:'XL'}]}]})],
  [parent({id:Number.MAX_SAFE_INTEGER+1})],
  [parent({categories:[{id:33,slug:'basketball-shorts'},{id:62,slug:'hoodies'}]})],
 ];
 for(const body of badParents){
  const f=source({parent:{body,headers:headers()}});
  await assert.rejects(reviewHoopsfixVariant(url,'XL',f.fetcher,now));assert.equal(f.calls.length,1);
 }
 const mismatch=source({child:{body:child({permalink:url.replace('size=xl','size=l')}),headers:headers()}});
 await assert.rejects(reviewHoopsfixVariant(url,'XL',mismatch.fetcher,now));assert.equal(mismatch.calls.length,2);
 for(const size of ['small','XXL','S']){
  const f=source();await assert.rejects(reviewHoopsfixVariant(url,size,f.fetcher,now));assert.equal(f.calls.length,0);
 }
});

test('price and availability use the verified GBP minor units and real stock booleans',async()=>{
 for(const invalid of [
  {prices:{currency_code:'USD',currency_minor_unit:2,price:'2999'}},
  {prices:{currency_code:'GBP',currency_minor_unit:0,price:'2999'}},
  {prices:{currency_code:'GBP',currency_minor_unit:2,price:'0'}},
  {prices:{currency_code:'GBP',currency_minor_unit:2,price:'29.99'}},
  {is_in_stock:'yes'},
  {is_purchasable:1},
  {is_on_backorder:null},
  {variation:'Size: Small'},
  {is_password_protected:true},
 ]){
  const f=source({child:{body:child(invalid),headers:headers()}});
  await assert.rejects(readHoopsfixVariant(url,'XL',identity,f.fetcher,now));
 }
 for(const availability of [{is_in_stock:false},{is_purchasable:false},{is_on_backorder:true}]){
  const f=source({child:{body:child(availability),headers:headers()}});
  assert.equal((await readHoopsfixVariant(url,'XL',identity,f.fetcher,now)).available,false);
 }
});

test('freshness rejects old, cached, future and redirected data without following it',async()=>{
 const stale=source({parent:{body:[parent()],headers:headers('301')}});
 await assert.rejects(reviewHoopsfixVariant(url,'XL',stale.fetcher,now),/stale/);assert.equal(stale.calls.length,1);
 const future=source({parent:{body:[parent()],headers:headers('0',new Date(now+61_000).toUTCString())}});
 await assert.rejects(reviewHoopsfixVariant(url,'XL',future.fetcher,now),/stale/);assert.equal(future.calls.length,1);
 const cached=source({child:{body:child(),headers:headers('301')}});
 await assert.rejects(reviewHoopsfixVariant(url,'XL',cached.fetcher,now),/stale/);assert.equal(cached.calls.length,2);
 const recent=source({child:{body:child(),headers:headers('299')}});
 const quote=await readHoopsfixVariant(url,'XL',identity,recent.fetcher,now);assert.equal(quote.observed,now-299_000);
 const redirect=source({parent:{body:{untrusted:'must not parse'},status:302,headers:{'Content-Type':'application/json'}}});
 await assert.rejects(reviewHoopsfixVariant(url,'XL',redirect.fetcher,now));assert.equal(redirect.calls.length,1);
 assert.equal(redirect.calls[0].init?.redirect,'manual');
});

test('saved identity must be canonical positive safe decimal strings',async()=>{
 for(const bad of [{productId:'0503',variantId:'508'},{productId:'0',variantId:'508'},{productId:'503',variantId:String(Number.MAX_SAFE_INTEGER+1)}]){
  const f=source();await assert.rejects(readHoopsfixVariant(url,'XL',bad,f.fetcher,now));assert.equal(f.calls.length,0);
 }
});

test('live verified Hoopsfix size sample is fresh and exact',{skip:process.env.ORON_VERIFY_HOOPSFIX!=='1'},async()=>{
 const liveUrl='https://hoopsfix.store/product/hoopsfix-casual-short-wraparound/?attribute_pa_size=xl';
 const review=await reviewHoopsfixVariant(liveUrl,'XL',fetch,Date.now());
 const checked=await readHoopsfixVariant(liveUrl,'XL',review,fetch,Date.now());
 assert.deepEqual([checked.productId,checked.variantId],[review.productId,review.variantId]);
 assert.ok(checked.title.trim().length>0);
 assert.ok(checked.pence>0);
 assert.equal(typeof checked.available,'boolean');
 assert.ok(checked.observed<=Date.now()&&Date.now()-checked.observed<=5*60_000);
});
