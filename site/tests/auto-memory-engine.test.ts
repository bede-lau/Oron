import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
// SQLite fixtures deliberately model heterogeneous JSON rows.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Data=Record<string,any>;
const env:Data={OPENAI_API_KEY:'fixture-key',SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'false'};(globalThis as Data).__autoMemoryEnv=env;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'auto-memory:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'auto-memory:auth',shortCircuit:true};if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='auto-memory:env')return {format:'module',source:'export const env=globalThis.__autoMemoryEnv;',shortCircuit:true};if(url==='auto-memory:auth')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};return next(url,context);}});
const {setMemoryLearning,refreshAutoMemory,filterEligibleAutoMemories,autoMemorySnapshots,suppressAutoMemory,enqueueMemoryAnchor,resolveMemoryConflict}=await import('../lib/oron/auto-memory.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
const {ask}=await import('../lib/oron/agent.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:<T>()=>Promise<T|null>;all:<T>()=>Promise<{results:T[]}>;run:()=>Promise<{meta:{changes:number}}>} ;
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');t.after(()=>sqlite.close());
 const queryCounts={prepared:0,reads:0};
 const hooks:{beforeRun?:(sql:string)=>void;beforeBatch?:()=>void}={};
 const statement=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...v)=>statement(sql,v),first:async<T>()=>{queryCounts.reads++;return (sqlite.prepare(sql).get(...values) as T|undefined)??null;},all:async<T>()=>{queryCounts.reads++;return {results:sqlite.prepare(sql).all(...values) as T[]};},run:async()=>{hooks.beforeRun?.(sql);return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 const prepare=(sql:string)=>{queryCounts.prepared++;return statement(sql);};
 env.DB={prepare,batch:async(statements:Statement[])=>{hooks.beforeBatch?.();sqlite.exec('BEGIN');try{const result=[];for(const s of statements)result.push(await s.run());sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 const insert=(id:string,kind:string,data:Data,time=100)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),time,time);
 const rows=(kind:string)=>(sqlite.prepare('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=?').all('owner',kind) as Data[]).map(r=>({...JSON.parse(r.data),id:r.id,createdAt:r.created_at,updatedAt:r.updated_at}));
 return {sqlite,insert,rows,hooks,queryCounts,resetDbCounts:()=>{queryCounts.prepared=0;queryCounts.reads=0;}};
}
function fakeModel(t:{after:(fn:()=>void)=>void},onFetch?:()=>void){const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});globalThis.fetch=async (_url,init)=>{onFetch?.();const request=JSON.parse(String(init?.body));const input=JSON.parse(request.input);const e=input.evidence[0],long=e.content.includes('My emails are usually long.')||e.content.includes('Bede Lau prefers long emails.');const quote=e.content.includes('Bede Lau prefers long emails.')?'Bede Lau prefers long emails.':long?'My emails are usually long.':e.content.includes('My emails are usually short.')?'My emails are usually short.':'Bede Lau prefers short emails.';return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({facts:[{factKey:'preference.writing.email_length',category:'preference',title:'Email length',content:long?'The owner prefers long emails.':'The owner prefers short emails.',quote,evidenceId:e.evidenceId,confidence:0.95}]})}]}]});};}

test('learning is disabled by default, saves original owner chat with exact evidence, and suppression blocks rescans',async t=>{
 const {insert,rows,sqlite}=fixture(t);insert('conversation','conversation',{title:'Chat'});insert('message','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'});fakeModel(t);
 assert.equal((await refreshAutoMemory('owner')).processed,0);assert.equal(rows('memory').length,0);
 await setMemoryLearning('owner',true,'Bede Lau');const run=await refreshAutoMemory('owner');assert.equal(run.saved,1);const memory=rows('memory')[0];assert.equal(memory.learned.evidence[0].quote,'My emails are usually short.');assert.equal(memory.learned.evidence[0].url,'https://oron.example/chat-source/message');assert.equal((await filterEligibleAutoMemories('owner',[memory])).length,1);
 await suppressAutoMemory('owner',memory.learned.factKey);sqlite.prepare("DELETE FROM records WHERE kind IN ('memory','memory-learning-job')").run();await refreshAutoMemory('owner');assert.equal(rows('memory').length,0);
});

