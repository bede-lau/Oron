import assert from "node:assert/strict";
import {createServer} from "vite";
import react from "@vitejs/plugin-react";
import test from "node:test";
import {createRequire} from "node:module";
import {join} from "node:path";

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require("playwright");}catch{playwright=require(process.env.ORON_PLAYWRIGHT_MODULE||join(process.env.HOME,".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright"));}
const {chromium}=playwright;

test("public watches preview without sending, send only on the explicit control, and keep pause, resume and next-check",{timeout:30_000},async t=>{
 const server=await createServer({configFile:false,root:process.cwd(),appType:"spa",plugins:[react()],resolve:{alias:{"@":process.cwd()}},server:{host:"127.0.0.1",port:0}});
 await server.listen();
 let browser=null;
 t.after(async()=>{await browser?.close();await server.close();});
 const address=server.httpServer.address();assert.ok(address&&typeof address!=="string");
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage();const pageErrors=[];page.on("pageerror",error=>pageErrors.push(error.message));
 await page.goto(`http://127.0.0.1:${address.port}/tests/watch-controls-harness.html`);
 const topic=page.locator("li",{hasText:"Synthetic topic watch"}).first();
 const snapshot=page.locator("li",{hasText:"Synthetic snapshot watch"}).first();
 await topic.waitFor();
 const checks=()=>page.evaluate(()=>window.__calls.filter(call=>call.path.endsWith("/check")));

 assert.equal(await snapshot.getByRole("button",{name:"Preview matches"}).count(),0,"saved-source snapshot watches get no public check controls");
 assert.equal(await snapshot.getByRole("button",{name:"Check and send to Telegram"}).count(),0);

 await page.evaluate(()=>{window.__checkResult={checked:true,notified:false,reason:"Preview of current matches.",matchCount:3,preview:[
  {title:"Synthetic match one",url:"https://example.com/one",summary:"First synthetic summary."},
  {title:"Synthetic insecure match",url:"http://example.com/insecure",summary:"Must not be shown."},
  {title:"Synthetic script match",url:"javascript:alert(1)",summary:"Must not be shown."},
 ]};});
 await topic.getByRole("button",{name:"Preview matches"}).click();
 const region=topic.getByRole("region",{name:"Preview for Synthetic topic watch"});
 await region.waitFor();
 assert.deepEqual(await checks(),[{path:"/api/followups/watch-topic/check",method:"POST",body:{sendDigest:false}}]);
 assert.match(await region.innerText(),/nothing was sent to Telegram/);
 assert.match(await region.innerText(),/Synthetic match one[\s\S]*First synthetic summary\./);
 assert.deepEqual(await region.locator("a").evaluateAll(links=>links.map(link=>link.getAttribute("href"))),["https://example.com/one"],"only HTTPS citations are linked");
 assert.doesNotMatch(await region.innerText(),/insecure|script match/);

 await page.evaluate(()=>window.__setDeliveryReady(false));
 const send=topic.getByRole("button",{name:"Check and send to Telegram"});
 await topic.getByText("Sending is unavailable until Telegram delivery is set up.").waitFor();
 assert.equal(await send.isDisabled(),true,"send is disabled when delivery is unavailable");
 assert.equal(await topic.getByRole("button",{name:"Preview matches"}).isDisabled(),false,"preview stays available");
 assert.equal((await checks()).length,1);

 await page.evaluate(()=>{window.__setDeliveryReady(true);window.__checkResult={checked:true,notified:true,reason:"Sent.",matchCount:2,preview:[]};});
 await page.waitForFunction(()=>![...document.querySelectorAll("button")].find(button=>button.textContent==="Check and send to Telegram").disabled);
 await send.click();
 await page.getByText("Checked now: sent a digest with 2 current search-cited matches to Telegram.").waitFor();
 assert.deepEqual((await checks())[1],{path:"/api/followups/watch-topic/check",method:"POST",body:{sendDigest:true}});
 assert.equal(await region.count(),0,"a send clears the earlier preview");

 await topic.getByRole("button",{name:"Change next check"}).click();
 const input=topic.getByLabel("Next check time");
 assert.match(await input.getAttribute("min"),/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/,"the next-check dialog keeps its minimum");
 await topic.getByRole("button",{name:"Cancel"}).click();

 await topic.getByRole("button",{name:"Pause",exact:true}).click();
 await topic.getByRole("button",{name:"Resume"}).waitFor();
 assert.equal(await topic.getByRole("button",{name:"Preview matches"}).count(),0,"paused watches get no check controls");
 await topic.getByRole("button",{name:"Resume"}).click();
 await topic.getByRole("button",{name:"Preview matches"}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__calls.filter(call=>/\/(stop|resume)$/.test(call.path)).map(call=>call.path)),["/api/followups/watch-topic/stop","/api/followups/watch-topic/resume"]);
 assert.deepEqual(await page.evaluate(()=>window.__errors),[]);
 assert.deepEqual(pageErrors,[]);
});
