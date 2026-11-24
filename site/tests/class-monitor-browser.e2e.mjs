import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import path from 'node:path';
import {createClassMonitor} from '../scripts/personal-inbox-bridge/class-monitor.mjs';
import {fillClassCode} from '../scripts/personal-inbox-bridge/class-browser.mjs';

test('WhatsApp event reaches a real Chromium code field with a durable claim and no network submission',{timeout:20_000},async()=>{
 const require=createRequire(import.meta.url);
 const {chromium}=require(process.env.ORON_PLAYWRIGHT_MODULE||path.join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
 const browser=await chromium.launch({headless:true});
 try {
  const page=await browser.newPage();let requests=0;
  await page.route('**/*',route=>{
   requests++;
   assert.equal(route.request().url(),'https://venio.kcl.ac.uk/');
   return route.fulfill({contentType:'text/html',body:'<title>Disposable code field fixture</title><label>Attendance code<input></label>'});
  });
  await page.goto('https://venio.kcl.ac.uk/');
  const files=new Map(),results=[];
  const spool={read:async key=>{if(!files.has(key))throw Object.assign(new Error('Missing'),{code:'ENOENT'});return files.get(key);},write:async(key,value)=>{files.set(key,value);}};
  const monitor=createClassMonitor({spool,fill:request=>fillClassCode(page,request),report:value=>results.push(value)});
  monitor.setGroups(['123@g.us','456@g.us']);
  const at=Date.now();monitor.setWindow({status:'complete',checkedAt:at,validUntil:at+60_000,classes:[{id:'fixture',start:at-1000,end:at+3600_000}]});
  for(let index=0;index<10;index++){
   const code=String(index).padStart(4,'0');
   await monitor.onUpsert('notify',[{key:{remoteJid:'123@g.us',id:'fixture-'+index},message:{conversation:code},messageTimestamp:Math.floor(Date.now()/1000)}]);
   assert.equal(await page.getByRole('textbox',{name:'Attendance code'}).inputValue(),code);
  }
  assert.equal(results.length,10);assert.ok(results.every(result=>result.status==='filled'));
  assert.equal(requests,1);
  const sorted=results.map(result=>result.elapsedMs).sort((a,b)=>a-b);
  console.log(JSON.stringify({fixtureOnly:true,samples:10,p50Ms:sorted[4],p95Ms:sorted[9],transport:'simulated WhatsApp, in-memory claim, real Chromium'}));
 } finally {await browser.close();}
});
