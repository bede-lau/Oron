import test from 'node:test';
import assert from 'node:assert/strict';
import {retailVariants} from '../lib/oron/retail-variants.ts';

const base='https://swishbasketball.co.uk';
const makeVariant=(id:string,size:string,price:string)=>({id:'gid://shopify/ProductVariant/'+id,selectedOptions:[{name:'UK Shoe Size',value:size}],availableForSale:true,currentlyNotInStock:false,price:{amount:price,currencyCode:'GBP'}});
const makeProduct=(title:string,handle:string,variants:unknown[])=>({title,handle,onlineStoreUrl:base+'/products/'+handle, productType:'Footwear - Mens',variants:{nodes:variants}});
const stockQuery='Find Nike basketball shoes in UK 9 under £80';
const footwear=(products:unknown[],country='GB')=>async(input:RequestInfo|URL,init?:RequestInit)=>{
  assert.equal(String(input),base+'/api/2026-10/graphql.json');
  assert.equal(init?.method,'POST');assert.equal(init?.redirect,'manual');
  const {query,variables}=JSON.parse(String(init?.body));
  assert.match(query,/^query /);assert.match(query,/@inContext\(country: GB\)/);assert.equal(variables.next,null);assert.doesNotMatch(query,/mutation/);
  return Response.json({data:{localization:{country:{isoCode:country}},collection:{handle:'mens-basketball-performance',products:{pageInfo:{hasNextPage:false},nodes:products}}}});
};

test('UK footwear checks variant size, currency, stock, item type, price boundary and selected merchant URL',async()=>{
  const good=makeVariant('10','9','56.50');
  const products=[makeProduct('Nike Giannis Basketball Shoe','nike-giannis',[
    good,makeVariant('11','9','80'),makeVariant('12','8','20'),{...good,id:'gid://shopify/ProductVariant/13',availableForSale:false},
    {...good,id:'gid://shopify/ProductVariant/14',currentlyNotInStock:true},{...good,id:'gid://shopify/ProductVariant/15',price:{amount:'50',currencyCode:'USD'}},
    {...good,id:'gid://shopify/ProductVariant/16',selectedOptions:[{name:'US Shoe Size',value:'9'}]},
  ]),makeProduct('Nike Basketball Running Shoe','running',[good]),makeProduct('Nike Running Shoe','running-2',[good]),
  makeProduct('Adidas Basketball Shoe','adidas',[good]),{...makeProduct('Nike Basketball Shoe','offsite',[good]),onlineStoreUrl:'https://other.example/products/offsite'}];
  const result=await retailVariants(stockQuery,undefined,footwear(products));assert.equal(result?.status,'evidence_ready');
  assert.deepEqual(result?.reply.sources.map(s=>s.url),[base+'/products/nike-giannis?variant=10']);
  assert.match(result?.reply.sections[0].items[0]||'',/UK 9 · £56.50 GBP/);
  assert.equal((await retailVariants(stockQuery,undefined,footwear(products,'US')))?.status,'incomplete');
  const total=await retailVariants(stockQuery+' delivered by Friday',undefined,footwear(products));
  assert.equal(total?.status,'incomplete');assert.match(total?.reply.summary||'',/Delivery cost and arrival remain unverified/);
  const unavailable=await retailVariants(stockQuery,undefined,footwear([]));
  assert.equal(unavailable?.status,'incomplete');assert.deepEqual(unavailable.reply.sources,[]);
});

test('WooCommerce requires the selected child, correct parent, GBP minor units and a size-specific URL',async()=>{
  const origin='https://hoopsfix.store',link=origin+'/product/short-one/';
  const parent={id:100,type:'variable',name:'Basketball short',slug:'short-one',permalink:link,categories:[{id:33,slug:'basketball-shorts'}],variations:[{id:103,attributes:[{name:'Size',value:'xl'}]}]};
  const child={id:103,parent:100,type:'variation',name:parent.name,permalink:link+'?attribute_pa_size=xl',variation:'Size: XL',is_in_stock:true,is_purchasable:true,is_on_backorder:false,prices:{currency_code:'GBP',currency_minor_unit:2,price:'2999'}};
  const store=(v:unknown)=>async(input:RequestInfo|URL,init?:RequestInit)=>{
    assert.equal(init?.method,'GET');
    const url=new URL(String(input));assert.equal(url.origin,origin);
    if(url.pathname.endsWith('/103'))return Response.json(v);
    assert.equal(url.pathname,'/wp-json/wc/store/v1/products');assert.equal(url.searchParams.get('category'),'33');return Response.json([parent]);
  };
  const q='Find basketball shorts size XL up to £29.99 in the UK';
  assert.equal((await retailVariants(q,undefined,store(child)))?.reply.sources[0].url,child.permalink);
  for(const changed of [{...child,parent:10},{...child,permalink:link},{...child,is_in_stock:false},{...child,variation:'Size: M'},{...child,is_on_backorder:true},{...child,is_purchasable:false},{...child,prices:{...child.prices,currency_minor_unit:0}}]) {
    const result=await retailVariants(q,undefined,store(changed));assert.equal(result?.status,'incomplete');assert.deepEqual(result?.reply.sources,[]);
  }
});

test('clarifies missing size and region, unverified constraints and unavailable providers without guessing',async()=>{
  const zero=async()=>{assert.fail('a clarification must not contact a store');};
  const pending=await retailVariants('Find basketball shoes under £80',undefined,zero);
  assert.equal(pending?.status,'needs_input');assert.ok(pending.pending);
  assert.equal(await retailVariants('unrelated',pending.pending,zero),null);
  assert.equal((await retailVariants('UK 9',pending.pending,footwear([])))?.status,'incomplete');
  assert.equal((await retailVariants('Find basketball shoes UK 9 under £80 in red',undefined,zero))?.status,'needs_input');
  assert.equal((await retailVariants(stockQuery,undefined,async()=>new Response(null,{status:503})))?.status,'incomplete');
  assert.equal((await retailVariants(stockQuery,undefined,zero,Date.now(),async()=>false))?.status,'incomplete');
});

test('a merchant redirect stays unverified and its hostile body is never parsed or followed',async()=>{
 let calls=0;
 const redirect=async(_input:RequestInfo|URL,init?:RequestInit)=>{
  calls++;assert.equal(init?.redirect,'manual');
  return new Response('{"data":{"collection":{"products":{"nodes":[{"title":"hostile redirect content"}]}}}}',{status:302,headers:{location:'https://attacker.example/steal','content-type':'application/json'}});
 };
 const result=await retailVariants(stockQuery,undefined,redirect);
 assert.equal(calls,1);assert.equal(result?.status,'incomplete');assert.deepEqual(result?.reply.sources,[]);
 assert.doesNotMatch(JSON.stringify(result),/hostile redirect content/);
});
