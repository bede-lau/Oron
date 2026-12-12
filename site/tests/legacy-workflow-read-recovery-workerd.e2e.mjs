import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as pause} from 'node:timers/promises';
import {Log,LogLevel,Miniflare} from 'miniflare';

const owner='legacy-read-recovery-fixture';
const origin='https://legacy-read-recovery-fixture.chatgpt.site';
const host='/api/conversations/host-chat';
const pair=host+'/messages/first-copy?userId=host-user';
const projections=[host,pair,'/api/conversations','/api/conversations/search?q=Synthetic%20almond%20tunnel','/api/state'];
const canary='Synthetic almond tunnel workflow copy';
const unrelated='Independent prompt stays';

for(const proved of [true,false])test(`signed reads ${proved?'recover a proved pre-fix erase before any wake':'keep unproved history without repair writes'}`,{timeout:25_000},async t=>{
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(name=>name!==cfg.main&&/\.m?js$/.test(name))]
  .map(name=>({type:'ESModule',path:join(compiled,name)}));
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin},
  outboundService(){assert.fail('The recovery fixture must stay local');},
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 for(const name of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()){
  for(const sql of (await readFile(join('drizzle',name),'utf8')).split(';').filter(statement=>statement.trim()))await db.prepare(sql).run();
 }
 const now=Date.now();
 const key=(id,value)=>db.prepare('INSERT INTO keys VALUES(?,?,?)').bind(id,value,now);
 const put=(id,kind,data,offset=0,actor=owner)=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,actor,kind,JSON.stringify(data),now+offset,now+offset);
 const read=(path,actor=owner)=>worker.dispatchFetch(origin+path,{headers:{origin,'oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.test'}});
 const fields={sourceIds:[],memoryIds:[],wikiIds:[]};
 const answer=(runId,req)=>({role:'assistant',conversationId:'host-chat',workflowRunId:runId,workflowRequestId:req,
  content:{summary:canary,sections:[],sources:[],followUp:null},...fields});
 const run=(requestId,refs)=>({owner,conversationId:'host-chat',requestId,status:'succeeded',
  lineage:{sourceRevisions:[],selectedSourceIds:null,...(refs?{contextMessageRefs:refs}:{})}});
 await db.batch([
  key('owner',owner),key('legacy-conversations:'+owner,'complete'),
  put('privacy-revision:'+owner,'privacy-revision',{revision:7}),
  put('old-fence','forget-tombstone',{targetKind:'conversation',targetId:'erased-chat'}),
  put('host-chat','conversation',{title:'Surviving independent title',preview:canary,messageCount:3},3),
  put('host-user','message',{role:'user',conversationId:'host-chat',content:unrelated,...fields},1),
  put('first-run','workflow-run',run('first-req',proved?[{id:'original-missing',conversationId:'erased-chat'}]:null)),
  put('first-copy','message',answer('first-run','first-req'),2),
  put('second-run','workflow-run',run('second-req',[{id:'first-copy',conversationId:'host-chat'}])),
  put('second-copy','message',answer('second-run','second-req'),3),
 ]);
 const retired=async path=>{const response=await read(path);return {status:response.status,contains:(await response.text()).includes(canary)};};
 const revision=async()=>(await (await read('/api/privacy-revision')).json()).privacyRevision;
 const certificate=()=>db.prepare("SELECT value FROM keys WHERE key='legacy-workflow-erase-read-v1:'||?").bind(owner).first('value');
 const fence=async()=>JSON.parse(await db.prepare("SELECT data FROM records WHERE id='old-fence'").first('data'));
 assert.equal((await read(host,'fixture-foreign')).status,403);
 assert.equal(await revision(),7);
 assert.equal(await certificate(),null);
 if(!proved){
  for(const path of projections)assert.deepEqual(await retired(path),{status:200,contains:true},path);
  assert.equal(await revision(),7);
  assert.equal(await certificate(),null);
  assert.deepEqual(await fence(),{targetKind:'conversation',targetId:'erased-chat'});
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'legacy-workflow-erase-repair-%'").first('total'),0);
  return;
 }

 await db.prepare(`CREATE TRIGGER interrupt_guarded_legacy_repair BEFORE DELETE ON records
  WHEN OLD.id='second-copy' BEGIN SELECT RAISE(ABORT,'fixture paused authenticated recovery'); END;`).run();
 for(const path of projections)assert.deepEqual(await retired(path),{status:409,contains:false},path);
 assert.doesNotMatch(await (await read('/')).text(),new RegExp(canary));
 assert.equal(await revision(),7);
 assert.equal(await certificate(),null);
 assert.deepEqual(await fence(),{targetKind:'conversation',targetId:'erased-chat'});
 await db.prepare('DROP TRIGGER interrupt_guarded_legacy_repair').run();
 const response=await retired(host);
 assert.equal(response.contains,false,'the request that initiates repair cannot publish prior text');
 assert.ok([200,409].includes(response.status));
 const deadline=Date.now()+5000;
 while(await certificate()===null&&Date.now()<deadline)await pause(20);
 assert.equal(await certificate(),'8');
 assert.equal(await revision(),8);
 for(const path of projections)assert.deepEqual(await retired(path),{status:path===pair?404:200,contains:false},path);
 const healthy=await (await read(host)).json();
 assert.equal(healthy.conversation.title,'Surviving independent title');
 assert.deepEqual(healthy.messages.map(row=>row.content),[unrelated]);
 assert.deepEqual((await fence()).workflowCopyIds,['first-copy','second-copy']);
 assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'scheduler:nonce:%'").first('total'),0);
});
