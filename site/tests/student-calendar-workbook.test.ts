import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ICAL from 'ical.js';
import {env} from 'cloudflare:workers';
import {calendarCaptureFixture} from './student-calendar-capture-fixture.ts';
import type {CapturePreview,WorkbookInspection} from '../lib/oron/student-calendar-capture.ts';
import {ZipWriter,Uint8ArrayWriter,TextReader} from '@zip.js/zip.js/index-native.js';

const {eventRowFields}=await import('../lib/oron/calendar-workbook-rows.ts');
const a='student-a',b='student-b',mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const bytes=new Uint8Array(await readFile(new URL('./fixtures/student-capture/event-rows.xlsx',import.meta.url)));
function form(f:ReturnType<typeof calendarCaptureFixture>,data:Uint8Array<ArrayBuffer>=bytes){
 const body=f.file(data,'Private events.xlsx',mime);body.set('consent','inspect-workbook');return body;
}
const select=(token:string)=>({operation:'selectRow',token});
const approve=(token:string)=>({operation:'export',approved:true,token});
async function ok<T>(res:Response){assert.equal(res.status,200);return await res.json() as T;}

test('signed inspection uses only visible literal rows, requires one explicit selection and exports the same selected row on lost acknowledgement',async t=>{
 const f=calendarCaptureFixture();t.after(f.close);
 for(const [who,status] of [[null,401],['private-owner',404],['outsider',404]] as const)assert.equal((await f.post(who,form(f))).status,status);
 assert.equal((await f.post(a,form(f),'https://other.example')).status,403);
 assert.equal((await f.post(a,f.file(bytes,'Private events.xlsx',mime))).status,400);
 assert.equal((await f.post(a,f.file(bytes,'Private events.xlsx','text/plain'))).status,415);
 assert.equal((await f.post(a,f.file(bytes,'renamed.csv','text/csv'))).status,415);
 const list=await ok<WorkbookInspection>(await f.post(a,form(f)));
 assert.equal(list.kind,'workbook');assert.deepEqual(list.rows.map(r=>[r.sheet,r.row,r.title]),[
  ['Timetable',2,'Materials seminar'],['Timetable',3,'Evening seminar'],['London',3,'Materials seminar'],['London',4,'Open day']]);
 assert.doesNotMatch(JSON.stringify(list),/Private sheet|North Hall|South Hall|Quiet Hall/);
 const choice=list.rows[2].token;
 for(const token of [list.token,choice])assert.equal((await f.post(a,approve(token))).status,409);
 assert.equal((await f.post(b,select(choice))).status,409);
 assert.equal((await f.post(a,{...select(choice),row:2})).status,409);
 const picked=await ok<CapturePreview>(await f.post(a,select(choice)));
 const replay=await ok<CapturePreview>(await f.post(a,select(choice)));
 assert.deepEqual(picked.source,{...list.source,sheet:'London',row:3});
 assert.equal((await f.post(a,select(list.rows[0].token))).status,409);
 const initial=await f.post(a,approve(picked.token));assert.equal(initial.status,200);
 const raw=await initial.text();assert.equal(await (await f.post(a,approve(replay.token))).text(),raw);
 const events=new ICAL.Component(ICAL.parse(raw)).getAllSubcomponents('vevent');
 assert.equal(events.length,1);const event=new ICAL.Event(events[0]);assert.equal(event.location,'South Hall');
 assert.equal(event.startDate.toJSDate().toISOString(),'2027-06-18T13:00:00.000Z');
 assert.equal(event.endDate.toJSDate().toISOString(),'2027-06-18T14:00:00.000Z');
 const corrected=await ok<CapturePreview>(await f.post(a,{operation:'correct',token:picked.token,fields:{...picked.fields,title:'Edited seminar'}}));
 assert.deepEqual(corrected.source,picked.source);
 assert.equal((await f.post(a,select(choice))).status,409);assert.equal((await f.post(a,approve(picked.token))).status,409);
 assert.equal((await f.post(a,approve(corrected.token))).status,200);
 assert.equal((await f.post(a,{operation:'discard',token:corrected.token})).status,200);
 assert.equal((await f.post(a,approve(corrected.token))).status,409);
 const saved=JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all())+JSON.stringify(f.sqlite.prepare('SELECT * FROM records').all());
 for(const value of ['Private events','Materials seminar','South Hall',list.source.fingerprint,choice])assert.ok(!saved.includes(value));
 assert.equal(f.inputs.length,0);
});