test('explicit behavior corrections wait for repeated-message review instead of auto-saving after one chat',async t=>{
 const {insert,rows}=fixture(t);insert('conversation','conversation',{title:'Chat'});insert('correction','message',{role:'user',conversationId:'conversation',content:'I prefer concise replies.'});await setMemoryLearning('owner',true,'Bede Lau');let providerCalls=0;fakeModel(t,()=>providerCalls++);
 const run=await refreshAutoMemory('owner');assert.equal(run.saved,0);assert.equal(run.processed,1);assert.equal(rows('memory').length,0);assert.equal(rows('memory-learning-job')[0].status,'skipped');assert.equal(providerCalls,0);
});

test('approved behavior memories batch validation and snapshots for up to eight exact anchors each',async t=>{
 const {insert,rows,sqlite,queryCounts,resetDbCounts}=fixture(t);
 const {observeBehaviorCorrection}=await import('../lib/oron/behavior-learning.ts');
 const addHabit=(id:string,content:string,observedAt:number)=>{const evidence=[];for(let index=0;index<8;index++){const conversationId=`${id}-chat-${index}`,messageId=`${id}-message-${index}`,observation=observeBehaviorCorrection({messageId,conversationId,content,observedAt:observedAt+index})!;insert(conversationId,'conversation',{title:conversationId},observedAt+index);insert(messageId,'message',{role:'user',conversationId,content:observation.quote},observedAt+index);evidence.push(observation);}insert(id,'memory',{title:content,content,origin:'behavior-correction',reviewed:true,behaviorKey:evidence[0]!.behaviorKey,behaviorEvidence:evidence,learned:{category:'preference',source:'reviewed-behavior-correction',reviewedBehavior:true}});};
 addHabit('concise','I prefer concise replies.',10);addHabit('bullets','Use bullet points.',30);const memories=rows('memory');
 resetDbCounts();assert.equal((await filterEligibleAutoMemories('owner',memories)).length,2);assert.deepEqual(queryCounts,{prepared:2,reads:2});
 resetDbCounts();const snapshots=await autoMemorySnapshots('owner',memories);assert.equal(snapshots.length,16);assert.ok(snapshots.every(item=>item.kind==='message'));assert.deepEqual(queryCounts,{prepared:2,reads:2});
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Use paragraphs.') WHERE id='bullets-message-7'").run();resetDbCounts();assert.deepEqual((await filterEligibleAutoMemories('owner',memories)).map(memory=>memory.id),['concise']);assert.deepEqual(queryCounts,{prepared:2,reads:2});
 resetDbCounts();await assert.rejects(autoMemorySnapshots('owner',memories),/Behavior evidence changed/);assert.deepEqual(queryCounts,{prepared:2,reads:2});
});

test('forgetting blocks requeued evidence even when the model changes its fact key',async t=>{
 const {insert,rows,sqlite}=fixture(t);insert('conversation','conversation',{title:'Chat'});insert('message','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.',memoryIds:[]});await setMemoryLearning('owner',true,'Bede Lau');
 const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});let modelCalls=0;
 globalThis.fetch=async (_url,init)=>{const input=JSON.parse(JSON.parse(String(init?.body)).input),e=input.evidence[0];modelCalls++;return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({facts:[{factKey:modelCalls===1?'preference.writing.email_length':'preference.email.brevity',category:'preference',title:'Email length',content:'The owner prefers short emails.',quote:'My emails are usually short.',evidenceId:e.evidenceId,confidence:0.95}]})}]}]});};
 assert.equal((await refreshAutoMemory('owner')).saved,1);await forgetPrivateRecord('owner','memory',rows('memory')[0].id);sqlite.prepare("DELETE FROM records WHERE kind='memory-learning-job'").run();
 assert.equal((await refreshAutoMemory('owner')).saved,0);assert.equal(rows('memory').length,0);assert.equal(rows('memory-conflict').length,0);
 insert('manual','memory',{title:'Email length',content:'The owner prefers detailed emails.',origin:'user',reviewed:true});sqlite.prepare("DELETE FROM records WHERE kind='memory-learning-job'").run();assert.equal((await refreshAutoMemory('owner')).conflicts,0);assert.equal(rows('memory-conflict').length,0);assert.equal(rows('memory')[0].content,'The owner prefers detailed emails.');
 const suppressions=sqlite.prepare("SELECT id,data FROM records WHERE kind='memory-suppression'").all() as Data[];assert.ok(suppressions.length>=3);assert.ok(suppressions.every(row=>row.data==='{}'&&!JSON.stringify(row).includes('short emails')));
});

