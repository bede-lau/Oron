import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';

const origin='https://conversation-erase-fixture.chatgpt.site';
const owner='conversation-erase-fixture';
const foreign='foreign-fixture';
const target='/api/conversations/retiring-chat';
const privateText='Retirement orchard conversation fixture.';
const preservedText='Independent wiki fixture remains visible.';
const attachment='/api/attachments/test-retiring-upload';
const retiringCitation='/chat-source/retiring-upload';
const retainedCitation='/chat-source/independent-prompt';
const originalPrompt='Synthetic original user message fixture';
const guardedReads=['/api/state','/api/conversations',target,'/api/conversations/search?q=Retirement%20orchard'];

for(const recovery of ['signed DELETE','authenticated read'])test(`conversation erase remains private until recovery by ${recovery}`,{timeout:25_000},async t=>{
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(path=>path!==cfg.main&&/\.m?js$/.test(path))]
  .map(path=>({type:'ESModule',path:join(compiled,path)}));
 const worker=new Miniflare({
  modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),
  bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,TOKEN_ENCRYPTION_KEY:Buffer.alloc(32).toString('base64')},
  outboundService(){assert.fail('No fixture call may reach a provider');},
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 for(const name of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()){
  for(const sql of (await readFile(join('drizzle',name),'utf8')).split(';').filter(statement=>statement.trim()))await db.prepare(sql).run();
 }
 const now=Date.now();
 const key=(id,value)=>db.prepare('INSERT INTO keys VALUES(?,?,?)').bind(id,value,now);
 const insert=(id,kind,data,actor=owner)=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,actor,kind,JSON.stringify(data),now,now);
 const api=(path,{method,body,actor=owner}={})=>worker.dispatchFetch(origin+path,{
  method:method??(body===undefined?'GET':'POST'),
  headers:{origin,'content-type':'application/json','oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.test'},
  ...(body===undefined?{}:{body:JSON.stringify(body)}),
 });
 const bundle=await db.batch([
  key('owner',owner),key('legacy-conversations:'+owner,'complete'),
  insert('retiring-chat','conversation',{title:privateText,preview:privateText,messageCount:1}),
  insert('retiring-message','message',{role:'assistant',conversationId:'retiring-chat',content:{summary:privateText,sections:[],sources:[],followUp:null}}),
  insert('retiring-upload','message',{role:'user',conversationId:'retiring-chat',content:originalPrompt,attachments:[{id:'test-retiring-upload',name:'synthetic.txt',mimeType:'text/plain',size:privateText.length,url:attachment}]}),
  insert('independent-chat','conversation',{title:'Independent conversation',preview:'',messageCount:1}),
  insert('independent-prompt','message',{role:'user',conversationId:'independent-chat',content:'Independent original message'}),
  insert('preserved-wiki','wiki-page',{title:'Independent wiki',reviewed:true,content:preservedText}),
  insert('foreign-chat','conversation',{title:'Foreign private fixture',preview:'Foreign private fixture',messageCount:0},foreign),
 ]);
 assert.ok(bundle.every(item=>item.success));
 await (await worker.getR2Bucket('BUCKET')).put(`chat-attachments/${owner}/retiring-chat/test-retiring-upload`,privateText);
 const downloaded=await api(attachment);
 assert.equal(downloaded.status,200);
 assert.equal(await downloaded.text(),privateText);
 assert.equal((await api(attachment,{actor:foreign})).status,403);
 const cited=await api(retiringCitation);
 assert.equal(cited.status,200);
 assert.ok((await cited.text()).includes(originalPrompt));
 const projections=async()=>Object.fromEntries(await Promise.all(guardedReads.map(async path=>{
  const response=await api(path);
  return [path,{status:response.status,containsPrivateText:(await response.text()).includes(privateText)}];
 })));
 assert.ok(Object.values(await projections()).every(item=>item.status===200&&item.containsPrivateText));
 await db.prepare(`CREATE TRIGGER fixture_interrupt_chat_erase BEFORE DELETE ON records
  WHEN OLD.id='retiring-chat' BEGIN SELECT RAISE(ABORT,'fixture interruption'); END;`).run();
 assert.equal((await api(target,{method:'DELETE'})).status,500);
 const fences=()=>db.prepare(`SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='forget-tombstone'
  AND json_extract(data,'$.targetKind')='conversation' AND json_extract(data,'$.targetId')='retiring-chat'`).bind(owner).first('count');
 const pending=()=>db.prepare("SELECT data FROM records WHERE owner=? AND kind='workspace-forget-pending'").bind(owner).first('data');
 assert.equal(await fences(),1,'the signed DELETE committed its tombstone');
 assert.equal((await (await api('/api/privacy-revision')).json()).privacyRevision,0);
 const during=await projections();
 assert.ok(Object.values(during).every(item=>item.status===409&&!item.containsPrivateText),JSON.stringify(during));
 const withheld=await api(attachment);
 assert.equal(withheld.status,404);
 assert.ok(!(await withheld.text()).includes(privateText));
 const citation=await api(retiringCitation);
 assert.equal(citation.status,404);
 assert.ok(!(await citation.text()).includes(originalPrompt));
 const independent=await api(retainedCitation);
 assert.equal(independent.status,200);
 assert.match(await independent.text(),/Independent original message/);
 assert.deepEqual(JSON.parse(await pending()),{targetKind:'conversation',targetId:'retiring-chat'});
 assert.equal((await api('/api/conversations',{actor:foreign})).status,403);
 assert.equal((await api('/api/conversations/foreign-chat',{method:'DELETE'})).status,404);
 assert.match(await (await api('/api/wiki/page/preserved-wiki')).text(),new RegExp(preservedText.replace(/\.$/, '\\.')));
 assert.equal((await api('/api/memory',{body:{title:'Independent note',content:'Independent content'}})).status,200);
 assert.equal((await api(target,{method:'DELETE'})).status,500,'another interrupted retry keeps the fence in place');
 assert.equal(await fences(),1,'a retry joins the existing conversation tombstone');
 assert.notEqual(await pending(),null);

 await db.prepare('DROP TRIGGER fixture_interrupt_chat_erase').run();
 if(recovery==='signed DELETE')assert.equal((await api(target,{method:'DELETE'})).status,200);
 else{
  await db.prepare("UPDATE records SET updated_at=0 WHERE owner=? AND kind='workspace-forget-pending'").bind(owner).run();
  assert.equal((await api('/api/state')).status,409);
  const deadline=Date.now()+5000;
  while(await pending()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
 }
 assert.equal(await pending(),null,'the recovery releases the durable gate');
 assert.equal(await fences(),1);
 assert.equal((await (await api('/api/privacy-revision')).json()).privacyRevision,1);
 const after=await projections();
 assert.equal(after[target].status,404);
 assert.equal((await api(attachment)).status,404);
 assert.equal((await api(retiringCitation)).status,404);
 assert.ok(Object.entries(after).every(([path,item])=>!item.containsPrivateText&&item.status===(path===target?404:200)));
 assert.equal((await api(target,{method:'DELETE'})).status,404);
 assert.equal(await db.prepare("SELECT kind FROM records WHERE owner=? AND id='foreign-chat'").bind(foreign).first('kind'),'conversation');
});
