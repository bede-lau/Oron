import assert from 'node:assert/strict';
import test from 'node:test';
import {googleFixture,gmailLabelApi,mailApi} from './student-google-calendar-fixture.ts';

async function connectedInbox(f:ReturnType<typeof googleFixture>,actor='student-a',account=actor==='student-a'?'fixture-a-111111':'fixture-b-222222'){
 f.enableMail();
 const flow=await f.beginAt(actor,mailApi,account);
 const callback=await f.request(actor,flow.path);
 assert.equal(callback.status,303);
 const review=await (await f.request(actor,mailApi)).json() as {phase:string;version:string};
 assert.equal(review.phase,'review');
 const confirmed=await f.request(actor,mailApi,'POST',{operation:'confirm',version:review.version});
 assert.equal(confirmed.status,200);
 return ((await (await f.request(actor,mailApi)).json()) as {version:string}).version;
}
async function selected(f:ReturnType<typeof googleFixture>,actor='student-a'){
 const version=await connectedInbox(f,actor);
 const response=await f.request(actor,mailApi,'POST',{operation:'read',version,mode:'recent'});
 assert.equal(response.status,200);
 const data=await response.json() as {headers:{selection?:string;labelSelection?:string;subject:string}[]};
 const header=data.headers.find(item=>item.subject==='Seminar 11')??data.headers[0];
 assert.ok(header?.labelSelection);
 return {version,selection:header.labelSelection,subject:header.subject};
}
async function labelReview(f:ReturnType<typeof googleFixture>,actor='student-a'){
 const inbox=await selected(f,actor);
 const open=await f.request(actor,gmailLabelApi,'POST',{operation:'open',version:inbox.version,selection:inbox.selection});
 assert.equal(open.status,200);
 const view=await open.json() as {phase:string;labels:{name:string;selection:string;applied:boolean}[]};
 assert.equal(view.phase,'select');
 const coursework=view.labels.find(label=>label.name==='Coursework');assert.ok(coursework);
 const response=await f.request(actor,gmailLabelApi,'POST',{operation:'review',version:inbox.version,selection:inbox.selection,labelSelection:coursework.selection});
 return {inbox,coursework,response};
}
async function authorize(f:ReturnType<typeof googleFixture>,inbox:{version:string;selection:string},revision:string,account='fixture-a-111111'){
 const response=await f.request('student-a',gmailLabelApi,'POST',{operation:'authorize',version:inbox.version,selection:inbox.selection,revision});
 assert.equal(response.status,200);
 const {url}=await response.json() as {url:string};
 const auth=new URL(url);
 assert.equal(auth.searchParams.get('scope'),'openid https://www.googleapis.com/auth/gmail.modify');
 assert.equal(auth.searchParams.get('access_type'),'online');
 const callbackPath=f.approvalPath(auth,account);
 const callback=await f.request('student-a',callbackPath);
 return {callback,callbackPath};
}