test('concurrent different row selections have one exact winner; stale, revoked and superseded reviews cannot resurface',async t=>{
 const f=calendarCaptureFixture();t.after(f.close);let now=Date.now();t.mock.method(Date,'now',()=>now);
 const list=await ok<WorkbookInspection>(await f.post(a,form(f)));
 const two=await Promise.all(list.rows.slice(0,2).map(row=>f.post(a,select(row.token))));
 assert.deepEqual(two.map(r=>r.status).sort(),[200,409]);const winner=two.findIndex(r=>r.status===200);
 const picked=await two[winner].json() as CapturePreview;assert.equal(picked.source.row,list.rows[winner].row);
 const second=await ok<WorkbookInspection>(await f.post(a,form(f)));
 assert.equal((await f.post(a,select(list.rows[winner].token))).status,409);
 assert.equal((await f.post(a,approve(picked.token))).status,409);
 const bList=await ok<WorkbookInspection>(await f.post(b,form(f)));
 const ambiguous=await ok<CapturePreview>(await f.post(a,select(second.rows[1].token)));
 assert.equal(ambiguous.fields,null);assert.equal(ambiguous.draft?.title,'Evening seminar');assert.equal(ambiguous.draft?.start,undefined);
 assert.equal((await f.post(a,approve(ambiguous.token))).status,409);
 Object.assign(env,{STUDENT_CALENDAR_CAPTURE_PARTICIPANTS:'["student-b"]'});assert.equal((await f.post(a,select(second.rows[1].token))).status,404);
 const day=await ok<CapturePreview>(await f.post(b,select(bList.rows[3].token)));assert.equal(day.fields?.allDay,true);
 assert.match(await (await f.post(b,approve(day.token))).text(),/DTEND;VALUE=DATE:20270620/);
 now=day.expires;assert.equal((await f.post(b,approve(day.token))).status,409);assert.equal(f.inputs.length,0);
});

test('a superseded workbook inspection delayed during fingerprinting cannot yield current row tokens',async t=>{
 const f=calendarCaptureFixture();t.after(f.close);
 const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const digest=crypto.subtle.digest.bind(crypto.subtle);let paused=false;
 t.mock.method(crypto.subtle,'digest',async(alg:AlgorithmIdentifier,data:BufferSource)=>{
  if(!paused&&data.byteLength===bytes.byteLength){paused=true;started.resolve();await release.promise;}
  return digest(alg,data);
 });
 const old=f.post(a,form(f));await started.promise;
 try{const current=await ok<WorkbookInspection>(await f.post(a,form(f)));assert.equal((await f.post(a,select(current.rows[0].token))).status,200);}
 finally{release.resolve();}
 assert.equal((await old).status,409);assert.equal(f.inputs.length,0);
});

test('independent openpyxl 1904 workbook excludes native dates, array range results, merged fields and hidden rows or columns',async t=>{
 const f=calendarCaptureFixture();t.after(f.close);
 const binary=new Uint8Array(await readFile(new URL('./fixtures/student-capture/literal-boundaries.xlsx',import.meta.url)));
 const list=await ok<WorkbookInspection>(await f.post(a,form(f,binary)));
 assert.deepEqual(list.rows.map(r=>[r.sheet,r.row,r.title]),[['Boundaries',2,'Accepted literal'],['Hidden fields',2,'Private location omitted']]);
 const selected=await ok<CapturePreview>(await f.post(a,select(list.rows[1].token)));
 assert.equal(selected.fields?.location,'');assert.equal(f.inputs.length,0);
});

test('ambiguous civil dates and zone mismatches need correction; exact DST offsets uniquely identify either occurrence',()=>{
 const base={sheet:'Timetable',row:2,title:'Lab',location:'Campus',zone:'Europe/London'};
 const parse=(start:string,end:string,zone=base.zone)=>eventRowFields({...base,start,end,zone});
 for(const start of ['2027-03-28T01:30','2027-10-31T01:30','2027-02-30T09:00','03/04/2027','2027-06-18T14:00Z'])assert.equal(parse(start,'2027-11-01T09:00').fields,null,start);
 assert.equal(parse('2027-10-31T01:30+01:00','2027-10-31T01:30Z').fields?.start,'2027-10-31T00:30:00.000Z');
 assert.equal(parse('2027-10-31T01:30+01:00','2027-10-31T01:30Z').fields?.end,'2027-10-31T01:30:00.000Z');
 assert.equal(parse('2027-01-18T09:00','2027-01-18T10:00','').fields,null);
});

test('bounded archive decoding rejects unsupported packages and over-limit archives without remote extraction',async t=>{
 const f=calendarCaptureFixture();t.after(f.close);
 assert.equal((await f.post(a,form(f,new Uint8Array(1024*1024+1)))).status,413);
 async function zip(entries:number,size:number){
  const writer=new ZipWriter(new Uint8ArrayWriter(),{useWebWorkers:false,useCompressionStream:true});
  for(let i=0;i<entries;i++)await writer.add('entry'+i+'.xml',new TextReader('x'.repeat(size)));
  return new Uint8Array(await writer.close());
 }
 assert.equal((await f.post(a,form(f,await zip(1,5)))).status,400);
 assert.equal((await f.post(a,form(f,await zip(81,1)))).status,413);
 assert.equal((await f.post(a,form(f,await zip(1,1024*1024+1)))).status,413);
 assert.equal(f.inputs.length,0);
});
