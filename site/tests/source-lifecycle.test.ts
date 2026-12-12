import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
const testEnv:Data={};(globalThis as unknown as Data).__oronSourceTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){
 if(specifier==='cloudflare:workers')return {url:'oron-test:env',shortCircuit:true};
 if(specifier==='@/app/chatgpt-auth')return {url:'oron-test:identity',shortCircuit:true};
 if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
 return next(specifier,context);
},load(url,context,next){
 if(url==='oron-test:env')return {format:'module',source:'export const env=globalThis.__oronSourceTestEnv;',shortCircuit:true};
 if(url==='oron-test:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
 return next(url,context);
}});
const {invalidateSource,invalidateProviderSources,forgetSource,saveSourceDocuments,createSource,syncSource,syncAllSources}=await import('../lib/oron/sources.ts');
const {learningStore}=await import('../lib/oron/learning.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
const {vaultStore}=await import('../lib/oron/vault.ts');
const {seal}=await import('../lib/oron/store.ts');
type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 testEnv.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 const captures=new Map<string,string>();testEnv.BUCKET={put:async(key:string,value:string)=>{captures.set(key,value);},delete:async(keys:string|string[])=>{for(const key of Array.isArray(keys)?keys:[keys])captures.delete(key);},list:async({prefix}:{prefix:string})=>({objects:[...captures.keys()].filter(key=>key.startsWith(prefix)).map(key=>({key})),truncated:false})};
 const insert=(id:string,kind:string,data:unknown,owner='owner')=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,owner,kind,JSON.stringify(data));
 const get=(id:string)=>{const row=sqlite.prepare('SELECT data FROM records WHERE id=?').get(id);return row?JSON.parse(String(row.data)):null;};
 return {sqlite,captures,insert,get,database:testEnv.DB};
}

test('revocation removes raw captures, wiki versions, copied history and profile provenance only for owner',async t=>{
 const {captures,insert,get}=fixture(t);insert('src','source',{provider:'notion',status:'ready',content:'private evidence',revision:1});insert('wiki','wiki-page',{sourceIds:['src'],content:'derived claim'});insert('version','wiki-version',{pageId:'wiki',content:'old derived claim'});insert('memory','memory',{sourceIds:['src'],content:'copied fact'});insert('memoryversion','memory-version',{memoryId:'memory',content:'old fact'});insert('outcome','task-outcome',{sourceRevisions:[{id:'src',revision:1}],objective:'private objective'});insert('chat','conversation',{title:'private evidence',preview:'copied claim'});insert('msg','message',{conversationId:'chat',sourceIds:['src'],content:'copied evidence'});insert('indirect-memory','memory',{wikiIds:['wiki'],content:'indirect copied fact'});insert('indirect-outcome','task-outcome',{memoryIds:['indirect-memory'],objective:'indirect objective'});insert('indirect-proposal','skill-proposal',{outcomeIds:['indirect-outcome'],definition:{template:'private'}});insert('indirect-skill','skill',{proposalId:'indirect-proposal',definition:{template:'private'}});insert('other','memory',{sourceIds:['src'],content:'other owner'},'other');captures.set('captures/owner/src/1.txt','private');captures.set('captures/other/src/1.txt','other');
 await invalidateSource('owner','src','Access denied');assert.equal(get('src').status,'revoked');assert.equal(get('src').content,'');for(const id of ['wiki','version','memory','memoryversion','outcome','msg','indirect-memory','indirect-outcome','indirect-proposal','indirect-skill'])assert.equal(get(id),null,id);assert.equal(get('chat').preview,'');assert.equal(get('chat').title,'Conversation');assert.equal(get('other').content,'other owner');assert.equal(captures.has('captures/owner/src/1.txt'),false);assert.equal(captures.has('captures/other/src/1.txt'),true);
 await forgetSource('owner','src');assert.equal(get('src'),null);
});

test('stale source fences do not touch chat privacy state, while the current revocation fence does',async t=>{
 const {insert,get,sqlite,captures}=fixture(t);const attachment={id:crypto.randomUUID(),name:'private.txt',mimeType:'text/plain',size:1,url:'/api/attachments/private'};insert('fenced-source','source',{provider:'notion',status:'ready',accessStatus:'available',revision:1,content:'private'});insert('fenced-chat','conversation',{title:'Private conversation',preview:'private preview',messageCount:4});insert('fenced-message','message',{conversationId:'fenced-chat',sourceIds:['fenced-source'],content:'private message',attachments:[attachment]});insert('privacy-revision:owner','privacy-revision',{revision:7});const attachmentKey=`chat-attachments/owner/fenced-chat/${attachment.id}`;captures.set(attachmentKey,'private attachment');
 const chats=conversationStore(testEnv.DB as D1Database);const stale=await chats.forgetSources('owner',['fenced-source'],{sourceId:'fenced-source',revision:2,generation:'old-generation',status:'revoking'});assert.equal(stale.deletedMessages,0);assert.equal(get('fenced-message').content,'private message');assert.equal(get('fenced-chat').messageCount,4);assert.equal(get('fenced-chat').title,'Private conversation');assert.equal(sqlite.prepare("SELECT updated_at FROM records WHERE id='fenced-chat'").get()?.updated_at,1);assert.equal(get('privacy-revision:owner').revision,7);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='attachment-cleanup'").get()?.count,0,'a stale source fence must not enqueue private attachment cleanup');
 sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify({provider:'notion',status:'revoking',accessStatus:'revoked',revision:2,revokedConnectionId:'current-generation',content:''}),'fenced-source');
 const originalDelete=testEnv.BUCKET.delete;let failDelete=true;testEnv.BUCKET.delete=async(keys:string|string[])=>{if(failDelete){failDelete=false;throw new Error('simulated attachment storage outage');}await originalDelete(keys);};
 const current=await chats.forgetSources('owner',['fenced-source'],{sourceId:'fenced-source',revision:2,generation:'current-generation',status:'revoking'});assert.equal(current.deletedMessages,1);assert.equal(get('fenced-message'),null);assert.equal(get('fenced-chat').messageCount,0);assert.equal(get('fenced-chat').title,'Conversation');assert.equal(get('privacy-revision:owner').revision,8);assert.equal(captures.get(attachmentKey),'private attachment');assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='attachment-cleanup'").get()?.count,1,'failed object deletion leaves a durable cleanup tombstone');
 testEnv.BUCKET.delete=originalDelete;const {drainChatAttachmentCleanups}=await import('../lib/oron/attachments.ts');await drainChatAttachmentCleanups('owner');assert.equal(captures.has(attachmentKey),false);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='attachment-cleanup'").get()?.count,0);
});

