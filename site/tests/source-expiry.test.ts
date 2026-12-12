import {sourceContextGuard} from '../lib/oron/source-context-guard.ts';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {sourceExpiryIsCurrent,sourceExpiryIsCurrentSql} from '../lib/oron/source-expiry.ts';

const cutoff=Date.UTC(2031,1,28,23,59,59,999);
function expiryFixture(t:{after(callback:()=>void):void}){
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 const query=sqlite.prepare(`SELECT ${sourceExpiryIsCurrentSql('deadline',':cutoff')} AS active
  FROM (SELECT json_extract(:input,'$') AS deadline)`);
 return (value:unknown)=>({
  js:sourceExpiryIsCurrent(value,cutoff),
  sqlite:Boolean(query.get({cutoff,input:JSON.stringify(value)})?.active),
 });
}

test('source expiry preserves the same instant for accepted timestamp spellings',t=>{
 const status=expiryFixture(t);
 const offsets=[-705,-480,-45,0,30,330,765,840];
 const cases=[];
 for(const delta of [-310,0,1,123456]){
  const instant=cutoff+delta;
  const utc=new Date(instant).toISOString();
  for(const offset of offsets){
   const minutes=Math.abs(offset);
   const zone=(offset<0?'-':'+')+String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
   const extended=new Date(instant+offset*60_000).toISOString().slice(0,-1)+zone;
   for(const value of [extended,
    extended.replace('T','t'),extended.replace('T',' '),' '+extended+' ',
    '\t'+extended+'\r','\u00a0'+extended+'\u00a0']){
    cases.push({value,eligible:delta>0});
   }
  }
  for(const value of [utc,utc.toLowerCase(),String(instant),'\uFEFF'+instant+'\u2029',String(instant)+'e0']){
   cases.push({value,eligible:delta>0});
  }
 }
 const disagreements=cases.filter(({value,eligible})=>{
  const active=status(value);
  return active.js!==eligible||active.sqlite!==eligible;
 }).map(({value,eligible})=>({value,eligible,...status(value)}));
 assert.deepEqual(disagreements,[]);
});

test('source expiry denies impossible calendar days and preserves valid midnight rollover',t=>{
 const status=expiryFixture(t);
 for(const value of ['2031-02-29','2031-02-31','2031-02-31T12:00:00.000Z',
  '2031-02-28T25:00:00.000Z','2031-02-28T12:00:60.000Z']){
  assert.deepEqual(status(value),{js:false,sqlite:false},value);
 }
 for(const value of ['2031-02-28T24:00:00Z','2031-02-28T24:00:00.000Z','2032-02-29','2031-03-01']){
  assert.deepEqual(status(value),{js:true,sqlite:true},value);
 }
});

test('source deadlines retain millisecond precision with basic and extended UTC offsets',t=>{
 const status=expiryFixture(t);
 for(const offset of [-1439,-840,-705,-60,0,30,330,765,840,900,1439]){
  const abs=Math.abs(offset),hh=String(Math.floor(abs/60)).padStart(2,'0'),mm=String(abs%60).padStart(2,'0');
  for(const delta of [-1,0,1])for(const separator of ['',':'])for(const extra of ['','999']){
   const wall=new Date(cutoff+delta+offset*60000).toISOString().slice(0,-1);
   const value=wall+extra+(offset<0?'-':'+')+hh+separator+mm;
   assert.deepEqual(status(value),{js:delta>0,sqlite:delta>0},value);
  }
 }
});

test('source deadlines reject malformed times and offsets, including after midnight',t=>{
 const status=expiryFixture(t);
 for(const time of ['24:01','24:59','24:00:01','24:00:00.001','24:00:00.0001','24:00:00.','23:60','25:00','00:00:60','00:00:00.001x']){
  for(const suffix of ['','Z','+01:00','-0330']){
   const value='2032-01-10T'+time+suffix;
   assert.deepEqual(status(value),{js:false,sqlite:false},value);
  }
 }
 for(const suffix of ['+24:00','+010','-0060','+04:6','Z Z','-1:00','Z\0bad',' +0100']){
  const value='2032-01-10T01:00'+suffix;
  assert.deepEqual(status(value),{js:false,sqlite:false},value);
 }
});

for(const path of ['source','reference','ancestor'])test('a guarded write rejects invalid '+path+' deadlines without losing valid midnight',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER); CREATE TABLE admissions(id TEXT)');
 const insert=db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?,?,1,1)');
 const root=path==='source'?{id:'s',kind:'source'}:path==='ancestor'?{id:'w',kind:'wiki-page'}:{id:'m',kind:'memory'};
 const guard=sourceContextGuard('fixture',[root],cutoff);
 const admit=db.prepare("INSERT INTO admissions SELECT 'permitted' WHERE 1 "+guard.sql);
 for(const [value,expected] of [['2032-01-10T24:01Z',0],['2032-01-10T24:00:01Z',0],['2032-01-10T24:00:00Z',1],['2031-02-28T24:00+0000',1],[cutoff,0],[cutoff+1,1]] as const){
  insert.run('s','fixture','source',JSON.stringify({status:'ready',revision:1,expiresAt:path==='reference'?cutoff+99:value}));
  insert.run('m','fixture','memory',JSON.stringify({sourceRevisions:[{id:'s',revision:1,expiresAt:path==='reference'?value:cutoff+99}]}));
  insert.run('w','fixture','wiki-page',JSON.stringify({memoryIds:['m']}));
  assert.equal(admit.run(...guard.bindings).changes,expected,String(value));
 }
});
