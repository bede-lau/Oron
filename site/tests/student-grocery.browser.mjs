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
 const f=await groceryFixture();t.after(f.close);Object.assign(env,{STUDENT_GROCERY_PARTICIPANTS:'["student-a","student-b"]',STUDENT_STUDY_GOAL_PARTICIPANTS:'["student-a"]'});
 const entry='/groceries.js',bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-grocery-ui',resolveId(id){if(id===entry)return '\0groceries';},load(id){if(id==='\0groceries')return "import React from 'react';import {createRoot} from 'react-dom/client';import Groceries from '/app/student-groceries.tsx';createRoot(document.querySelector('main')).render(React.createElement(Groceries));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());const handoffs=[],followUpCalls=[],recipePreviews=[];let dropConfirmAck=false,statusFailures=0;
 async function open(actor){
  const ctx=await browser.newContext(),page=await ctx.newPage();page.setDefaultTimeout(6000);
  await ctx.route('https://hodmedods.co.uk/**',async r=>{handoffs.push({url:r.request().url(),headers:r.request().headers()});await r.fulfill({contentType:'text/html',body:'<title>Merchant handoff intercepted</title>'});});
  await page.route('https://fixture.example/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/grocery',async r=>{
   const req=r.request(),body=req.method()==='GET'?undefined:req.postDataJSON();
   if(body?.operation==='previewRecipe'){
    recipePreviews.push({actor,body});
    await r.fulfill({contentType:'application/json',body:JSON.stringify({source:{title:'Overnight oats',url:'https://hodmedods.co.uk/blogs/recipes/overnight-oats'},matched:[{ingredient:'250g jumbo oats',product:'2223503769654'}],unmatched:['1 lemon']})});return;
   }
   if(body?.operation==='confirmFollowUp'&&dropConfirmAck){
    dropConfirmAck=false;followUpCalls.push({actor,body});
    const committed=await f.request(actor,'/api/student-workspace/grocery',req.method(),body);assert.equal(committed.status,200);
    await r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'The connection ended before confirmation.'})});return;
   }
   if(body?.operation==='followUpStatus'&&statusFailures>0){
    statusFailures--;followUpCalls.push({actor,body});
    await r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'The status read did not finish.'})});return;
   }
   if(body?.operation==='reviewFollowUp'||body?.operation==='confirmFollowUp'||body?.operation==='followUpStatus')followUpCalls.push({actor,body});
   const res=await f.request(actor,'/api/student-workspace/grocery',req.method(),body);
   if(req.method()==='GET')assert.equal(res.status,200,'the signed grocery read must load before browser actions');
   await r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
  });
  await page.goto('https://fixture.example/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 async function select(p,label,pack,quantity){await p.getByLabel(label+' quantity').selectOption(String(quantity));await p.getByLabel(label+' pack').selectOption(pack);}
 await a.getByLabel('Hodmedod’s recipe link').fill('https://hodmedods.co.uk/blogs/recipes/overnight-oats');
 await a.getByRole('button',{name:'Preview recipe ingredients'}).click();
 const recipePreview=a.getByRole('region',{name:'Recipe ingredient preview'});
 await recipePreview.getByRole('link',{name:'Overnight oats'}).waitFor();
 await recipePreview.getByText('250g jumbo oats').waitFor();await recipePreview.getByText('1 lemon').waitFor();
 assert.deepEqual(recipePreviews,[{actor:'student-a',body:{operation:'previewRecipe',url:'https://hodmedods.co.uk/blogs/recipes/overnight-oats'}}]);
 assert.equal(await a.getByLabel('Jumbo Oats, Organic quantity').inputValue(),'0');assert.equal(await a.getByLabel('Jumbo Oats, Organic pack').inputValue(),'');
 assert.equal(f.requests.length,0,'recipe preview must not read the merchant catalogue before an explicit quote');
 await select(a,'Jumbo Oats, Organic','500g',1);await a.getByLabel('Item budget (£)').fill('10');await a.getByRole('checkbox',{name:/Allow Oron to check these selected product IDs/}).check();
 assert.equal(await a.getByRole('button',{name:'Review grocery basket'}).isDisabled(),true,'a matched recipe ingredient still needs an explicit exclusion acknowledgement for its unmatched ingredients');
 await a.getByRole('checkbox',{name:/unmatched recipe ingredients are excluded/}).check();
 assert.equal(await a.getByRole('button',{name:'Review grocery basket'}).isEnabled(),true,'manual choices and the recipe-specific acknowledgement are required before quote');
 await a.getByLabel('Describe a grocery request from the supported catalogue').fill('2 bags of oats and lentils, under £10');
 assert.equal(await recipePreview.count(),0,'changing mode must discard the old recipe preview and its unselected suggestions');
 await a.getByLabel('Describe a grocery request from the supported catalogue').fill('');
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
 await select(b,'Split Yellow Peas','1kg',1);await b.getByLabel('Item budget (£)').fill('10');await b.getByRole('checkbox',{name:/Allow Oron to check these selected product IDs/}).check();await b.getByRole('button',{name:'Review grocery basket'}).click();const peerReviewed=b.getByRole('region',{name:'Reviewed grocery basket'});await peerReviewed.getByText('Item subtotal').waitFor();assert.equal(await peerReviewed.getByRole('button',{name:'Set a private basket follow-up'}).count(),0,'a grocery-only student must not see a nonfunctional reminder control');const catalogueReads=f.requests.length;
 await reviewed.getByRole('button',{name:'Set a private basket follow-up'}).click();
 const followUpDate=new Date(Date.now()+86_400_000).toISOString().slice(0,10),followUpTime='14:00';
 const followUpForm=a.getByRole('region',{name:'Private basket follow-up'});await followUpForm.getByLabel('Date').fill(followUpDate);await followUpForm.getByLabel('Time',{exact:true}).fill(followUpTime);await followUpForm.getByLabel('Time zone').fill('Europe/London');
 await followUpForm.getByRole('button',{name:'Review private follow-up'}).click();
 const followUpReview=a.getByRole('region',{name:'Review private basket follow-up'});await followUpReview.getByText('Check whether I completed my reviewed grocery basket').waitFor();
 const firstReview=followUpCalls.at(-1);assert.equal(firstReview?.actor,'student-a');assert.deepEqual(Object.keys(firstReview.body).sort(),['date','operation','time','timeZone','version']);assert.equal(firstReview.body.operation,'reviewFollowUp');assert.equal(firstReview.body.date,followUpDate);assert.equal(firstReview.body.time,followUpTime);assert.equal(firstReview.body.timeZone,'Europe/London');assert.equal(f.requests.length,catalogueReads,'private follow-up review must not read the merchant');
 await followUpReview.getByRole('button',{name:'Cancel follow-up'}).click();assert.equal(followUpCalls.filter(call=>call.body.operation==='confirmFollowUp').length,0,'local cancellation must not confirm or write a reminder');
 await reviewed.getByRole('button',{name:'Set a private basket follow-up'}).click();await a.getByRole('region',{name:'Private basket follow-up'}).getByRole('button',{name:'Review private follow-up'}).click();await a.getByRole('region',{name:'Review private basket follow-up'}).waitFor();
 dropConfirmAck=true;await a.getByRole('button',{name:'Confirm and save follow-up'}).click();await a.getByRole('alert').filter({hasText:'not acknowledged'}).waitFor();assert.equal(await a.getByRole('button',{name:'Confirm and save follow-up'}).count(),0,'an ambiguous write must not be repeated automatically');
 const status=a.getByRole('button',{name:'Check follow-up status'});await status.waitFor();statusFailures=1;await status.click();await a.getByRole('alert').filter({hasText:'status read did not finish'}).waitFor();await status.waitFor();
 await status.click();const followUpReceipt=a.getByRole('region',{name:'Private basket follow-up receipt'});await followUpReceipt.getByText('Private follow-up saved.').waitFor();assert.equal(followUpCalls.filter(call=>call.body.operation==='confirmFollowUp').length,1);assert.equal(f.requests.length,catalogueReads,'reconciliation must not read the merchant');
 assert.equal(await b.getByRole('region',{name:'Private basket follow-up receipt'}).count(),0,'a peer must not receive the private reminder receipt');
 f.setPrice('1.90');await a.getByRole('button',{name:'Open reviewed basket'}).click();await reviewed.getByText('Item subtotal £5.70').waitFor();
 assert.equal(handoffs.length,0);const duplicate=await open('student-a');await duplicate.getByRole('button',{name:'Open reviewed basket'}).waitFor();
 await a.getByRole('button',{name:'Open reviewed basket'}).click();await a.waitForURL('https://hodmedods.co.uk/buy/**');
 assert.equal(handoffs.length,1);assert.equal(handoffs[0].url,'https://hodmedods.co.uk/buy/20904720433206:2,53277251629414:1?continue_to=%2Fcart');
 assert.equal(handoffs[0].headers.referer,undefined);assert.equal(handoffs[0].headers.cookie,undefined);
 await duplicate.getByRole('button',{name:'Open reviewed basket'}).click();await duplicate.getByRole('alert').filter({hasText:'changed or expired'}).waitFor();
 f.setFlags({availableForSale:false});await peerReviewed.getByRole('button',{name:'Open reviewed basket'}).click();
 await b.getByRole('status').filter({hasText:'could not verify'}).waitFor();assert.equal(handoffs.length,1);
});