for(const kind of ['source','memory','wiki'] as const)for(const telegramTable of [true,false]){
 test(`${kind} media cleanup respects source generation ${telegramTable?'with':'without'} the Telegram update table`,async t=>{
  const {insert,get,sqlite,database}=fixture(t);
  const sourceId='media-source',generation='current-generation',waiting={fileId:'fresh-fixture-image',privacyRevision:7};
  insert(sourceId,'source',{provider:'notion',status:'revoking',revision:2,revokedConnectionId:generation,content:''});
  insert('media-chat','conversation',{title:'Fixture chat',preview:'Fixture answer',messageCount:1});
  insert('source-message','message',{conversationId:'media-chat',sourceIds:[sourceId],memoryIds:['memory-target'],wikiIds:['wiki-target'],content:'Fixture answer'});
  insert('privacy-revision:owner','privacy-revision',{revision:7});
  insert('waiting-owner-image','telegram-image-ref',waiting);
  insert('waiting-foreign-image','telegram-image-ref',waiting,'foreign-owner');
  const media=JSON.stringify({message:{photo:[{file_id:'fresh-fixture-image'}]}});
  const text=JSON.stringify({message:{text:'Pending text'}});
  if(telegramTable){
   sqlite.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT,payload TEXT,updated_at INTEGER)');
   const insertUpdate=sqlite.prepare("INSERT INTO telegram_updates VALUES(?,'pending',?,1)");
   insertUpdate.run(1,media);insertUpdate.run(2,text);
  }
  const readUpdates=()=>telegramTable?sqlite.prepare('SELECT id,status,payload FROM telegram_updates ORDER BY id').all():[];
  const before=readUpdates();
  const cleanup=(connection:string)=>{
   const chats=conversationStore(database as D1Database);
   const fence={sourceId,revision:2,generation:connection,status:'revoking' as const};
   if(kind==='source')return chats.forgetSources('owner',[sourceId],fence);
   if(kind==='memory')return chats.forgetMemories('owner',['memory-target'],undefined,fence);
   return chats.forgetWiki('owner',['wiki-target'],undefined,fence);
  };

  assert.equal((await cleanup('replaced-generation')).deletedMessages,0);
  assert.equal(get('source-message')?.content,'Fixture answer');
  assert.equal(get('privacy-revision:owner')?.revision,7);
  assert.deepEqual(readUpdates(),before,'the stale generation already preserves deduplication rows');
  assert.deepEqual(get('waiting-owner-image'),waiting,'fresh owner image references need the same source-generation fence');
  assert.deepEqual(get('waiting-foreign-image'),waiting);

  assert.equal((await cleanup(generation)).deletedMessages,1);
  assert.equal(get('source-message'),null);
  assert.equal(get('privacy-revision:owner')?.revision,8);
  assert.equal(get('waiting-owner-image'),null);
  assert.deepEqual(get('waiting-foreign-image'),waiting);
  if(telegramTable){
   const updates=readUpdates();
   assert.equal(updates[0]?.id,1);
   assert.equal(updates[0]?.status,'failed');
   assert.equal(updates[0]?.payload,null);
   assert.deepEqual(updates[1],before[1]);
  }
 });
}

test('source revocation retries an ensureLegacy race with a durable attachment tombstone',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);const attachment={id:crypto.randomUUID(),name:'legacy.txt',mimeType:'text/plain',size:1,url:'/api/attachments/legacy'};insert('legacy-fenced-source','source',{provider:'notion',status:'revoking',accessStatus:'revoked',revision:2,revokedConnectionId:'legacy-generation',content:''});insert('legacy-fenced-message','message',{sourceIds:['legacy-fenced-source'],attachments:[attachment],content:'legacy private message'});const attachmentKey=`chat-attachments/owner/${encodeURIComponent('legacy:owner')}/${attachment.id}`;captures.set(attachmentKey,'private attachment');
 const database=testEnv.DB as {batch:(statements:TestStatement[])=>Promise<unknown>};const originalBatch=database.batch.bind(database);let interleaved=false;database.batch=async(statements:TestStatement[])=>{if(!interleaved){interleaved=true;await conversationStore(testEnv.DB as D1Database).ensureLegacy('owner');}return originalBatch(statements);};t.after(()=>{database.batch=originalBatch;});
 const originalDelete=testEnv.BUCKET.delete;let failDelete=true;testEnv.BUCKET.delete=async(keys:string|string[])=>{if(failDelete){failDelete=false;throw new Error('simulated legacy attachment deletion outage');}await originalDelete(keys);};t.after(()=>{testEnv.BUCKET.delete=originalDelete;});
 const result=await conversationStore(testEnv.DB as D1Database).forgetSources('owner',['legacy-fenced-source'],{sourceId:'legacy-fenced-source',revision:2,generation:'legacy-generation',status:'revoking'});assert.equal(interleaved,true);assert.equal(result.deletedMessages,1);assert.equal(get('legacy-fenced-message'),null);assert.equal(get('legacy:owner').messageCount,0);assert.equal(captures.get(attachmentKey),'private attachment');assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='attachment-cleanup'").get()?.count,1,'retry snapshots the migrated message and persists a tombstone before deletion');
 testEnv.BUCKET.delete=originalDelete;const {drainChatAttachmentCleanups}=await import('../lib/oron/attachments.ts');await drainChatAttachmentCleanups('owner');assert.equal(captures.has(attachmentKey),false);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='attachment-cleanup'").get()?.count,0);
});

test('automatic sync resumes failed revocation cleanup instead of cooling down a revoking source',async t=>{
 const {insert,get,captures}=fixture(t);const attemptedAt=Date.now();insert('unfinished','source',{provider:'notion',title:'Private source',status:'revoking',accessStatus:'revoked',revision:2,syncAttemptAt:attemptedAt,revokedConnectionId:null,content:''});insert('unfinished-memory','memory',{sourceIds:['unfinished'],content:'private derived content'});captures.set('captures/owner/unfinished/r1/old.txt','private capture');
 const originalDelete=testEnv.BUCKET.delete;let failOnce=true;testEnv.BUCKET.delete=async(keys:string|string[])=>{if(failOnce){failOnce=false;throw new Error('simulated bucket outage');}await originalDelete(keys);};t.after(()=>{testEnv.BUCKET.delete=originalDelete;});
 const first=await syncAllSources('owner',undefined,{automatic:true});assert.equal(first.attempted,1);assert.equal(first.failed,1);assert.equal(get('unfinished').status,'revoking');
 const second=await syncAllSources('owner',undefined,{automatic:true});assert.equal(second.attempted,1);assert.equal(second.synced,1);assert.equal(get('unfinished').status,'revoked');assert.equal(get('unfinished-memory'),null);assert.equal(captures.size,0);
});

