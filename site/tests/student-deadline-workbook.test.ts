import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ZipReader,ZipWriter,Uint8ArrayReader,Uint8ArrayWriter,TextReader} from '@zip.js/zip.js/index-native.js';
import {calendarCaptureFixture} from './student-calendar-capture-fixture.ts';
const original=new Uint8Array(await readFile(new URL('./fixtures/student-capture/event-rows.xlsx',import.meta.url)));
async function deadlineWorkbook(){
 const reader=new ZipReader(new Uint8ArrayReader(original),{useWebWorkers:false}),writer=new ZipWriter(new Uint8ArrayWriter(),{useWebWorkers:false});
 for(const entry of await reader.getEntries()){
  if(!('getData' in entry))continue;
  const bytes=await entry.getData(new Uint8ArrayWriter());
  if(entry.filename.startsWith('xl/worksheets/')){
   const xml=new TextDecoder().decode(bytes).replace('<t>Start</t>','<t>Deadline</t>');await writer.add(entry.filename,new TextReader(xml));
  }else await writer.add(entry.filename,new Uint8ArrayReader(bytes));
 }
 await reader.close();return await writer.close();
}
type Inspection={kind:string;token:string;rows:{sheet:string;row:number;title:string;due:string;token:string}[]};
type Review={token:string;rows:{sheet:string;row:number;title:string;dueAt:number}[]};
const pick=(r:Inspection['rows'][number],title=r.title)=>({token:r.token,title,date:'2030-05-10',time:'12:30',timeZone:'Europe/London'});
async function inspect(f:ReturnType<typeof calendarCaptureFixture>,actor='student-a'){
 const data=f.file(await deadlineWorkbook(),'private.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');data.set('consent','inspect-deadlines');
 const res=await f.post(actor,data);assert.equal(res.status,200);return await res.json() as Inspection;
}
async function review(f:ReturnType<typeof calendarCaptureFixture>,i:Inspection,rows=i.rows.slice(0,2).map(r=>pick(r))){return f.post('student-a',{operation:'reviewDeadlines',token:i.token,rows});}
test('signed bounded workbook deadline batch saves exact private rows atomically and replay cannot resurrect a removed row',async t=>{
 const f=calendarCaptureFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);const i=await inspect(f);
 assert.equal(i.kind,'deadlines');assert.ok(i.rows.length>=2);
 assert.equal((await f.post('student-a',{operation:'discard',token:i.token})).status,409);
 assert.equal((await f.post('student-a',{operation:'correct',token:i.token,fields:{}})).status,409);assert.doesNotMatch(JSON.stringify(i),/private-neighbor-canary|Private sheet|North Hall/);
 assert.equal((await f.post('student-b',{operation:'reviewDeadlines',token:i.token,rows:[pick(i.rows[0])]})).status,409);
 assert.equal((await review(f,i,[pick(i.rows[0]),pick(i.rows[0])])).status,409);
 assert.equal((await review(f,i,[{...pick(i.rows[0]),date:'2030-03-31',time:'01:30'}])).status,400);
 const rr=await review(f,i);assert.equal(rr.status,200);const reviewed=await rr.json() as Review;
 assert.deepEqual(reviewed.rows.map(x=>[x.sheet,x.row,x.title]),i.rows.slice(0,2).map(x=>[x.sheet,x.row,x.title]));
 const confirm={operation:'confirmDeadlines',token:reviewed.token};const [a,b]=await Promise.all([f.post('student-a',confirm),f.post('student-a',confirm)]);
 assert.equal(a.status,200);assert.equal(b.status,200);const first=await a.json() as {ids:string[]},second=await b.json() as {ids:string[]};assert.deepEqual(first,second);assert.equal(first.ids.length,2);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()?.n,2);
 const list=await (await f.request('student-a','/api/student-workspace/study-goals')).json() as {goals:{id:string;version:string;deadlineSource:{name:string;sheet:string;row:number;fingerprint:string}}[]};
 const goal=list.goals.find(x=>x.id===first.ids[0])!;assert.deepEqual([goal.deadlineSource.name,goal.deadlineSource.sheet,goal.deadlineSource.row],['private.xlsx',i.rows[0].sheet,i.rows[0].row]);
 const dismissed=await f.request('student-a','/api/student-workspace/study-goals','POST',{operation:'dismiss',id:goal.id,version:goal.version});assert.equal(dismissed.status,200);assert.deepEqual((await dismissed.json() as typeof goal).deadlineSource,goal.deadlineSource);
 const disk=JSON.stringify(f.sqlite.prepare('SELECT * FROM records').all())+JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all());assert.doesNotMatch(disk,/Materials seminar|private\.xlsx|private-neighbor-canary|North Hall/);
 f.sqlite.prepare("UPDATE records SET kind='student-study-goal-removed',data='{}' WHERE id=?").run(first.ids[0]);
 assert.equal((await f.post('student-a',confirm)).status,409);assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()?.n,1);assert.equal(f.inputs.length,0);
});
test('cap, supersession and revocation fence the entire batch',async t=>{
 const f=calendarCaptureFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);const i=await inspect(f),r=await (await review(f,i)).json() as Review;
 const scope=f.sqlite.prepare("SELECT key FROM keys WHERE key GLOB 'student-calendar-capture-review:*'").get()?.key as string;
 const owner=scope.slice('student-calendar-capture-review:'.length),now=Date.now();
 for(let n=0;n<99;n++)f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('fixture-'+n,owner,'student-study-goal','{}',now,now);
 assert.equal((await f.post('student-a',{operation:'confirmDeadlines',token:r.token})).status,409);assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()?.n,99);
 const again=await inspect(f);assert.equal((await f.post('student-a',{operation:'confirmDeadlines',token:r.token})).status,409);
 const draft=await (await review(f,again)).json() as Review;
 f.onNext('INSERT INTO records(id,owner,kind,data,created_at,updated_at)',()=>{f.sqlite.prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?)').run('student-workspace-access:'+owner,'revoked:'+crypto.randomUUID(),Date.now());});
 assert.equal((await f.post('student-a',{operation:'confirmDeadlines',token:draft.token})).status,404);assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()?.n,99);
});

test('a later batch replaces the one content-free receipt and supersedes prior replay',async t=>{
 const f=calendarCaptureFixture();t.after(f.close);f.allowGoals(['student-a']);
 const i=await inspect(f),r=await (await review(f,i,[pick(i.rows[0])])).json() as Review;
 assert.equal((await f.post('student-a',{operation:'confirmDeadlines',token:r.token})).status,200);
 const i2=await inspect(f),r2=await (await review(f,i2,[pick(i2.rows[1])])).json() as Review;
 assert.equal((await f.post('student-a',{operation:'confirmDeadlines',token:r2.token})).status,200);
 assert.equal((await f.post('student-a',{operation:'confirmDeadlines',token:r.token})).status,409);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-deadline-receipt'").get()?.n,1);
});
