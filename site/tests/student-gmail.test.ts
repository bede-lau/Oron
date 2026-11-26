import test from 'node:test';
import assert from 'node:assert/strict';
import {googleFixture,mailApi,type GoogleOptions} from './student-google-calendar-fixture.ts';

function setup(){
 const f=googleFixture();f.enableMail();
 const op=(actor:string,body:object)=>f.request(actor,mailApi,'POST',body);
 const status=async(actor:string)=>(await (await f.request(actor,mailApi)).json()) as {phase:string;version:string};
 async function flow(actor:string,sub:string,opts:GoogleOptions={}){
  const response=await op(actor,{operation:'start'});assert.equal(response.status,200);
  const auth=new URL((await response.json() as {url:string}).url);
  assert.equal(auth.searchParams.get('scope'),'openid https://www.googleapis.com/auth/gmail.metadata');
  assert.equal(auth.searchParams.get('include_granted_scopes'),'false');assert.equal(auth.searchParams.get('code_challenge_method'),'S256');
  return f.approvalPath(auth,sub,opts);
 }
 async function connect(actor:string,sub:string,opts:GoogleOptions={}){
  assert.equal((await f.request(actor,await flow(actor,sub,opts))).status,303);
  const review=await status(actor);assert.equal(review.phase,'review');
  assert.equal((await op(actor,{operation:'read',mode:'recent',version:review.version})).status,409);
  assert.equal((await op(actor,{operation:'confirm',version:review.version})).status,200);
  return (await status(actor)).version;
 }
 const read=(actor:string,version:string,subject?:string)=>op(actor,{operation:'read',version,...(subject===undefined?{mode:'recent'}:{mode:'subject',subject})});
 return {...f,mailOp:op,mailStatus:status,flow,mailConnect:connect,read};
}
const a='student-a',b='student-b',sa='fixture-a-111111',sb='fixture-b-222222';
test('bounded private header read, local exact subject and independently linked Calendar and Gmail accounts',async t=>{
 const f=setup();t.after(f.close);
 const cal=await f.connect(a,'other-calendar-account');
 const one=await f.mailConnect(a,sa);
 assert.equal((await f.request(b,await f.flow(b,sa))).status,409);
 const two=await f.mailConnect(b,sb);assert.equal(f.mailCalls.length,0);
 for(const who of [null,'outsider','private-owner'])assert.ok((await f.request(who,mailApi)).status>=400);
 assert.equal((await f.read(b,one)).status,409);
 const exact=await f.read(a,one,' rEVIEw <b>notes</b> ');
 assert.equal(exact.status,200);assert.equal(exact.headers.get('cache-control'),'no-store');
 const result=await exact.json() as {checked:number;skipped:number;more:boolean;headers:{from:string;subject:string}[]};
 assert.equal(result.checked,10);assert.equal(result.skipped,2);assert.equal(result.more,true);
 assert.equal(result.headers.length,1);assert.equal(result.headers[0].subject,'Review <b>notes</b>');assert.equal(result.headers[0].from,sa+'@example.test');
 assert.equal(f.mailCalls.length,13);assert.equal((await (await f.read(a,one,'Review')).json() as typeof result).headers.length,0);
 const unicode=await (await f.read(a,one,'RÉSUMÉ'.normalize('NFD'))).json() as typeof result;assert.equal(unicode.headers.length,1);assert.equal(unicode.headers[0].subject,'Résumé');
 const recent=await (await f.read(b,two)).text();assert.match(recent,/fixture-b-222222/);assert.doesNotMatch(recent,/fixture-a|private body|private snippet|payload|fixture-access/);
 const stored=JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all());assert.doesNotMatch(stored,/fixture-a-111111|fixture-b-222222|fixture-access-|fixture-refresh-|Review <b>|example.test/);
 assert.equal((await f.mailOp(a,{operation:'read',mode:'recent',version:one,q:'in:anywhere'})).status,400);
 assert.equal((await f.mailOp(a,{operation:'disconnect',version:one})).status,200);assert.equal((await f.status(a)).version,cal.version);
 assert.equal((await f.mailStatus(b)).version,two);assert.equal((await f.read(a,one)).status,409);
});
test('exact grant, caller, identity and project checks before Gmail access',async t=>{
 const f=setup();t.after(f.close);delete f.config.STUDENT_GOOGLE_CLIENT_ID;delete f.config.STUDENT_GOOGLE_CLIENT_SECRET;
 for(const opts of [{scope:'openid https://www.googleapis.com/auth/gmail.readonly'},{accessSub:sb},{nonce:'mismatch'},{badSignature:true}]){
  const path=await f.flow(a,sa,opts);assert.equal((await f.request(b,path)).status,409);assert.equal((await f.request(a,path)).status,409);
 }
 const active=await f.mailConnect(a,sa,{short:true,refreshSub:sb});assert.equal((await f.read(a,active)).status,409);assert.equal(f.mailCalls.length,0);
 f.config.STUDENT_GMAIL_PROJECT_NUMBER='771122';f.config.STUDENT_GMAIL_CLIENT_ID='771122-same.apps.googleusercontent.com';
 assert.equal((await f.mailOp(b,{operation:'start'})).status,503);
 f.config.STUDENT_GMAIL_PARTICIPANTS=JSON.stringify([a]);assert.equal((await f.request(b,mailApi)).status,404);assert.equal((await f.landing(b)).props.gmail,false);
});
test('revocation during read discards the result, restored student must reconnect; stale refresh cannot resurrect',async t=>{
 const f=setup();t.after(f.close);const one=await f.mailConnect(a,sa);
 const admin='/api/student-workspace-access';
 f.atInbox(async()=>{assert.equal((await f.request('private-owner',admin,'POST',{actor:a,active:false,generation:null})).status,200);});
 assert.ok((await f.read(a,one)).status>=400);assert.equal(f.mailCalls.length,1);
 const grant=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-workspace-access:*'").get()!.value;
 assert.equal((await f.request('private-owner',admin,'POST',{actor:a,active:true,generation:grant})).status,200);
 assert.equal((await f.mailStatus(a)).phase,'disconnected');assert.equal((await f.read(a,one)).status,409);f.atInbox();
 const active=await f.mailConnect(a,sa,{short:true});f.atRefresh(async()=>{assert.equal((await f.mailOp(a,{operation:'disconnect',version:active})).status,200);});
 assert.equal((await f.read(a,active)).status,409);assert.equal((await f.mailStatus(a)).phase,'disconnected');
});
