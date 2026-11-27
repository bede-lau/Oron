import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

const endpoint='/api/student-workspace/sec-filings';
const issuers={AAPL:'0000320193',MSFT:'0000789019'};
const source=issuer=>'https://data.sec.gov/submissions/CIK'+issuers[issuer]+'.json';
const browse=issuer=>'https://www.sec.gov/edgar/browse/?CIK='+issuers[issuer]+'&owner=exclude';
const filedDate='2026-07-31';

function feed(issuer,form){
  return {cik:Number(issuers[issuer]),tickers:[issuer],filings:{recent:{
    form:[form],filingDate:[filedDate],acceptanceDateTime:['2026-07-30T18:03:31Z'],accessionNumber:[issuers[issuer]+'-26-000007'],
  }}};
}

test('two student sessions explicitly check SEC forms with verified dates, distinguish empty and unavailable, and discard stale results',async t=>{
  const f=studentFixture();t.after(f.close);
  let now=Date.parse('2026-11-26T15:20:00Z');
  t.mock.method(Date,'now',()=>now);
  const advance=()=>{now+=120_000;};
  const enroll=(...ids)=>{env.STUDENT_SEC_FILINGS_PARTICIPANTS=JSON.stringify(ids);};
  enroll('student-a');
  env.SEC_CONTACT_EMAIL='fixture@example.invalid';
  const reads=[];
  let provider=issuer=>Response.json(feed(issuer,issuer==='AAPL'?'10-K/A':'4'));
  t.mock.method(globalThis,'fetch',async input=>{
    const url=String(input);
    const issuer=Object.keys(issuers).find(ticker=>source(ticker)===url);
    assert.ok(issuer,'Unexpected network request');
    reads.push(issuer);
    return provider(issuer);
  });

  const entry='/sec-ui.js';
  const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
    name:'student-sec-ui',resolveId(id){if(id===entry)return '\0student-sec-ui';},
    load(id){if(id==='\0student-sec-ui')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentJournal,{secFilings:document.body.dataset.enrolled==='true'}));";}
  }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
  const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
  const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
  const lookups=[];
  let holdReply;
  async function open(actor){
    const ctx=await browser.newContext({timezoneId:'America/Los_Angeles'});
    const page=await ctx.newPage();page.setDefaultTimeout(5000);
    await page.route('https://student.example.test/',async route=>{
      const {branch,props}=await f.landing(actor);
      assert.equal(branch,'StudentShell');
      await route.fulfill({contentType:'text/html',body:'<!doctype html><body data-enrolled="'+String(props.secFilings===true)+'"><div id="root"></div><script type="module" src="'+entry+'"></script></body>'});
    });
    await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
    await page.route('**/api/**',async route=>{
      const request=route.request(),path=new URL(request.url()).pathname;
      const body=request.postData()?request.postDataJSON():undefined;
      if(path===endpoint)lookups.push([actor,request.method(),body]);
      const response=await f.request(actor,path,request.method(),body);
      const payload=await response.text();
      const gate=path===endpoint&&holdReply;
      if(gate){holdReply=undefined;gate.started.resolve();await gate.release.promise;}
      await route.fulfill({status:response.status,contentType:'application/json',body:payload}).catch(()=>{});
      if(gate)gate.finished.resolve();
    });
    await page.goto('https://student.example.test/');
    await page.getByRole('heading',{name:'Your student workspace'}).waitFor();
    return page;
  }
  const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
  const panel=p=>p.getByRole('region',{name:'Company filings'});
  const result=p=>panel(p).getByRole('region',{name:'SEC filing results'});
  const submit=p=>panel(p).getByRole('button',{name:'Check SEC filings',exact:true});
  await panel(a).waitFor();
  assert.equal(await panel(b).count(),0);
  const denied=await b.evaluate(async path=>(await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({issuer:'AAPL'})})).status,endpoint);
  assert.ok([403,404].includes(denied));
  assert.equal(reads.length,0);

  enroll('student-a','student-b');
  await b.reload();
  await panel(b).waitFor();
  await panel(a).getByLabel('Company').selectOption('AAPL');
  await panel(b).getByLabel('Company').selectOption('MSFT');
  assert.equal(lookups.length,1,'only the deliberate denied request');
  assert.equal(reads.length,0);
  await submit(a).click();
  const filing=result(a).getByRole('link',{name:'Form 10-K/A'});
  await filing.waitFor();
  assert.equal(await filing.getAttribute('href'),'https://www.sec.gov/Archives/edgar/data/320193/000032019326000007/0000320193-26-000007-index.htm');
  const filingRow=result(a).getByRole('listitem');
  assert.match(await filingRow.innerText(),/Filed 31 Jul 2026/);
  assert.doesNotMatch(await filingRow.innerText(),/UTC|Accepted|[0-9]{2}:[0-9]{2}/i);
  assert.equal(await filingRow.locator('time').getAttribute('datetime'),filedDate);
  assert.match(await result(a).innerText(),/Checked 26 Nov 2026, 15:20 UTC/);
  assert.equal(await result(a).getByRole('link',{name:'SEC submissions data'}).getAttribute('href'),source('AAPL'));
  assert.equal(await result(b).count(),0);
  advance();
  await submit(b).click();
  await result(b).getByText(/contained no matching forms/).waitFor();
  assert.equal(await result(b).getByRole('link',{name:'SEC submissions data'}).getAttribute('href'),source('MSFT'));
  assert.equal(await result(a).getByRole('link',{name:'Form 10-K/A'}).count(),1);

  advance();
  const oldReply={started:Promise.withResolvers(),release:Promise.withResolvers(),finished:Promise.withResolvers()};
  holdReply=oldReply;
  provider=issuer=>Response.json(feed(issuer,'8-K'));
  await submit(a).click();await oldReply.started.promise;
  await panel(a).getByLabel('Company').selectOption('MSFT');
  assert.equal(await result(a).count(),0);
  advance();
  provider=()=>new Response(null,{status:503});
  await submit(a).click();await result(a).getByText(/could not verify/).waitFor();
  oldReply.release.resolve();await oldReply.finished.promise;
  await a.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await result(a).getByRole('link',{name:/Browse Microsoft/}).getAttribute('href'),browse('MSFT'));
  assert.equal(await result(a).getByText(/no matching forms|Form 8-K/).count(),0);

  advance();delete env.SEC_CONTACT_EMAIL;
  await submit(b).click();await result(b).getByText(/needs an operator contact/).waitFor();
  assert.equal(await result(b).getByRole('link',{name:/Browse Microsoft/}).getAttribute('href'),browse('MSFT'));
  assert.deepEqual(reads,['AAPL','MSFT','AAPL','MSFT']);
  assert.deepEqual(lookups.slice(1),[
    ['student-a','POST',{issuer:'AAPL'}],['student-b','POST',{issuer:'MSFT'}],
    ['student-a','POST',{issuer:'AAPL'}],['student-a','POST',{issuer:'MSFT'}],['student-b','POST',{issuer:'MSFT'}],
  ]);
});
