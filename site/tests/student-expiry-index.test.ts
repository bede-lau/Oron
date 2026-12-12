import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {purgeStudentMemoryReviews} from '../lib/oron/student-memory.ts';
import {purgeStudentWatchTombstones} from '../lib/oron/student-public-watch.ts';

const memory='student-text-memory-review',watch='student-public-page-watch-delete-tombstone';
const now=1700000000000;
for(const count of [0,1,99,100,101,211])test('signed student cleanup preserves the cutoff and oldest-first cap with '+count+' expired watches',async t=>{
 const db=new DatabaseSync(':memory:');
 const previous=env.DB;
 t.after(()=>{env.DB=previous;db.close();});
 for(const file of readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync('drizzle/'+file,'utf8'));
 const plans:string[][]=[];
 env.DB={prepare:(sql:string)=>({bind:(...values:SQLInputValue[])=>({run:async()=>{
  plans.push(db.prepare('EXPLAIN QUERY PLAN '+sql).all(...values).map(r=>String(r.detail)));
  return {meta:db.prepare(sql).run(...values)};
 }})})} as unknown as D1Database;
 const put=db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
 const keep:string[]=[];
 const add=(id:string,kind:string,data:string,updated:number,retain=true)=>{
  put.run(id,'scope-'+(updated%3),kind,data,1,updated);
  if(retain)keep.push(id);
 };
 for(let i=0;i<count;i++)add('watch-'+i,watch,JSON.stringify({expires:now-i}),Math.floor(i/3),i>=100);
 for(const [index,kind] of [memory,watch,'student-public-page-watch','student-text-memory','other'].entries()){
  add('future-'+index,kind,JSON.stringify({expires:now+1}),0);
  add('none-'+index,kind,'{}',0);
  add('text-'+index,kind,JSON.stringify({expires:String(now-1)}),0);
  if(kind!==watch)add('equal-'+index,kind,JSON.stringify({expires:now}),0,kind!==memory);
 }
 add('bad-watch',watch,'{invalid',1);
 add('corrupt-other','other','{invalid',1);
 add('past-memory',memory,JSON.stringify({expires:now-1}),2,false);
 await purgeStudentMemoryReviews(now);
 await purgeStudentWatchTombstones(now);
 const ids=()=>db.prepare('SELECT id FROM records ORDER BY id').all().map(r=>r.id);
 assert.deepEqual(ids(),keep.sort());
 for(let i=100;i<count;i+=100)await purgeStudentWatchTombstones(now);
 await purgeStudentWatchTombstones(now);
 assert.deepEqual(ids(),keep.filter(id=>!id.startsWith('watch-')));
 for(const plan of plans){
  assert.ok(plan.some(line=>line.includes('records_student_expiry')),plan.join(', '));
  assert.ok(!plan.some(line=>line==='SCAN records'||line.includes('TEMP B-TREE')),plan.join(', '));
 }
});

