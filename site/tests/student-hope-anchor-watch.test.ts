import assert from 'node:assert/strict';
import test from 'node:test';
import {hopeAnchorFeed,observeHopeAnchor} from '../lib/oron/student-hope-anchor-watch.ts';

const now=Date.parse('2026-12-01T12:00:00Z');
type Row={id:number;title:string;date:string;doors_time:string|null;status:'upcoming'|'cancelled';updated_at:string;web_url:string};
function row(id:number,title:string,status:'upcoming'|'cancelled'='upcoming',date='2026-12-10',doors_time:string|null='19:30'):Row{
 return {id,title,date,doors_time,status,updated_at:'2026-11-30T10:00:00.000Z',web_url:`https://hopeandanchor.info/#event/${id}`};
}
function response(rows:Row[],overrides:Record<string,unknown>={},headers:Record<string,string>={}){
 return new Response(JSON.stringify({api_version:'1.0',data:rows,pagination:{total:rows.length,count:rows.length,limit:100,offset:0,next:null},links:{self:hopeAnchorFeed,documentation:'https://hopeandanchor.info/developers/',venue:'https://hopeandanchor.info/api/v1/venue'},...overrides}),{headers:{'content-type':'application/json; charset=utf-8',date:new Date(now).toUTCString(),...headers}});
}
const fetchRows=(rows:Row[],overrides?:Record<string,unknown>,headers?:Record<string,string>)=>async(input:RequestInfo|URL,init?:RequestInit)=>{
 assert.equal(String(input),hopeAnchorFeed);assert.equal(init?.redirect,'manual');assert.equal(new Headers(init?.headers).get('accept'),'application/json');
 return response(rows,overrides,headers);
};

test('public API read validates the exact endpoint, seeds silently, and alerts only for newly seen matching timed events',async()=>{
 const old=row(101,'Old Blue Quartet'),newRow=row(102,'Á Blue Quartet Live'),unrelated=row(103,'Copper Trio');
 const first=await observeHopeAnchor(null,now,undefined,fetchRows([old,unrelated]));
 assert.deepEqual(first.changes,[]);assert.deepEqual(first.listings.map(item=>item.id),['101','103']);
 const next=await observeHopeAnchor(first.baseline,now,'Blue Quartet',fetchRows([old,newRow,unrelated]));
 assert.deepEqual(next.changes.map(item=>item.id),['102']);assert.deepEqual(next.listings.map(item=>item.id),['101','102']);
 assert.deepEqual(next.changes[0],{kind:'Listed',id:'102',title:'Á Blue Quartet Live',url:'https://hopeandanchor.info/#event/102',listedStart:'2026-12-10 19:30',timeLabel:'doors'});
});

test('cancelled, disappeared, restored and untimed events preserve IDs without new-listing alerts',async()=>{
 const active=row(201,'One Act'),canceled=row(202,'Cancelled Act','cancelled'),untimed=row(203,'No Doors Yet','upcoming','2026-12-12',null);
 const first=await observeHopeAnchor(null,now,undefined,fetchRows([active,canceled,untimed]));
 const seen=JSON.parse(first.baseline) as {asOf:number;seen:string[]};assert.deepEqual(seen.seen,['201','202','203']);assert.equal(seen.asOf,now);assert.deepEqual(first.listings.map(item=>item.id),['201']);
 const canceledActive={...active,status:'cancelled' as const};
 const next=await observeHopeAnchor(first.baseline,now,undefined,fetchRows([canceledActive]));
 assert.deepEqual(next.changes,[]);assert.deepEqual(next.listings,[]);assert.deepEqual((JSON.parse(next.baseline) as typeof seen).seen.sort(),seen.seen.sort());
 const missing=await observeHopeAnchor(next.baseline,now,undefined,fetchRows([]));assert.deepEqual(missing.changes,[]);assert.equal(missing.baseline,next.baseline);
 const restored=await observeHopeAnchor(missing.baseline,now,undefined,fetchRows([active]));assert.deepEqual(restored.changes,[]);assert.deepEqual(restored.listings.map(item=>item.id),['201']);
});

test('London time validation rejects nonexistent DST wall times and excludes already-started listings',async()=>{
 const gap=row(301,'Spring Gap','upcoming','2027-03-28','01:30');
 await assert.rejects(observeHopeAnchor(null,now,undefined,fetchRows([gap])),/invalid London doors time/);
 const past=row(302,'Past Doors','upcoming','2026-12-01','11:30');
 assert.deepEqual((await observeHopeAnchor(null,now,undefined,fetchRows([past]))).listings,[]);
});

test('stale, redirected, incomplete, ambiguous, malformed and noncanonical feed responses fail closed',async()=>{
 const one=row(401,'One');
 await assert.rejects(observeHopeAnchor(null,now,undefined,fetchRows([one],undefined,{age:'301'})),/stale/);
 await assert.rejects(observeHopeAnchor(null,now,undefined,fetchRows([one],undefined,{date:new Date(now-6*60_000).toUTCString()})),/stale/);
 const baseline=await observeHopeAnchor(null,now,undefined,fetchRows([one]));
 await assert.rejects(observeHopeAnchor(baseline.baseline,now,undefined,fetchRows([one],undefined,{date:new Date(now-60_000).toUTCString()})),/moved backwards/);
 assert.equal((await observeHopeAnchor(null,now,undefined,fetchRows([one],undefined,{age:'250',date:new Date(now-250_000).toUTCString()}))).listings.length,1);
 await assert.rejects(observeHopeAnchor(null,now,undefined,async()=>new Response(null,{status:302,headers:{location:'https://elsewhere.test/'}})),/redirect/);
 await assert.rejects(observeHopeAnchor(null,now,undefined,fetchRows([one],{pagination:{total:2,count:1,limit:100,offset:0,next:'?offset=100'}})),/incomplete/);
 await assert.rejects(observeHopeAnchor(null,now,undefined,fetchRows([one,{...one,title:'Duplicate'}])),/duplicate IDs/);
 await assert.rejects(observeHopeAnchor(null,now,undefined,fetchRows([{...one,web_url:'https://elsewhere.test/event/401'}])),/invalid listing/);
 await assert.rejects(observeHopeAnchor(null,now,undefined,fetchRows([{...one,updated_at:'yesterday'}])),/invalid listing/);
 await assert.rejects(observeHopeAnchor(null,now,undefined,fetchRows([{...one,status:'draft' as 'upcoming'}])),/invalid listing/);
});
