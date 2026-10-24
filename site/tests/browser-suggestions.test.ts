import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserFixtureServer} from './browser-fixture-server.mjs';
import {suggestBrowserFields} from '../lib/oron/browser-suggestions.ts';

const owner='owner';
const fields=[
 {id:'name',label:'Full name',name:'name'},
 {id:'email',label:'Email',name:'email'},
 {id:'note',label:'Note',name:'note'},
 {id:'unknown',label:'Unknown',name:'unknown'},
];
function insert(sqlite:import('node:sqlite').DatabaseSync,id:string,kind:string,data:unknown,updated=10){
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,owner,kind,JSON.stringify(data),updated,updated);
}

test('suggestions retain current, verbatim source provenance and never promote unverified model output to owner proof',async t=>{
 const fixture=await createBrowserFixtureServer();t.after(fixture.close);
 insert(fixture.sqlite,'profile','source',{title:'Profile',content:'Alex Example\nalex@example.test',status:'ready',accessStatus:'available',revision:4},20);
 insert(fixture.sqlite,'memo','memory',{title:'Preference',content:'Preferred note: Please contact Alex in the afternoon.'},11);
 insert(fixture.sqlite,'wiki','wiki-page',{title:'Bio',content:'Alex Example works remotely.',version:7},12);
 const result=await suggestBrowserFields(fixture.database as D1Database,owner,{url:'https://example.test/apply',fields,draft:async()=>({fields:[
  {label:'Full name',value:'Alex Example'},
  {label:'Email',value:'alex@example.test'},
  {label:'Note',value:'Please contact Alex in the afternoon'},
  {label:'Unknown',value:'Invented answer'},
 ]})});
 assert.equal(result.fields[0].status,'sourced');assert.deepEqual(result.fields[0].evidence,{kind:'source',id:'profile',revision:4,quote:'Alex Example'});
 assert.equal(result.fields[1].quote,'alex@example.test');
 assert.deepEqual(result.fields[2].evidence,{kind:'memory',id:'memo',revision:11,quote:'Preferred note: Please contact Alex in the afternoon.'});
 assert.equal(result.fields[3].status,'needs_input');assert.equal(result.fields[3].evidence,undefined);
});

test('document and wiki suggestions cite their own stable revisions and a document parent source',async t=>{
 const fixture=await createBrowserFixtureServer();t.after(fixture.close);
 insert(fixture.sqlite,'source-a','source',{title:'Drive',content:'',status:'ready',accessStatus:'available',revision:9});
 insert(fixture.sqlite,'document-a','source-document',{sourceId:'source-a',title:'Saved profile',content:'Contact: alex@example.test',parentRevision:9},15);
 insert(fixture.sqlite,'wiki-a','wiki-page',{title:'Location',content:'Location: London',version:3},16);
 const document=await suggestBrowserFields(fixture.database as D1Database,owner,{url:'https://example.test',fields:[fields[0]],draft:async()=>({fields:[{label:'Full name',value:'alex@example.test'}]})});
 assert.deepEqual(document.fields[0].evidence,{kind:'source-document',id:'document-a',revision:9,quote:'Contact: alex@example.test',sourceId:'source-a',sourceRevision:9});
 const wiki=await suggestBrowserFields(fixture.database as D1Database,owner,{url:'https://example.test',fields:[fields[0]],draft:async()=>({fields:[{label:'Full name',value:'London'}]})});
 assert.deepEqual(wiki.fields[0].evidence,{kind:'wiki-page',id:'wiki-a',revision:3,quote:'Location: London'});
});

test('composition proposals stay within their verified fields and never call the model',async t=>{
 const fixture=await createBrowserFixtureServer();t.after(fixture.close);let calls=0;
 const result=await suggestBrowserFields(fixture.database as D1Database,owner,{url:'https://example.test',fields:fields.slice(0,2),proposalFields:[{id:'name',value:'Alex Example',evidence:{kind:'source',id:'profile',revision:4,quote:'Alex Example'}}],draft:async()=>{calls++;return {fields:[]};}});
 assert.equal(result.mode,'proposal-evidence');assert.equal(calls,0);
 assert.equal(result.fields[0].status,'sourced');assert.equal(result.fields[0].value,'Alex Example');
 assert.equal(result.fields[1].status,'needs_input');
});
