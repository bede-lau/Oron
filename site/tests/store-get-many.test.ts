import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {Miniflare} from 'miniflare';
import {env} from 'cloudflare:workers';
import {get,getMany,getManyRecordRows} from '../lib/oron/store.ts';
import {learningStore,OutcomeRecordError} from '../lib/oron/learning.ts';

async function fixture(t:TestContext){
 const worker=new Miniflare({modules:true,script:'export default {fetch(){return new Response("fixture");}};',d1Databases:['DB']});
 t.after(()=>worker.dispose());
 const platform=await worker.getD1Database('DB');
 // Miniflare provides the same D1 binding; the project and harness declare its types separately.
 const database=platform as unknown as D1Database;
 await database.batch([
  database.prepare('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)'),
  database.prepare('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)'),
  database.prepare('CREATE INDEX records_owner_kind ON records(owner,kind,updated_at)'),
 ]);
 const trace:{sql:string;bindings:unknown[];op:'all'|'first'|'run';rowsRead?:number}[]=[];
 let afterRead:((bound:unknown[])=>Promise<void>)|undefined;
 const adapter={
  prepare(sql:string){
   const statement=database.prepare(sql);
   const bind=(...bindings:unknown[])=>{
    const bound=statement.bind(...bindings);
    return {
     bind,
     async all(){
      const result=await bound.all();
      trace.push({sql,bindings,op:'all',rowsRead:result.meta.rows_read});
      if(sql.startsWith('WITH requested_record_ids'))await afterRead?.(bindings);
      return result;
     },
     async first(){
      trace.push({sql,bindings,op:'first'});
      return bound.first();
     },
     async run(){
      trace.push({sql,bindings,op:'run'});
      return bound.run();
     },
    };
   };
   return bind();
  },
 } as unknown as D1Database;
 const configuration=env as unknown as {DB?:D1Database},original=configuration.DB;
 Object.assign(env,{DB:adapter});
 t.after(()=>{if(original)Object.assign(env,{DB:original});else delete configuration.DB;});
 const insert=(id:string,raw:string,owner='owner',kind='source')=>database.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').bind(id,owner,kind,raw,17,31);
 const source=(id:string,revision=1)=>insert(id,'{"status": "ready", "revision": '+revision+'.0, "nested": {"number": 2}, "id":"stored-id", "updatedAt":1000}');
 return {database,adapter,trace,insert,source,afterRead:(hook:typeof afterRead)=>{afterRead=hook;}};
}

test('bounded D1 reads preserve owner, kind, null positions, independent duplicates and stored row precedence',async t=>{
 const f=await fixture(t);
 const ids=Array.from({length:141},(_,index)=>'source-'+index);
 for(let start=0;start<ids.length;start+=100)await f.database.batch(ids.slice(start,start+100).map(id=>f.source(id)));
 for(let start=0;start<300;start+=100)await f.database.batch(Array.from({length:100},(_,index)=>f.source('unrequested-'+(start+index))));
 await f.database.batch([
  f.insert('other-owner','{"status":"ready"}','peer'),
  f.insert('other-kind','{"status":"ready"}','owner','memory'),
  f.source("owner's unicode ☃"),
  f.source('1'),
 ]);
 assert.deepEqual(await getMany('owner','source',[]),[]);
 assert.equal(f.trace.length,0);
 assert.deepEqual(await getMany('owner','source',[ids[0]]),[await get('owner','source',ids[0])]);
 assert.deepEqual(f.trace.map(entry=>entry.op),['first','first']);
 const requested=[ids[30],'other-owner',"owner's unicode ☃",ids[30],'other-kind',...ids.toReversed(),'missing'];
 f.trace.length=0;
 const rows=await getMany('owner','source',requested);
 const expected=await Promise.all(requested.map(id=>get('owner','source',id)));
 assert.deepEqual(rows,expected);
 assert.deepEqual(rows[0],{status:'ready',revision:1,nested:{number:2},id:ids[30],createdAt:17,updatedAt:31});
 assert.notEqual(rows[0],rows[3]);
 rows[0]!.nested.number=9;
 assert.equal(rows[3]!.nested.number,2);
 assert.deepEqual(rows.slice(0,5).map(row=>row?.id??null),[ids[30],null,"owner's unicode ☃",ids[30],null]);
 const calls=f.trace.filter(entry=>entry.op==='all');
 assert.deepEqual(calls.map(entry=>entry.bindings.length),[72,72,7]);
 assert.ok(calls.every(entry=>entry.bindings.at(-2)==='owner'&&entry.bindings.at(-1)==='source'));
 assert.ok(calls.every(entry=>typeof entry.rowsRead==='number'&&entry.rowsRead<=entry.bindings.length-2),JSON.stringify(calls.map(entry=>entry.rowsRead)));
 assert.equal(calls.flatMap(entry=>entry.bindings.slice(0,-2)).filter(id=>id===ids[30]).length,1);
 const [row]=await getManyRecordRows(f.adapter,'owner','source',[ids[0]]);
 assert.equal(row?.data,'{"status": "ready", "revision": 1.0, "nested": {"number": 2}, "id":"stored-id", "updatedAt":1000}');
 const oldIds=[1,'missing'] as unknown as string[];
 assert.deepEqual(await getMany('owner','source',oldIds),await Promise.all(oldIds.map(id=>get('owner','source',id))));
});

