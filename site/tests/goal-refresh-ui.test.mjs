import assert from "node:assert/strict";
import {createServer} from "vite";
import react from "@vitejs/plugin-react";
import test from "node:test";
import {createRequire} from "node:module";
import {createServer as createNetServer} from "node:net";
import {join} from "node:path";

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require("playwright");}catch{playwright=require(join(process.env.HOME,".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright"));}
const {chromium}=playwright;

const goalResponse=(status)=>({goals:[{id:"goal-1",version:"v1",title:"Refresh test goal",nextStep:"One small step",tone:"gentle",status,timeZone:"Europe/London",schedule:{type:"weekly",time:"09:00",weekday:1},lastResponse:null,nextCheckAt:status==="active"?Date.now()+60_000:null,jobStatus:status,lastDelivery:"sent"}],schedulerReceipt:null});
async function freePort(){
 const probe=createNetServer();await new Promise((resolve,reject)=>{probe.once("error",reject);probe.listen(0,"127.0.0.1",resolve);});
 const address=probe.address();assert.ok(address&&typeof address!=="string");const port=address.port;
 await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));return port;
}

test("Goals refresh on Brief return and focus, and ignore older overlapping reads",{timeout:30_000},async t=>{
 const port=await freePort();
 const server=await createServer({configFile:false,root:process.cwd(),appType:"spa",plugins:[react()],resolve:{alias:{"@":process.cwd()}},server:{host:"127.0.0.1",port,strictPort:true}});
 await server.listen();
 let browser=null;
 t.after(async()=>{await browser?.close();await server.close();});
 const address=server.httpServer.address();assert.ok(address&&typeof address!=="string");
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage();const pageErrors=[];page.on("pageerror",error=>pageErrors.push(error.message));
 await page.goto(`http://127.0.0.1:${port}/tests/goal-refresh-harness.html`);
 const requestCount=()=>page.evaluate(()=>window.__goalRequests.length);
 const waitForRequestCount=count=>page.waitForFunction(expected=>window.__goalRequests.length>=expected,count);
 const respond=(index,status)=>page.evaluate(async({index,value})=>window.__act(async()=>{window.__goalRequests[index].resolve(value);await new Promise(resolve=>setTimeout(resolve,0));}),{index,value:goalResponse(status)});
 await waitForRequestCount(1);

 const initialCount=await requestCount();
 await page.evaluate(async()=>{await window.__act(()=>window.__setGoalsActive(false));await window.__act(()=>window.__setGoalsActive(true));});
 await waitForRequestCount(initialCount+1);
 const latestIndex=await requestCount()-1;
 await respond(latestIndex,"paused");
 await page.getByText("paused · weekly on Monday at 09:00 (Europe/London)").waitFor();
 for(let index=0;index<latestIndex;index++)await respond(index,"active");
 await page.waitForTimeout(50);
 assert.match(await page.locator(".goal-list li").innerText(),/^Refresh test goal[\s\S]*paused/,"late active data must not overwrite the newer paused response");

 const timezoneInput=page.getByLabel("Check-in time zone");
 assert.equal(await timezoneInput.inputValue(),"Europe/London");
 await page.evaluate(()=>window.__act(()=>window.__setTimeZone("Pacific/Auckland")));
 assert.equal(await timezoneInput.inputValue(),"Pacific/Auckland","a new goal follows the current profile timezone");
 await page.getByRole("button",{name:"Edit"}).click();
 assert.equal(await timezoneInput.inputValue(),"Europe/London","editing starts with the saved goal timezone");
 await page.evaluate(()=>window.__act(()=>window.__setTimeZone("America/New_York")));
 assert.equal(await timezoneInput.inputValue(),"Europe/London","profile changes do not overwrite an edited goal timezone");
 await page.getByRole("button",{name:"Cancel editing"}).click();
 assert.equal(await timezoneInput.inputValue(),"America/New_York","cancel resets to the latest profile timezone");

 await page.locator("#goal-title").fill("Timezone reset test goal");
 await page.locator("#goal-step").fill("Save with the current profile zone");
 const beforeSave=await requestCount();
 await page.getByRole("button",{name:"Save goal and enable check-ins"}).click();
 await waitForRequestCount(beforeSave+1);
 assert.equal(await page.evaluate(index=>window.__goalRequests[index].method,beforeSave),"POST");
 const savedBody=await page.evaluate(index=>JSON.parse(window.__goalRequests[index].body),beforeSave);
 assert.equal(savedBody.timeZone,"America/New_York","a new goal persists the latest profile timezone after reset");
 const beforeRefresh=await requestCount();
 await page.evaluate(async index=>window.__act(async()=>{window.__goalRequests[index].resolve({});await new Promise(resolve=>setTimeout(resolve,0));}),beforeSave);
 await waitForRequestCount(beforeRefresh+1);
 await respond(beforeRefresh,"active");

 const beforePairedEvents=await requestCount();
 await page.evaluate(()=>window.__act(()=>{window.dispatchEvent(new Event("focus"));document.dispatchEvent(new Event("visibilitychange"));}));
 await waitForRequestCount(beforePairedEvents+1);
 await page.waitForTimeout(450);
 assert.equal(await requestCount(),beforePairedEvents+1,"focus and visibility events from one return coalesce to a single read");
 await respond(beforePairedEvents,"active");
 await page.getByText("active · weekly on Monday at 09:00 (Europe/London)").waitFor();

 await page.waitForTimeout(410);
 const beforeExternalPause=await requestCount();
 await page.evaluate(()=>window.__act(()=>window.dispatchEvent(new Event("focus"))));
 await waitForRequestCount(beforeExternalPause+1);
 await respond(beforeExternalPause,"paused");
 await page.getByText("paused · weekly on Monday at 09:00 (Europe/London)").waitFor();

 const beforePendingAction=await requestCount();
 await page.getByRole("button",{name:"Resume check-ins"}).evaluate(element=>window.__act(()=>element.click()));
 await waitForRequestCount(beforePendingAction+1);
 assert.equal(await page.evaluate(index=>window.__goalRequests[index].method,beforePendingAction),"POST");
 await page.evaluate(()=>window.__unmountGoals());
 await page.evaluate(async({index,value})=>window.__act(async()=>{window.__goalRequests[index].resolve(value);await new Promise(resolve=>setTimeout(resolve,0));}),{index:beforePendingAction,value:{status:"active"}});
 await page.waitForTimeout(50);
 assert.equal(await requestCount(),beforePendingAction+1,"a completed action after unmount must not start a refresh");
 assert.deepEqual(await page.evaluate(()=>window.__errors),[]);
 assert.deepEqual(pageErrors,[]);
});