test('source changes during extraction block persistence; unchanged reindex deduplicates jobs',async t=>{
 const {insert,rows,sqlite}=fixture(t);insert('source','source',{status:'ready',provider:'drive',revision:1,docSyncToken:'one'});insert('document','source-document',{provider:'drive',sourceId:'source',documentId:'drive:file',parentRevision:1,syncToken:'one',url:'https://drive.google.com/file/d/file/view',learningBody:'Bede Lau prefers short emails.'});
 await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t,()=>sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='source'").run());await refreshAutoMemory('owner');assert.equal(rows('memory').length,0);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',1) WHERE id='source'").run();await enqueueMemoryAnchor('owner','source-document','document');assert.equal(rows('memory-learning-job').length,1);
});

for(const timing of ['at candidate read','during extraction'])test(`memory learning rejects a malformed source deadline ${timing}`,async t=>{
 const {insert,rows,sqlite}=fixture(t);
 const malformed='9999999999999garbage';
 insert('source','source',{status:'ready',provider:'drive',revision:1,docSyncToken:'one',
  expiresAt:timing==='at candidate read'?malformed:Date.now()+3_600_000});
 insert('document','source-document',{provider:'drive',sourceId:'source',documentId:'drive:file',parentRevision:1,syncToken:'one',
  url:'https://example.com/drive',learningBody:'Bede Lau prefers short emails.'});
 await setMemoryLearning('owner',true,'Bede Lau');
 let calls=0;
 fakeModel(t,()=>{
  calls++;
  if(timing==='during extraction')sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',?) WHERE id='source'").run(malformed);
 });
 await refreshAutoMemory('owner');
 assert.equal(calls,timing==='at candidate read'?0:1);
 assert.equal(rows('memory').length,0);
});

test('provider evidence requires sent Gmail or an explicitly named owner in Drive and Notion',async t=>{
 for(const provider of ['gmail','drive','notion'])await t.test(provider,async t=>{const {insert,rows}=fixture(t);insert('source','source',{status:'ready',provider,revision:1,docSyncToken:'one'});const gmail=provider==='gmail';insert('document','source-document',{provider,sourceId:'source',documentId:provider+':file',parentRevision:1,syncToken:'one',ownerAuthored:gmail,url:`https://example.com/${provider}/file`,learningBody:gmail?'My emails are usually short.':'Bede Lau prefers short emails.'});await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t);const run=await refreshAutoMemory('owner');assert.equal(run.saved,1);const evidence=rows('memory')[0].learned.evidence[0];assert.equal(evidence.kind,provider);assert.equal(evidence.documentId,provider+':file');assert.equal(evidence.url,`https://example.com/${provider}/file`);});
});

test('newer explicit chat updates one stable memory and preserves its prior version',async t=>{
 const {insert,rows}=fixture(t);insert('conversation','conversation',{title:'Chat'});insert('first','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'},100);await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t);assert.equal((await refreshAutoMemory('owner')).saved,1);
 insert('second','message',{role:'user',conversationId:'conversation',content:'My emails are usually long.'},200);const run=await refreshAutoMemory('owner');assert.equal(run.updated,1);assert.equal(rows('memory').length,1);assert.equal(rows('memory')[0].content,'The owner prefers long emails.');assert.equal(rows('memory-version')[0].content,'The owner prefers short emails.');
});

