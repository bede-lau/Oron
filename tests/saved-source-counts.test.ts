import assert from 'node:assert/strict';
import test from 'node:test';
import {savedSourceCountRequest,savedSourceCountRows} from '../lib/oron/saved-source-counts.ts';
import type {RecordItem} from '../lib/oron/store.ts';
test('saved-count admission preserves leading temporal context and excludes writes and account-wide totals',()=>{
 const message='Tomorrow, how many calendar events do I have and how many saved Gmail messages are in my capture?';
 assert.equal(savedSourceCountRequest(message)?.calendarClause,message);
 for(const text of ['How many messages are in my Gmail?','Send my saved Gmail count to Sam','Do not check my saved Gmail count','Imagine checking my saved Drive count'])assert.equal(savedSourceCountRequest(text),null);
});
test('saved-count rows bound overlapping captures and tolerate invalid legacy timestamps',()=>{
 const sources=Array.from({length:200},(_,i)=>({id:String(i),provider:i%2?'drive':'gmail',title:`Capture ${i}`,documentCount:10,status:'ready',accessStatus:'available',syncedAt:'invalid date',revision:1,createdAt:1,updatedAt:1})) as RecordItem[];
 const rows=savedSourceCountRows(sources,['gmail','drive']);
 assert.equal(rows.used.length,4);assert.equal(rows.items.length,6);assert.equal(rows.complete,false);assert.equal(rows.items.filter(item=>item.includes('more')).length,2);assert.ok(rows.items.every(item=>!item.includes('Captured:')));
});
