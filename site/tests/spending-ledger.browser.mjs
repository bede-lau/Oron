import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('owner reviews, retries a committed save, corrects and forgets manual entries through the Settings panel and real routes',async t=>{
  const f=studentFixture();t.after(f.close);
  const server=await createServer({configFile:false,root:process.cwd(),plugins:[react()],resolve:{alias:{'@':process.cwd()}},server:{host:'127.0.0.1',port:0}});
  await server.listen();t.after(()=>server.close());
  const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage({timezoneId:'Europe/London'});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  let confirmations=0;
  await page.route('**/api/spending-ledger**',async route=>{
    const req=route.request(),pathname=new URL(req.url()).pathname;
    const result=await f.request('private-owner',pathname,req.method(),req.method()==='GET'?undefined:req.postDataJSON());
    if(pathname.endsWith('/confirm') && ++confirmations===1){assert.equal(result.status,200);await route.abort('failed');return;}
    await route.fulfill({status:result.status,contentType:'application/json',body:await result.text()});
  });
  const ledger=async()=>(await f.request('private-owner','/api/spending-ledger')).json();
  await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/tests/spending-ledger-harness.html');
  const button=name=>page.getByRole('button',{name,exact:true});
  const entries=page.getByRole('region',{name:'Ledger entries'}),totals=page.getByRole('region',{name:'Currency totals'});
  await button('Open private ledger').click();await page.getByText('No entries yet.').waitFor();
  await page.getByLabel('Date',{exact:true}).fill('2026-11-25');
  await page.getByLabel('Amount').fill('12.34');await page.getByLabel('Category (optional)').fill('Lunch');
  await button('Review entry').click();await page.getByRole('region',{name:'Review ledger change'}).getByText(/12.34 GBP · recorded expense · Lunch/).waitFor();assert.equal((await ledger()).entries.length,0);
  await button('Save reviewed entry').click();await page.getByRole('alert').waitFor();assert.equal((await ledger()).entries.length,1);
  await button('Save reviewed entry').click();await page.getByText('Entry saved.').waitFor();assert.equal((await ledger()).entries.length,1);
  await entries.getByRole('button',{name:'Edit'}).click();
  await page.getByLabel('Amount').fill('10.75');await button('Review correction').click();
  assert.equal((await ledger()).entries[0].amountMinor,1234);await button('Save reviewed correction').click();
  await totals.getByText(/Recorded expenses 10.75 GBP/).waitFor();
  await page.getByLabel('Date',{exact:true}).fill('2026-12-01');
  await page.getByLabel('Amount').fill('1500');await page.getByLabel('Currency',{exact:true}).selectOption('JPY');
  await page.getByLabel('Type',{exact:true}).selectOption('income');await page.getByLabel('Basis').selectOption('estimated');
  await button('Review entry').click();await button('Save reviewed entry').click();await totals.getByText(/income 1500 JPY/).waitFor();
  const period=page.getByLabel('Ledger period');
  await period.selectOption('2026-11');
  await totals.getByText(/Recorded expenses 10.75 GBP/).waitFor();
  const categories=page.getByRole('region',{name:'Expenses by category'});
  await categories.getByText(/Lunch · Recorded 10.75 GBP, estimated 0.00 GBP/).waitFor();
  const limit=page.getByRole('textbox',{name:'Monthly expense limit'});
  const comparison=page.getByRole('region',{name:'Monthly expense limit'});
  await limit.fill('10.00');
  await comparison.getByText(/Recorded expenses · 0.75 GBP above your limit/).waitFor();
  await limit.fill('15');
  await comparison.getByText(/Recorded expenses · 4.25 GBP below your limit/).waitFor();
  await page.getByLabel('Limit currency').selectOption('JPY');
  assert.equal(await limit.inputValue(),'');
  await limit.fill('1.50');
  await comparison.getByRole('alert').waitFor();
  await limit.fill('150');
  await comparison.getByText(/no recorded expenses in this currency/i).waitFor();
  assert.equal((await ledger()).entries.length,2);

  assert.equal(await entries.getByText(/1500 JPY/).count(),0);
  await period.selectOption('2026-12');
  assert.equal(await limit.inputValue(),'');
  await totals.getByText(/income 1500 JPY/).waitFor();
  assert.equal(await categories.count(),0);
  assert.equal(await entries.getByText(/Lunch/).count(),0);
  await period.selectOption('');
  await entries.getByRole('listitem').filter({hasText:'Lunch'}).getByRole('button',{name:'Forget'}).click();
  await page.getByRole('heading',{name:'Review removal'}).waitFor();assert.equal((await ledger()).entries.length,2);
  await button('Confirm forget').click();await page.getByText('Entry forgotten.').waitFor();assert.equal(await totals.getByText(/GBP/).count(),0);
  await button('Close private ledger').click();await button('Open private ledger').click();
  await entries.getByText(/1500 JPY/).waitFor();assert.equal((await ledger()).entries.length,1);assert.deepEqual(errors,[]);
});