test('Gmail label application is exact, same-account, approved once, and read back through metadata',async t=>{
 const f=googleFixture();t.after(f.close);f.enableGmailLabelWrite();
 const inbox=await selected(f),opened=await f.request('student-a',gmailLabelApi,'POST',{operation:'open',version:inbox.version,selection:inbox.selection});
 assert.equal(opened.status,200);
 const view=await opened.json() as {phase:string;account:string;labels:{name:string;selection:string;applied:boolean}[]};
 assert.equal(view.phase,'select');assert.equal(view.account,'111111');
 assert.equal(view.labels.some(label=>label.name==='Coursework'&&!label.applied),true);
 const coursework=view.labels.find(label=>label.name==='Coursework')!;
 const review=await f.request('student-a',gmailLabelApi,'POST',{operation:'review',version:inbox.version,selection:inbox.selection,labelSelection:coursework.selection});
 assert.equal(review.status,200);
 const reviewed=await review.json() as {phase:string;revision:string;review:{header:{subject:string};label:string;account:string}};
 assert.equal(reviewed.phase,'review');assert.equal(reviewed.review.header.subject,'Seminar 9');assert.equal(reviewed.review.label,'Coursework');
 const wrong=await authorize(f,inbox,reviewed.revision,'different-google-account');
 assert.equal(wrong.callback.status,409);
 const retried=await f.request('student-a',gmailLabelApi,'POST',{operation:'authorize',version:inbox.version,selection:inbox.selection,revision:((await (await f.request('student-a',gmailLabelApi,'POST',{operation:'open',version:inbox.version,selection:inbox.selection})).json()) as {revision:string}).revision});
 assert.equal(retried.status,200);
 const {url}=await retried.json() as {url:string};const auth=new URL(url),callbackPath=f.approvalPath(auth,'fixture-a-111111');
 assert.equal(auth.searchParams.get('scope'),'openid https://www.googleapis.com/auth/gmail.modify');assert.equal(auth.searchParams.get('access_type'),'online');
 assert.equal((await f.request('student-a',callbackPath)).status,303);
 assert.equal((await f.request('student-a',callbackPath)).status,409,'OAuth callback state cannot replay');
 const ready=await f.request('student-a',gmailLabelApi,'POST',{operation:'open',version:inbox.version,selection:inbox.selection});
 const readyView=await ready.json() as {phase:string;revision:string};assert.equal(readyView.phase,'ready');
 f.labelFixture.lostAck=true;f.labelFixture.delayReadback=true;
 const applied=await f.request('student-a',gmailLabelApi,'POST',{operation:'apply',version:inbox.version,selection:inbox.selection,revision:readyView.revision,approved:true});
 assert.equal(applied.status,200);
 const uncertain=await applied.json() as {phase:string;revision:string;canCheck:boolean};assert.equal(uncertain.phase,'uncertain');assert.equal(uncertain.canCheck,true);
 assert.equal(f.labelWrites.length,1);assert.deepEqual(f.labelWrites[0].body,{addLabelIds:['Label_1042']});assert.equal(f.labelWrites[0].id,'m9');
 assert.ok(f.labelReadCalls.some(row=>row.path==='/gmail/v1/users/me/labels'));
 f.labelFixture.delayReadback=false;
 const checked=await f.request('student-a',gmailLabelApi,'POST',{operation:'check',version:inbox.version,selection:inbox.selection,revision:uncertain.revision});
 const receipt=await checked.json() as {phase:string;revision:string;canCheck?:boolean};assert.equal(receipt.phase,'applied');assert.equal(receipt.canCheck,undefined);
 const reopened=await f.request('student-a',gmailLabelApi,'POST',{operation:'open',version:inbox.version,selection:inbox.selection});
 assert.equal(((await reopened.json()) as {phase:string}).phase,'applied');assert.equal(f.labelWrites.length,1);
 const publicText=JSON.stringify([view,reviewed,readyView,uncertain,receipt]);
 assert.doesNotMatch(publicText,/Label_1042|fixture-access|fixture-refresh/);
 // Selection proofs are randomized ciphertext. Check short Gmail IDs in visible data.
 const visibleLabels=view.labels.map(({selection,...visible})=>{
  assert.match(selection,/^[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/]+={0,2}$/);
  return visible;
 });
 const visibleView={...view,labels:visibleLabels};
 assert.doesNotMatch(JSON.stringify([visibleView,reviewed,readyView,uncertain,receipt]),/\bm(?:9|11)\b/);
 assert.equal(f.calls.some(call=>call.path==='oauth2.googleapis.com/token'&&call.token.startsWith('fixture-refresh-')),false);
});

test('Gmail label proofs stay within student scope and fail closed for changed or unavailable provider state',async t=>{
 const f=googleFixture();t.after(f.close);f.enableGmailLabelWrite();
 const {inbox,coursework,response}=await labelReview(f);assert.equal(response.status,200);
 const review=await response.json() as {revision:string};
 assert.equal((await f.request('student-b',gmailLabelApi,'POST',{operation:'review',version:inbox.version,selection:inbox.selection,labelSelection:coursework.selection})).status,409);
 const auth=await f.request('student-a',gmailLabelApi,'POST',{operation:'authorize',version:inbox.version,selection:inbox.selection,revision:review.revision});
 assert.equal(auth.status,200);
 const {url}=await auth.json() as {url:string};const callback=f.approvalPath(new URL(url),'fixture-a-111111');
 assert.equal((await f.request('student-a',callback)).status,303);
 const ready=await (await f.request('student-a',gmailLabelApi,'POST',{operation:'open',version:inbox.version,selection:inbox.selection})).json() as {phase:string;revision:string};
 assert.equal(ready.phase,'ready');f.labelFixture.renameCoursework=true;
 const write=await f.request('student-a',gmailLabelApi,'POST',{operation:'apply',version:inbox.version,selection:inbox.selection,revision:ready.revision,approved:true});
 assert.equal(write.status,409);assert.equal(f.labelWrites.length,0,'renamed label fails before provider POST');
 const badKeys=await f.request('student-a',gmailLabelApi,'POST',{operation:'open',version:inbox.version,selection:inbox.selection,approved:true});assert.equal(badKeys.status,400);
});

test('Gmail label feature does not issue selection proofs unless its separate write flag is enabled',async t=>{
 const f=googleFixture();t.after(f.close);f.enableMail();
 const flow=await f.beginAt('student-a',mailApi,'fixture-a-111111');assert.equal((await f.request('student-a',flow.path)).status,303);
 const review=await (await f.request('student-a',mailApi)).json() as {version:string};
 await f.request('student-a',mailApi,'POST',{operation:'confirm',version:review.version});
 const version=((await (await f.request('student-a',mailApi)).json()) as {version:string}).version;
 const rows=await (await f.request('student-a',mailApi,'POST',{operation:'read',version,mode:'recent'})).json() as {headers:{labelSelection?:string}[]};
 assert.ok(rows.headers.every(row=>row.labelSelection===undefined));
 assert.equal((await f.request('student-a',gmailLabelApi,'POST',{operation:'open',version,selection:'not-a-proof'})).status,404);
});