test('a newer chat retries when a concurrent older extraction wins its first write',async t=>{
 const {insert,rows}=fixture(t);insert('conversation','conversation',{title:'Chat'});insert('older','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'},100);await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t);
 let firstEntered!:()=>void,secondEntered!:()=>void,releaseFirst!:()=>void,releaseSecond!:()=>void;const firstReady=new Promise<void>(r=>{firstEntered=r;}),secondReady=new Promise<void>(r=>{secondEntered=r;}),firstGate=new Promise<void>(r=>{releaseFirst=r;}),secondGate=new Promise<void>(r=>{releaseSecond=r;});
 const batch=env.DB.batch;let batches=0;env.DB.batch=async (statements:Statement[])=>{batches++;if(batches===1){firstEntered();await firstGate;}else if(batches===2){secondEntered();await secondGate;}return batch(statements);};
 const older=refreshAutoMemory('owner',{limit:1});await firstReady;insert('newer','message',{role:'user',conversationId:'conversation',content:'My emails are usually long.'},200);const newer=refreshAutoMemory('owner',{limit:1});await secondReady;
 releaseFirst();assert.equal((await older).saved,1);releaseSecond();assert.equal((await newer).updated,1);assert.equal(rows('memory').length,1);assert.equal(rows('memory')[0].content,'The owner prefers long emails.');assert.equal(rows('memory')[0].learned.evidence[0].messageId,'newer');assert.equal(rows('memory-version')[0].content,'The owner prefers short emails.');
});

test('equivalent facts with different model keys merge and later corrections reuse the canonical key',async t=>{
 const {insert,rows}=fixture(t);insert('conversation','conversation',{title:'Chat'});insert('first','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'},100);await setMemoryLearning('owner',true,'Bede Lau');
 const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});const requests:Data[]=[];
 globalThis.fetch=async (_url,init)=>{const request=JSON.parse(String(init?.body)),input=JSON.parse(request.input),e=input.evidence[0];requests.push(input);const correction=e.content.includes('usually long'),first=requests.length===1,quote=correction?'My emails are usually long.':'My emails are usually short.';const factKey=first?'preference.writing.email_length':correction?input.knownFacts[0].factKey:'preference.email.brevity';return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({facts:[{factKey,category:'preference',title:'Email length',content:correction?'The owner prefers long emails.':'The owner prefers short emails.',quote,evidenceId:e.evidenceId,confidence:0.95}]})}]}]});};
 assert.equal((await refreshAutoMemory('owner')).saved,1);const original=rows('memory')[0];
 insert('second','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'},200);assert.equal((await refreshAutoMemory('owner')).updated,1);const merged=rows('memory');assert.equal(merged.length,1);assert.equal(merged[0].id,original.id);assert.equal(merged[0].learned.factKey,'preference.writing.email_length');assert.deepEqual(merged[0].learned.evidence.map((e:Data)=>e.messageId),['second','first']);assert.equal(requests[1].knownFacts[0].factKey,'preference.writing.email_length');
 insert('third','message',{role:'user',conversationId:'conversation',content:'My emails are usually long.'},300);assert.equal((await refreshAutoMemory('owner')).updated,1);assert.equal(rows('memory').length,1);assert.equal(rows('memory')[0].id,original.id);assert.equal(rows('memory')[0].content,'The owner prefers long emails.');assert.equal(rows('memory')[0].learned.factKey,original.learned.factKey);
});

