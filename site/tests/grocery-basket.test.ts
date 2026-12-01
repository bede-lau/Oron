import assert from 'node:assert/strict';
import test from 'node:test';
import {groceryFixture} from './grocery-basket-fixture.ts';
const {db}=await import('../lib/oron/store.ts'),{conversationStore}=await import('../lib/oron/conversations.ts');
const limit='/api/2026-10/graphql.json',profile='/.well-known/ucp';
test('owner chat reviews exact packs and UK subtotal, rechecks the same offer and prepares only a merchant cart link',async t=>{
 const f=await groceryFixture();t.after(f.close);
 const missing=await f.ask('Build a grocery basket with 2 x organic jumbo oats and 1kg split yellow peas, under £10');
 assert.match(missing.summary,/Which pack size for Jumbo Oats/);assert.equal(f.requests.length,0);
 const review=await f.ask('500g');assert.match(JSON.stringify(review.sections),/£7.36/);assert.deepEqual(review.sources,[]);assert.deepEqual(f.requests,[limit]);
 const other=await conversationStore(db()).create('private-owner');assert.deepEqual((await f.ask('Prepare basket link',other.id)).sources,[]);
 assert.equal((await f.api('Prepare basket link',f.room.id,'student-a')).status,403);
 const final=await f.ask('Prepare basket link');assert.deepEqual(f.requests,[limit,limit,profile]);
 assert.equal(final.sources[0].url,'https://hodmedods.co.uk/buy/20904720433206:2,11497076677:1?continue_to=%2Fcart');
 assert.match(JSON.stringify(final.sections),/arrival date are unverified/);
 assert.deepEqual((await f.ask('Prepare basket link')).sources,[]);assert.equal(f.requests.length,3);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind IN ('action','job')").get()!.n,0);
});
test('changed price forces a new review, expired approval and cancelled basket have no handoff',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await groceryFixture();t.after(f.close);
 await f.ask('Buy me 500g jumbo oats');f.setPrice('2.09');
 const changed=await f.ask('Prepare basket link');assert.match(changed.summary,/offer changed/);assert.deepEqual(changed.sources,[]);assert.match(JSON.stringify(changed.sections),/£2.09/);
 now+=61_000;assert.equal((await f.ask('Prepare basket link')).sources.length,1);
 await f.ask('Grocery basket: 500g jumbo oats');now+=601000;const before=f.requests.length;
 assert.deepEqual((await f.ask('Prepare basket link')).sources,[]);assert.equal(f.requests.length,before);
 await f.ask('Grocery basket: 500g jumbo oats');await f.ask('Cancel basket');assert.deepEqual((await f.ask('Prepare basket link')).sources,[]);
});

test('a redirected public basket capability is rejected before its body can produce a handoff',async t=>{
 const f=await groceryFixture();t.after(f.close);
 await f.ask('Grocery basket: 500g jumbo oats');
 const provider=globalThis.fetch;let redirects=0;
 globalThis.fetch=async(input,init)=>{
  if(String(input)==='https://hodmedods.co.uk/.well-known/ucp'){
   redirects++;assert.equal(init?.redirect,'manual');
   return new Response('{"ucp":{"capabilities":{"dev.ucp.shopping.permalink":[{"config":{"endpoint":"https://evil.example/buy"}}]}}}',{status:302,headers:{location:'https://evil.example/.well-known/ucp','content-type':'application/json'}});
  }
  return provider(input,init);
 };
 try{
  const result=await f.ask('Prepare basket link');
  assert.equal(redirects,1);assert.match(result.summary,/could not verify.*basket handoff/i);assert.deepEqual(result.sources,[]);
  assert.doesNotMatch(JSON.stringify(result),/evil\.example|dev\.ucp|Open reviewed/);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind IN ('action','job')").get()!.n,0);
 }finally{globalThis.fetch=provider;}
});
test('unsupported quantities, merchants, varieties or delivery constraints produce no shopping action',async t=>{
 const f=await groceryFixture();t.after(f.close);
 for(const text of ['grocery basket: 500g peas','grocery basket: 500g red lentils','grocery basket: 7 x 500g jumbo oats','grocery basket: 500g jumbo oats from Tesco','grocery basket: 500g jumbo oats delivered tomorrow']){
  const r=await f.ask(text);assert.deepEqual(r.sources,[]);
 }
 assert.deepEqual(f.requests,[]);
 const r=await f.ask('grocery basket: 500g jumbo oats, under £1.89');assert.match(r.summary,/outside/);assert.deepEqual(r.sources,[]);
});
test('backorder, region, currency, maximum quantity, a substituted variant and an untrusted handoff fail closed',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await groceryFixture();t.after(f.close);
 const q='grocery basket: 500g jumbo oats';
 for(const v of [{currentlyNotInStock:true},{availableForSale:false},{price:{currencyCode:'USD',amount:'1.89'}},{quantityRule:{minimum:2,maximum:5,increment:1}},{id:'gid://shopify/Product/20904720433206'}]){
  now+=61000;f.setFlags(v);assert.deepEqual((await f.ask(q)).sources,[]);assert.deepEqual((await f.ask('Prepare basket link')).sources,[]);
 }
 f.setFlags({});f.setRegion('US');assert.match((await f.ask(q)).summary,/could not verify/);f.setRegion('GB');
 now+=61000;await f.ask(q);f.setFlags({id:'gid://shopify/ProductVariant/9001'});assert.match((await f.ask('Prepare basket link')).summary,/offer changed/);
 now+=61000;f.setEndpoint('https://another-shop.example/buy');assert.deepEqual((await f.ask('Prepare basket link')).sources,[]);
 assert.ok(f.requests.every(p=>p===limit||p===profile));
});
test('merchant Storefront read agrees with its independently published exact packaged item', {skip:process.env.ORON_GROCERY_CATALOGUE_LIVE!=='true'},async t=>{
 const f=await groceryFixture(false);t.after(f.close);
 const review=await f.ask('Grocery basket: 500g split yellow peas');assert.match(review.summary,/Review these grocery/);
 const checked=await f.ask('Prepare basket link');assert.ok(checked.sources[0]);const target=new URL(checked.sources[0].url);
 const variant=target.pathname.match(/^\/buy\/(\d+):1$/)![1];assert.deepEqual([...target.searchParams],[['continue_to','/cart']]);
 const r=await fetch('https://hodmedods.co.uk/products/split-yellow-peas.js',{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(6500)});
 assert.equal(r.status,200);const p=await r.json() as {id:number;handle:string;title:string;variants:{id:number;title:string;sku:string;price:number;available:boolean}[]};
 assert.equal(p.handle,'split-yellow-peas');assert.equal(p.id,456602732);const v=p.variants.find(v=>String(v.id)===variant);assert.ok(v);
 assert.equal(v.title,'500g');assert.equal(v.available,true);
 const data=JSON.stringify(checked.sections);assert.ok(data.includes(v.sku)&&data.includes('£'+(v.price/100).toFixed(2)));
 t.diagnostic(p.title+' '+v.title+', '+v.sku+', variant '+variant+', £'+(v.price/100).toFixed(2)+'. Only merchant catalogue and profile read.');
});

