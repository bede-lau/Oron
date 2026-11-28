import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/shoe-comparison',store='https://swishbasketball.co.uk';let now=Date.parse('2026-11-28T12:00:00Z');
const productId='gid://shopify/Product/900',productHandle='fixture-basketball-shoe';
const variants=[{id:'gid://shopify/ProductVariant/901',size:'9',price:'50.00'},{id:'gid://shopify/ProductVariant/902',size:'8',price:'68.00'}];
const product={id:productId,title:'Fixture Basketball Shoe',handle:productHandle,onlineStoreUrl:store+'/products/'+productHandle,productType:'Footwear - Mens',variants:{nodes:variants.map(v=>({id:v.id,availableForSale:true,currentlyNotInStock:false,selectedOptions:[{name:'UK Shoe Size',value:v.size}],price:{amount:v.price,currencyCode:'GBP'}}))}};

test('two signed students explicitly compare UK shoe variants, see fresh stock evidence, and use only a retailer handoff',{timeout:60_000},async t=>{
 const f=studentFixture();t.after(f.close);Object.assign(env,{STUDENT_SHOE_COMPARISON_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 t.mock.method(Date,'now',()=>now);
 const providerCalls=[],submissions=[],completed=[],handoffs=[];let holdNextApiResponse=false,heldApiResponse=null;
 t.mock.method(globalThis,'fetch',async(input,init)=>{
  const url=String(input);assert.equal(url,store+'/api/2026-10/graphql.json');providerCalls.push(url);
  assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');assert.equal(init?.cache,'no-store');
  const body=String(init?.body);assert.doesNotMatch(body,/mutation|checkout|cart|capPence|6000|7000/i);
  const query=JSON.parse(body).query;
  let data;
  if(query.includes('OronShoes'))data={localization:{country:{isoCode:'GB'}},collection:{handle:'mens-basketball-performance',products:{pageInfo:{hasNextPage:false},nodes:[product]}}};
  else {
   const id=JSON.parse(body).variables.id?.split('/').at(-1),variant=variants.find(v=>v.id.endsWith('/'+id));assert.ok(variant,'Exact recheck must resolve a real fixture variant');
   data={localization:{country:{isoCode:'GB'}},node:{__typename:'ProductVariant',id:variant.id,selectedOptions:[{name:'UK Shoe Size',value:variant.size}],availableForSale:true,currentlyNotInStock:false,price:{amount:variant.price,currencyCode:'GBP'},product:{id:productId,title:product.title,handle:productHandle,onlineStoreUrl:product.onlineStoreUrl,productType:product.productType}}};
  }
  return Response.json({data},{headers:{date:new Date(now).toUTCString(),age:'0'}});
 });

 const entry='/student-shoe-comparison-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-shoe-comparison-ui',resolveId(id){if(id===entry)return '\0student-shoes';},
  load(id){if(id==='\0student-shoes')return "import React from 'react';import {createRoot} from 'react-dom/client';import Journal from '/app/student-journal.tsx';createRoot(document.querySelector('main')).render(React.createElement(Journal,{shoeComparison:document.body.dataset.enabled==='true'}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(6000);
  await context.route(store+'/products/**',async route=>{handoffs.push({url:route.request().url(),headers:route.request().headers()});await route.fulfill({contentType:'text/html',body:'<title>Retailer handoff fixture</title><main>Product page fixture</main>'});});
  await page.route('https://student.example.test/',async route=>{const {branch,props}=await f.landing(actor);assert.equal(branch,'StudentShell');await route.fulfill({contentType:'text/html',body:'<!doctype html><body data-enabled="'+String(props.shoeComparison===true)+'"><main></main><script type="module" src="'+entry+'"></script></body>'});});
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{
   const request=route.request(),path=new URL(request.url()).pathname,body=request.postData()?request.postDataJSON():undefined;
   if(path===endpoint)submissions.push({actor,body});
   const response=await f.request(actor,path,request.method(),body);
   if(path===endpoint&&body?.capPence===6000&&holdNextApiResponse){holdNextApiResponse=false;heldApiResponse={release:null};await new Promise(resolve=>{heldApiResponse.release=resolve;});}
   if(path===endpoint)completed.push({actor,body,status:response.status});
   await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');return {context,page};
 }
 const [{page:a},{page:b}]=await Promise.all([open('student-a'),open('student-b')]);
 const panel=page=>page.getByRole('region',{name:'Basketball shoes'}),comparison=page=>page.getByRole('region',{name:'Basketball shoe comparison'});
 await panel(a).waitFor();await panel(b).waitFor();assert.deepEqual(providerCalls,[]);assert.deepEqual(submissions,[]);
 async function lookup(page,size,cap,inclusive=true){
  await panel(page).getByLabel('UK men’s shoe size').selectOption(size);
  await panel(page).getByLabel('Item-price cap in GBP').fill(cap);
  const checkbox=panel(page).getByRole('checkbox',{name:'Include shoes priced exactly at my cap'});
  if(await checkbox.isChecked()!==inclusive)await checkbox.setChecked(inclusive);
  assert.equal(await panel(page).getByRole('button',{name:'Check shoe prices'}).isEnabled(),true);
  await panel(page).getByRole('button',{name:'Check shoe prices'}).click();
 }
 await lookup(a,'9','60.00',true);const aResult=comparison(a);await aResult.getByText('Fixture Basketball Shoe',{exact:true}).waitFor();
 assert.deepEqual(submissions[0],{actor:'student-a',body:{size:'9',capPence:6000,inclusive:true}});
 assert.match(await aResult.innerText(),/First 32 products.*up to 40 variants.*up to two matching variants/s);
 assert.match(await aResult.innerText(),/At or below £60\.00 GBP/);assert.match(await aResult.innerText(),/Delivery and the final total are unverified/);
 const aOffer=aResult.getByRole('listitem');await aOffer.getByText('UK 9 · £50.00 GBP',{exact:true}).waitFor();await aOffer.getByText('In stock when checked').waitFor();
 assert.equal(await aOffer.locator('time').getAttribute('datetime'),new Date(now).toISOString());
 assert.equal(await aOffer.getByRole('link').getAttribute('href'),store+'/products/'+productHandle+'?variant=901');
 assert.equal(await a.getByRole('button',{name:/checkout|add to basket|buy/i}).count(),0);assert.equal(handoffs.length,0);
 const popupPromise=a.waitForEvent('popup');await aOffer.getByRole('link',{name:'Open retailer offer'}).click();const popup=await popupPromise;await popup.getByText('Product page fixture').waitFor();
 assert.equal(handoffs.length,1);assert.equal(handoffs[0].url,store+'/products/'+productHandle+'?variant=901');assert.equal(handoffs[0].headers.referer,undefined);

 // A held read can be canceled by editing inputs; a later completion cannot restore its stale result.
 const beforeEdit=providerCalls.length;holdNextApiResponse=true;
 await panel(a).getByLabel('UK men’s shoe size').selectOption('9');await panel(a).getByLabel('Item-price cap in GBP').fill('60.00');
 await panel(a).getByRole('button',{name:'Check shoe prices'}).click();
 await a.getByRole('button',{name:'Checking UK shoe prices…'}).waitFor();
 for(let attempt=0;attempt<200&&!heldApiResponse;attempt++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.ok(heldApiResponse,'Fixture should hold the completed signed endpoint response');
 await panel(a).getByLabel('Item-price cap in GBP').fill('40.00');
 assert.equal(await comparison(a).count(),0);assert.equal(await panel(a).getByLabel('Item-price cap in GBP').isEnabled(),true);
 now+=60_000; // Reset the fixture's per-student provider quota before the fresh lookup.
 await panel(a).getByRole('button',{name:'Check shoe prices'}).click();const empty=comparison(a);
 await empty.getByRole('heading',{name:'No matching offers in the checked catalogue'}).waitFor();
 assert.equal(await empty.getByRole('listitem').count(),0);assert.equal(providerCalls.length,beforeEdit+3);
 assert.match(await empty.innerText(),/UK size 9 · At or below £40\.00 GBP/);
 heldApiResponse.release();
 for(let attempt=0;attempt<200&&!completed.some(item=>item.actor==='student-a'&&item.body.capPence===6000);attempt++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.ok(completed.some(item=>item.actor==='student-a'&&item.body.capPence===6000),'Canceled request should finish after its held signed response is released');
 assert.match(await empty.innerText(),/UK size 9 · At or below £40\.00 GBP/);assert.equal(await empty.getByRole('listitem').count(),0);

 await lookup(b,'8','70.00',false);const bResult=comparison(b);await bResult.getByText('Fixture Basketball Shoe',{exact:true}).waitFor();
 assert.deepEqual(submissions.at(-1),{actor:'student-b',body:{size:'8',capPence:7000,inclusive:false}});
 await bResult.getByRole('listitem').getByText('UK 8 · £68.00 GBP',{exact:true}).waitFor();
 assert.equal(await aResult.getByText('UK 8 · £68.00 GBP',{exact:true}).count(),0);
 assert.equal(await b.getByText('UK 9 · £50.00 GBP',{exact:true}).count(),0);
 assert.deepEqual(providerCalls.map(url=>new URL(url).pathname),Array(providerCalls.length).fill('/api/2026-10/graphql.json'));
 assert.equal(submissions.length,4);assert.deepEqual(handoffs.map(item=>item.url),[store+'/products/'+productHandle+'?variant=901']);
});