test('Forget persists an intent that resumes after a crash and blocks an in-flight refresh commit',async t=>{
 const pending=fixture(t);pending.insert('forget-restart','source',{provider:'notion',reference:'private-page',status:'ready',accessStatus:'available',content:'private body',revision:4});pending.insert('forget-derived','memory',{sourceIds:['forget-restart'],content:'copied private body'});pending.captures.set('captures/owner/forget-restart/r4/private.txt','private body');
 const prepare=testEnv.DB.prepare;testEnv.DB.prepare=(sql:string)=>{if(sql.startsWith("SELECT id,kind,data FROM records WHERE owner=? AND kind NOT IN"))throw new Error('simulated worker crash after revocation CAS');return prepare(sql);};
 await assert.rejects(forgetSource('owner','forget-restart'),/simulated worker crash/);testEnv.DB.prepare=prepare;assert.equal(pending.get('forget-restart').forgetRequested,1);assert.equal(pending.get('forget-restart').status,'revoking');
 await assert.rejects(syncSource('owner','forget-restart'),/Source not found/);assert.equal(pending.get('forget-restart'),null);assert.equal(pending.get('forget-derived'),null);assert.equal(pending.captures.size,0);

 const racing=fixture(t);racing.insert('forget-race','source',{provider:'notion',status:'ready',accessStatus:'available',content:'old',revision:1});const originalPut=testEnv.BUCKET.put;testEnv.BUCKET.put=async(key:string,value:string)=>{racing.captures.set(key,value);await forgetSource('owner','forget-race');};
 await assert.rejects(saveSourceDocuments('owner',{id:'forget-race',revision:1},[{id:'new-doc',title:'New',url:'https://www.notion.so/new',content:'new private data',updatedAt:null,metadata:{}}],'coverage'),/Source changed/);testEnv.BUCKET.put=originalPut;assert.equal(racing.get('forget-race'),null);assert.equal(racing.captures.size,0);assert.equal(racing.sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source-document'").get()?.count,0);
});

test('a refresh completing after source revision revocation or deletion cannot restore evidence',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);insert('src','source',{provider:'notion',status:'ready',revision:1,content:'old'});const source={id:'src',revision:1};const docs=[{id:'d',title:'Doc',url:'https://www.notion.so/',content:'refreshed',updatedAt:null,metadata:{}}];await invalidateSource('owner','src');await assert.rejects(saveSourceDocuments('owner',source,docs,'coverage'),/changed during refresh/);assert.equal(get('src').status,'revoked');
 sqlite.prepare('DELETE FROM records WHERE id=?').run('src');await assert.rejects(saveSourceDocuments('owner',source,docs,'coverage'),/deleted during refresh/);assert.equal(get('src'),null);assert.equal(captures.size,0);
});

test('an unchanged source refresh updates freshness without revising or rebuilding its document index',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);
 const document={id:'notion:doc',title:'Stable notes',url:'https://www.notion.so/stable',content:'Same body',updatedAt:'2026-11-08T10:00:00.000Z',metadata:{retrievedAt:'2026-11-08T12:01:00.000Z',blockCount:1}};
 const content=`## ${document.title}\n${document.url}\nUpdated: ${document.updatedAt}\n${document.content}`;
 insert('stable-source','source',{provider:'notion',title:document.title,status:'ready',accessStatus:'available',revision:3141,docSyncToken:'stable-index-token',indexTruncated:false,partial:false,content,coverage:'One page',documentCount:1,documents:[{id:document.id,title:document.title,url:document.url,updatedAt:document.updatedAt,metadata:{...document.metadata,retrievedAt:'2026-11-08T12:00:00.000Z'}}],links:[{title:document.title,url:document.url}],commit:null,syncedAt:100,syncAttemptAt:100});
 const database=testEnv.DB as {prepare:(sql:string)=>unknown};const prepare=database.prepare.bind(database);const statements:string[]=[];database.prepare=(sql:string)=>{statements.push(sql);return prepare(sql);};t.after(()=>{database.prepare=prepare;});
 const previousNow=Date.now;Date.now=()=>200;t.after(()=>{Date.now=previousNow;});
 const refreshed:Data=await saveSourceDocuments('owner',{id:'stable-source',revision:3141},[document],'One page');
 assert.equal(refreshed.revision,3141,'identical content keeps existing source provenance stable');
 assert.equal(refreshed.docSyncToken,'stable-index-token','the existing derived index remains current');
 assert.equal(refreshed.syncedAt,200);assert.equal(refreshed.updatedAt,200);
 assert.equal(get('stable-source').revision,3141);
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM records').get()?.n,1,'no child documents or duplicate records were written');
 assert.equal(captures.size,0,'unchanged content is not recaptured to the bucket');
 assert.equal(statements.length,2,'unchanged snapshots use only one source read and one guarded timestamp update');
 assert.match(statements[0]!,/^SELECT \* FROM records/);assert.match(statements[1]!,/^UPDATE records SET data=/);
 const changed=await saveSourceDocuments('owner',{id:'stable-source',revision:3141},[
  {...document,metadata:{...document.metadata,blockCount:2}},
 ],'One page',undefined,{automatic:true});
 assert.equal(changed.revision,3142,'other provider metadata still changes the revision');
 assert.notEqual(changed.docSyncToken,refreshed.docSyncToken);
});

