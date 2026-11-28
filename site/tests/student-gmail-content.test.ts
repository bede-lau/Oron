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
test('separate content consent reads only selected message without persistence',async t=>{
 const f=await setup(t),review=await f.review(contentApi,sub);
 assert.equal((await f.post(contentApi,{operation:'confirm',version:review})).status,200);
 const version=(await f.status(contentApi)).version;
 const body={operation:'readContent',version,metadataVersion:f.metadataVersion,selection:f.selection,consent:'read'};
 assert.equal((await f.post(contentApi,{...body,consent:false})).status,400);assert.equal(f.contentCalls.length,0);
 assert.equal((await f.post(contentApi,body,'student-b')).status,409);assert.equal(f.contentCalls.length,0);
 const response=await f.post(contentApi,body);assert.equal(response.status,200);
 const value=await response.json() as {header:{subject:string};body:string;checkedAt:number};
 assert.equal(value.header.subject,'Review <b>notes</b>');assert.equal(value.body,'Private message for '+sub+'\nKeep <b>this literal</b>.');assert.ok(value.checkedAt);
 assert.equal(f.contentCalls.length,1);assert.match(f.contentCalls[0],/\/m0\?/);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all()),/Private message|Keep <b>this literal/);
 assert.equal((await f.post(contentApi,{operation:'disconnect',version})).status,200);
 assert.equal((await f.post(contentApi,body)).status,409);
 assert.equal((await f.post(mailApi,{operation:'read',version:f.metadataVersion,mode:'recent'})).status,200);
});
test('mismatched Google account cannot confirm content access',async t=>{
 const f=await setup(t),review=await f.review(contentApi,'different-account');
 assert.equal((await f.post(contentApi,{operation:'confirm',version:review})).status,409);
 assert.equal(f.contentCalls.length,0);
});
test('provider redirect and revocation during read discard content',async t=>{
 const f=await setup(t),review=await f.review(contentApi,sub);assert.equal((await f.post(contentApi,{operation:'confirm',version:review})).status,200);
 const version=(await f.status(contentApi)).version,body={operation:'readContent',version,metadataVersion:f.metadataVersion,selection:f.selection,consent:'read'};
 f.atContentRead(async()=>new Response(null,{status:302,headers:{Location:'https://example.test/'}}));assert.equal((await f.post(contentApi,body)).status,502);
 f.atContentRead(async()=>{assert.equal((await f.post(contentApi,{operation:'disconnect',version})).status,200);});
 const response=await f.post(contentApi,body);assert.equal(response.status,409);assert.doesNotMatch(await response.text(),/Private message/);
});
