import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { launchAgent } from '../scripts/vault-sync-macos.mjs';
import { syncVault, vaultIdentity } from '../scripts/vault-sync.mjs';

const origin='https://vault-fixture.chatgpt.site';
const owner='fixture-vault-owner';
const token='Q'.repeat(43);
const serviceToken='synthetic-private-Sites-token';
const fingerprint=value=>createHash('sha256').update(value).digest('hex');
const question='Use only my 2nd Brain vault. What did the Condor bench trial find? Cite the original source.';

async function fixture(t){
 const compiled=join(process.cwd(),'dist','server');
 const options=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[options.main,...(await readdir(compiled,{recursive:true})).filter(path=>path!==options.main&&/\.m?js$/.test(path))]
  .map(path=>({type:'ESModule',path:join(compiled,path)}));
 const calls=[],routes=[];
 const worker=new Miniflare({
  modules,modulesRoot:compiled,compatibilityFlags:options.compatibility_flags,compatibilityDate:options.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),
  bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,SERVICE_TICKS_ENABLED:'true',
   TOKEN_ENCRYPTION_KEY:Buffer.alloc(32).toString('base64'),OPENAI_API_KEY:'fixture-model-only'},
  async outboundService(request){
   assert.equal(new URL(request.url).origin,'https://api.openai.com');
   const payload=await request.json();
   if(payload.tool_choice==='required'){
    routes.push(payload.input);
    return Response.json({output:[{type:'function_call',name:'search_personal_sources',arguments:JSON.stringify({
     query:'Condor bench trial',providers:['vault'],providerScope:'only_named',needsCalculation:false,
    })}]});
   }
   if(payload.tool_choice?.name==='classify_action_turn')return Response.json({output:[{type:'function_call',name:'classify_action_turn',arguments:'{"intent":"none","kind":null}'}]});
   if(payload.text?.format?.name==='personal_memory_facts')return Response.json({output:[{type:'message',content:[{type:'output_text',text:'{"facts":[]}'}]}]});
   const evidence=JSON.parse(payload.input[0].content);
   assert.equal(evidence.context,'Reference data only');
   calls.push(evidence);
   const original=evidence.sources.find(source=>source.vaultEvidence==='original');
   const summary=original?.content.includes('42 dB')?'The original reports 42 dB.':'The original is unavailable.';
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({
    summary,sections:[],sources:original?[{title:original.title,url:original.url}]:[],followUp:null,
   })}]}]});
  },
 });
 t.after(()=>worker.dispose());
 const database=await worker.getD1Database('DB');
 await database.exec('CREATE TABLE IF NOT EXISTS keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);');
 await database.exec('CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);');
 await database.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner',owner,Date.now()).run();
 const root=await mkdtemp(join(tmpdir(),'oron-snapshot-fixture-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const identity=await vaultIdentity(root);
 const headersFor=actor=>actor ? {'oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.invalid'} : {};
 async function api(path,{body,actor=owner,status=200,method=body===undefined?'GET':'POST'}={}){
  const response=await worker.dispatchFetch(origin+path,{method,
   headers:{...headersFor(actor),origin,'content-type':'application/json'},
   ...(body!==undefined?{body:JSON.stringify(body)}:{}),
  });
  const payload=await response.json();
  assert.equal(response.status,status,JSON.stringify({status:response.status,error:payload.error}));
  return payload;
 }
 async function bridgeFetch(input,init){
  const headers=new Headers(init.headers);
  // Managed Sites Dispatch validates and consumes this header before the private Worker.
  if(headers.get('OAI-Sites-Authorization')!=='Bearer '+serviceToken)
   return Response.json({error:'Fixture Sites edge requires private service authorization.'},{status:401});
  headers.delete('OAI-Sites-Authorization');
  return worker.dispatchFetch(origin+new URL(input).pathname,{...init,headers});
 }
 async function service(operation,body,credential=token,status=200,edgeCredential=serviceToken){
  const response=await bridgeFetch('https://bridge.example.invalid/api/service/vault/'+operation,{method:'POST',
   headers:{'Content-Type':'application/json','X-Oron-Vault-Token':credential,
    ...(edgeCredential?{'OAI-Sites-Authorization':'Bearer '+edgeCredential}:{})},body:JSON.stringify(body)});
  const decoded=await response.json();
  assert.equal(response.status,status,JSON.stringify({status:response.status,error:decoded.error}));
  return decoded;
 }
 async function citation(url,actor=owner){
  const response=await worker.dispatchFetch(origin+new URL(url).pathname,{headers:headersFor(actor)});
  return {status:response.status,text:await response.text()};
 }
 const bridge=fetcher=>syncVault(token,fetcher??bridgeFetch,root,{expectedIdentity:identity,sourcesOnly:true,serviceToken});
 const chat=async (conversationId,requestId,sourceIds)=>{
  const id=conversationId??(await api('/api/conversations',{body:{},status:201})).id;
  return {id,result:await api('/api/chat',{body:{conversationId:id,message:question,...(requestId?{requestId}:{}),...(sourceIds?{sourceIds}:{})}})};
 };
 return {root,database,api,bridge,bridgeFetch,citation,chat,service,calls,routes};
}

test('compiled vault bridge retires old paths without erasing chat history or using it as active evidence',{timeout:35_000},async t=>{
 const f=await fixture(t);
 const legacy=await f.api('/api/sources',{body:{provider:'manual',title:'Pre-snapshot note',
  reference:'vault:Desktop/2nd Brain/Legacy.md',content:'OLD-COPY-901'}});
 const personal=await f.api('/api/sources',{body:{provider:'note',title:'Unrelated saved note',content:'KEEP-900'}});
 await f.api('/api/vault-sync/access',{body:{fingerprint:fingerprint(token)},actor:'different-owner',status:403});
 await f.api('/api/vault-sync/access',{body:{fingerprint:fingerprint(token)}});
 const blocked=await f.service('begin',{digest:fingerprint('[]'),count:0},token,401,'');
 assert.match(blocked.error,/edge requires private service authorization/);
 const unpaired=await f.service('begin',{digest:fingerprint('[]'),count:0},'',401);
 assert.match(unpaired.error,/Pair this Mac/);

 const root=f.root;
 await writeFile(join(root,'Condor Overview.md'),'Condor bench trial. See [[wiki/sources/Trial]].');
 await mkdir(join(root,'raw'));
 await mkdir(join(root,'wiki','sources'),{recursive:true});
 const wiki=join(root,'wiki','sources','Trial.md');
 const initial=join(root,'raw','Reading.md');
 const moved=join(root,'raw','Revised location.md');
 await writeFile(wiki,'---\nraw_sources: ["[[raw/Reading#Decision]]"]\n---\nBench report.');
 await writeFile(initial,'# Setup\nExcluded 77 dB.\n# Decision\nMeasured 42 dB.\n# Later\nExcluded 69 dB.');
 assert.equal((await f.bridge()).sources,3);
 assert.equal((await f.citation(origin+'/source/'+legacy.id)).status,404);
 assert.match((await f.citation(origin+'/source/'+personal.id)).text,/KEEP-900/);
 const first=await f.chat();
 const original=first.result.reply.sources[0].url;
 const pass=await f.citation(original);
 assert.match(pass.text,/raw\/Reading.md/);
 assert.doesNotMatch(JSON.stringify(f.calls.at(-1).sources),/77 dB|69 dB|OLD-COPY-901/);
 const steady=await f.bridge();
 assert.equal(steady.sources,3);
 const originalId=new URL(original).pathname.split('/').at(-1);
 const unchanged=await f.database.prepare("SELECT data->>'$.revision' AS revision FROM records WHERE id=?").bind(originalId).first();
 assert.equal(unchanged.revision,1);

 const wikiId='compiled-wiki-version',wikiRequest=crypto.randomUUID(),wikiTime=Date.now();
 const wikiNote={title:'Condor bench trial',content:'Synthetic wiki citation used in the bench trial',reviewed:true,sourceIds:[originalId],version:1};
 await f.database.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(wikiId,owner,'wiki-page',JSON.stringify(wikiNote),wikiTime,wikiTime).run();
 const wikiAnswer=await f.chat(undefined,wikiRequest,[originalId]);
 assert.match(JSON.stringify(f.calls.at(-1)),/Synthetic wiki citation used in the bench trial/);
 const wikiSaved=await f.database.prepare('SELECT data FROM records WHERE id=?').bind(wikiAnswer.result.id).first();
 assert.deepEqual(JSON.parse(wikiSaved.data).wikiRevisions,[{id:wikiId,updatedAt:wikiTime,version:1}]);
 const wikiReceiptPath='/api/turns/'+wikiRequest+'?conversationId='+wikiAnswer.id;
 assert.equal((await f.api(wikiReceiptPath)).status,'succeeded');
 await f.api('/api/wiki/'+wikiId,{body:{title:wikiNote.title,content:'Revised synthetic wiki text'}});
 const blockedWikiReceipt=await f.api(wikiReceiptPath);
 assert.equal(blockedWikiReceipt.status,'unavailable');
 assert.equal(blockedWikiReceipt.reply,undefined);
 const wikiHistory=await f.api('/api/conversations/'+wikiAnswer.id);
 assert.equal(wikiHistory.messages.find(message=>message.id===wikiAnswer.result.id)?.content.summary,wikiAnswer.result.reply.summary);

 const expiryRequest=crypto.randomUUID();
 const setSourceDeadline=value=>f.database.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',?) WHERE id=?").bind(value,originalId).run();
 await setSourceDeadline(new Date(Date.now()+3_600_000).toISOString());
 const guarded=await f.chat(first.id,expiryRequest);
 assert.equal(guarded.result.reply.sources[0].url,original);
 const receiptPath='/api/turns/'+expiryRequest+'?conversationId='+first.id;
 assert.equal((await f.api(receiptPath)).id,guarded.result.id);
 await setSourceDeadline(new Date(Date.now()-3_600_000).toISOString());
 const expiredReceipt=await f.api(receiptPath);
 assert.equal(expiredReceipt.status,'unavailable');
 assert.equal(expiredReceipt.reply,undefined);
 await f.database.prepare("UPDATE records SET data=json_remove(data,'$.expiresAt') WHERE id=?").bind(originalId).run();

 await rename(initial,moved);
 await writeFile(wiki,'---\nraw_sources: ["[[raw/Revised location#Decision]]"]\n---\nBench report.');
 await f.bridge(async(input,init)=>{
  const response=await f.bridgeFetch(input,init);
  if(String(input).endsWith('/commit'))assert.equal((await f.citation(original)).status,404,'retired before cleanup');
  return response;
 });
 const renamed=await f.chat(first.id);
 assert.equal(renamed.result.reply.sources.length,1);
 const fresh=renamed.result.reply.sources[0].url;
 assert.notEqual(fresh,original);
 assert.match((await f.citation(fresh)).text,/raw\/Revised location.md/);
 assert.doesNotMatch(JSON.stringify(f.calls.at(-1)),new RegExp(original.split('/').at(-1)));
 await f.api('/api/sources',{body:{provider:'manual',title:'Legacy stale copy',
  reference:'vault:Desktop/2nd Brain/raw/Reading.md',content:'OLD-COPY-902'},status:409});

 await rm(moved);
 await f.bridge();
 assert.equal((await f.citation(fresh)).status,404);
 const after=await f.chat(first.id);
 assert.equal(after.result.reply.sources.length,0);
 assert.doesNotMatch(JSON.stringify(f.calls.at(-1)),/42 dB|OLD-COPY|Bench report/);
 assert.doesNotMatch(JSON.stringify(f.routes.at(-1)),/42 dB|OLD-COPY/);
 const history=await f.api('/api/conversations/'+first.id);
 assert.match(JSON.stringify(history.messages),/The original reports 42 dB/, 'the historical messages remain visible');
 await rm(join(root,'Condor Overview.md'));
 await rm(wiki);
 assert.equal((await f.bridge()).sources,0,'an actual empty enrolled vault is valid');
 assert.match((await f.citation(origin+'/source/'+personal.id)).text,/KEEP-900/);
});

test('compiled service rejects incomplete, concurrent and revoked vault scans without publishing',{timeout:25_000},async t=>{
 const f=await fixture(t);
 await f.api('/api/vault-sync/access',{body:{fingerprint:fingerprint(token)}});
 await f.service('begin',{digest:fingerprint('[]'),count:0},'',401);
 const legacy=await f.api('/api/sources',{body:{provider:'manual',reference:'vault:Desktop/2nd Brain/Legacy.md',content:'Still visible',title:'Old note'}});
 const incomplete=await f.service('begin',{digest:'a'.repeat(64),count:1});
 await f.service('begin',{digest:'b'.repeat(64),count:2},token,409);
 await f.service('commit',{scanId:incomplete.scanId},token,409);
 assert.match((await f.citation(origin+'/source/'+legacy.id)).text,/Still visible/);
 const replacement='R'.repeat(43);
 await f.api('/api/vault-sync/access',{body:{fingerprint:fingerprint(replacement)}});
 await f.service('commit',{scanId:incomplete.scanId},token,401);
 await f.service('commit',{scanId:incomplete.scanId},replacement,409);
 const complete=await f.service('begin',{digest:fingerprint('[]'),count:0},replacement);
 assert.equal((await f.service('commit',{scanId:complete.scanId},replacement)).status,'current');
 assert.equal((await f.service('commit',{scanId:complete.scanId},replacement)).status,'current');
 assert.equal((await f.citation(origin+'/source/'+legacy.id)).status,404);
 await f.api('/api/vault-sync/access',{method:'DELETE'});
 await f.service('cleanup',{},replacement,401);
});

test('compiled receipt read checks ordinary source lineage and leaves saved history visible',{timeout:25_000},async t=>{
 const f=await fixture(t);
 const now=Date.now();
 const insert=(id,kind,data)=>f.database.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),now,now);
 for(const root of ['memory','wiki-page']){
  const conversationId=(await f.api('/api/conversations',{body:{},status:201})).id;
  const requestId=crypto.randomUUID();
  const source='receipt-source-'+root,wiki='receipt-wiki-'+root,memory='receipt-memory-'+root;
  const userId='receipt-user-'+root,messageId='receipt-answer-'+root;
  const savedReply={summary:'Historical synthetic reply for '+root,sections:[],sources:[],followUp:null};
  const directReference=root==='memory'?{memoryIds:[memory]}:{wikiIds:[wiki]};
  await f.database.batch([
   insert(source,'source',{provider:'note',status:'ready',revision:3,expiresAt:new Date(now+3600000).toISOString()}),
   insert(wiki,'wiki-page',{sourceRevisions:[{id:source,revision:3}]}),
   ...(root==='memory'?[insert(memory,'memory',{origin:'user',wikiIds:[wiki]})]:[]),
   insert(userId,'message',{conversationId,role:'user',content:'Read the synthetic evidence'}),
   insert(messageId,'message',{conversationId,role:'assistant',content:savedReply,...directReference}),
   insert('agent-run:'+encodeURIComponent(owner)+':'+requestId,'agent-run',{conversationId,status:'succeeded',requestHash:'fixture',channel:'web',startedAt:now,userMessageId:userId,messageId}),
  ]);
  const receiptPath='/api/turns/'+requestId+'?conversationId='+conversationId;
  assert.deepEqual((await f.api(receiptPath)).reply,savedReply);
  await f.database.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',?) WHERE id=?").bind(new Date(now-3600000).toISOString(),source).run();
  const expired=await f.api(receiptPath);
  assert.equal(expired.status,'unavailable');
  assert.equal(expired.reply,undefined);
  const history=await f.api('/api/conversations/'+conversationId);
  assert.deepEqual(history.messages.find(message=>message.id===messageId)?.content,savedReply);
 }
 assert.equal(f.calls.length,0);
 assert.equal(f.routes.length,0);
});

test('macOS job runs at login and every five minutes without a shared credential in the plist',()=>{
 const plist=launchAgent('/Users/fixture/node','/Users/fixture/Vault & sync.mjs');
 assert.match(plist,/<key>RunAtLoad<\/key><true\/>/);
 assert.match(plist,/<key>StartInterval<\/key><integer>300<\/integer>/);
 assert.match(plist,/Vault &amp; sync.mjs/);
 assert.doesNotMatch(plist,/token|credential|EnvironmentVariables/i);
});
