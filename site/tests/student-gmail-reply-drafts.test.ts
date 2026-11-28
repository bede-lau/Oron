import test from 'node:test';
import assert from 'node:assert/strict';
import {googleFixture,mailApi} from './student-google-calendar-fixture.ts';

test('private draft boundaries, exact revisions and connection changes',async t=>{
 const f=googleFixture();f.enableMail();t.after(f.close);
 const op=async(actor:string,body:object)=>{const r=await f.request(actor,mailApi,'POST',body);return {status:r.status,data:await r.json() as any};};
 const connect=async(actor:string,sub:string)=>{
  const start=await op(actor,{operation:'start'}),url=new URL(start.data.url);
  assert.equal(url.searchParams.get('scope'),'openid https://www.googleapis.com/auth/gmail.metadata');
  assert.equal((await f.request(actor,await f.approvalPath(url,sub))).status,303);
  const review=await (await f.request(actor,mailApi)).json() as any;
  assert.equal((await op(actor,{operation:'confirm',version:review.version})).status,200);
  return ((await (await f.request(actor,mailApi)).json()) as any).version as string;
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
 const confirm=(token:string)=>op(a,{operation:'confirmReplyDraft',version:av,token,confirmed:true});
 const saves=await Promise.all([confirm(first.data.token),confirm(first.data.token)]);assert.ok(saves.every(r=>r.status===200&&r.data.body===body));
 assert.equal((await op(a,{operation:'openReplyDraft',version:av,selection:(await pick(a,av)).draftSelection})).data.body,body);
 assert.equal((await op(b,{operation:'openReplyDraft',version:bv,selection:other.draftSelection})).data.body,null);
 const next=await review('revised'),later=await review('latest');assert.equal((await confirm(next.data.token)).status,409);
 assert.equal((await op(a,{operation:'cancelReplyDraft',version:av,token:later.data.token})).data.cancelled,true);
 assert.equal((await op(a,{operation:'openReplyDraft',version:av,selection:one.draftSelection})).data.body,body);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT * FROM records').all()),/First line|Second line|Review <b>|example.test/);
 const original=globalThis.fetch;globalThis.fetch=async(target,init)=>{const response=await original(target,init);if(!String(target).includes('/gmail/v1/users/me/messages/m0?'))return response;const mail=await response.json() as any;mail.payload.headers[0].value='Changed subject';return Response.json(mail);};
 const changed=await op(a,{operation:'read',mode:'recent',version:av});const changedPick=changed.data.headers.find((h:any)=>h.subject==='Changed subject');assert.ok(changedPick);assert.equal((await op(a,{operation:'openReplyDraft',version:av,selection:changedPick.draftSelection})).data.body,null);globalThis.fetch=original;
 assert.equal((await op(a,{operation:'disconnect',version:av})).status,200);assert.equal((await confirm(first.data.token)).status,409);
 const reconnected=await connect(a,'fixture-a-111111');assert.equal((await op(a,{operation:'openReplyDraft',version:reconnected,selection:one.draftSelection})).status,409);
 assert.equal(f.inserts.length,0);
});