test('D1 reads keep the submitted positions through chunk races and surface real failures',async t=>{
 const f=await fixture(t);
 const requested=Array.from({length:72},(_,index)=>'race-'+index);
 await f.database.batch(requested.map(id=>f.source(id)));
 const firstId=requested[0],lateId=requested[70];
 f.afterRead(async bindings=>{
  if(!bindings.includes(firstId))return;
  requested[0]='client-changed';
  await f.database.batch([
   f.database.prepare("UPDATE records SET data=json_set(data,'$.revision',2),updated_at=99 WHERE id=?").bind(firstId),
   f.database.prepare('DELETE FROM records WHERE id=?').bind(lateId),
  ]);
  f.afterRead(undefined);
 });
 const rows=await getMany('owner','source',requested);
 assert.equal(rows[0]?.id,firstId);
 assert.equal(rows[0]?.revision,1);
 assert.equal(rows[70],null);
 assert.equal((await getMany('owner','source',[firstId]))[0]?.revision,2);
 await f.insert('corrupt','not-json').run();
 await assert.rejects(getMany('owner','source',['corrupt',firstId]),SyntaxError);
 await assert.rejects(getMany('owner','source',['corrupt']),SyntaxError);
 await f.database.prepare('DROP TABLE records').run();
 await assert.rejects(getMany('owner','source',[firstId,'missing']),/no such table: records/i);
});

test('learning batches exact raw source snapshots and rejects a concurrent revision before its guarded write',async t=>{
 const f=await fixture(t);
 const ids=Array.from({length:8},(_,index)=>'ledger-'+index);
 await f.database.batch(ids.map(id=>f.source(id)));
 const ledger=learningStore(f.adapter);
 const input={objective:'Synthesize fixture records',result:'success',observableResult:'Read all fixture records.',sourceIds:ids};
 const saved=await ledger.recordOutcome('owner',input);
 assert.deepEqual(saved.sourceIds,ids);
 assert.deepEqual(f.trace.filter(entry=>entry.op==='all').map(entry=>entry.bindings.slice(0,-2)),[ids.slice(0,4),ids.slice(4)]);
 const marker=ids[4];
 f.afterRead(async bindings=>{
  if(!bindings.includes(marker))return;
  await f.database.prepare("UPDATE records SET data=json_set(data,'$.revision',2),updated_at=99 WHERE id=?").bind(marker).run();
  f.afterRead(undefined);
 });
 await assert.rejects(ledger.recordOutcome('owner',input),error=>error instanceof OutcomeRecordError&&error.code==='provenance_changed');
 const count=await f.database.prepare("SELECT count(*) AS count FROM records WHERE owner=? AND kind='task-outcome'").bind('owner').first('count');
 assert.equal(count,1,'a changed source cannot create an outcome from an older snapshot');
 await f.insert('late-malformed','not-json').run();
 f.trace.length=0;
 await assert.rejects(ledger.recordOutcome('owner',{...input,sourceIds:['missing',...ids,'late-malformed']}),error=>error instanceof OutcomeRecordError&&error.code==='dependency_changed');
 assert.equal(f.trace.filter(entry=>entry.op==='all').length,1,'a failed initial group prevents later reads');
});

test('mixed D1 groups agree with individual reads across scopes, kinds, duplicate positions and limits',async t=>{
 const f=await fixture(t);
 const {getRecordGroups}=await import('../lib/oron/store.ts');
 const awkward="owner's snowman ☃",invalid='\ud800';
 await f.database.batch([f.source('s'),f.source(awkward),f.source('1'),f.source('�'),f.insert('msg','{"role":"assistant"}','owner','message'),f.insert('peer','{}','peer')]);
 for(let start=0;start<300;start+=100)await f.database.batch(Array.from({length:100},(_,index)=>f.source('unrequested-'+(start+index))));
 const pool=['s','msg','missing','peer',awkward,invalid,'1','s'];
 for(const n of [0,1,2,3,6,7,8,9,19,47,48,49]){
  const ids=Array.from({length:n},(_,i)=>pool[i%pool.length]);
  const groups:[string,string[]][]=[['source',ids.slice(0,8)],['conversation',[]],['message',ids.slice(8)]];
  f.trace.length=0;
  const actual=await getRecordGroups('owner',...groups);
  const calls=f.trace.slice();
  assert.deepEqual(actual,await Promise.all(groups.map(([kind,keys])=>Promise.all(keys.map(id=>get('owner',kind,id))))));
  assert.equal(calls.length,n>=2&&n<=48?1:n);
  if(n>=2&&n<=48){
   assert.equal(calls[0].bindings.length,n*2+1);
   assert.ok((calls[0].rowsRead??Infinity)<=n,'read only requested rows');
  }
  if(n>=8){
   actual[0][0]!.nested.number=-1;
   assert.equal(actual[0][7]!.nested.number,2);
  }
 }
});