test('a source refresh compares fetched text beyond the aggregate preview',async t=>{
 const {insert,get}=fixture(t);
 insert('long-source','source',{provider:'gmail',title:'Inbox',status:'ready',accessStatus:'available',revision:1});
 const documents=Array.from({length:4},(_,i)=>({
  id:'gmail:'+i,title:'Message '+i,url:'https://mail.google.com/mail/u/0/#all/'+i,
  content:'a'.repeat(20_000),updatedAt:null,metadata:{retrievedAt:'2026-11-08T12:00:00.000Z'},
 }));
 const save=(revision:number,docs:typeof documents)=>saveSourceDocuments('owner',{id:'long-source',revision},docs,'Selected Gmail',undefined,{automatic:true});
 const initial=await save(1,documents);
 assert.equal(initial.content.length,60000);
 assert.equal(initial.indexTruncated,false);
 const later=documents.map(doc=>({...doc,metadata:{retrievedAt:'2026-11-08T12:01:00.000Z'}}));
 const unchanged=await save(initial.revision,later);
 assert.equal(unchanged.revision,initial.revision);
 later[3]={...later[3]!,content:'a'.repeat(19_999)+'b'};
 const changed=await save(unchanged.revision,later);
 assert.equal(changed.content,initial.content,'the fetched change is outside the preview');
 assert.equal(changed.revision,initial.revision+1);
 assert.equal(get('long-source').revision,changed.revision);
 await invalidateSource('owner','long-source');
 assert.equal(get('long-source').refreshContentHash,undefined);
});

test('a capture write racing source deletion is cleaned and cannot recreate the record',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);insert('src','source',{provider:'notion',status:'ready',revision:1});const original=testEnv.BUCKET.put;testEnv.BUCKET.put=async(key:string,content:string)=>{await original(key,content);sqlite.prepare('DELETE FROM records WHERE id=?').run('src');};
 await assert.rejects(saveSourceDocuments('owner',{id:'src',revision:1},[{id:'d',title:'Doc',url:'https://www.notion.so/',content:'new',updatedAt:null,metadata:{}}],'coverage'),/Source changed/);assert.equal(get('src'),null);assert.equal(captures.size,0);
});

test('a late capture from a refresh that loses to revocation is removed by its own unique key',async t=>{
 const {insert,get,captures}=fixture(t);insert('capture-race','source',{provider:'notion',status:'ready',accessStatus:'available',revision:1,content:'old'});captures.set('captures/owner/capture-race/r1/old.txt','old');
 const originalPut=testEnv.BUCKET.put;let revoked=false;
 testEnv.BUCKET.put=async(key:string,content:string)=>{if(!revoked){revoked=true;await invalidateSource('owner','capture-race','access revoked.',null,1);captures.set('captures/owner/capture-race/r3/newer.txt','newer');}await originalPut(key,content);};
 t.after(()=>{testEnv.BUCKET.put=originalPut;});
 await assert.rejects(saveSourceDocuments('owner',{id:'capture-race',revision:1},[{id:'late-doc',title:'Late',url:'https://www.notion.so/late',content:'late refresh',updatedAt:null,metadata:{}}],'coverage'),/Source changed/);
 assert.equal(get('capture-race').status,'revoked');assert.equal(get('capture-race').revision,2);assert.equal(revoked,true);assert.equal(captures.has('captures/owner/capture-race/r1/old.txt'),false);assert.equal([...captures.keys()].some(key=>key.includes('/r2/')),false);assert.equal(captures.get('captures/owner/capture-race/r3/newer.txt'),'newer');
});

test('a default Notion source title becomes the imported page title without overwriting a custom title',async t=>{
 const {insert,get}=fixture(t);const document={id:'notion:page',title:'Python Notes',url:'https://www.notion.so/page',content:'Notes',updatedAt:null,metadata:{}};
 insert('default-title','source',{provider:'notion',title:'Notion page',status:'syncing',revision:0,content:''});
 insert('custom-title','source',{provider:'notion',title:'My curated notes',status:'syncing',revision:0,content:''});
 await saveSourceDocuments('owner',{id:'default-title',revision:0},[document],'coverage');
 await saveSourceDocuments('owner',{id:'custom-title',revision:0},[document],'coverage');
 assert.equal(get('default-title').title,'Python Notes');
 assert.equal(get('custom-title').title,'My curated notes');
});

test('vault reference imports update content and revision idempotently without duplicating sources',async t=>{
 const {sqlite}=fixture(t);const one=await createSource('owner',{provider:'manual',reference:'vault:notes/one.md',title:'One',content:'First'});const same=await createSource('owner',{provider:'manual',reference:'vault:notes/one.md',title:'One',content:'First'});assert.equal(same.id,one.id);assert.equal(same.revision,1);const changed=await createSource('owner',{provider:'manual',reference:'vault:notes/one.md',title:'One',content:'Revised'});assert.equal(changed.id,one.id);assert.equal(changed.revision,2);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source'").get()?.count,1);
});


test('refresh denial clears saved evidence, while a temporary outage retains disclosed stale content',async t=>{
 const {insert,get,captures}=fixture(t);insert('denied','source',{provider:'github',repo:'owner/repo',status:'ready',content:'private old',revision:1});insert('derived','wiki-page',{sourceIds:['denied'],content:'copied'});captures.set('captures/owner/denied/1.txt','private old');
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});globalThis.fetch=(async()=>new Response('{}',{status:403})) as typeof fetch;
 await assert.rejects(syncSource('owner','denied'),/denied access/);assert.equal(get('denied').status,'revoked');assert.equal(get('denied').content,'');assert.equal(get('derived'),null);assert.equal(captures.size,0);
 insert('temporary','source',{provider:'github',repo:'owner/repo',status:'ready',content:'saved evidence',revision:1});globalThis.fetch=(async()=>new Response('{}',{status:503})) as typeof fetch;
 await assert.rejects(syncSource('owner','temporary'),/503/);assert.equal(get('temporary').status,'stale');assert.equal(get('temporary').content,'saved evidence');assert.match(get('temporary').syncError,/503/);
});