test('reviewed memory creates a conflict, which can be accepted with a snapshot',async t=>{
 const {insert,rows}=fixture(t);insert('conversation','conversation',{title:'Chat'});insert('first','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'},100);insert('manual','memory',{title:'Email length',content:'The owner prefers detailed emails.',origin:'user',reviewed:true});await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t);const run=await refreshAutoMemory('owner');assert.equal(run.conflicts,1);assert.equal(rows('memory')[0].content,'The owner prefers detailed emails.');await resolveMemoryConflict('owner',rows('memory-conflict')[0].id,'accept');assert.equal(rows('memory')[0].content,'The owner prefers short emails.');assert.equal(rows('memory-version')[0].content,'The owner prefers detailed emails.');
});

test('disabling or deleting a chat during model work prevents persistence',async t=>{
 for(const race of ['disable','delete'])await t.test(race,async t=>{const {insert,rows,sqlite}=fixture(t);insert('conversation','conversation',{title:'Chat'});insert('first','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'});await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t,()=>{if(race==='disable')sqlite.prepare("UPDATE keys SET value=json_set(value,'$.memoryLearning.enabled',json('false')) WHERE key='settings:owner'").run();else sqlite.prepare("DELETE FROM records WHERE id='conversation'").run();});await refreshAutoMemory('owner');assert.equal(rows('memory').length,0);});
});

test('a Telegram message pending delivery is neither queued nor extracted',async t=>{
 const {insert,rows}=fixture(t);insert('conversation','conversation',{title:'Chat'});insert('pending','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.',memoryPendingDelivery:true});await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t);assert.equal((await refreshAutoMemory('owner')).processed,0);assert.equal(rows('memory').length,0);
});

test('revocation, expiry or removal during extraction prevents a late source write',async t=>{
 for(const race of ['revoke','expire','remove'])await t.test(race,async t=>{const {insert,rows,sqlite}=fixture(t);insert('source','source',{status:'ready',provider:'drive',revision:1,docSyncToken:'one'});insert('document','source-document',{provider:'drive',sourceId:'source',documentId:'drive:file',parentRevision:1,syncToken:'one',url:'https://drive.google.com/file/d/file/view',learningBody:'Bede Lau prefers short emails.'});await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t,()=>{if(race==='remove')sqlite.prepare("DELETE FROM records WHERE id='source'").run();else sqlite.prepare(race==='revoke'?"UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='source'":"UPDATE records SET data=json_set(data,'$.expiresAt',1) WHERE id='source'").run();});await refreshAutoMemory('owner');assert.equal(rows('memory').length,0);});
});

test('identical source refresh rebases exact evidence and does not create another extraction job',async t=>{
 const {insert,rows,sqlite}=fixture(t);insert('source','source',{status:'ready',provider:'drive',revision:1,docSyncToken:'one'});const doc={provider:'drive',sourceId:'source',documentId:'drive:file',parentRevision:1,syncToken:'one',url:'https://drive.google.com/file/d/file/view',learningBody:'Bede Lau prefers short emails.'};insert('old','source-document',doc);await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t);assert.equal((await refreshAutoMemory('owner')).saved,1);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2,'$.docSyncToken','two') WHERE id='source'").run();sqlite.prepare("DELETE FROM records WHERE id='old'").run();insert('new','source-document',{...doc,parentRevision:2,syncToken:'two'});await enqueueMemoryAnchor('owner','source-document','new');const memories=rows('memory');assert.equal(memories[0].learned.evidence[0].anchorId,'new');assert.equal((await filterEligibleAutoMemories('owner',memories)).length,1);assert.equal(rows('memory-learning-job').length,1);
});

