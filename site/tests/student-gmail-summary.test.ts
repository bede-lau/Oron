import test from 'node:test';
import assert from 'node:assert/strict';
import {googleFixture,mailApi,contentApi} from './student-google-calendar-fixture.ts';
const actor='student-a',sub='fixture-a-111111';
async function setup(t:import('node:test').TestContext){
 const f=googleFixture();f.enableMail();f.enableContent();t.after(f.close);
 const post=(api:string,body:object,who=actor)=>f.request(who,api,'POST',body);
 const status=async(api:string)=>await (await f.request(actor,api)).json() as {phase:string;version:string};
 const review=async(api:string,account:string)=>{
  const started=await post(api,{operation:'start'});assert.equal(started.status,200);
  const auth=new URL((await started.json() as {url:string}).url);
  assert.equal(auth.searchParams.get('scope'),api===mailApi?'openid https://www.googleapis.com/auth/gmail.metadata':'openid https://www.googleapis.com/auth/gmail.readonly');
  assert.equal((await f.request(actor,f.approvalPath(auth,account))).status,303);
  return (await status(api)).version;
 };
 const mv=await review(mailApi,sub);assert.equal((await post(mailApi,{operation:'confirm',version:mv})).status,200);
 const metadataVersion=(await status(mailApi)).version;
 const selected=await (await post(mailApi,{operation:'read',version:metadataVersion,mode:'subject',subject:'Review <b>notes</b>'})).json() as {headers:{contentSelection:string}[]};
 const selection=selected.headers[0].contentSelection;assert.ok(selection);
 return {...f,post,status,review,metadataVersion,selection};
}
test('selected message summary requires its proof, checks source, and never persists text',async t=>{
 const f=await setup(t),review=await f.review(contentApi,sub);assert.equal((await f.post(contentApi,{operation:'confirm',version:review})).status,200);
 const version=(await f.status(contentApi)).version;
 const read={operation:'readContent',version,metadataVersion:f.metadataVersion,selection:f.selection,consent:'read'};
 assert.equal((await (await f.post(contentApi,read)).json() as {summaryProof?:string}).summaryProof,undefined);
 Object.assign(f.config,{STUDENT_GMAIL_SUMMARY_MODEL:'gpt-6-luna',OPENAI_API_KEY:'fixture-key'});
 const shown=await (await f.post(contentApi,read)).json() as {body:string;summaryProof:string};assert.ok(shown.summaryProof);
 const request={operation:'summarizeContent',version,metadataVersion:f.metadataVersion,selection:f.selection,summaryProof:shown.summaryProof,consent:'summarize'};
 const google=globalThis.fetch;let calls=0,mode='success';
 globalThis.fetch=async(target,init)=>{
  if(String(target)!=='https://api.openai.com/v1/responses')return google(target,init);
  calls++;const body=JSON.parse(String(init?.body));assert.equal(body.store,false);assert.equal(body.input,shown.body);assert.equal(body.tools,undefined);assert.doesNotMatch(JSON.stringify(body),/Review|example\.test/);
  if(mode==='redirect')return new Response(null,{status:302,headers:{Location:'https://example.test'}});
  if(mode==='incomplete')return Response.json({status:'incomplete',output:[]});
  if(mode==='refusal')return Response.json({status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'No'}]}]});
  if(mode==='revoke')f.allow([]);
  return Response.json({status:'completed',output:[{type:'reasoning',summary:[]},{type:'message',content:[{type:'output_text',text:'A brief summary'}]}]});
 };
 assert.equal((await f.post(contentApi,{...request,consent:'read'})).status,400);
 assert.equal((await f.post(contentApi,{...request,summaryProof:request.summaryProof+'x'})).status,409);
 assert.equal(calls,0);
 const ok=await f.post(contentApi,request);assert.equal(ok.status,200);assert.deepEqual(Object.keys(await ok.json()).sort(),['checkedAt','summary']);
 for(const failure of ['redirect','incomplete','refusal']){mode=failure;assert.equal((await f.post(contentApi,request)).status,502);}
 mode='success';for(let i=0;i<4;i++)assert.equal((await f.post(contentApi,request)).status,200);
 assert.equal((await f.post(contentApi,request)).status,429);assert.equal(calls,8);
 f.sqlite.prepare("DELETE FROM keys WHERE key LIKE 'student-gmail-summary-limit:%'").run();
 mode='revoke';assert.notEqual((await f.post(contentApi,request)).status,200);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all()),/Private message|A brief summary/);
});
test('changed selected body is rejected before and after model transfer',async t=>{
 const f=await setup(t),review=await f.review(contentApi,sub);assert.equal((await f.post(contentApi,{operation:'confirm',version:review})).status,200);
 const version=(await f.status(contentApi)).version;Object.assign(f.config,{STUDENT_GMAIL_SUMMARY_MODEL:'gpt-6-luna',OPENAI_API_KEY:'fixture-key'});
 const read={operation:'readContent',version,metadataVersion:f.metadataVersion,selection:f.selection,consent:'read'};
 const shown=await (await f.post(contentApi,read)).json() as {summaryProof:string};
 const request={...read,operation:'summarizeContent',summaryProof:shown.summaryProof,consent:'summarize'};
 const changed=()=>Response.json({id:'m0',labelIds:['INBOX'],internalDate:String(Date.UTC(2026,10,25,8,0)),payload:{mimeType:'text/plain',headers:[{name:'Subject',value:'Review <b>notes</b>'},{name:'From',value:sub+'@example.test'}],body:{data:Buffer.from('changed body').toString('base64url')}}});
 const google=globalThis.fetch;let calls=0;
 globalThis.fetch=async(target,init)=>{if(String(target)!=='https://api.openai.com/v1/responses')return google(target,init);calls++;f.atContentRead(async()=>changed());return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Summary'}]}]});};
 f.atContentRead(async()=>changed());assert.equal((await f.post(contentApi,request)).status,409);assert.equal(calls,0);
 f.atContentRead(undefined);assert.equal((await f.post(contentApi,request)).status,409);assert.equal(calls,1);
});
