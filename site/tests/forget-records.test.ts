import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
const testEnv:Data={};(globalThis as unknown as Data).__oronForgetTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-forget-test:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-forget-test:identity',shortCircuit:true};if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='oron-forget-test:env')return {format:'module',source:'export const env=globalThis.__oronForgetTestEnv;',shortCircuit:true};if(url==='oron-forget-test:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};return next(url,context);}});
const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
type TestStatement={sql:string;bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({sql,bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 const database={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};testEnv.DB=database;
 const insert=(id:string,kind:string,data:unknown,owner='owner')=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,owner,kind,JSON.stringify(data));const get=(id:string)=>{const row=sqlite.prepare('SELECT data FROM records WHERE id=?').get(id);return row?JSON.parse(String(row.data)):null;};return {insert,get,database};
}

test('forget requires the exact owner and record kind before making any deletion',async t=>{
 const {insert,get}=fixture(t);insert('source','source',{content:'Source'});insert('other-memory','memory',{content:'Another owner'},'other');insert('wiki','wiki-page',{content:'Wiki'});
 for(const [kind,id] of [['memory','source'],['memory','wiki'],['wiki-page','source'],['memory','other-memory'],['memory','missing']] as const)await assert.rejects(forgetPrivateRecord('owner',kind,id),(error:unknown)=>!!error&&typeof error==='object'&&'status' in error&&error.status===404);
 assert.equal(get('source').content,'Source');assert.equal(get('other-memory').content,'Another owner');assert.equal(get('wiki').content,'Wiki');
});

test('forgetting follows alternating memory/wiki provenance and removes copied conversations, versions and lessons',async t=>{
 const {insert,get}=fixture(t);insert('root-memory','memory',{content:'Private fact'});insert('wiki-child','wiki-page',{memoryIds:['root-memory'],content:'Derived wiki'});insert('profile-child','memory',{wikiIds:['wiki-child'],content:'Derived profile'});insert('memory-version','memory-version',{memoryId:'profile-child',content:'Old copied fact'});insert('outcome','task-outcome',{memoryIds:['profile-child'],objective:'Private result'});insert('proposal','skill-proposal',{outcomeIds:['outcome'],lesson:'Private lesson'});insert('skill','skill',{proposalId:'proposal',definition:{template:'Private fact'}});insert('version','skill-version',{skillId:'skill',definition:{template:'Private fact'}});insert('chat','conversation',{title:'Derived profile',preview:'Private fact',messageCount:1});insert('message','message',{conversationId:'chat',role:'assistant',memoryIds:['profile-child'],wikiIds:[],sourceIds:[],content:'Copied child fact'});insert('unrelated','memory',{content:'Unrelated fact'});insert('other','memory',{memoryIds:['root-memory'],content:'Other owner'},'other');
 const result=await forgetPrivateRecord('owner','memory','root-memory');for(const id of ['root-memory','wiki-child','profile-child','memory-version','outcome','proposal','skill','version','message'])assert.equal(get(id),null,id);assert.equal(get('chat').title,'Conversation');assert.equal(get('chat').preview,'');assert.equal(get('chat').messageCount,0);assert.equal(get('unrelated').content,'Unrelated fact');assert.equal(get('other').content,'Other owner');
 assert.ok(result.forgotten.records.some((record:{kind:string;id:string})=>record.kind==='memory'&&record.id==='root-memory'));assert.deepEqual(result.forgotten.messageIds,['message']);assert.deepEqual(result.forgotten.conversationIds,['chat']);
});

test('wiki forgetting removes second-generation profile and draft/receipt copies without touching independent sources',async t=>{
 const {insert,get}=fixture(t);insert('wiki','wiki-page',{content:'Private wiki'});insert('profile','memory',{wikiIds:['wiki'],content:'Copied profile'});insert('draft','draft',{memoryIds:['profile'],fields:[{label:'Name',value:'Private name'}]});insert('receipt','form-receipt',{draftId:'draft',fields:[{label:'Name',value:'Private name'}]});insert('source','source',{content:'Independent raw evidence'});
 await forgetPrivateRecord('owner','wiki-page','wiki');for(const id of ['wiki','profile','draft','receipt'])assert.equal(get(id),null,id);assert.equal(get('source').content,'Independent raw evidence');
});

test('forgetting purges browser field copies and the joined composition graph without exposing values in tombstones',async t=>{
 const {insert,get}=fixture(t);
 insert('private-memory','memory',{content:'Alex Private'});
 insert('profile-child','composition-child',{parentId:'composed-parent',memoryIds:['private-memory'],documents:[{content:'Name: Alex Private'}]});
 insert('form-child','composition-child',{parentId:'composed-parent',receiptRefs:['browser-proposal']});
 insert('composed-parent','composition-parent',{childIds:['profile-child','form-child'],request:'Fill a form using my profile'});
 insert('browser-proposal','browser-proposal',{compositionParentId:'composed-parent',fields:[{value:'Alex Private',evidence:{kind:'memory',id:'private-memory'}}]});
 insert('browser-grant','browser-grant',{proposalId:'browser-proposal',compositionParentId:'composed-parent',fields:[{value:'Alex Private',evidence:{kind:'composition-child',id:'profile-child'}}]});
 insert('independent','browser-proposal',{fields:[{value:'Owner supplied',evidence:{kind:'owner'}}]});
 const receipt=await forgetPrivateRecord('owner','memory','private-memory');
 for(const id of ['private-memory','profile-child','form-child','composed-parent','browser-proposal','browser-grant'])assert.equal(get(id),null,id);
 assert.equal(get('independent').fields[0].value,'Owner supplied');assert.equal(JSON.stringify(receipt).includes('Alex Private'),false);
});

test('a retry resumes chat cleanup after private records were already deleted',async t=>{
 const {insert,get,database}=fixture(t);insert('memory','memory',{content:'Private fact'});insert('chat','conversation',{title:'Private fact',preview:'Private fact',messageCount:1});insert('message','message',{conversationId:'chat',memoryIds:['memory'],wikiIds:[],sourceIds:[],role:'assistant',content:'Private fact'});
 const runBatch=database.batch;let failOnce=true;database.batch=async statements=>{
  if(failOnce&&statements.some(statement=>statement.sql.startsWith('DELETE FROM records')&&statement.sql.includes("json_type(data,'$.memoryIds') IS NULL"))){
   failOnce=false;throw new Error('temporary chat cleanup failure');
  }
  return runBatch(statements);
 };
 await assert.rejects(forgetPrivateRecord('owner','memory','memory'),/temporary chat cleanup failure/);assert.equal(get('memory'),null);assert.equal(get('message').content,'Private fact');
 await forgetPrivateRecord('owner','memory','memory');assert.equal(get('message'),null);assert.equal(get('chat').preview,'');
});

test('DELETE receipt is content-free, owner-scoped and retains IDs erased before a failed later cleanup',async t=>{
 const {insert,get,database}=fixture(t);insert('memory','memory',{content:'Secret profile'});insert('wiki','wiki-page',{memoryIds:['memory'],content:'Secret derivative'});
 insert('chat','conversation',{title:'Secret conversation',preview:'Secret snippet',messageCount:2});insert('memory-message','message',{conversationId:'chat',memoryIds:['memory'],wikiIds:[],content:'Secret memory message'});insert('wiki-message','message',{conversationId:'chat',memoryIds:[],wikiIds:['wiki'],content:'Secret wiki message'});
 insert('other-chat','conversation',{title:'Other owner',preview:'Other',messageCount:1},'other');insert('other-message','message',{conversationId:'other-chat',memoryIds:['memory'],content:'Other owner message'},'other');
 const runBatch=database.batch;database.batch=async statements=>{
  if(statements.some(statement=>statement.sql.startsWith('DELETE FROM records')&&statement.sql.includes("json_type(data,'$.wikiIds') IS NULL")))
   throw new Error('temporary second chat purge failure');
  return runBatch(statements);
 };
 await assert.rejects(forgetPrivateRecord('owner','memory','memory'),/temporary second chat purge failure/);assert.equal(get('memory-message'),null);assert.ok(get('wiki-message'));
 database.batch=runBatch;
 const retry=await forgetPrivateRecord('owner','memory','memory');
 assert.deepEqual(retry.forgotten.records.sort((a:{id:string},b:{id:string})=>a.id.localeCompare(b.id)),[{kind:'memory',id:'memory'},{kind:'wiki-page',id:'wiki'}]);
 assert.deepEqual(retry.forgotten.messageIds.sort(),['memory-message','wiki-message']);assert.deepEqual(retry.forgotten.conversationIds,['chat']);
 assert.equal(get('other-message').content,'Other owner message');assert.equal(get('other-chat').preview,'Other');
 const serialized=JSON.stringify(retry);for(const privateText of ['Secret profile','Secret derivative','Secret conversation','Secret snippet','Secret memory message','Secret wiki message'])assert.equal(serialized.includes(privateText),false,privateText);
});

test('concurrent retry receipts union IDs atomically when a stale memory cleanup resumes last',async t=>{
 const {insert,database}=fixture(t);insert('memory','memory',{content:'Private'});insert('wiki','wiki-page',{memoryIds:['memory'],content:'Derived'});
 insert('chat','conversation',{title:'Private',preview:'Secret',messageCount:2});insert('memory-message','message',{conversationId:'chat',memoryIds:['memory'],wikiIds:[],content:'Memory copy'});insert('wiki-message','message',{conversationId:'chat',memoryIds:[],wikiIds:['wiki'],content:'Wiki copy'});
 const runBatch=database.batch;let pauseFirstReceipt=true,signalReached!:()=>void,release!:()=>void;const reached=new Promise<void>(resolve=>{signalReached=resolve;}),resume=new Promise<void>(resolve=>{release=resolve;});
 database.batch=async statements=>{if(pauseFirstReceipt&&statements.some(statement=>statement.sql.includes("'$.messageIds'"))){pauseFirstReceipt=false;signalReached();await resume;}return runBatch(statements);};
 const staleRetry=forgetPrivateRecord('owner','memory','memory');await reached;
 const winner=await forgetPrivateRecord('owner','memory','memory');release();const staleResult=await staleRetry;
 for(const result of [winner,staleResult]){assert.deepEqual(result.forgotten.messageIds,['memory-message','wiki-message']);assert.deepEqual(result.forgotten.conversationIds,['chat']);}
});
