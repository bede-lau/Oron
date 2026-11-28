import test from 'node:test';
import assert from 'node:assert/strict';
import {googleFixture,mailApi} from './student-google-calendar-fixture.ts';

type Header={subject:string;draftSelection:string;selection?:string};
type Reply={url:string;version:string;headers:Header[];header:Header;token:string;body:string|null;cancelled:boolean};

test('private draft boundaries, exact revisions and connection changes',async t=>{
 const f=googleFixture();f.enableMail();t.after(f.close);
 const op=async(actor:string,body:object)=>{const r=await f.request(actor,mailApi,'POST',body);return {status:r.status,data:await r.json() as Reply};};
 const connect=async(actor:string,sub:string)=>{
  const start=await op(actor,{operation:'start'}),url=new URL(start.data.url);
  assert.equal(url.searchParams.get('scope'),'openid https://www.googleapis.com/auth/gmail.metadata');
  assert.equal((await f.request(actor,await f.approvalPath(url,sub))).status,303);
  const review=await (await f.request(actor,mailApi)).json() as {version:string};
  assert.equal((await op(actor,{operation:'confirm',version:review.version})).status,200);
  return ((await (await f.request(actor,mailApi)).json()) as {version:string}).version as string;
 };
 const a='student-a',b='student-b',av=await connect(a,'fixture-a-111111'),bv=await connect(b,'fixture-b-222222');
 const pick=async(actor:string,version:string)=>{const r=await op(actor,{operation:'read',mode:'subject',subject:'Review <b>notes</b>',version});return r.data.headers[0];};
 const one=await pick(a,av),other=await pick(b,bv);assert.ok(one.draftSelection);assert.equal(one.selection,undefined);
 assert.equal((await op(b,{operation:'openReplyDraft',version:bv,selection:one.draftSelection})).status,409);
 assert.equal((await op(a,{operation:'openReplyDraft',version:av,selection:one.draftSelection+'x'})).status,409);
 const body='  First line\nSecond line  ',review=(text:string)=>op(a,{operation:'reviewReplyDraft',version:av,selection:one.draftSelection,body:text});
 assert.equal((await review(' \n ')).status,400);assert.equal((await review('bad\u0000')).status,400);assert.equal((await review('x'.repeat(4001))).status,400);
 assert.equal((await op(a,{operation:'reviewReplyDraft',version:av,selection:one.draftSelection,body,recipient:'other'})).status,400);
 const first=await review(body);assert.equal(first.status,200);assert.equal(first.data.header.subject,one.subject);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-gmail-reply-draft'").get()!.n,0);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all()),/First line|Second line/);
 const confirm=(token:string)=>op(a,{operation:'confirmReplyDraft',version:av,token,confirmed:true});
 const saves=await Promise.all([confirm(first.data.token),confirm(first.data.token)]);assert.ok(saves.every(r=>r.status===200&&r.data.body===body));
 assert.equal((await op(a,{operation:'openReplyDraft',version:av,selection:(await pick(a,av)).draftSelection})).data.body,body);
 assert.equal((await op(b,{operation:'openReplyDraft',version:bv,selection:other.draftSelection})).data.body,null);
 const next=await review('revised'),later=await review('latest');assert.equal((await confirm(next.data.token)).status,409);
 assert.equal((await op(a,{operation:'cancelReplyDraft',version:av,token:later.data.token})).data.cancelled,true);
 assert.equal((await op(a,{operation:'cancelReplyDraft',version:av,token:later.data.token})).data.cancelled,true);
 assert.equal((await op(a,{operation:'openReplyDraft',version:av,selection:one.draftSelection})).data.body,body);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT * FROM records').all()),/First line|Second line|Review <b>|example.test/);
 const original=globalThis.fetch;globalThis.fetch=async(target,init)=>{const response=await original(target,init);if(!String(target).includes('/gmail/v1/users/me/messages/m0?'))return response;const mail=await response.json() as {payload:{headers:{value:string}[]}};mail.payload.headers[0].value='Changed subject';return Response.json(mail);};
 const changed=await op(a,{operation:'read',mode:'recent',version:av});const changedPick=changed.data.headers.find((h:Header)=>h.subject==='Changed subject');assert.ok(changedPick);assert.equal((await op(a,{operation:'openReplyDraft',version:av,selection:changedPick.draftSelection})).data.body,null);globalThis.fetch=original;
 const long='漢'.repeat(3999)+'\n',longReview=await review(long);assert.equal(longReview.status,200);assert.equal((await confirm(longReview.data.token)).data.body,long);
 const longEdit=await review('漢'.repeat(3998)+'\n!');assert.equal(longEdit.status,200);assert.equal((await confirm(longEdit.data.token)).data.body,'漢'.repeat(3998)+'\n!');
 assert.equal((await op(a,{operation:'disconnect',version:av})).status,200);assert.equal((await confirm(first.data.token)).status,409);
 const reconnected=await connect(a,'fixture-a-111111');assert.equal((await op(a,{operation:'openReplyDraft',version:reconnected,selection:one.draftSelection})).status,409);
 assert.equal(f.inserts.length,0);
});
