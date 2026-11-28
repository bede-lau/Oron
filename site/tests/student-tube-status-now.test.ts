import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import {tubeLines,tubeStatusPage} from '../lib/oron/tube-lines.ts';
const endpoint='/api/student-workspace/tube-status';
function setup(t:TestContext){
 const f=studentFixture();t.after(f.close);let now=Date.parse('2026-11-28T12:00:00Z');t.mock.method(Date,'now',()=>now);
 let mode='good',hook:()=>Promise<void>=async()=>{};const calls:string[]=[];
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input)),id=url.pathname.split('/')[2] as keyof typeof tubeLines;calls.push(url.href);
  assert.equal(url.origin,'https://api.tfl.gov.uk');assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');await hook();
  if(mode==='down')return new Response(null,{status:503});if(mode==='provider-429')return new Response(null,{status:429});if(mode==='redirect')return new Response(null,{status:302,headers:{location:'https://other.example/'}});
  const date=new Date(now-(mode==='stale'?600_000:0)).toUTCString(),code=mode==='unknown'?99:10;
  return Response.json([{id,name:tubeLines[id],modeName:'tube',lineStatuses:[{lineId:id,statusSeverity:code,statusSeverityDescription:mode==='unknown'?'Unknown':'Good Service',validityPeriods:[]}]}],{headers:{Date:date}});
 });
 const allow=(ids:string[])=>Object.assign(env,{STUDENT_TUBE_STATUS_PARTICIPANTS:JSON.stringify(ids)});
 const post=async(actor:string|null,body:object,origin?:string)=>{const r=await f.request(actor,endpoint,'POST',body,origin);return {status:r.status,data:await r.json() as {line:string;label:string;observedAt:number;url:string}};};
 return {...f,allow,post,calls,advance:()=>{now+=60_000;},mode:(v:string)=>{mode=v;},hook:(fn:typeof hook)=>{hook=fn;},now:()=>now};
}
test('independently enrolled signed students explicitly check all exact line IDs without creating watches',async t=>{
 const f=setup(t);assert.equal((await f.post('student-a',{line:'victoria'})).status,404);f.allow(['student-a','student-b']);
 for(const actor of [null,'outsider','private-owner'])assert.ok([401,404].includes((await f.post(actor,{line:'victoria'})).status));
 assert.equal((await f.post('student-a',{line:'victoria'},'https://other.example')).status,403);
 for(const body of [{line:'Victoria'},{line:'victoria',extra:true},{line:'https://api.tfl.gov.uk/Line/victoria/Status'},{line:'__proto__'},{line:4},{}])assert.equal((await f.post('student-a',body)).status,400);
 assert.equal(f.calls.length,0);
 for(const [id,name] of Object.entries(tubeLines)){
  const result=await f.post('student-a',{line:id});assert.equal(result.status,200);assert.deepEqual(result.data,{line:id,label:name+' line · Good Service',observedAt:f.now(),url:tubeStatusPage});f.advance();
 }
 assert.equal((await f.post('student-b',{line:'bakerloo'})).status,200);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM records WHERE kind LIKE '%watch%' OR kind LIKE '%notification%'").get()?.n,0);
 const persisted=JSON.stringify(f.sqlite.prepare('SELECT * FROM records').all())+JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all());assert.doesNotMatch(persisted,/bakerloo|victoria|Good Service|student-a/);
});
for(const mode of ['down','provider-429','stale','unknown','redirect'])test('TfL '+mode+' produces unavailable and no fabricated status',async t=>{
 const f=setup(t);f.allow(['student-a']);f.mode(mode);const r=await f.post('student-a',{line:'victoria'});assert.equal(r.status,503);assert.equal(r.data.label,undefined);assert.equal(f.calls.length,1);
});
test('a busy shared lease and exhausted per-student budget are distinct and never fetch',async t=>{
 const f=setup(t);f.allow(['student-a']);f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('monitor-fetch:provider:tfl',JSON.stringify({nonce:'fixture',until:f.now()+30000}),f.now());
 assert.equal((await f.post('student-a',{line:'victoria'})).status,503);assert.equal(f.calls.length,0);
 f.advance();for(let i=0;i<4;i++)assert.equal((await f.post('student-a',{line:'victoria'})).status,200);
 assert.equal((await f.post('student-a',{line:'victoria'})).status,429);assert.equal(f.calls.length,4);
});
test('grant revoked during provider read prevents delivery and later reads',async t=>{
 const f=setup(t);f.allow(['student-a']);let first=true;
 f.hook(async()=>{if(first){first=false;assert.equal((await f.request('private-owner','/api/student-workspace-access','POST',{actor:'student-a',active:false,generation:null})).status,200);}});
 const r=await f.post('student-a',{line:'victoria'});assert.equal(r.status,404);assert.equal(r.data.label,undefined);assert.equal(f.calls.length,1);
});

test('revocation during shared lease claim is checked before any provider read',async t=>{
 const f=setup(t);f.allow(['student-a']);
 const {studentWorkspaceScope}=await import('../lib/oron/student-workspace.ts');const scope=await studentWorkspaceScope('private-owner','student-a');
 f.onNext('INSERT INTO keys (key,value,updated_at) VALUES',()=>{f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('student-workspace-access:'+scope,'revoked:'+crypto.randomUUID(),f.now());});
 assert.equal((await f.post('student-a',{line:'victoria'})).status,404);assert.equal(f.calls.length,0);
});

test('a grant lookup failure immediately after lease acquisition still releases the lease',async t=>{
 const f=setup(t);f.allow(['student-a']);
 f.onNext('INSERT INTO keys (key,value,updated_at) VALUES',()=>{
  f.onNext('SELECT value FROM keys WHERE key=?',()=>{throw new Error('synthetic storage failure');});
 });
 assert.equal((await f.post('student-a',{line:'victoria'})).status,500);
 assert.equal(f.calls.length,0);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM keys WHERE key='monitor-fetch:provider:tfl'").get()?.n,0);
});