test("recent check-in history distinguishes signed declarations from unspecified historic callers",{timeout:30_000},async t=>{
 const port=await freePort();
 const server=await createServer({configFile:false,root:process.cwd(),appType:"spa",plugins:[react()],resolve:{alias:{"@":process.cwd()}},server:{host:"127.0.0.1",port,strictPort:true}});
 await server.listen();
 let browser=null;
 t.after(async()=>{await browser?.close();await server.close();});
 const address=server.httpServer.address();assert.ok(address&&typeof address!=="string");
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage();const pageErrors=[];page.on("pageerror",error=>pageErrors.push(error.message));
 await page.goto(`http://127.0.0.1:${port}/tests/goal-refresh-harness.html`);
 await page.waitForFunction(()=>window.__goalRequests.length===1);
 const history=[
  {runId:"private-run-named",sourcePath:"/api/scheduler/tick",schedulerCredential:{credentialLabel:"Oron wake-up scheduler credential",caller:{automationId:"evening-study",serviceId:"11111111-3333-4444-8888-aaaaaaaabbbb",deploymentId:"22222222-3333-4444-8888-aaaaaaaabbbb",replicaId:"33333333-3333-4444-8888-aaaaaaaabbbb"}},status:"sent",startedAt:Date.parse("2026-11-06T04:39:00Z"),completedAt:Date.parse("2026-11-06T04:39:02Z")},
  {runId:"private-run-1",sourcePath:"/api/scheduler/tick",schedulerCredential:{credentialLabel:"Oron wake-up scheduler credential",requestNonce:"a1b2c3d4e5f60718",signedTimestamp:1793853540},status:"sent",startedAt:Date.parse("2026-11-05T04:39:00Z"),completedAt:Date.parse("2026-11-05T04:39:02Z")},
  {runId:"private-run-2",sourcePath:"/mcp/tools/call#oron_check_goals",status:"uncertain",startedAt:Number.MAX_SAFE_INTEGER,completedAt:Number.MAX_SAFE_INTEGER},
  {runId:"private-run-3",sourcePath:null,status:"failed",startedAt:Date.parse("2026-11-03T04:39:00Z"),completedAt:Date.parse("2026-11-03T04:39:02Z")}
 ];
 const goal={id:"goal-1",version:"v1",title:"History test goal",nextStep:"One small step",tone:"gentle",status:"active",timeZone:"Europe/London",schedule:{type:"weekly",time:"09:00",weekday:1},lastResponse:null,nextCheckAt:Date.now()+60_000,jobStatus:"active",lastDelivery:"sent",lastCheckin:history[0],recentCheckins:history};
 await page.evaluate(async value=>window.__act(async()=>{window.__goalRequests[0].resolve({goals:[value],schedulerReceipt:null});await new Promise(resolve=>setTimeout(resolve,0));}),goal);
 await page.getByText(/^Last check-in: sent · Signed scheduler declaration · automation evening-study/).waitFor();
 const details=page.locator(".goal-list details");await details.waitFor();
 assert.equal(await details.getAttribute("open"),null,"history stays collapsed initially");
 assert.match(await details.locator("summary").innerText(),/Recent check-in history \(4\)/);
 await details.locator("summary").click();
 const rows=details.locator("ol li");assert.equal(await rows.count(),4);
 const rendered=await details.innerText();
 assert.match(rendered,/automation evening-study · service 11111111.+deployment 22222222.+replica 33333333/);
 assert.match(rendered,/Oron wake-up scheduler credential · process\/task unverified/);
 assert.match(rendered,/MCP goal-only check · calling task unverified/);
 assert.match(rendered,/Unknown \(historical check-in\)/);
 assert.match(rendered,/delivery uncertain/);assert.match(rendered,/failed/);
 assert.match(rendered,/Time unknown/,'invalid timestamps render a safe fallback');
 assert.match(rendered,/5 Nov 2026/,'each receipt includes a localized timestamp');
 for(const id of history.map(item=>item.runId))assert.equal(rendered.includes(id),false,"internal run IDs are not rendered");
 assert.equal(rendered.includes("private-run"),false);
 assert.equal(rendered.includes("a1b2c3d4e5f60718"),false,"request nonces remain internal correlation metadata");
 assert.equal(rendered.includes("1793853540"),false,"signed timestamps are not repeated in the summary");
 assert.equal(rendered.includes("named automation"),false);
 assert.deepEqual(pageErrors,[]);
});

