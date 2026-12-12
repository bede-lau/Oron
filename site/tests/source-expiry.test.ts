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
