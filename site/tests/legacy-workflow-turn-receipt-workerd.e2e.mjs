import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';

const owner='legacy-receipt-fixture',origin='https://legacy-receipt-fixture.chatgpt.site';
const retired='Synthetic retired colonnade evidence';
const retained='Independent workflow result';
const current='Current unrelated answer';
const uuid=index=>'12345678-1234-4234-8234-12345678901'+index;

for(const scenario of ['specific saved ancestry','no captured proof','equal-time assistant ordering'])test(`signed legacy turn receipt checks ${scenario}`,{timeout:25_000},async t=>{
 const proved=scenario!=='no captured proof',tied=scenario==='equal-time assistant ordering';
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(name=>name!==cfg.main&&/\.m?js$/.test(name))]
  .map(name=>({type:'ESModule',path:join(compiled,name)}));
 let providerCalls=0;
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin},
  outboundService(){providerCalls++;assert.fail('No fixture may run a model or provider');},
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 for(const name of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()){
  for(const sql of (await readFile(join('drizzle',name),'utf8')).split(';').filter(statement=>statement.trim()))await db.prepare(sql).run();
 }
 const now=Date.now();
 const key=(id,value)=>db.prepare('INSERT INTO keys VALUES(?,?,?)').bind(id,value,now);
 const put=(id,kind,data,offset=0)=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),now+offset,now+offset);
 const api=(path,{method='GET',body,actor=owner}={})=>worker.dispatchFetch(origin+path,{method,headers:{origin,'content-type':'application/json',
  'oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.test',
 },...(body===undefined?{}:{body:JSON.stringify(body)})});
 const fields={sourceIds:[],memoryIds:[],wikiIds:[]};
 const plan=(conversationId,requestId,contextMessageRefs)=>({owner,conversationId,requestId,privacyRevision:6,status:'succeeded',
  lineage:{sourceRevisions:[],selectedSourceIds:null,...(contextMessageRefs?{contextMessageRefs}:{})},
 });
 const message=index=>'Synthetic prompt '+index;
 const turn=(index,conversationId)=>({conversationId,status:'succeeded',channel:'web',startedAt:now,privacyRevision:6,
  messageId:'answer-'+index,userMessageId:'prompt-'+index,
  requestHash:createHash('sha256').update(JSON.stringify({owner,conversationId,message:message(index),sourceIds:null,web:false})).digest('hex'),
 });
 const pair=(index,conversationId,summary,runId,workflowRequestId)=>[
  put('prompt-'+index,'message',{role:'user',conversationId,content:message(index),...fields},index*2),
  put('answer-'+index,'message',{role:'assistant',conversationId,content:{summary,sections:[],sources:[],followUp:null},...fields,
   ...(runId?{workflowRunId:runId,workflowRequestId}:{}),
  },index*2+1),
  put('agent-run:'+owner+':'+uuid(index),'agent-run',turn(index,conversationId),index*2+1),
 ];
 await db.batch([
  key('owner',owner),key('legacy-conversations:'+owner,'complete'),
  put('privacy-revision:'+owner,'privacy-revision',{revision:7}),
  put('old-fence','forget-tombstone',{targetKind:'conversation',targetId:'erased-chat'}),
  put('host-chat','conversation',{title:'Independent host title',preview:retired,messageCount:tied?8:6},7),
  put('other-chat','conversation',{title:'Current unrelated chat',preview:current,messageCount:2},9),
  put('retained-run','workflow-run',plan('host-chat','retained-request')),
  put('direct-run','workflow-run',plan('host-chat','direct-request',proved?[{id:'erased-message',conversationId:'erased-chat'}]:null)),
  put('transitive-run','workflow-run',plan('host-chat','transitive-request',[{id:'answer-2',conversationId:'host-chat'}])),
  ...pair(1,'host-chat',retained,'retained-run','retained-request'),
  ...pair(2,'host-chat',retired,'direct-run','direct-request'),
  // append writes the summary by commit order; equal-time reads sort by message ID.
  ...(tied?[
   put('zz-tied-prompt','message',{role:'user',conversationId:'host-chat',content:'Independent equal-time prompt',...fields},8),
   put('zz-tied-assistant','message',{role:'assistant',conversationId:'host-chat',content:{summary:'An independent equal-time response'},...fields},7),
  ]:[]),
  ...pair(3,'host-chat',retired,'transitive-run','transitive-request'),
  ...pair(4,'other-chat',current),
  put('agent-run:'+owner+':'+uuid(5),'agent-run',{conversationId:'other-chat',requestHash:'fixture-pending',startedAt:now,status:'queued',privacyRevision:7}),
 ]);
 const status=(index,conversationId='host-chat',opts)=>api('/api/turns/'+uuid(index)+'?conversationId='+conversationId,opts);
 const replay=(index,conversationId='host-chat')=>api('/api/chat',{method:'POST',body:{requestId:uuid(index),conversationId,message:message(index)}});
 assert.equal((await status(2,'host-chat',{actor:'different-owner'})).status,403);

 for(const index of [2,3]){
  const observed=await status(index);
  assert.equal(observed.status,200);
  const payload=await observed.json();
  if(proved)assert.deepEqual(payload,{status:'unavailable',privacyRevision:7});
  else assert.equal(payload.reply.summary,retired);
  const continued=await replay(index);
  assert.equal(continued.status,proved?410:200);
  assert.equal((await continued.json()).status,proved?'unavailable':'succeeded');
 }

 const earlier=await (await status(1)).json();
 assert.equal(earlier.status,'succeeded');
 assert.equal(earlier.reply.summary,retained);
 assert.equal(earlier.conversation.title,'Independent host title');
 assert.equal(earlier.conversation.preview,proved?'':retired);
 const resumed=await replay(1);
 assert.equal(resumed.status,200);
 const replayed=await resumed.json();
 assert.equal(replayed.replayed,true);
 assert.equal(replayed.reply.summary,retained);
 assert.equal(replayed.conversation.preview,proved?'':retired);
 if(tied){
  await db.prepare("UPDATE records SET data=json_set(data,'$.content.summary',?) WHERE id='zz-tied-assistant'").bind(retired).run();
  const ambiguous=await (await status(1)).json();
  assert.equal(ambiguous.reply.summary,retained);
  assert.equal(ambiguous.conversation.preview,'','identical preview bytes cannot distinguish the two tied writers');
  await db.batch([
   db.prepare("UPDATE records SET data=json_set(data,'$.content.summary','Lunch with a protected source') WHERE id='answer-3'"),
   db.prepare("UPDATE records SET data=json_set(data,'$.content.summary','Lunch') WHERE id='zz-tied-assistant'"),
   db.prepare("UPDATE records SET data=json_set(data,'$.preview','Lunch') WHERE id='host-chat'"),
  ]);
  const independentShort=await (await status(1)).json();
  assert.equal(independentShort.reply.summary,retained);
  assert.equal(independentShort.conversation.preview,'Lunch','an arbitrary prefix is not a rendered preview match');
  const longUnicode='😀'+retired.padEnd(175,'x');
  await db.prepare("UPDATE records SET data=json_set(data,'$.content.summary',?) WHERE id='answer-3'").bind(longUnicode).run();
  for(const cutoff of [longUnicode.slice(0,160),Array.from(longUnicode).slice(0,160).join('')]){
   await db.prepare("UPDATE records SET data=json_set(data,'$.preview',?) WHERE id='host-chat'").bind(cutoff).run();
   assert.equal((await (await status(1)).json()).conversation.preview,'','real JavaScript and SQLite cutoffs both match');
  }
  const longer=retired.padEnd(159,'x')+'😀 and the remainder';
  const split=longer.slice(0,160);
  await db.prepare("UPDATE records SET data=json_set(data,'$.content.summary',?) WHERE id='answer-3'").bind(longer).run();
  for(const persisted of [split,split.slice(0,-1)+'\uFFFD']){
   await db.prepare("UPDATE records SET data=json_set(data,'$.preview',json(?)) WHERE id='host-chat'").bind(JSON.stringify(persisted)).run();
   assert.equal((await (await status(1)).json()).conversation.preview,'');
  }
  const otherPlane=retired.padEnd(159,'x')+'𐀀 and a different remainder';
  await db.batch([
   db.prepare("UPDATE records SET data=json_set(data,'$.content.summary',?) WHERE id='zz-tied-assistant'").bind(otherPlane),
   db.prepare("UPDATE records SET data=json_set(data,'$.preview',json(?)) WHERE id='host-chat'").bind(JSON.stringify(otherPlane.slice(0,160))),
  ]);
  assert.equal((await (await status(1)).json()).conversation.preview,otherPlane.slice(0,160),'a different encoded high surrogate is not a preview match');
  const preview='An independent equal-time response';
  await db.batch([
   db.prepare("UPDATE records SET data=json_set(data,'$.content.summary',?) WHERE id='zz-tied-assistant'").bind(preview),
   db.prepare("UPDATE records SET data=json_set(data,'$.preview',?) WHERE id='host-chat'").bind(preview),
  ]);
  assert.equal((await (await status(1)).json()).conversation.preview,preview);
 }
 const existing=await (await status(4,'other-chat')).json();
 assert.equal(existing.status,'succeeded');
 assert.equal(existing.conversation.preview,current);
 assert.equal((await (await replay(4,'other-chat')).json()).replayed,true);
 assert.equal((await (await status(5,'other-chat',{method:'DELETE'})).json()).status,'cancelled');
 assert.equal((await (await api('/api/privacy-revision')).json()).privacyRevision,7);
 assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'scheduler:nonce:%'").first('total'),0);
 assert.equal(providerCalls,0);
 assert.equal(await db.prepare("SELECT id FROM records WHERE id='answer-2'").first('id'),'answer-2','status checks do not initiate a write');
});
