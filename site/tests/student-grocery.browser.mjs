import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import {groceryFixture} from './grocery-basket-fixture.ts';
const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('Chromium student basket gets explicit consent, rechecks price on click and navigates once without a referrer',async t=>{
 const f=await groceryFixture();t.after(f.close);Object.assign(env,{STUDENT_GROCERY_PARTICIPANTS:'["student-a","student-b"]'});
 const entry='/groceries.js',bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-grocery-ui',resolveId(id){if(id===entry)return '\0groceries';},load(id){if(id==='\0groceries')return "import React from 'react';import {createRoot} from 'react-dom/client';import Groceries from '/app/student-groceries.tsx';createRoot(document.querySelector('main')).render(React.createElement(Groceries));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());const handoffs=[];
 async function open(actor){
  const ctx=await browser.newContext(),page=await ctx.newPage();page.setDefaultTimeout(6000);
  await ctx.route('https://hodmedods.co.uk/**',async r=>{handoffs.push({url:r.request().url(),headers:r.request().headers()});await r.fulfill({contentType:'text/html',body:'<title>Merchant handoff intercepted</title>'});});
  await page.route('https://fixture.example/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/grocery',async r=>{
   const req=r.request(),res=await f.request(actor,'/api/student-workspace/grocery',req.method(),req.method()==='GET'?undefined:req.postDataJSON());
   await r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
  });
  await page.goto('https://fixture.example/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 async function select(p,label,pack,quantity){await p.getByLabel(label+' quantity').selectOption(String(quantity));await p.getByLabel(label+' pack').selectOption(pack);}
 await select(a,'Jumbo Oats, Organic','500g',1);
 await a.getByLabel('Item budget (£)').fill('10');
 await a.getByRole('checkbox',{name:/Allow Oron to check these selected product IDs/}).check();
 assert.equal(await a.getByRole('button',{name:'Review grocery basket'}).isEnabled(),true);
 await a.getByLabel('Describe a grocery request from the supported catalogue').fill('2 bags of oats and lentils, under £10');
 assert.equal(await a.getByRole('button',{name:'Review grocery basket'}).isDisabled(),true,'new text must be interpreted before the earlier manual selection can be quoted');
 await a.getByRole('button',{name:'Interpret grocery request'}).click();
 const interpreted=a.getByRole('region',{name:'Interpreted grocery request'});await interpreted.getByText('lentils',{exact:true}).waitFor();
 assert.equal(await a.getByLabel('Jumbo Oats, Organic quantity').inputValue(),'2');assert.equal(await a.getByLabel('Jumbo Oats, Organic pack').inputValue(),'');
 assert.equal(await a.getByLabel('Total must be under this amount').isChecked(),true);assert.equal(f.requests.length,0,'interpretation must not read the merchant catalogue');
 await select(a,'Jumbo Oats, Organic','500g',2);await a.getByRole('checkbox',{name:/Allow Oron to check these selected product IDs/}).check();
 assert.equal(await a.getByRole('button',{name:'Review grocery basket'}).isEnabled(),false,'an unmatched raw line must be explicitly resolved or excluded before quote');
 await a.getByRole('checkbox',{name:/unmatched request lines are excluded/}).check();
 await a.getByRole('button',{name:'Review grocery basket'}).click();
 const partialReview=a.getByRole('region',{name:'Reviewed grocery basket'});
 await partialReview.getByText('Item subtotal £3.78').waitFor();
 await partialReview.getByText('This quote includes supported items only. Excluded request lines: lentils.').waitFor();
 assert.equal(f.requests.length,1);
 await partialReview.getByRole('button',{name:'Discard review'}).click();
 await a.getByLabel('Describe a grocery request from the supported catalogue').fill('2 bags of 500g oats and 1kg speckled green lentils, under £10');
 await a.getByRole('button',{name:'Interpret grocery request'}).click();await interpreted.getByText('Matched supported items are filled into the controls below. Check their pack sizes and quantities before reviewing.').waitFor();
 assert.equal(await interpreted.getByText('lentils',{exact:true}).count(),0);assert.equal(await a.getByLabel('Jumbo Oats, Organic quantity').inputValue(),'2');assert.equal(await a.getByLabel('Speckled Green Lentils pack').inputValue(),'1kg');assert.equal(f.requests.length,1);
 await a.getByRole('checkbox',{name:/Allow Oron to check these selected product IDs/}).check();await a.getByRole('button',{name:'Review grocery basket'}).click();
 const reviewed=a.getByRole('region',{name:'Reviewed grocery basket'});await reviewed.getByText('Item subtotal £8.27').waitFor();assert.equal(await reviewed.getByText('Your item total must be under £10.00.').count(),1);assert.equal(await a.locator('a[href*="/buy/"]').count(),0);
 assert.equal(await b.getByRole('region',{name:'Reviewed grocery basket'}).count(),0);await select(b,'Split Yellow Peas','1kg',1);
 await b.getByLabel('Item budget (£)').fill('1.00');await b.getByRole('checkbox',{name:/Allow Oron to check these selected product IDs/}).check();await b.getByRole('button',{name:'Review grocery basket'}).click();await b.getByRole('status').filter({hasText:'outside your £1.00'}).waitFor();
 f.setPrice('1.90');await a.getByRole('button',{name:'Open reviewed basket'}).click();await reviewed.getByText('Item subtotal £5.70').waitFor();
 assert.equal(handoffs.length,0);const duplicate=await open('student-a');await duplicate.getByRole('button',{name:'Open reviewed basket'}).waitFor();
 await a.getByRole('button',{name:'Open reviewed basket'}).click();await a.waitForURL('https://hodmedods.co.uk/buy/**');
 assert.equal(handoffs.length,1);assert.equal(handoffs[0].url,'https://hodmedods.co.uk/buy/20904720433206:2,53277251629414:1?continue_to=%2Fcart');
 assert.equal(handoffs[0].headers.referer,undefined);assert.equal(handoffs[0].headers.cookie,undefined);
 await duplicate.getByRole('button',{name:'Open reviewed basket'}).click();await duplicate.getByRole('alert').filter({hasText:'changed or expired'}).waitFor();
 f.setFlags({availableForSale:false});await b.getByLabel('Item budget (£)').fill('10');const bConsent=b.getByRole('checkbox',{name:/Allow Oron to check these selected product IDs/});assert.equal(await bConsent.isChecked(),false);await bConsent.check();await b.getByRole('button',{name:'Review grocery basket'}).click();
 await b.getByRole('status').filter({hasText:'could not verify'}).waitFor();assert.equal(handoffs.length,1);
});