test("a student checks in on the web, changes the next step and stops the goal",{timeout:30_000},async t=>{
 const port=await freePort();
 const server=await createServer({configFile:false,root:process.cwd(),appType:"spa",plugins:[react()],resolve:{alias:{"@":process.cwd()}},server:{host:"127.0.0.1",port,strictPort:true}});
 await server.listen();let browser;
 t.after(async()=>{await browser?.close();await server.close();});
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage();
 await page.goto(`http://127.0.0.1:${port}/tests/goal-refresh-harness.html`);
 let pending=0;
 const next=async(value)=>{
  const index=pending++;
  await page.waitForFunction(i=>window.__goalRequests.length>i,index);
  return page.evaluate(async({i,data})=>{
   const item=window.__goalRequests[i];
   const body=item.body?JSON.parse(item.body):null;
   await window.__act(async()=>{item.resolve(data);await new Promise(done=>setTimeout(done,0));});
   return body;
  },{i:index,data:value});
 };
 const current=goalResponse("active");
 current.goals[0].title="Prepare for a materials exam";
 current.goals[0].lastCheckin={runId:"web-fixture-run",status:"sent",sourcePath:null,startedAt:Date.now(),completedAt:Date.now()};
 await next(current);
 const submit=async(text,answer,version)=>{
  await page.getByLabel("How did it go?").fill(text);
  await page.getByRole("button",{name:"Send check-in reply"}).click();
  assert.deepEqual(await next({answer}),{operation:"reply",text,version,runId:"web-fixture-run"});
 };
 await submit("I did half of it","Progress counts. Your goal is still open","v1");
 await next(current);
 await page.getByText("Progress counts. Your goal is still open").waitFor();
 await submit("next step: Try one diagram","Updated. Next step: Try one diagram","v1");
 current.goals[0].nextStep="Try one diagram";current.goals[0].version="v2";
 await next(current);
 await page.getByText("Next step: Try one diagram",{exact:true}).waitFor();
 await submit("stop","Future check-ins stopped","v2");
 current.goals[0].status="paused";current.goals[0].version="v3";current.goals[0].nextCheckAt=null;
 await next(current);
 await page.getByRole("button",{name:"Resume check-ins"}).waitFor();
 assert.equal(await page.getByLabel("How did it go?").count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__errors),[]);
});
