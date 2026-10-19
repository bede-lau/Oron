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
const {invalidateSource,forgetSource,saveSourceDocuments,createSource,syncSource}=await import('../lib/oron/sources.ts');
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

test('a refresh completing after source revision revocation or deletion cannot restore evidence',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);insert('src','source',{provider:'notion',status:'ready',revision:1,content:'old'});const source={id:'src',revision:1};const docs=[{id:'d',title:'Doc',url:'https://www.notion.so/',content:'refreshed',updatedAt:null,metadata:{}}];await invalidateSource('owner','src');await assert.rejects(saveSourceDocuments('owner',source,docs,'coverage'),/changed during refresh/);assert.equal(get('src').status,'revoked');
 sqlite.prepare('DELETE FROM records WHERE id=?').run('src');await assert.rejects(saveSourceDocuments('owner',source,docs,'coverage'),/deleted during refresh/);assert.equal(get('src'),null);assert.equal(captures.size,0);
});

test('a capture write racing source deletion is cleaned and cannot recreate the record',async t=>{
 const {insert,get,captures,sqlite}=fixture(t);insert('src','source',{provider:'notion',status:'ready',revision:1});const original=testEnv.BUCKET.put;testEnv.BUCKET.put=async(key:string,content:string)=>{await original(key,content);sqlite.prepare('DELETE FROM records WHERE id=?').run('src');};
 await assert.rejects(saveSourceDocuments('owner',{id:'src',revision:1},[{id:'d',title:'Doc',url:'https://www.notion.so/',content:'new',updatedAt:null,metadata:{}}],'coverage'),/deleted or access changed/);assert.equal(get('src'),null);assert.equal(captures.size,0);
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
 await assert.rejects(syncSource('owner','google-source'),/Connection settings changed/);assert.equal(get('google-source').status,'stale');assert.equal(get('google-source').content,'saved evidence');assert.equal(get('google-source').accessStatus,'available');assert.equal(get('document').content,'saved document');assert.equal(get('derived').content,'derived fact');assert.equal(captures.get('captures/owner/google-source/1.txt'),'saved evidence');
 globalThis.fetch=(async(input)=>{assert.equal(String(input),'https://oauth2.googleapis.com/token');return Response.json({error:'invalid_grant'},{status:400});}) as typeof fetch;
 await assert.rejects(syncSource('owner','google-source'),/Google access expired or was revoked/);assert.equal(get('google-source').status,'revoked');assert.equal(get('google-source').content,'');assert.equal(get('document'),null);assert.equal(get('derived'),null);assert.equal(captures.size,0);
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
 await assert.rejects(syncSource('owner','late'),/503/);assert.equal(raced,true);assert.equal(get('late'),null);assert.equal(captures.size,0);
 const ignored=await createSource('owner',{provider:'manual',reference:'vault:notes/late.md',title:'Late',content:'Private old evidence'});assert.equal(ignored.ignored,true);assert.equal(get('late'),null);
});

test('older temporary failures preserve a newer successful revision or newly revoked status',async t=>{
 const {insert,get,sqlite}=fixture(t);const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 for(const mode of ['success','revoked']){
  const id='race-'+mode;insert(id,'source',{provider:'github',repo:'owner/repo',status:'ready',accessStatus:'available',content:'Old evidence',revision:1});
  globalThis.fetch=(async()=>{const next=mode==='success'?{provider:'github',repo:'owner/repo',status:'ready',accessStatus:'available',content:'New evidence',revision:2}:{provider:'github',repo:'owner/repo',status:'revoked',accessStatus:'revoked',content:'',revision:2};sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(next),id);return new Response('{}',{status:503});}) as typeof fetch;
  await assert.rejects(syncSource('owner',id),/503/);assert.equal(get(id).revision,2);assert.equal(get(id).status,mode==='success'?'ready':'revoked');assert.equal(get(id).content,mode==='success'?'New evidence':'');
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