test('a Google settings race retains captures and derived data, while a revoked grant removes them',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);testEnv.TOKEN_ENCRYPTION_KEY=btoa('g'.repeat(32));testEnv.GOOGLE_CLIENT_ID='fixture-client';testEnv.GOOGLE_CLIENT_SECRET='fixture-secret';const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;delete testEnv.TOKEN_ENCRYPTION_KEY;delete testEnv.GOOGLE_CLIENT_ID;delete testEnv.GOOGLE_CLIENT_SECRET;});
 const prefs={googleAccessToken:await seal('expired','owner'),googleRefreshToken:await seal('refresh','owner'),googleExpires:0};sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner',JSON.stringify(prefs),1);
 insert('google-source','source',{provider:'drive',status:'ready',accessStatus:'available',content:'saved evidence',revision:1});insert('document','source-document',{sourceId:'google-source',sourceIds:['google-source'],content:'saved document'});insert('derived','memory',{sourceIds:['google-source'],content:'derived fact'});captures.set('captures/owner/google-source/1.txt','saved evidence');
 globalThis.fetch=(async(input)=>{assert.equal(String(input),'https://oauth2.googleapis.com/token');sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleConnectionId','replacement-connection') WHERE key='settings:owner'").run();return Response.json({access_token:'new-access',expires_in:3600});}) as typeof fetch;
 await assert.rejects(syncSource('owner','google-source'),/Connection settings changed/);assert.equal(get('google-source').status,'ready');assert.equal(get('google-source').content,'saved evidence');assert.equal(get('google-source').accessStatus,'available');assert.equal(get('document').content,'saved document');assert.equal(get('derived').content,'derived fact');assert.equal(captures.get('captures/owner/google-source/1.txt'),'saved evidence');
 globalThis.fetch=(async(input)=>{assert.equal(String(input),'https://oauth2.googleapis.com/token');return Response.json({error:'invalid_grant'},{status:400});}) as typeof fetch;
 await assert.rejects(syncSource('owner','google-source'),/Google access expired or was revoked/);assert.equal(get('google-source').status,'revoked');assert.equal(get('google-source').content,'');assert.equal(get('document'),null);assert.equal(get('derived'),null);assert.equal(captures.size,0);
});

test('an in-flight GitHub success or 401 from an old connection cannot commit or revoke after reconnect',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);testEnv.TOKEN_ENCRYPTION_KEY=btoa('h'.repeat(32));const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;delete testEnv.TOKEN_ENCRYPTION_KEY;});
 const commit='0123456789abcdef0123456789abcdef01234567';
 for(const mode of ['success','unauthorized']){
  const id=`rotated-${mode}`,generation=`github-${mode}-old`;insert(id,'source',{provider:'github',repo:'owner/repo',title:'owner/repo',status:'ready',accessStatus:'available',content:'saved evidence',revision:1});insert(`${id}-memory`,'memory',{sourceIds:[id],content:'derived evidence'});captures.set(`captures/owner/${id}/1.txt`,'saved evidence');
  sqlite.prepare('INSERT OR REPLACE INTO keys VALUES(?,?,?)').run('settings:owner',JSON.stringify({githubToken:await seal('old-token','owner'),githubConnectionId:generation}),10);
  let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(resolve=>{enter=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});let first=true;
  globalThis.fetch=(async(input)=>{
   const url=String(input);
   if(first){first=false;assert.match(url,/repos\/owner\/repo$/);enter();await gate;if(mode==='unauthorized')return Response.json({message:'unauthorized'},{status:401});}
   if(url.endsWith('/repos/owner/repo'))return Response.json({default_branch:'main',description:'new account evidence'});
   if(url.endsWith('/repos/owner/repo/commits/main'))return Response.json({sha:commit});
   if(url.includes('/repos/owner/repo/contents/README.md'))return new Response('README evidence',{headers:{'content-type':'text/plain'}});
   throw new Error(`Unexpected GitHub request: ${url}`);
  }) as typeof fetch;
  const syncing=syncSource('owner',id);await entered;
  sqlite.prepare("UPDATE keys SET value=json_set(value,'$.githubToken',?,'$.githubConnectionId',?) WHERE key='settings:owner'").run(await seal('new-token','owner'),`${generation}-new`);
  release();await assert.rejects(syncing,/Connection settings or source changed/);
  assert.equal(get(id).status,'ready');assert.equal(get(id).revision,1);assert.equal(get(id).content,'saved evidence');assert.equal(get(`${id}-memory`).content,'derived evidence');assert.equal(captures.get(`captures/owner/${id}/1.txt`),'saved evidence');
 }
});

test('a concurrent successful revision wins over an older guarded invalidation',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);insert('race-source','source',{provider:'notion',status:'ready',accessStatus:'available',revision:1,content:'old evidence'});insert('race-derived','memory',{sourceIds:['race-source'],content:'newly derived evidence'});captures.set('captures/owner/race-source/1.txt','old evidence');
 const originalPrepare=testEnv.DB.prepare;let raced=false;
 testEnv.DB.prepare=(sql:string)=>{const wrap=(statement:TestStatement):TestStatement=>({bind:(...values:SQLInputValue[])=>wrap(statement.bind(...values)),first:()=>statement.first(),all:()=>statement.all(),run:async()=>{
  if(!raced&&sql.startsWith('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=\'source\'')){raced=true;sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify({provider:'notion',status:'ready',accessStatus:'available',revision:2,content:'new successful evidence'}),'race-source');}
  return statement.run();
 }});return wrap(originalPrepare(sql));};t.after(()=>{testEnv.DB.prepare=originalPrepare;});
 assert.equal(await invalidateSource('owner','race-source','old request denied.',null,1),false);assert.equal(raced,true);assert.equal(get('race-source').revision,2);assert.equal(get('race-source').content,'new successful evidence');assert.equal(get('race-derived').content,'newly derived evidence');assert.equal(captures.get('captures/owner/race-source/1.txt'),'old evidence');
});

test('a reconnect after revocation CAS protects new data and later-revision captures from cleanup',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);insert('revive-source','source',{provider:'notion',status:'ready',accessStatus:'available',revision:1,content:'old source',captureKey:'captures/owner/revive-source/r1/old.txt'});insert('old-derived','memory',{sourceIds:['revive-source'],content:'old dependent'});captures.set('captures/owner/revive-source/r1/old.txt','old source');
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner',JSON.stringify({notionConnectionId:'notion-generation'}),1);
 const originalPrepare=testEnv.DB.prepare;let raced=false;
 testEnv.DB.prepare=(sql:string)=>{const wrap=(statement:TestStatement):TestStatement=>({bind:(...values:SQLInputValue[])=>wrap(statement.bind(...values)),first:()=>statement.first(),all:async()=>{
  if(!raced&&sql.startsWith("SELECT id,kind,data FROM records WHERE owner=? AND kind NOT IN")){raced=true;sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify({provider:'notion',status:'ready',accessStatus:'available',revision:3,content:'new source',captureKey:'captures/owner/revive-source/r3/new.txt'}),'revive-source');sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('new-derived','owner','memory',JSON.stringify({sourceIds:['revive-source'],content:'new dependent'}));sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('new-message','owner','message',JSON.stringify({sourceIds:['revive-source'],conversationId:'chat',content:'new message'}));captures.set('captures/owner/revive-source/r3/new.txt','new source');}
  return statement.all();},run:()=>statement.run()});return wrap(originalPrepare(sql));};t.after(()=>{testEnv.DB.prepare=originalPrepare;});
 assert.equal(await invalidateSource('owner','revive-source','access denied','notion-generation',1),false);assert.equal(raced,true);assert.equal(get('revive-source').revision,3);assert.equal(get('revive-source').content,'new source');assert.equal(get('old-derived').content,'old dependent');assert.equal(get('new-derived').content,'new dependent');assert.equal(get('new-message').content,'new message');assert.equal(captures.has('captures/owner/revive-source/r1/old.txt'),false);assert.equal(captures.get('captures/owner/revive-source/r3/new.txt'),'new source');
});

