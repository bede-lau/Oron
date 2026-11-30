import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

test('signed student reviews and explicitly confirms a private public topic watch',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:'["student-a","student-b"]',STUDENT_TOPIC_WATCHES_ENABLED:'true'});
 await f.link('student-a',101);await f.link('student-b',202);
 const before=f.sends.length;await f.hook(f.update(101,'watch public topic: student finance every 6 hours and alert me here'));
 assert.equal(f.sends.length,before+1);const message=f.sends.at(-1)!.text;assert.match(message,/student finance/);assert.match(message,/every 6 hours/);
 const code=/confirm watch ([a-f0-9]{8})/.exec(message)?.[1];assert.ok(code);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-public-page-watch'").get()?.n,0);
 await f.hook(f.update(202,'confirm watch '+code));assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-public-page-watch'").get()?.n,0);
 const confirmation=f.update(101,'confirm watch '+code);await f.hook(confirmation);assert.match(f.sends.at(-1)!.text,/student finance.*6 hours/i);
 const replies=f.sends.length;await f.hook(confirmation);assert.equal(f.sends.length,replies);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-public-page-watch'").get()?.n,1);
 await f.hook(f.update(101,'cancel watch '+code));assert.match(f.sends.at(-1)!.text,/unavailable/);
 assert.equal((f.sqlite.prepare("SELECT json_extract(data,'$.status') AS status FROM records WHERE kind='student-public-page-watch'").get() as {status:string}).status,'active');
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT data FROM records').all()),/student finance/);
});

test('topic grammar is direct, bounded, replaceable and bound to the private signed chat',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);const cfg=env as unknown as Record<string,unknown>;Object.assign(cfg,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:'["student-a","student-b"]',STUDENT_TOPIC_WATCHES_ENABLED:'true'});
 await f.link('student-a',101);await f.link('student-b',202);let now=Date.now();t.mock.method(Date,'now',()=>now);
 let id=63000;const say=async(chat:number,text:string,extra:object={})=>{const u=f.update(chat,text,++id);Object.assign(u.message,extra);await f.hook(u);return f.sends.at(-1)!.text;};
 const first=await say(101,'watch public topic: student finance every 6 hours');const code=/confirm watch ([a-f0-9]{8})/.exec(first)?.[1];assert.ok(code);assert.match(first,/Show changes in your workspace/);
 const stored=JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-public-watch-review:*'").all());
 for(const input of ['watch public topic: student finance every 2 hours','watch public topic: password=fixture-value every 6 hours','watch public topic: https://example.com every 6 hours'])await say(101,input);
 assert.match(await say(101,'watch public topic: other news every day',{forward_origin:{type:'hidden_user'}}),/directly/);
 assert.equal(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-public-watch-review:*'").all()),stored);
 assert.match(await say(202,'confirm watch '+code),/unavailable/);
 assert.match(await say(101,'confirm watch '+code,{forward_origin:{type:'hidden_user'}}),/directly/);
 const updated=await say(101,'monitor public topic: scholarship news every day through 2099-12-31 UTC');const replacement=/confirm watch ([a-f0-9]{8})/.exec(updated)?.[1];assert.ok(replacement);assert.match(updated,/every 24 hours/);assert.match(updated,/2099-12-31/);
 assert.match(await say(101,'confirm watch '+code),/unavailable/);
 assert.match(await say(101,'cancel watch '+replacement),/cancelled/);assert.match(await say(101,'confirm watch '+replacement),/unavailable/);
 const expiry=await say(101,'watch public topic: library news every one hour');const expired=/confirm watch ([a-f0-9]{8})/.exec(expiry)?.[1];assert.ok(expired);now+=601_000;
 assert.match(await say(101,'confirm watch '+expired),/unavailable/);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-public-page-watch'").get()?.n,0);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-public-watch-review:*'").all()),/student finance|scholarship news|library news/);
 cfg.STUDENT_TOPIC_WATCHES_ENABLED='false';assert.match(await say(101,'watch public topic: library news every 6 hours'),/unavailable/);
});
