import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const testEnv:Data={};(globalThis as unknown as Data).__oronDocumentTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){
 if(specifier==='cloudflare:workers')return {url:'oron-documents:env',shortCircuit:true};
 return next(specifier,context);
},load(url,context,next){
 if(url==='oron-documents:env')return {format:'module',source:'export const env=globalThis.__oronDocumentTestEnv;',shortCircuit:true};
 return next(url,context);
}});

const {indexSourceDocuments,loadSourceDocuments}=await import('../lib/oron/source-documents.ts');
const {forgetSource}=await import('../lib/oron/sources.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 testEnv.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 testEnv.BUCKET={put:async()=>{},delete:async()=>{},list:async()=>({objects:[],truncated:false})};
 const insert=(id:string,kind:string,data:Data,owner='owner')=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,owner,kind,JSON.stringify(data));
 const record=(id:string,owner='owner')=>{const row=sqlite.prepare('SELECT data,created_at,updated_at FROM records WHERE id=? AND owner=?').get(id,owner) as Data|undefined;return row?{...JSON.parse(String(row.data)),id,createdAt:Number(row.created_at),updatedAt:Number(row.updated_at)}:null;};
 return {sqlite,insert,record};
}
function document(id:string,title:string,url:string,content:string){return {id,title,url,content,updatedAt:null,metadata:{}};}

test('indexes documents beyond the aggregate preview and returns the exact matching document URL',async t=>{
 const {insert,record}=fixture(t);insert('gmail','source',{provider:'gmail',status:'ready',revision:1,content:'old'});
 const source=record('gmail')!;const parentData={...source,content:'a'.repeat(60_000),status:'ready',accessStatus:'available'};
 await indexSourceDocuments({owner:'owner',source,documents:[document('early','Early','https://mail.example/early','a'.repeat(60_000)),document('late','Late receipt','https://mail.example/late','The unique needle arrives after the aggregate preview.')],parentData,syncedAt:10});
 const refreshed=record('gmail')!;const found=await loadSourceDocuments('owner',[refreshed],'needle');
 assert.equal(refreshed.indexedCount,2);assert.equal(refreshed.indexTruncated,false);assert.equal(found.length,1);assert.equal(found[0].url,'https://mail.example/late');assert.match(found[0].content,/unique needle/);assert.equal(found[0].sourceId,'gmail');assert.equal(found[0].parentRevision,2);
});

test('revision guards prevent foreign children, cleanup stale versions, and forgetting purges child evidence',async t=>{
 const {sqlite,insert,record}=fixture(t);insert('src','source',{provider:'drive',status:'ready',revision:1,content:'old'});insert('other','source',{provider:'drive',status:'ready',revision:1,content:'other'},'other');
 const source=record('src')!;await indexSourceDocuments({owner:'owner',source,documents:[document('one','One','https://drive.example/one','first private fact')],parentData:{...source,status:'ready',accessStatus:'available'},syncedAt:10});
 const first=record('src')!;await indexSourceDocuments({owner:'owner',source:first,documents:[document('two','Two','https://drive.example/two','second private fact')],parentData:{...first,status:'ready',accessStatus:'available'},syncedAt:20});
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source-document' AND owner='owner'").get()?.count,1);
 assert.equal((await loadSourceDocuments('other',[record('other','other')!],'private')).length,0);
 const stale=record('src')!;sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',99) WHERE id='src'").run();
 await assert.rejects(indexSourceDocuments({owner:'owner',source:stale,documents:[document('late','Late','https://drive.example/late','must not persist')],parentData:{...stale,status:'ready',accessStatus:'available'},syncedAt:30}),/deleted or access changed/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source-document' AND owner='owner'").get()?.count,1);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',3) WHERE id='src'").run();
 await forgetSource('owner','src');assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source-document' AND owner='owner'").get()?.count,0);
});