test('bulk disconnect invalidation uses its captured missing generation and ignores a racing reconnect',async t=>{
 for(const mode of ['legacy-disconnect','legacy-no-id-disconnect','check-stale-generation']){
  const {insert,get,sqlite}=fixture(t);insert('connection-source','source',{provider:'notion',status:'ready',accessStatus:'available',revision:1,content:'saved source'});insert('connection-derived','memory',{sourceIds:['connection-source'],content:'saved derived'});
  const before=mode==='check-stale-generation'?{notionConnectionId:'notion-old'}:{};sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner',JSON.stringify(before),1);
  const expected=mode==='check-stale-generation'?'notion-old':null,shouldRotate=mode!=='legacy-no-id-disconnect';const originalPrepare=testEnv.DB.prepare;let rotated=false;
  testEnv.DB.prepare=(sql:string)=>{const wrap=(statement:TestStatement):TestStatement=>({bind:(...values:SQLInputValue[])=>wrap(statement.bind(...values)),first:()=>statement.first(),all:async()=>{const result=await statement.all();if(shouldRotate&&!rotated&&sql.startsWith('SELECT id,data FROM records WHERE owner=? AND kind=\'source\'')){rotated=true;sqlite.prepare("UPDATE keys SET value=json_set(value,'$.notionConnectionId','notion-new') WHERE key='settings:owner'").run();}return result;},run:()=>statement.run()});return wrap(originalPrepare(sql));};
  const invalidated=await invalidateProviderSources('owner',['notion'],'Connection removed by owner.',{notion:expected});testEnv.DB.prepare=originalPrepare;
  assert.equal(rotated,shouldRotate);assert.equal(invalidated,shouldRotate?0:1,mode);assert.equal(get('connection-source').status,shouldRotate?'ready':'revoked',mode);assert.equal(get('connection-source').content,shouldRotate?'saved source':'',mode);assert.equal(shouldRotate?get('connection-derived').content:null,shouldRotate?'saved derived':null,mode);
 }
});


test('forgetting a vault source prevents automatic reimport until explicit restoration',async t=>{
 const {get,sqlite}=fixture(t);const input={provider:'manual',reference:'vault:notes/private.md',title:'Private',content:'Private evidence'};
 const created=await createSource('owner',input);await forgetSource('owner',created.id);const ignored=await createSource('owner',input);assert.equal(ignored.ignored,true);assert.equal(get(created.id),null);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source'").get()?.count,0);
 const restored=await createSource('owner',{...input,restore:true});assert.equal(restored.status,'ready');assert.equal(restored.content,'Private evidence');
});


test('a late temporary failure cannot recreate a source forgotten just before its status write',async t=>{
 const {insert,get,captures}=fixture(t);insert('late','source',{provider:'github',repo:'owner/repo',reference:'vault:notes/late.md',status:'ready',accessStatus:'available',content:'Private old evidence',revision:1});captures.set('captures/owner/late/1.txt','Private old evidence');
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});globalThis.fetch=(async()=>new Response('{}',{status:503})) as typeof fetch;
 const originalPrepare=testEnv.DB.prepare;let raced=false;
 testEnv.DB.prepare=(sql:string)=>{const wrap=(statement:TestStatement):TestStatement=>({bind:(...values:SQLInputValue[])=>wrap(statement.bind(...values)),first:()=>statement.first(),all:()=>statement.all(),run:async()=>{
  if(!raced&&((sql.startsWith('UPDATE records SET data=json_set')&&sql.includes("'$.syncAttemptAt'"))||sql.startsWith('INSERT INTO records'))){raced=true;await forgetSource('owner','late');}
  return statement.run();
 }});return wrap(originalPrepare(sql));};
 await assert.rejects(syncSource('owner','late'),/Connection settings or source changed/);assert.equal(raced,true);assert.equal(get('late'),null);assert.equal(captures.size,0);
 const ignored=await createSource('owner',{provider:'manual',reference:'vault:notes/late.md',title:'Late',content:'Private old evidence'});assert.equal(ignored.ignored,true);assert.equal(get('late'),null);
});

test('older temporary failures preserve a newer successful revision or newly revoked status',async t=>{
 const {insert,get,sqlite}=fixture(t);const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 for(const mode of ['success','revoked']){
  const id='race-'+mode;insert(id,'source',{provider:'github',repo:'owner/repo',status:'ready',accessStatus:'available',content:'Old evidence',revision:1});
  globalThis.fetch=(async()=>{const next=mode==='success'?{provider:'github',repo:'owner/repo',status:'ready',accessStatus:'available',content:'New evidence',revision:2}:{provider:'github',repo:'owner/repo',status:'revoked',accessStatus:'revoked',content:'',revision:2};sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(next),id);return new Response('{}',{status:503});}) as typeof fetch;
  await assert.rejects(syncSource('owner',id),/Connection settings or source changed/);assert.equal(get(id).revision,2);assert.equal(get(id).status,mode==='success'?'ready':'revoked');assert.equal(get(id).content,mode==='success'?'New evidence':'');
 }
});

test('source forgetting removes legacy receipts connected only by their parent draft ID',async t=>{
 const {insert,get}=fixture(t);insert('source','source',{provider:'github',status:'ready',content:'Private evidence',revision:1});insert('draft','draft',{sourceIds:['source'],fields:[{label:'Name',value:'Private value'}]});insert('receipt','form-receipt',{draftId:'draft',fields:[{label:'Name',value:'Private value'}]});
 await forgetSource('owner','source');assert.equal(get('draft'),null);assert.equal(get('receipt'),null);
});

