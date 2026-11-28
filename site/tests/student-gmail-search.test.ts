import test from 'node:test';
import assert from 'node:assert/strict';
import {googleFixture,mailApi,contentApi} from './student-google-calendar-fixture.ts';
const actor='student-a',sub='fixture-a-111111';
async function setup(t:import('node:test').TestContext){
 const f=googleFixture();f.enableMail();f.enableContent();t.after(f.close);
 const post=(api:string,body:object,who=actor)=>f.request(who,api,'POST',body);
 const status=async(api:string)=>(await (await f.request(actor,api)).json() as {version:string}).version;
 for(const api of [mailApi,contentApi]){
  const started=await post(api,{operation:'start'});assert.equal(started.status,200);
  const auth=new URL((await started.json() as {url:string}).url);
  assert.equal((await f.request(actor,f.approvalPath(auth,sub))).status,303);
  const review=await status(api);assert.equal((await post(api,{operation:'confirm',version:review})).status,200);
 }
 return {...f,post,version:await status(contentApi),metadataVersion:await status(mailApi)};
}
test('search uses exact query and returns verified inbox headers with sealed pagination',async t=>{
 const f=await setup(t),query='from:teacher@example.test has:attachment & urgent',request={operation:'searchInbox',version:f.version,metadataVersion:f.metadataVersion,query,consent:'search'};
 const response=await f.post(contentApi,request);assert.equal(response.status,200);
 const first=await response.json() as {headers:{resultKey:string;contentSelection:string}[];checked:number;skipped:number;checkedAt:number;cursor:string};
 assert.equal(first.headers.length,1);assert.equal(first.checked,1);assert.equal(first.skipped,1);assert.ok(first.checkedAt);assert.ok(first.cursor);assert.ok(first.headers[0].contentSelection);
 const url=new URL(f.searchCalls[0]);assert.equal(url.searchParams.get('q'),query);assert.equal(url.searchParams.get('labelIds'),'INBOX');assert.equal(url.searchParams.get('includeSpamTrash'),'false');assert.ok(!first.cursor.includes('second-search-page'));
 const second=await f.post(contentApi,{...request,cursor:first.cursor});assert.equal(second.status,200);
 const page=await second.json() as {headers:{resultKey:string}[]};assert.ok(page.headers.some(h=>h.resultKey===first.headers[0].resultKey));
 assert.equal((await f.post(contentApi,{...request,cursor:'second-search-page'})).status,409);
 assert.equal((await f.post(contentApi,{...request,cursor:first.cursor+'.extra'})).status,409);
 assert.equal((await f.post(contentApi,{...request,query:'different',cursor:first.cursor})).status,409);
 assert.equal((await f.post(contentApi,{...request,cursor:first.cursor.slice(0,-1)+'!'})).status,409);
 assert.equal((await f.post(contentApi,{...request,consent:'read'})).status,400);
 assert.equal((await f.post(contentApi,{...request,unexpected:true})).status,400);
 assert.equal(f.contentCalls.length,0);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all()),/teacher@example\.test|has:attachment/);
});
test('search rejects malformed provider pages and discards results on disconnect',async t=>{
 const f=await setup(t),request={operation:'searchInbox',version:f.version,metadataVersion:f.metadataVersion,query:'course',consent:'search'};
 f.atInboxSearch(async()=>Response.json({messages:[{id:'bad/id'}]}));assert.equal((await f.post(contentApi,request)).status,502);
 f.atInboxSearch(async()=>new Response(null,{status:302,headers:{Location:'https://example.test'}}));assert.equal((await f.post(contentApi,request)).status,502);
 f.atInboxSearch(async()=>{assert.equal((await f.post(contentApi,{operation:'disconnect',version:f.version})).status,200);});
 assert.equal((await f.post(contentApi,request)).status,409);
});

test('opaque page tokens round trip and repeated provider tokens fail closed',async t=>{
 const f=await setup(t),request={operation:'searchInbox',version:f.version,metadataVersion:f.metadataVersion,query:'course',consent:'search'};
 const token='opaque+/= token';
 f.atInboxSearch(async()=>Response.json({messages:[],nextPageToken:token}));
 const first=await f.post(contentApi,request);assert.equal(first.status,200);
 const cursor=(await first.json() as {cursor:string}).cursor;
 assert.equal((await f.post(contentApi,{...request,cursor})).status,502);
 assert.equal(new URL(f.searchCalls.at(-1)!).searchParams.get('pageToken'),token);
});
