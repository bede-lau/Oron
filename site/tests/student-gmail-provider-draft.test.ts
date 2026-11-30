import assert from 'node:assert/strict';
import test from 'node:test';
import {buildGmailReplyDraft,singleGmailAddress,validGmailReplyTarget} from '../lib/oron/student-gmail-draft-provider.ts';
import {purgeStudentGmailDraftReviews} from '../lib/oron/student-gmail-provider-draft.ts';
import {studentFixture} from './student-workspace-fixture.ts';

test('one Gmail reply target and the full exact plain text produce RFC MIME',async()=>{
 const target={recipient:'course@example.test',subject:'Re: Présentation',threadId:'thread-fixture',originalMessageId:'<parent@fixture.test>'};
 assert.equal(singleGmailAddress('Course Team <course@example.test>'),target.recipient);
 for(const input of ['first@example.test, Second <course@example.test>','To: course@example.test','Course <course@example.test>\nBcc: hidden@example.test','a@example.test; b@example.test']){
  assert.equal(singleGmailAddress(input),null);
 }
 assert.equal(validGmailReplyTarget({...target,subject:'Re: Test\r\nBcc: hidden@example.test'}),false);
 const body='First line\n\nMerci !',marker='<oron-001@drafts.invalid>';
 const wire=await buildGmailReplyDraft(target,body,marker);
 const raw=Buffer.from(wire.raw,'base64url').toString('utf8'),[headers,transfer]=raw.split('\r\n\r\n');
 assert.match(headers,/^To: course@example\.test\r\nSubject: =\?UTF-8\?B\?/);
 assert.match(headers,/In-Reply-To: <parent@fixture\.test>\r\nReferences: <parent@fixture\.test>/);
 assert.match(headers,/Message-ID: <oron-001@drafts\.invalid>/);
 assert.equal(Buffer.from(transfer.replace(/\s+/g,''),'base64').toString().replaceAll('\r\n','\n'),body);
 assert.equal(wire.threadId,target.threadId);
 assert.equal(wire.expected.recipient,target.recipient);
 assert.ok(wire.expected.bodyHash);
 await assert.rejects(buildGmailReplyDraft(target,'X'.repeat(4001),marker),TypeError);
});

test('draft review expiry clears only unused or definitively rejected permissions',async t=>{
 const f=studentFixture();t.after(f.close);
 const now=100_000,all=['review','oauth','exchange','ready','cancelled','rejected','checking','uncertain','verified'];
 for(const phase of all){
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('student-gmail-provider-draft:fixture:'+phase,JSON.stringify({phase,expires:now-1}),now-100);
 }
 f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('student-gmail-provider-draft:fixture:future',JSON.stringify({phase:'ready',expires:now+1}),now-100);
 f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('student-google-event:fixture',JSON.stringify({phase:'ready',expires:now-1}),now-100);
 await purgeStudentGmailDraftReviews(now);
 const keys=f.sqlite.prepare("SELECT key FROM keys WHERE key LIKE 'student-%' ORDER BY key").all().map(row=>row.key);
 assert.deepEqual(keys,['checking','future','uncertain','verified'].map(phase=>'student-gmail-provider-draft:fixture:'+phase).concat('student-google-event:fixture'));
});