test('mixed D1 reads retain submitted positions and retry only aggregate size errors',async t=>{
 const f=await fixture(t);
 const {getRecordGroups}=await import('../lib/oron/store.ts');
 await f.database.batch([f.source('a'),f.source('b'),f.insert('c','{}','owner','message')]);
 const ids=['a','b'];
 const pending=getRecordGroups('owner',['source',ids],['message',['c']]);
 ids.pop();
 assert.deepEqual((await pending).map(rows=>rows.map(r=>r?.id)),[['a','b'],['c']]);
 const prepare=f.adapter.prepare.bind(f.adapter);
 let reason='D1 query result exceeded the maximum response size limit';
 t.mock.method(f.adapter,'prepare',(sql:string)=>{
  if(sql.startsWith('WITH requested_groups'))throw new Error(reason);
  return prepare(sql);
 });
 f.trace.length=0;
 const recovered=await getRecordGroups('owner',['source',['b']],['message',['c']]);
 assert.deepEqual(recovered.map(group=>group[0]?.id),['b','c']);
 assert.deepEqual(f.trace.map(e=>e.op),['first','first']);
 reason='network failure';
 await assert.rejects(getRecordGroups('owner',['source',['b']],['message',['c']]),/network failure/);
 assert.equal(f.trace.length,2);
});

for(const mode of ['over limit','legacy ID'] as const)
 test('an individual size error does not retry the entire request: '+mode,async t=>{
  const f=await fixture(t);
  const {getRecordGroups}=await import('../lib/oron/store.ts');
  const ids=mode==='over limit'?Array.from({length:49},(_,i)=>String(i)):[1,'2'] as unknown as string[];
  let points=0,batches=0;
  const prepare=f.adapter.prepare.bind(f.adapter);
  t.mock.method(f.adapter,'prepare',(sql:string)=>{
   if(sql.startsWith('WITH requested_groups'))batches++;
   else if(++points===1)throw new Error('D1 query result exceeded the maximum response size limit');
   return prepare(sql);
  });
  await assert.rejects(getRecordGroups('owner',['source',ids]),/maximum response size/);
  assert.equal(batches,0);
  assert.equal(points,ids.length);
 });

test('D1 feedback binds both messages in one read, including when existing observations race',async t=>{
 const f=await fixture(t),ledger=learningStore(f.adapter);
 const pair={conversationId:'room',messageId:'reply',userMessageId:'question'};
 const memoryIds=Array.from({length:7},(_,i)=>'memory-'+i);
 await f.database.batch([
  ...memoryIds.map(id=>f.insert(id,'{"title":"fixture", "n":2.0}','owner','memory')),
  f.insert('question','{"role":"user", "conversationId":"room","content":"fixture"}','owner','message'),
  f.insert('reply',JSON.stringify({role:'assistant',taskCaptureId:'capture',conversationId:'room',content:{summary:'done'},memoryIds}),'owner','message'),
  f.insert('capture',JSON.stringify({conversationId:'room',expiresAt:Date.now()+60_000,memoryIds}),'owner','task-capture'),
  f.database.prepare("UPDATE records SET created_at=18 WHERE id='reply'"),
 ]);
 const results=await Promise.all(Array.from({length:4},()=>ledger.reconcileAnswerOutcome('owner',pair)));
 assert.ok(results.every(r=>r.status==='recorded'));
 assert.equal(results.filter(r=>r.created).length,1);
 assert.equal(await f.database.prepare("SELECT count(*) AS n FROM records WHERE kind='task-outcome'").first('n'),1);
 f.trace.length=0;
 const existing=await ledger.reconcileAnswerOutcome('owner',pair);
 assert.equal(existing.status,'recorded');assert.equal(existing.created,false);
 assert.equal(f.trace.length,1);
 assert.ok(['question','reply','task-outcome'].every(k=>f.trace[0].bindings.includes(k)));
 await f.database.prepare("DELETE FROM records WHERE kind='task-outcome'").run();
 f.trace.length=0;
 const first=await ledger.recordAnswerOutcome('owner',{taskCaptureId:'capture',result:'answered'},pair);
 assert.equal(first.status,'recorded');
 assert.equal(f.trace.filter(r=>r.bindings.includes('question')&&r.bindings.includes('reply')).length,1);
 assert.equal(f.trace.filter(r=>r.op==='all'&&r.bindings.includes('memory')).length,2);
 await f.database.prepare("UPDATE records SET owner='peer' WHERE id='question'").run();
 assert.deepEqual(await ledger.reconcileAnswerOutcome('owner',pair),{status:'failed',reason:'answer_forgotten'});
});