test('contradictory facts from different source documents create a conflict even at equal timestamps',async t=>{
 const {insert,rows}=fixture(t);insert('drive','source',{status:'ready',provider:'drive',revision:1,docSyncToken:'one'});insert('drive-doc','source-document',{provider:'drive',sourceId:'drive',documentId:'drive:file',parentRevision:1,syncToken:'one',url:'https://example.com/drive',learningBody:'Bede Lau prefers short emails.'},100);await setMemoryLearning('owner',true,'Bede Lau');
 const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});globalThis.fetch=async (_url,init)=>{const e=JSON.parse(JSON.parse(String(init?.body)).input).evidence[0],long=e.content.includes('long emails'),quote=long?'Bede Lau prefers long emails.':'Bede Lau prefers short emails.';return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({facts:[{factKey:'preference.writing.email_length',category:'preference',title:'Email length',content:long?'The owner prefers long emails.':'The owner prefers short emails.',quote,evidenceId:e.evidenceId,confidence:0.95}]})}]}]});};
 assert.equal((await refreshAutoMemory('owner')).saved,1);insert('notion','source',{status:'ready',provider:'notion',revision:1,docSyncToken:'two'});insert('notion-doc','source-document',{provider:'notion',sourceId:'notion',documentId:'notion:file',parentRevision:1,syncToken:'two',url:'https://example.com/notion',learningBody:'Bede Lau prefers long emails.'},100);assert.equal((await refreshAutoMemory('owner')).conflicts,1);assert.equal(rows('memory')[0].content,'The owner prefers short emails.');assert.equal(rows('memory-conflict')[0].candidate,'The owner prefers long emails.');assert.equal(rows('memory-conflict')[0].candidateEvidence[0].anchorId,'notion-doc');
});

test('an identical reindex during a running extraction queues the current anchor after the old lease ends',async t=>{
 const {insert,rows,sqlite}=fixture(t);insert('source','source',{status:'ready',provider:'drive',revision:1,docSyncToken:'one'});const doc={provider:'drive',sourceId:'source',documentId:'drive:file',parentRevision:1,syncToken:'one',url:'https://example.com/drive',learningBody:'Bede Lau prefers short emails.'};insert('old','source-document',doc);await setMemoryLearning('owner',true,'Bede Lau');
 const oldFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=oldFetch;});let calls=0,release!:()=>void,started!:()=>void;const entered=new Promise<void>(resolve=>{started=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
 globalThis.fetch=async (_url,init)=>{const e=JSON.parse(JSON.parse(String(init?.body)).input).evidence[0];calls++;if(calls===1){started();await gate;}return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({facts:[{factKey:'preference.writing.email_length',category:'preference',title:'Email length',content:'The owner prefers short emails.',quote:'Bede Lau prefers short emails.',evidenceId:e.evidenceId,confidence:0.95}]})}]}]});};
 const running=refreshAutoMemory('owner',{limit:1});await entered;sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2,'$.docSyncToken','two') WHERE id='source'").run();sqlite.prepare("DELETE FROM records WHERE id='old'").run();insert('new','source-document',{...doc,parentRevision:2,syncToken:'two'});await enqueueMemoryAnchor('owner','source-document','new');assert.equal(rows('memory-learning-job')[0].pendingAnchorId,'new');assert.equal((await refreshAutoMemory('owner',{limit:1})).processed,0);assert.equal(calls,1);
 release();await running;assert.equal(rows('memory').length,0);assert.equal(rows('memory-learning-job')[0].status,'queued');assert.equal(rows('memory-learning-job')[0].anchorId,'new');assert.equal((await refreshAutoMemory('owner',{limit:1})).saved,1);assert.equal(rows('memory')[0].learned.evidence[0].anchorId,'new');assert.equal(rows('memory-learning-job').length,1);assert.equal(rows('memory-learning-job')[0].status,'done');assert.equal(calls,2);
});

test('final chat append checks the exact memory anchor snapshot atomically',async t=>{
 const {insert,sqlite}=fixture(t);insert('conversation','conversation',{title:'Chat',preview:'',messageCount:0});insert('memory','memory',{title:'Email length',content:'The owner prefers short emails.'});const original={role:'user',conversationId:'conversation',content:'My emails are usually short.'};insert('evidence','message',original);
 const chats=conversationStore(env.DB as D1Database);sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Changed evidence') WHERE id='evidence'").run();const result=await chats.append('owner','conversation','What do I prefer?',{summary:'Short emails.'},{sourceIds:[],sourceRevisions:[],memoryIds:['memory'],memoryRevisions:[{id:'memory',updatedAt:100}],autoMemoryGuards:[{memoryId:'memory',kind:'message',id:'evidence',raw:JSON.stringify(original)}],wikiIds:[]});assert.equal(result,null);assert.equal(sqlite.prepare("SELECT count(*) AS count FROM records WHERE kind='message'").get()?.count,1);
});

