import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import test from 'node:test';
import {learningStore,OUTCOME_RETRY_LIMIT} from '../lib/oron/learning.ts';

test('outcome discovery skips terminal history without changing oldest eligible claims or malformed-row errors',async t=>{
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 const now=1700000000000;
 t.mock.timers.enable({apis:['Date'],now});
 const files=readdirSync('drizzle').filter(name=>name.endsWith('.sql')).sort();
 const migrate=(name:string)=>db.exec(readFileSync('drizzle/'+name,'utf8'));
 for(const file of files)if(file<'0017')migrate(file);
 const put=db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
 const eligible:{id:string;messageId:string;updated:number}[]=[];
 let seq=0;
 for(const owner of ['other','owner'])for(const status of ['failed','retryable','unknown'])
 for(const attempts of [0,OUTCOME_RETRY_LIMIT-1,OUTCOME_RETRY_LIMIT])
 for(const nextAttemptAt of [undefined,now,now+1])for(const leaseUntil of [null,now-1,now,now+1]){
  const id='row-'+(++seq),updated=seq%5,messageId='m'+seq%3;
  put.run(id,owner,'outcome-outbox',JSON.stringify({status,attempts,nextAttemptAt,leaseUntil,messageId}),0,updated);
  if(owner==='owner'&&status==='retryable'&&attempts<OUTCOME_RETRY_LIMIT&&(nextAttemptAt??0)<=now&&(leaseUntil??0)<now)
   eligible.push({id,messageId,updated});
 }
 eligible.sort((a,b)=>a.updated-b.updated);
 put.run('bad','legacy','outcome-outbox','{corrupt',0,0);
 put.run('unrelated','owner','another-kind','{corrupt',0,0);
 put.run('legacy-format','owner','outcome-outbox',"{status:'failed'}",0,0);
 const plans:string[]=[],claims:string[]=[];
 const ledger=learningStore({prepare:(sql:string)=>({bind:(...args:SQLInputValue[])=>({
  all:async()=>{
   plans.push(db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(row=>row.detail).join(' '));
   return {results:db.prepare(sql).all(...args)};
  },
  run:async()=>{
   assert.match(sql,/^UPDATE records SET data=json_set/);
   // Simulate a claim already won by another worker.
   claims.push(String(args[5]));
   return {meta:{changes:0}};
  }
 })})} as unknown as D1Database);
 async function check(){
  plans.length=0;
  await assert.rejects(ledger.retryOutcomeOutbox('legacy'),/malformed JSON/i);
  for(const messageId of [undefined,'m0','m1','m2','absent'])for(const limit of [0,1,2,5,6]){
   claims.length=0;
   assert.deepEqual(await ledger.retryOutcomeOutbox('owner',{limit,messageId}),[]);
   assert.deepEqual(claims,eligible.filter(row=>!messageId||row.messageId===messageId)
    .slice(0,Math.max(1,Math.min(limit,5))).map(row=>row.id));
  }
 }
 await check();
 for(const file of files)if(file>='0017')migrate(file);
 await check();
 for(const plan of plans){
  assert.match(plan,/SEARCH records USING INDEX records_outcome_retry/);
  assert.doesNotMatch(plan,/TEMP B-TREE/);
 }
});