test('approval that expires during the merchant capability read returns a renewed review without a cart link',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await groceryFixture();t.after(f.close);
 await f.ask('Grocery basket: 500g jumbo oats');now+=599_000;
 const synthetic=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const result=await synthetic(input,init);
  if(String(input).endsWith(profile))now+=2_000;
  return result;
 };
 const expired=await f.ask('Prepare basket link');assert.match(expired.summary,/expired/);assert.deepEqual(expired.sources,[]);
 assert.equal((await f.ask('Prepare basket link')).sources.length,1);
});

test('model-first grocery review survives chat detours and only the current review can produce a link', async t=>{
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 const f=await groceryFixture();t.after(f.close);
 const {env}=await import('cloudflare:workers');
 Object.assign(env,{MODEL_FIRST_ROUTER:'true',OPENAI_API_KEY:'fixture-key'});
 const provider=globalThis.fetch;
 const routes:string[]=[];
 let nextTool='scout_grocery_basket';
 globalThis.fetch=async(input,init)=>{
  if(new URL(String(input)).hostname!=='api.openai.com')return provider(input,init);
  const body=JSON.parse(String(init?.body));
  const offered=body.tools?.map((tool:{name:string})=>tool.name);
  assert.ok(offered?.includes(nextTool),JSON.stringify({nextTool,offered}));
  routes.push(nextTool);
  if(nextTool==='continue_workspace_chat'){
   const original=JSON.parse(body.input);
   assert.equal(original.message,'Never mind');
   assert.deepEqual(original.recentTurns,[]);
   assert.equal(original.groceryReview,'earlier');
   nextTool='reply_directly';
   return Response.json({output:[{type:'function_call',name:'continue_workspace_chat',arguments:'{}'}]});
  }
  const args=nextTool==='reply_directly'?{reply:'all good'}:{};
  return Response.json({output:[{type:'function_call',name:nextTool,arguments:JSON.stringify(args)}]});
 };

 assert.match((await f.ask('Grocery basket: jumbo oats')).summary,/Which pack size/);
 nextTool='reply_directly';
 await f.ask('Hey Oron');
 nextTool='continue_workspace_chat';
 assert.equal((await f.ask('Never mind')).summary,'all good');
 assert.deepEqual(f.requests,[]);
 nextTool='scout_grocery_basket';
 const review=await f.ask('500g');
 assert.match(JSON.stringify(review.sections),/£1.89/);
 assert.deepEqual(f.requests,[limit]);

 nextTool='reply_directly';
 await f.ask('Thanks');
 nextTool='scout_grocery_basket';
 const linked=await f.ask('Prepare basket link');
 assert.equal(linked.sources[0]?.url,'https://hodmedods.co.uk/buy/20904720433206:1?continue_to=%2Fcart');
 assert.deepEqual((await f.ask('Prepare basket link')).sources,[]);
 assert.deepEqual(f.requests,[limit,limit,profile]);
 assert.deepEqual(routes,['scout_grocery_basket','reply_directly','continue_workspace_chat','reply_directly','scout_grocery_basket','reply_directly','scout_grocery_basket','scout_grocery_basket']);

 const detour=f.sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.content.summary')='all good' LIMIT 1").get();
 assert.ok(detour);
 assert.equal(JSON.parse(String(detour.data)).groceryBasket,undefined);
 now+=61_000;
 await f.ask('Grocery basket: 500g jumbo oats');
 nextTool='reply_directly';
 await f.ask('Catch you later');
 now+=601_000;
 nextTool='scout_grocery_basket';
 assert.deepEqual((await f.ask('Prepare basket link')).sources,[]);
 assert.deepEqual(f.requests,[limit,limit,profile,limit]);
});