test('learned chat memory is recalled in a separate conversation with its exact source and saved memory ID',async t=>{
 const {insert,rows,sqlite}=fixture(t);insert('original','conversation',{title:'Original',preview:'',messageCount:1});insert('evidence','message',{role:'user',conversationId:'original',content:'My emails are usually short.'});insert('current','conversation',{title:'Current',preview:'',messageCount:0});await setMemoryLearning('owner',true,'Bede Lau');fakeModel(t);assert.equal((await refreshAutoMemory('owner')).saved,1);const memory=rows('memory')[0];
 globalThis.fetch=async (url,init)=>{assert.equal(String(url),'https://api.openai.com/v1/responses');const body=JSON.parse(String(init?.body));if(Array.isArray(body.tools)&&body.tools.some((x:Data)=>x.name==='classify_action_turn'))return Response.json({output:[{type:'function_call',name:'classify_action_turn',call_id:'classifier',arguments:JSON.stringify({intent:'none',kind:null})}]});const data=JSON.parse(body.input[0].content);assert.equal(data.memories[0].evidence[0].quote,'My emails are usually short.');return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'You prefer short emails.',sections:[],sources:[{title:'Invented',url:'https://invented.test/fact'}],followUp:null}),annotations:[{type:'url_citation',url:'https://invented.test/fact'}]}]}]});};
 const result=await ask('owner','What do you remember about my email preferences?',false,undefined,'current');assert.equal(result.reply.sources[0]?.url,'https://oron.example/chat-source/evidence');assert.equal(result.reply.sources.length,1,'output annotations cannot authorize an invented citation');const saved=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get(result.id)?.data));assert.ok(saved.memoryIds.includes(memory.id));
});

test('reissuing a memory conflict on a changed memory creates a distinct review for old clients',async t=>{
 const {insert,rows,sqlite}=fixture(t);
 insert('conversation','conversation',{title:'Chat'});
 insert('message','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'});
 insert('manual','memory',{title:'Email length',content:'The owner prefers detailed emails.',origin:'user',reviewed:true});
 await setMemoryLearning('owner',true,'Bede Lau');
 fakeModel(t);
 assert.equal((await refreshAutoMemory('owner')).conflicts,1);
 const original=rows('memory-conflict')[0].id;
 await resolveMemoryConflict('owner',original,'keep');
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','The owner prefers moderately long emails.'),updated_at=updated_at+1 WHERE id='manual'").run();
 sqlite.prepare("DELETE FROM records WHERE kind='memory-learning-job'").run();
 assert.equal((await refreshAutoMemory('owner')).conflicts,1);
 const replacements=rows('memory-conflict');
 assert.equal(replacements.length,1);
 assert.notEqual(replacements[0].id,original);
 await assert.rejects(resolveMemoryConflict('owner',original,'accept'),/Conflict not found/);
 assert.equal(rows('memory')[0].content,'The owner prefers moderately long emails.');
 assert.deepEqual(rows('memory-version'),[]);
});

test('an identical pending legacy conflict is retained during an extraction retry',async t=>{
 const {insert,rows,sqlite}=fixture(t);
 insert('conversation','conversation',{title:'Chat'});
 insert('message','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'});
 insert('manual','memory',{title:'Email length',content:'The owner prefers detailed emails.',origin:'user',reviewed:true});
 await setMemoryLearning('owner',true,'Bede Lau');
 fakeModel(t);
 assert.equal((await refreshAutoMemory('owner')).conflicts,1);
 const original=rows('memory-conflict')[0];
 const legacyText=['owner','manual','message',original.candidate].join('\0');
 const legacyId='memory-conflict-'+Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(legacyText))).toString('hex');
 sqlite.prepare("UPDATE records SET id=? WHERE id=?").run(legacyId,original.id);
 sqlite.prepare("DELETE FROM records WHERE kind='memory-learning-job'").run();
 assert.equal((await refreshAutoMemory('owner')).conflicts,0);
 assert.deepEqual(rows('memory-conflict').map(row=>row.id),[legacyId]);
});


