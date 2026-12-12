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
const limit=20000,tail="https://arxiv.org/abs/2401.12345";
const modifier=process.platform==="darwin"?"Meta":"Control";

test("the link box never truncates pasted text: over the limit it says so and blocks preview; repeated papers keep reviewer edits",{timeout:60_000},async t=>{
 const server=await createServer({configFile:false,root:process.cwd(),appType:"spa",plugins:[react()],resolve:{alias:{"@":process.cwd()}},server:{host:"127.0.0.1",port:0}});
 await server.listen();
 let browser=null;
 t.after(async()=>{await browser?.close();await server.close();});
 const address=server.httpServer.address();assert.ok(address&&typeof address!=="string");
 const origin=`http://127.0.0.1:${address.port}`;
 browser=await chromium.launch({headless:true,executablePath:process.env.ORON_CHROMIUM_PATH||undefined});
 const context=await browser.newContext();
 await context.grantPermissions(["clipboard-read","clipboard-write"],{origin});
 const page=await context.newPage();const pageErrors=[];page.on("pageerror",error=>pageErrors.push(error.message));
 await page.goto(`${origin}/tests/research-paper-batch-harness.html`);
 const area=page.getByLabel("arXiv links from bookmarks or notes");
 const previewButton=page.getByRole("button",{name:/^(Preview papers|Add to list)$/});
 const alert=page.getByRole("alert");
 await area.waitFor();
 assert.equal(await area.getAttribute("maxlength"),null,"no native limit that could cut the text");
 const paste=async text=>{await page.evaluate(value=>navigator.clipboard.writeText(value),text);await area.focus();await page.keyboard.press(`${modifier}+V`);};
 const caretToStart=()=>area.evaluate(element=>{element.focus();element.setSelectionRange(0,0);});
 const previews=()=>page.evaluate(()=>window.__calls.filter(call=>call.path==="/api/wiki/papers/preview"));

 // One character over: with a native maxLength the tail became 2401.1234, a different valid paper.
 const over=`#${"#".repeat(limit-tail.length-1)}\n${tail}`;
 assert.equal(over.length,limit+1);
 await paste(over);
 await alert.waitFor();
 assert.equal(await area.inputValue(),over,"a real clipboard paste over the limit is kept whole");
 assert.match(await alert.innerText(),/1 character over the 20,000 limit\. Nothing was cut\./);
 assert.equal(await previewButton.isDisabled(),true);
 assert.equal(await area.getAttribute("aria-invalid"),"true");
 await previewButton.click({force:true});
 assert.equal((await previews()).length,0,"nothing is sent while over the limit");

 // Rectify by deleting one character: exactly at the limit previews the untruncated id.
 await caretToStart();await page.keyboard.press("Delete");
 await alert.waitFor({state:"detached"});
 assert.equal((await area.inputValue()).length,limit);
 assert.equal(await previewButton.isDisabled(),false);
 await page.evaluate(()=>{window.__previews.push({entries:[{id:"2401.12345",url:"https://arxiv.org/abs/2401.12345",title:"",duplicates:0,existingId:null},{id:"2401.00002",url:"https://arxiv.org/abs/2401.00002v1",title:"",duplicates:0,existingId:null},{id:"2401.00003",url:"https://arxiv.org/abs/2401.00003",title:"",duplicates:0,existingId:null}],invalid:[],overLimit:0,ignoredLines:1});});
 await previewButton.click();
 await page.getByRole("heading",{name:/Papers to review/}).waitFor();
 const sent=await previews();
 assert.equal(sent.length,1);
 assert.equal(sent[0].body.text.length,limit);
 assert.equal(sent[0].body.text.endsWith(tail),true,"the five-digit id reaches preview intact");

 // Insertion in the middle of text at the limit, typed and pasted, is kept and reported.
 await caretToStart();await page.keyboard.type("ab");
 assert.equal((await area.inputValue()).length,limit+2);
 assert.match(await alert.innerText(),/2 characters over/);
 await paste("cde");
 assert.equal((await area.inputValue()).startsWith("abcde#"),true);
 assert.match(await alert.innerText(),/5 characters over/);
 assert.equal(await previewButton.isDisabled(),true);

 // Replacing a selection with a longer paste, then with a shorter one.
 await area.press(`${modifier}+A`);await paste(`${"x".repeat(limit)}\n${tail}`);
 assert.equal((await area.inputValue()).endsWith(tail),true);
 assert.match(await alert.innerText(),new RegExp(`${tail.length+1} characters over`));
 assert.equal(await previewButton.isDisabled(),true);
 await area.press(`${modifier}+A`);
 await paste("[Label Two](https://arxiv.org/abs/2401.00002v9)\n[Label Three](https://arxiv.org/abs/2401.00003)\n[Label One](https://arxiv.org/abs/2401.12345)");
 await alert.waitFor({state:"detached"});
 assert.equal(await previewButton.isDisabled(),false);

 // A reviewer's title, and a title the reviewer cleared on purpose, survive a later labelled repeat; an untouched empty one adopts it.
 const title=id=>page.locator(`[id="paper-batch-title-${id}"]`);
 await title("2401.12345").fill("Reviewer title");
 await title("2401.00003").fill("x");await title("2401.00003").fill("");
 await page.evaluate(()=>{window.__previews.push({entries:[{id:"2401.00002",url:"https://arxiv.org/abs/2401.00002v9",title:"Label Two",duplicates:0,existingId:null},{id:"2401.00003",url:"https://arxiv.org/abs/2401.00003",title:"Label Three",duplicates:0,existingId:null},{id:"2401.12345",url:"https://arxiv.org/abs/2401.12345",title:"Label One",duplicates:0,existingId:null}],invalid:[],overLimit:0,ignoredLines:0});});
 await previewButton.click();
 await page.waitForFunction(()=>window.__calls.filter(call=>call.path==="/api/wiki/papers/preview").length===2&&!document.querySelector("#paper-batch-links").disabled);
 assert.equal(await title("2401.12345").inputValue(),"Reviewer title");
 assert.equal(await title("2401.00002").inputValue(),"Label Two");
 assert.equal(await title("2401.00003").inputValue(),"");
 assert.equal(await page.locator(".paper-batch-row").count(),3);
 await page.getByRole("button",{name:/^Save 3 /}).click();
 await page.getByText("3 saved").waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__calls.filter(call=>call.path==="save").map(call=>[call.body.url,call.body.title])),[
  ["https://arxiv.org/abs/2401.12345","Reviewer title"],["https://arxiv.org/abs/2401.00002v1","Label Two"],["https://arxiv.org/abs/2401.00003",""],
 ]);
 assert.deepEqual(pageErrors,[]);
});

