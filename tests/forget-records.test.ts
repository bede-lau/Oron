import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
const testEnv:Data={};(globalThis as unknown as Data).__oronForgetTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-forget-test:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-forget-test:identity',shortCircuit:true};if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='oron-forget-test:env')return {format:'module',source:'export const env=globalThis.__oronForgetTestEnv;',shortCircuit:true};if(url==='oron-forget-test:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};return next(url,context);}});
const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 testEnv.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 const insert=(id:string,kind:string,data:unknown,owner='owner')=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,owner,kind,JSON.stringify(data));const get=(id:string)=>{const row=sqlite.prepare('SELECT data FROM records WHERE id=?').get(id);return row?JSON.parse(String(row.data)):null;};return {insert,get};
}

test('forget requires the exact owner and record kind before making any deletion',async t=>{
 const {insert,get}=fixture(t);insert('source','source',{content:'Source'});insert('other-memory','memory',{content:'Another owner'},'other');insert('wiki','wiki-page',{content:'Wiki'});
 for(const [kind,id] of [['memory','source'],['memory','wiki'],['wiki-page','source'],['memory','other-memory'],['memory','missing']] as const)await assert.rejects(forgetPrivateRecord('owner',kind,id),(error:unknown)=>!!error&&typeof error==='object'&&'status' in error&&error.status===404);
 assert.equal(get('source').content,'Source');assert.equal(get('other-memory').content,'Another owner');assert.equal(get('wiki').content,'Wiki');
});

test('forgetting follows alternating memory/wiki provenance and removes copied conversations, versions and lessons',async t=>{
 const {insert,get}=fixture(t);insert('root-memory','memory',{content:'Private fact'});insert('wiki-child','wiki-page',{memoryIds:['root-memory'],content:'Derived wiki'});insert('profile-child','memory',{wikiIds:['wiki-child'],content:'Derived profile'});insert('memory-version','memory-version',{memoryId:'profile-child',content:'Old copied fact'});insert('outcome','task-outcome',{memoryIds:['profile-child'],objective:'Private result'});insert('proposal','skill-proposal',{outcomeIds:['outcome'],lesson:'Private lesson'});insert('skill','skill',{proposalId:'proposal',definition:{template:'Private fact'}});insert('version','skill-version',{skillId:'skill',definition:{template:'Private fact'}});insert('chat','conversation',{title:'Derived profile',preview:'Private fact',messageCount:1});insert('message','message',{conversationId:'chat',role:'assistant',memoryIds:['profile-child'],wikiIds:[],sourceIds:[],content:'Copied child fact'});insert('unrelated','memory',{content:'Unrelated fact'});insert('other','memory',{memoryIds:['root-memory'],content:'Other owner'},'other');
 await forgetPrivateRecord('owner','memory','root-memory');for(const id of ['root-memory','wiki-child','profile-child','memory-version','outcome','proposal','skill','version','message'])assert.equal(get(id),null,id);assert.equal(get('chat').title,'Conversation');assert.equal(get('chat').preview,'');assert.equal(get('chat').messageCount,0);assert.equal(get('unrelated').content,'Unrelated fact');assert.equal(get('other').content,'Other owner');
});

test('wiki forgetting removes second-generation profile and draft/receipt copies without touching independent sources',async t=>{
 const {insert,get}=fixture(t);insert('wiki','wiki-page',{content:'Private wiki'});insert('profile','memory',{wikiIds:['wiki'],content:'Copied profile'});insert('draft','draft',{memoryIds:['profile'],fields:[{label:'Name',value:'Private name'}]});insert('receipt','form-receipt',{draftId:'draft',fields:[{label:'Name',value:'Private name'}]});insert('source','source',{content:'Independent raw evidence'});
 await forgetPrivateRecord('owner','wiki-page','wiki');for(const id of ['wiki','profile','draft','receipt'])assert.equal(get(id),null,id);assert.equal(get('source').content,'Independent raw evidence');
});