test('learning cannot copy inherited source context during dependent purge and still accepts independent context',async t=>{
 const {insert,get,sqlite}=fixture(t);insert('src','source',{provider:'notion',status:'ready',revision:1,content:'private source'});insert('derived','memory',{sourceIds:['src'],content:'copied private fact'});insert('independent','memory',{content:'independent fact'});
 const originalPrepare=testEnv.DB.prepare;let interleaved=false;const learning=learningStore(testEnv.DB as D1Database),chats=conversationStore(testEnv.DB as D1Database);await chats.create('owner','chat');
 testEnv.DB.prepare=(sql:string)=>{const wrap=(statement:TestStatement):TestStatement=>({bind:(...values:SQLInputValue[])=>wrap(statement.bind(...values)),first:()=>statement.first(),all:async()=>{
  const results=await statement.all();
  if(!interleaved&&sql.includes("kind NOT IN ('source','message','conversation')")){interleaved=true;await assert.rejects(learning.recordOutcome('owner',{objective:'reuse copied source fact',result:'success',observableResult:'done',memoryIds:['derived']}),/Provenance changed or was forgotten/);assert.equal(await chats.append('owner','chat','reuse copied source fact','done',{memoryIds:['derived']}),null);}
  return results;
 },run:()=>statement.run()});return wrap(originalPrepare(sql));};
 await invalidateSource('owner','src');assert.equal(interleaved,true);assert.equal(get('derived'),null);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='task-outcome'").get()?.count,0);
 const allowed=await learning.recordOutcome('owner',{objective:'use independent fact',result:'success',observableResult:'done',memoryIds:['independent']});assert.equal(get(allowed.id).objective,'use independent fact');
});

test('vault import cannot restore exported private text after Forget wins the update race',async t=>{
 const {sqlite,insert,database}=fixture(t);insert('source','source',{status:'ready',revision:1});insert('note','wiki-page',{title:'Private',content:'Private exported text',sourceIds:['source'],version:1});
 const base=database as D1Database,vault=vaultStore(base),file=(await vault.export('owner')).files[0],edited={...file,content:file.content.replace('Private exported text','Private incoming text')};
 let raced=false;const racing={...base,prepare:(sql:string)=>{const statement=base.prepare(sql);return {...statement,bind:(...values:SQLInputValue[])=>{const bound=statement.bind(...values);return {...bound,run:async()=>{
  if(!raced&&sql.startsWith('UPDATE records SET data=?')&&sql.includes("kind='wiki-page'")){raced=true;testEnv.DB=base;await forgetPrivateRecord('owner','wiki-page','note');testEnv.DB=racing as unknown as D1Database;}
  return bound.run();
 }};}};}} as unknown as D1Database;
 const racedVault=vaultStore(racing);await assert.rejects(racedVault.import('owner',[edited]),/private context was forgotten/i);assert.equal(raced,true);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind IN ('wiki-page','vault-conflict')").get()?.count,0);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='forget-tombstone' AND json_extract(data,'$.targetId')='note'").get()?.count,1);
});

test('vault copy resolution cannot orphan a copy while its remembered source is being forgotten',async t=>{
 const {sqlite,insert,database}=fixture(t);insert('source','source',{status:'ready',revision:1});insert('memory','memory',{content:'Root private memory',sourceIds:['source']});insert('note','wiki-page',{title:'Derived',content:'Original',memoryIds:['memory'],sourceIds:['source'],version:1});
 const base=database as D1Database,vault=vaultStore(base),file=(await vault.export('owner')).files[0];sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','App changed','$.version',2) WHERE id='note'").run();
 const result=await vault.import('owner',[{...file,content:file.content.replace('Original','Incoming private copy')}]);const conflictId=String(result.conflicts[0].id);
 let raced=false;const racing={...base,prepare:(sql:string)=>{const statement=base.prepare(sql);return {...statement,bind:(...values:SQLInputValue[])=>{const bound=statement.bind(...values);return {...bound,run:async()=>{
  if(!raced&&sql.includes("INSERT INTO records (id,owner,kind,data,created_at,updated_at)")&&sql.includes("'wiki-page'")){raced=true;testEnv.DB=base;await forgetPrivateRecord('owner','memory','memory');testEnv.DB=racing as unknown as D1Database;}
  return bound.run();
 }};}};}} as unknown as D1Database;
 await assert.rejects(vaultStore(racing).resolve('owner',conflictId,'copy'),/private context was forgotten/i);assert.equal(raced,true);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='wiki-page'").get()?.count,0);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='vault-conflict'").get()?.count,0);
});

test('automatic source refresh visits one concurrent wave per tick and retains cursor fairness',async t=>{
 const {insert}=fixture(t);
 for(let i=0;i<11;i++)insert(`source-${String(i).padStart(2,'0')}`,'source',{provider:'github',title:'Repository',repo:'invalid',status:'ready',revision:1,content:'saved'});
 const visited:string[]=[];let cursor:string|undefined;
 for(let tick=0;tick<4;tick++){
  const result=await syncAllSources('owner',cursor,{automatic:true});
  assert.equal(result.attempted,tick===3?2:3);visited.push(...result.results.map(item=>item.id));
  assert.equal(result.hasMore,tick<3);cursor=result.hasMore?result.nextCursor??undefined:undefined;
 }
 assert.deepEqual(visited,Array.from({length:11},(_,i)=>`source-${String(i).padStart(2,'0')}`));
 const nextCycle=await syncAllSources('owner',cursor,{automatic:true});assert.equal(nextCycle.results[0].id,'source-00','completion resets the next cycle to the start');
 const interactive=await syncAllSources('owner');assert.equal(interactive.attempted,10,'interactive refresh retains the original batch size');
});