test('historical paper text preserves the last arXiv digit until the user removes excess',{timeout:60_000},async t=>{
 const server=await createServer({configFile:false,root:process.cwd(),appType:"spa",plugins:[react()],resolve:{alias:{"@":process.cwd()}},server:{host:"127.0.0.1",port:0}});
 await server.listen();
 let browser;
 t.after(async()=>{await browser?.close();await server.close();});
 const address=server.httpServer.address();assert.ok(address&&typeof address!=="string");
 const origin=`http://127.0.0.1:${address.port}`;
 browser=await chromium.launch({headless:true,executablePath:process.env.ORON_CHROMIUM_PATH||undefined});
 const context=await browser.newContext();
 await context.grantPermissions(["clipboard-read","clipboard-write"],{origin});
 const page=await context.newPage();page.setDefaultTimeout(4000);
 await page.goto(origin+"/tests/research-paper-batch-harness.html");
 const area=page.getByLabel("arXiv links from bookmarks or notes"),button=page.getByRole("button",{name:"Preview papers"});
 await area.waitFor();
 const url="https://arxiv.org/abs/2601.12345",atLimit="#".repeat(20000-url.length-1)+"\n"+url;
 for(const excess of [1,17]){
  const input="#".repeat(excess)+atLimit;
  await area.fill("");
  await page.evaluate(value=>navigator.clipboard.writeText(value),input);
  await area.focus();await page.keyboard.press(`${modifier}+V`);
  const pasted=await area.inputValue();
  assert.equal(pasted.length,input.length,"the actual pasted text retains its full length");
  assert.ok(pasted.endsWith(url),"the last arXiv identifier is intact");
  assert.equal(await button.isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.__calls.length),0);
 }
 await area.fill(atLimit);
 assert.equal(await button.isEnabled(),true);
 await page.evaluate(()=>window.__previews.push({entries:[],invalid:[],overLimit:0,ignoredLines:1}));
 await button.click();await page.waitForFunction(()=>window.__calls.length===1);
 const sent=await page.evaluate(()=>window.__calls[0]);
 assert.equal(sent.path,"/api/wiki/papers/preview");
 assert.equal(sent.body.text,atLimit);
});
