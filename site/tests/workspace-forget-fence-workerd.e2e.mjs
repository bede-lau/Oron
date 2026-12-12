import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout} from 'node:timers/promises';
import {Log,LogLevel,Miniflare} from 'miniflare';

const origin='https://workspace-forget-fixture.chatgpt.site',owner='workspace-fence-fixture';
const privateCanary='fixture privacy canary obsolete meadow';
const derivedCanary='fixture privacy canary copied orchard';
const independentCanary='fixture unrelated private note';
const workflowCanary='fixture cross-chat workflow privacy copy';

for(const phase of ['root fence','all fences','workflow copy','workflow purge rollback','workflow cleanup retry','learning reads'])test(`compiled owner workspace hides forgotten context through ${phase}`,{timeout:25_000},async t=>{
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(path=>path!==cfg.main&&/\.m?js$/.test(path))]
  .map(path=>({type:'ESModule',path:join(compiled,path)}));
 const worker=new Miniflare({
  modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin},
  async outboundService(){assert.fail('The privacy fixture must not access external services');},
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 for(const name of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()){
  const migrations=await readFile(join('drizzle',name),'utf8');
  for(const sql of migrations.split(';').filter(statement=>statement.trim()))await db.prepare(sql).run();
 }
 const ownerHeader={'oai-authenticated-user-id':owner,'oai-authenticated-user-email':owner+'@example.test'};
 const api=(path,options={})=>worker.dispatchFetch(origin+path,{
  method:options.method??'GET',headers:{...ownerHeader,origin,...(options.body?{'content-type':'application/json'}:{})},
  ...(options.body?{body:JSON.stringify(options.body)}:{}),
 });
 const now=Date.now(),insert=(id,kind,data,at=now)=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),at,at);
 await db.batch([
  db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner',owner,now),
  db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('legacy-conversations:'+owner,'complete',now),
  db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)')
   .bind('another-owner-pending','another-owner','workspace-forget-pending',JSON.stringify({targetKind:'memory',targetId:'retired-fixture'}),now,now),
  insert('retired-fixture','memory',{origin:'user',reviewed:true,title:'Private fixture',content:privateCanary}),
  insert('dependent-fixture','memory',{origin:'user',reviewed:true,title:'Derived fixture',content:derivedCanary,memoryIds:['retired-fixture']}),
  insert('other-fixture','memory',{origin:'user',reviewed:true,title:'Other fixture',content:independentCanary}),
  insert('chat-fixture','conversation',{title:'Saved fixture chat',preview:derivedCanary,messageCount:2}),
  insert('chat-fixture-user','message',{role:'user',conversationId:'chat-fixture',content:'Read the fixture',memoryIds:['dependent-fixture']},now+1),
  insert('chat-fixture-assistant','message',{role:'assistant',conversationId:'chat-fixture',content:{summary:derivedCanary,sections:[],sources:[],followUp:null},memoryIds:['dependent-fixture']},now+2),
 ]);
 const before=await api('/api/state');
 assert.equal(before.status,200);
 const first=await before.json();
 assert.equal(first.user.privacyRevision,0);
 assert.match(JSON.stringify(first),new RegExp(privateCanary));
 const pageBefore=await api('/');
 assert.equal(pageBefore.status,200);
 assert.match(await pageBefore.text(),new RegExp(privateCanary));

 if(phase==='learning reads'){
  const saved=await api('/api/learning/outcomes',{method:'POST',body:{
   objective:privateCanary,result:'success',observableResult:'The fixture recorded an observation.',memoryIds:['retired-fixture'],
  }});
  assert.equal(saved.status,201,await saved.clone().text());
  await db.batch([
   insert('anchored-outcome','task-outcome',{objective:derivedCanary,result:'answered',conversationId:'chat-fixture',
    observableResult:{messageId:'chat-fixture-assistant'},memoryIds:['dependent-fixture']}),
   insert('independent-outcome','task-outcome',{objective:independentCanary,result:'success'}),
  ]);
  const routes=[
   ['/api/learning',privateCanary,200],
   ['/api/learning/outcomes/anchored-outcome',derivedCanary,404],
   ['/api/learning/memory-proposals/anchor?messageId=chat-fixture-assistant',derivedCanary,404],
  ];
  const observe=async(path,canary)=>{
   const response=await api(path);
   const body=await response.text();
   return {status:response.status,contains:body.includes(canary)};
  };
  for(const [path,canary] of routes)assert.deepEqual(await observe(path,canary),{status:200,contains:true},path);
  await db.prepare(`CREATE TRIGGER fixture_learning_erase_interrupt BEFORE DELETE ON records
   WHEN OLD.kind='memory' AND OLD.id='retired-fixture' BEGIN SELECT RAISE(ABORT,'fixture interruption'); END;`).run();
  const erase=()=>api('/api/memory/retired-fixture',{method:'DELETE'});
  assert.equal((await erase()).status,500);
  assert.equal((await api('/api/state')).status,409);
  const during=Object.fromEntries(await Promise.all(routes.map(async([path,canary])=>[path,await observe(path,canary)])));
  await db.prepare('DROP TRIGGER fixture_learning_erase_interrupt').run();
  assert.equal((await erase()).status,200);
  for(const [path,canary,status] of routes)assert.deepEqual(await observe(path,canary),{status,contains:false},path);
  assert.deepEqual(await observe('/api/learning',independentCanary),{status:200,contains:true});
  assert.deepEqual(during,Object.fromEntries(routes.map(([path])=>[path,{status:409,contains:false}])));
  return;
 }

 if(phase.startsWith('workflow')){
  await db.batch([
   insert('workflow-copy-run','workflow-run',{conversationId:'workflow-copy-chat',lineage:{contextMessageRefs:[{id:'chat-fixture-assistant',conversationId:'chat-fixture'}]}}),
   insert('workflow-copy-chat','conversation',{title:workflowCanary,preview:workflowCanary,messageCount:2},now+40),
   insert('workflow-copy-user','message',{role:'user',conversationId:'workflow-copy-chat',content:'Read from the recalled helper',memoryIds:[],wikiIds:[]},now+41),
   insert('workflow-copy-message','message',{role:'assistant',conversationId:'workflow-copy-chat',content:{summary:workflowCanary,sections:[],sources:[],followUp:null},
    memoryIds:[],wikiIds:[],workflowRunId:'workflow-copy-run'},now+42),
  ]);
  const erase=()=>api('/api/memory/retired-fixture',{method:'DELETE'});
  if(phase!=='workflow copy'){
   const rolledBack=phase==='workflow purge rollback';
   // Interrupt the workflow batch itself, or lose the response after its durable commit.
   const failure=rolledBack?"OLD.kind='message' AND OLD.id='workflow-copy-message'":"OLD.kind='workspace-forget-pending'";
   await db.prepare(`CREATE TRIGGER fixture_privacy_interrupt BEFORE DELETE ON records
    WHEN ${failure} BEGIN SELECT RAISE(ABORT,'fixture interruption'); END;`).run();
   assert.equal((await erase()).status,500);
   const persistedReply=await db.prepare("SELECT id FROM records WHERE id='workflow-copy-message'").first();
   const persistedPreview=await db.prepare("SELECT json_extract(data,'$.preview') AS preview FROM records WHERE id='workflow-copy-chat'").first();
   const persistedFence=await db.prepare("SELECT data FROM records WHERE kind='forget-tombstone' AND json_extract(data,'$.targetId')='retired-fixture'").first();
   assert.equal(!!persistedReply,rolledBack);
   assert.equal(persistedPreview.preview,rolledBack?workflowCanary:'');
   assert.equal(JSON.parse(persistedFence.data).messageIds.includes('workflow-copy-message'),!rolledBack);
   const gated=await api('/api/state');
   assert.equal(gated.status,409);
   assert.doesNotMatch(await gated.text(),new RegExp(workflowCanary));
   assert.doesNotMatch(await (await api('/')).text(),new RegExp(workflowCanary));
   await db.prepare('DROP TRIGGER fixture_privacy_interrupt').run();
  }
  const finished=await erase();
  assert.equal(finished.status,200);
  const completion=await finished.json();
  const [stateResponse,page]=await Promise.all([api('/api/state'),api('/')]);
  assert.equal(stateResponse.status,200);
  assert.equal(page.status,200);
  const state=await stateResponse.json();
  assert.ok(state.user.privacyRevision>0);
  const restored=state.conversations.find(chat=>chat.id==='workflow-copy-chat');
  assert.deepEqual({
   message:completion.forgotten.messageIds.includes('workflow-copy-message'),
   conversation:completion.forgotten.conversationIds.includes('workflow-copy-chat'),
   api:restored?.preview?.includes(workflowCanary)||restored?.title?.includes(workflowCanary),
   page:(await page.text()).includes(workflowCanary),
  },{message:true,conversation:true,api:false,page:false});
  assert.equal(restored?.messageCount,1);
  assert.ok(await db.prepare("SELECT id FROM records WHERE id='workflow-copy-user'").first(),'the independent request is retained');
  return;
 }

 // Interrupt the actual DELETE handler after a completed D1 operation, without inventing a tombstone.
 const guard=phase==='root fence'
  ?"AFTER INSERT ON records WHEN NEW.kind='forget-tombstone' AND json_extract(NEW.data,'$.targetId')='dependent-fixture'"
  :"BEFORE DELETE ON records WHEN OLD.kind='memory' AND OLD.id='retired-fixture'";
 await db.prepare(`CREATE TRIGGER fixture_privacy_interrupt ${guard} BEGIN SELECT RAISE(ABORT,'fixture interruption'); END;`).run();
 const forgotten=await api('/api/memory/retired-fixture',{method:'DELETE'});
 assert.equal(forgotten.status,500);
 const fences=await db.prepare("SELECT json_extract(data,'$.targetId') AS id FROM records WHERE owner=? AND kind='forget-tombstone' ORDER BY id").bind(owner).all();
 assert.deepEqual(fences.results.map(row=>row.id),phase==='root fence'?['retired-fixture']:['dependent-fixture','retired-fixture']);
 assert.ok(await db.prepare("SELECT id FROM records WHERE owner=? AND kind='memory' AND id='retired-fixture'").bind(owner).first());
 // The committed tombstone is already a product boundary: the ordinary signed write fails.
 const edit=await api('/api/memory',{method:'POST',body:{id:'retired-fixture',title:'Edited',content:'The old ID must be fenced'}});
 assert.equal(edit.status,409);
 const [state,page]=await Promise.all([api('/api/state'),api('/')]);
 const projections={state:await state.text(),page:await page.text()};
 assert.deepEqual(Object.fromEntries(Object.entries(projections).map(([name,body])=>
  [name,{original:body.includes(privateCanary),derived:body.includes(derivedCanary)}])),
 {state:{original:false,derived:false},page:{original:false,derived:false}});
 assert.equal(state.status,409);
 assert.match(projections.state,/Private context is being removed/);

 await db.prepare('DROP TRIGGER fixture_privacy_interrupt').run();
 if(phase==='root fence'){
  assert.equal((await api('/api/memory/retired-fixture',{method:'DELETE'})).status,200);
 }else{
  // Age only the synthetic progress marker. A real signed read resumes the already authorized erase.
  await db.prepare("UPDATE records SET updated_at=? WHERE owner=? AND kind='workspace-forget-pending'").bind(Date.now()-61_000,owner).run();
  assert.equal((await api('/api/state')).status,409);
  let pending;
  for(let attempt=0;attempt<80;attempt++){
   pending=await db.prepare("SELECT id FROM records WHERE owner=? AND kind='workspace-forget-pending'").bind(owner).first();
   if(!pending)break;
   await setTimeout(50);
  }
  assert.equal(pending,null);
 }
 const after=await api('/api/state');
 assert.equal(after.status,200);
 const recovered=await after.json();
 assert.ok(recovered.user.privacyRevision>0);
 assert.doesNotMatch(JSON.stringify(recovered),new RegExp(privateCanary+'|'+derivedCanary));
 assert.match(JSON.stringify(recovered),new RegExp(independentCanary));
});
