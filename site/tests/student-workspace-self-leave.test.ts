import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const a='student-a',b='student-b',owner='private-owner';
const self='/api/student-workspace/self-access',admin='/api/student-workspace-access',journal='/api/student-workspace/journal',groups='/api/group-coordination';
type Reply={id:string;status:string;token:string;expires:number;title:string;entries:{note:string}[];participants:{actor:string;active:boolean;generation:string|null}[]};

test('a signed student can leave only their own private workspace and the owner can restore saved work',async t=>{
 const f=studentFixture();t.after(f.close);
 Object.assign(env,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify([a,b])});
 const call=async(actor:string|null,url:string,expect:number,body?:object,origin?:string)=>{
  const res=await f.request(actor,url,body?'POST':'GET',body,origin),reply=await res.json() as Reply;
  assert.equal(res.status,expect,JSON.stringify(reply));
  return reply;
 };
 await call(null,self,401,{operation:'review'});
 await call('outsider',self,404,{operation:'review'});
 await call(owner,self,404,{operation:'review'});
 await call(a,self,403,{operation:'review'},'https://another.example');
 await call(a,self,405);
 await call(a,self,400,{operation:'review',actor:b});
 const aScope=(await f.landing(a)).props.scope,bScope=(await f.landing(b)).props.scope;
 assert.notEqual(aScope,bScope);
 for(const [actor,note] of [[a,'Private A retained on exit'],[b,'Private B remains accessible']]){
  await call(actor,journal+'/preferences',200,{enabled:true,overview:false});
  await call(actor,journal,201,{date:'2026-10-10',mood:4,note});
 }
 const group=await call(a,groups,201,{title:'Existing shared project'});
 const connections=['student-telegram-binding:','student-google-calendar:','student-gmail:','student-gmail-content:','student-contacts:'];
 const key=f.sqlite.prepare('SELECT value FROM keys WHERE key=?');
 for(const scope of [aScope,bScope])for(const prefix of connections){
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run(prefix+scope,'synthetic-scope-credential',Date.now());
 }
 const review=await call(a,self,200,{operation:'review'});
 assert.equal(review.status,'review');assert.ok(review.expires>Date.now());
 assert.deepEqual(Object.keys(review).sort(),['expires','status','token']);
 assert.equal((await f.landing(a)).branch,'StudentShell');
 await call(b,self,409,{operation:'leave',token:review.token});
 await call(a,self,400,{operation:'leave',token:review.token,actor:b});
 assert.deepEqual(await call(a,self,200,{operation:'leave',token:review.token}),{status:'left'});
 await call(a,self,404,{operation:'leave',token:review.token});
 await call(a,journal,404);
 assert.equal((await f.landing(a)).branch,'main');
 assert.equal((await f.landing(b)).branch,'StudentShell');
 assert.equal((await f.landing(owner)).branch,'OwnerShell');
 for(const prefix of connections){
  assert.equal(key.get(prefix+aScope),undefined,prefix+' was disconnected');
  assert.equal(key.get(prefix+bScope)?.value,'synthetic-scope-credential',prefix+' for the other student stays signed');
 }
 assert.deepEqual((await call(b,journal,200)).entries.map(entry=>entry.note),['Private B remains accessible']);
 assert.equal((await call(a,groups+'/'+group.id,200)).title,'Existing shared project');
 const state=(await call(owner,admin,200)).participants.find(row=>row.actor===a)!;
 assert.equal(state.active,false);
 await call(owner,admin,200,{actor:a,active:true,generation:state.generation});
 await call(a,self,409,{operation:'leave',token:review.token});
 assert.deepEqual((await call(a,journal,200)).entries.map(entry=>entry.note),['Private A retained on exit']);
});

test('an expired review and a racing grant rotation leave current access in place',async t=>{
 const f=studentFixture();t.after(f.close);
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 const post=(body:object)=>f.request(a,self,'POST',body);
 const review=async()=>{
  const res=await post({operation:'review'});assert.equal(res.status,200);
  return await res.json() as Reply;
 };
 const first=await review();now=first.expires;
 assert.equal((await post({operation:'leave',token:first.token})).status,409);
 const second=await review(),scope=(await f.landing(a)).props.scope,rotated='active:'+crypto.randomUUID();
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT',()=>{
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('student-workspace-access:'+scope,rotated,now);
 });
 assert.equal((await post({operation:'leave',token:second.token})).status,409);
 assert.equal(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get('student-workspace-access:'+scope)?.value,rotated);
 assert.equal((await f.landing(a)).branch,'StudentShell');
 const current=await review();
 assert.equal((await post({operation:'leave',token:current.token})).status,200);
});