test('automatic changed-source indexing durably queues learning without starting a model call',async t=>{
 const {insert,sqlite}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('settings:owner',JSON.stringify({memoryLearning:{enabled:true,generation:1}}),1);
 insert('auto-source','source',{provider:'notion',title:'Notes',status:'ready',accessStatus:'available',revision:1,content:'old'});
 const previousFetch=globalThis.fetch;let calls=0;globalThis.fetch=(async()=>{calls++;throw new Error('unexpected model request');}) as typeof fetch;t.after(()=>{globalThis.fetch=previousFetch;});
 await saveSourceDocuments('owner',{id:'auto-source',revision:1},[{id:'notion:page',title:'Notes',url:'https://www.notion.so/page',content:'Updated personal notes',updatedAt:null,metadata:{}}],'coverage',undefined,{automatic:true});
 const jobs=sqlite.prepare("SELECT data FROM records WHERE owner='owner' AND kind='memory-learning-job'").all();
 assert.equal(jobs.length,1,'the job is committed before the source refresh returns');
 assert.equal(JSON.parse(String(jobs[0].data)).status,'queued');assert.equal(calls,0,'automatic source refresh does not start model extraction');
 await forgetSource('owner','auto-source');
 const previousKey=testEnv.OPENAI_API_KEY;testEnv.OPENAI_API_KEY='fixture-key';t.after(()=>{testEnv.OPENAI_API_KEY=previousKey;});
 await (await import('../lib/oron/auto-memory.ts')).refreshAutoMemory('owner',{limit:1});
 assert.equal(calls,0,'a queued source forgotten before extraction is not sent to the model');
 const remaining=Number(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='memory-learning-job'").get()?.n);
 sqlite.prepare("UPDATE keys SET value=json_set(value,'$.memoryLearning.enabled',json('false')) WHERE key='settings:owner'").run();
 insert('disabled-source','source',{provider:'notion',title:'Disabled',status:'ready',accessStatus:'available',revision:1,content:'old'});
 await saveSourceDocuments('owner',{id:'disabled-source',revision:1},[{id:'notion:disabled',title:'Disabled',url:'https://www.notion.so/disabled',content:'Other notes',updatedAt:null,metadata:{}}],'coverage',undefined,{automatic:true});
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='memory-learning-job'").get()?.n,remaining,'disabled learning creates no new job');
});

test('automatic enqueue failure leaves indexed source evidence recoverable by scheduled backfill',async t=>{
 const {insert,sqlite,database}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('settings:owner',JSON.stringify({memoryLearning:{enabled:true,generation:1}}),1);
 insert('backfill-source','source',{provider:'notion',title:'Notes',status:'ready',accessStatus:'available',revision:1,content:'old'});
 const originalPrepare=database.prepare.bind(database);let failed=false;
 database.prepare=(sql:string)=>{if(!failed&&sql.includes("'memory-learning-job'")&&sql.startsWith('INSERT OR IGNORE')){failed=true;throw new Error('temporary queue outage');}return originalPrepare(sql);};
 t.after(()=>{database.prepare=originalPrepare;});
 const saved=await saveSourceDocuments('owner',{id:'backfill-source',revision:1},[{id:'notion:recover',title:'Notes',url:'https://www.notion.so/recover',content:'Recoverable private notes',updatedAt:null,metadata:{}}],'coverage',undefined,{automatic:true});
 assert.equal(saved.status,'ready');assert.equal(failed,true,'the source succeeded despite a queue outage');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='memory-learning-job'").get()?.n,0);
 database.prepare=originalPrepare;
 const result=await (await import('../lib/oron/auto-memory.ts')).refreshAutoMemory('owner',{limit:1});
 assert.equal(result.enqueued,1,'scheduled backfill discovers the missed eligible anchor');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='memory-learning-job'").get()?.n,1);
});

test('a source-list failure before the service commits its cursor preserves the previous cursor',async t=>{
 const {sqlite,database}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('automation-sync-cursor:owner','source-02',1);
 const originalPrepare=database.prepare.bind(database);let failed=false;
 database.prepare=(sql:string)=>{if(sql.startsWith("SELECT id,json_remove(data,'$.content','$.captureKey')")){failed=true;throw new Error('temporary source listing failure');}return originalPrepare(sql);};
 t.after(()=>{database.prepare=originalPrepare;});
 const previousError=console.error;console.error=()=>{};t.after(()=>{console.error=previousError;});
 const result=await (await import('../lib/oron/service.ts')).serviceTick('owner');
 assert.equal(failed,true);assert.deepEqual(result.sources,{error:'Source refresh needs attention in Sources.'});
 assert.equal(sqlite.prepare("SELECT value FROM keys WHERE key='automation-sync-cursor:owner'").get()?.value,'source-02','a batch that never completed does not advance the durable cursor');
});

for (const provider of ['gmail','drive','calendar'] as const) test('Google refresh conflicts preserve durable source evidence for ' + provider,async t=>{
 const {seal:sealHistorical}=await import('../lib/oron/store.ts');
 const {insert,get,captures,sqlite}=fixture(t);
 const original=globalThis.fetch;
 testEnv.TOKEN_ENCRYPTION_KEY=btoa('g'.repeat(32));testEnv.GOOGLE_CLIENT_ID='fixture-client';testEnv.GOOGLE_CLIENT_SECRET='fixture-secret';
 t.after(()=>{globalThis.fetch=original;delete testEnv.TOKEN_ENCRYPTION_KEY;delete testEnv.GOOGLE_CLIENT_ID;delete testEnv.GOOGLE_CLIENT_SECRET;});
 const prefs={googleAccessToken:await sealHistorical('expired','owner'),googleRefreshToken:await sealHistorical('refresh','owner'),googleExpires:0};
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner',JSON.stringify(prefs),1);
 insert('google-source','source',{provider,status:'ready',accessStatus:'available',content:'saved evidence',revision:1});
 insert('document','source-document',{sourceId:'google-source',sourceIds:['google-source'],content:'saved document'});
 insert('derived','memory',{sourceIds:['google-source'],content:'derived fact'});
 captures.set('captures/owner/google-source/1.txt','saved evidence');
 globalThis.fetch=async input=>{
  assert.equal(String(input),'https://oauth2.googleapis.com/token');
  sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleConnectionId','fixture-owner-relinked') WHERE key='settings:owner'").run();
  return Response.json({access_token:'alternate-fixture-access',expires_in:3600});
 };
 await assert.rejects(syncSource('owner','google-source'),/Connection settings changed/);
 const current=get('google-source');
 assert.equal(current.revision,1);
 assert.equal(current.content,'saved evidence');
 assert.equal(current.accessStatus,'available');
 assert.equal(get('document')?.content,'saved document');
 assert.equal(get('derived')?.content,'derived fact');
 assert.equal(captures.get('captures/owner/google-source/1.txt'),'saved evidence');
 globalThis.fetch=async input=>{
  assert.equal(String(input),'https://oauth2.googleapis.com/token');
  return Response.json({error:'invalid_grant'},{status:400});
 };
 await assert.rejects(syncSource('owner','google-source'),/Google access expired or was revoked/);
 assert.equal(get('google-source').status,'revoked');
 assert.equal(get('document'),null);
 assert.equal(get('derived'),null);
 assert.equal(captures.size,0);
});