for(const operation of ['create','update','conflict','rebase'] as const)test(`automatic memory ${operation} requires a current source at its write statement`,async t=>{
 const {sqlite,rows,insert,hooks}=fixture(t);
 let clock=Date.now();
 t.mock.method(Date,'now',()=>clock);
 sqlite.function('unixepoch',format=>{assert.equal(format,'subsec');return clock/1000;});
 const expiresAt=clock+10_000;
 const oldParent={status:'ready',provider:'drive',revision:1,docSyncToken:'one'};
 const doc={provider:'drive',sourceId:'source',documentId:'drive:file',parentRevision:1,syncToken:'one',url:'https://example.com/first',learningBody:'Bede Lau prefers short emails.'};
 insert('source','source',oldParent);
 await setMemoryLearning('owner',true,'Bede Lau');
 fakeModel(t);
 if(operation==='conflict')insert('manual','memory',{title:'Email length',content:'My detailed email preference',origin:'user',reviewed:true});
 if(operation==='update'||operation==='rebase'){
  insert('old','source-document',doc);
  assert.equal((await refreshAutoMemory('owner')).saved,1);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2,'$.docSyncToken','two') WHERE id='source'").run();
 }
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',?) WHERE id='source'").run(expiresAt);
 const newer={...doc,parentRevision:2,syncToken:'two',url:'https://example.com/next'};
 insert('new','source-document',operation==='update'?{...newer,learningBody:'Bede Lau prefers long emails.'}:operation==='rebase'?newer:doc,200);
 const starting=rows('memory');
 let reached=false;
 const expire=()=>{clock=expiresAt;reached=true;};
 if(operation==='rebase'){
  hooks.beforeRun=sql=>{if(sql.startsWith('UPDATE records SET data=?,updated_at=?')&&sql.includes("kind='memory'"))expire();};
  await enqueueMemoryAnchor('owner','source-document','new');
  assert.equal(rows('memory-learning-job')[0].anchorId,'old');
 }else{
  if(operation==='conflict')hooks.beforeRun=sql=>{if(sql.includes("'memory-conflict',?,?,? WHERE"))expire();};
  else hooks.beforeBatch=expire;
  const result=await refreshAutoMemory('owner');
  assert.ok(reached,'extraction must reach the fact write');
  assert.equal(result.rejected,1);
  assert.equal(result.saved+result.updated+result.conflicts,0);
 }
 assert.ok(reached,'fixture must advance time inside the chosen write boundary');
 assert.deepEqual(rows('memory'),starting);
 assert.deepEqual(rows('memory-version'),[]);
 assert.deepEqual(rows('memory-conflict'),[]);
});

test('a concurrent duplicate prevents both automatic overwrite and a false version entry',async t=>{
 const {insert,rows,hooks}=fixture(t);
 insert('conversation','conversation',{title:'Chat'});
 insert('first','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.'},100);
 await setMemoryLearning('owner',true,'Bede Lau');
 fakeModel(t);
 assert.equal((await refreshAutoMemory('owner')).saved,1);
 insert('next','message',{role:'user',conversationId:'conversation',content:'My emails are usually long.'},200);
 const original=rows('memory')[0];
 hooks.beforeBatch=()=>{
  delete hooks.beforeBatch;
  insert('alternate','memory',{title:'Email length',content:'The owner prefers long emails.',origin:'auto'});
 };
 assert.equal((await refreshAutoMemory('owner')).rejected,1);
 assert.deepEqual(rows('memory').find(row=>row.id===original.id),original);
 assert.deepEqual(rows('memory-version'),[]);
});
