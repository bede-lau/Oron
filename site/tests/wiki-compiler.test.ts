import type {Data} from '../lib/oron/store.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const environment:Data={OPENAI_API_KEY:'fixture-key',SITE_ORIGIN:'https://oron.example.test',OPENAI_MODEL_DEFAULT:'fixture-model',MODEL_FIRST_ROUTER:'false'};
(globalThis as unknown as Data).__oronWikiCompilerEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-wiki-compiler:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-wiki-compiler:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-wiki-compiler:env')return {format:'module',source:'export const env=globalThis.__oronWikiCompilerEnv;',shortCircuit:true};
  if(url==='oron-wiki-compiler:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }});

const {compileWiki}=await import('../lib/oron/agent.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void},sources:Data[]){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const hooks:{beforeAll?:(sql:string)=>void}={};
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>{hooks.beforeAll?.(sql);return {results:sqlite.prepare(sql).all(...values)};},run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const insert=(id:string,kind:string,data:Data)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,'owner',kind,JSON.stringify(data));
 for(const source of sources){
  const sourceId=String(source.id),documentId=`${source.provider}:${sourceId}`,documentUrl=String(source.documentUrl);
  insert(sourceId,'source',{provider:source.provider,title:`${source.provider} source`,content:'STALE_PARENT_PREVIEW_MUST_NOT_BE_USED',status:source.status||'ready',accessStatus:'available',revision:1,docSyncToken:'sync-1',indexedCount:1,indexTruncated:false,documentCount:1,syncedAt:123,documents:[{id:documentId,title:source.title,url:documentUrl,metadata:source.searchOnly?{source:'notion_search'}:{}}]});
  insert(`doc-${sourceId}`,'source-document',{sourceIds:[sourceId],sourceId,documentId,title:source.title,url:documentUrl,content:source.content,parentRevision:1,syncToken:'sync-1',capturedAt:123,provider:source.provider,partial:source.partial===true});
 }
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 return {sqlite,insert,hooks};
}
const modelResponse=(value:unknown)=>Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});

test('compiler uses indexed bodies, balances provider evidence, appends exact URLs and reuses the pending result',async t=>{
 const sources=[
  {id:'mail',provider:'gmail',title:'Mail decision',documentUrl:'https://mail.example/message/7',content:'The indexed Gmail body has the durable detail.'},
  {id:'drive',provider:'drive',title:'Drive plan',documentUrl:'https://docs.google.com/document/d/plan/edit',content:'The indexed Drive body has another durable detail.'},
  {id:'notion',provider:'notion',title:'Notion guide',documentUrl:'https://www.notion.so/guide',content:'The indexed Notion body describes the method.'},
  {id:'notion-search',provider:'notion',title:'Search result title only',documentUrl:'https://www.notion.so/search-result',content:'Search result title only',searchOnly:true},
 ];
 const {sqlite}=fixture(t,sources);let calls=0;let received:Data|undefined;
 globalThis.fetch=(async(_url,init)=>{
  calls++;const request=JSON.parse(String(init?.body));assert.match(request.instructions,/do not use the em dash character/);assert.match(request.instructions,/Preserve punctuation exactly in source titles/);received=JSON.parse(request.input);
  const ids=received!.evidence.map((item:Data)=>item.evidenceId);
  return modelResponse({pages:[{title:'Cross-source guide',content:'Use the three documented steps.',evidenceIds:ids,relatedTitles:[]}]});
 }) as typeof fetch;
 const first=await compileWiki('owner');
 assert.equal(calls,1);assert.equal(received!.evidence.length,3);assert.equal(received!.coverage.availableDocuments,4);assert.equal(received!.coverage.omittedDocuments,1);
 assert.ok(!JSON.stringify(received).includes('STALE_PARENT_PREVIEW_MUST_NOT_BE_USED'));
 assert.deepEqual(new Set(received?.evidence.map((item:Data)=>item.provider)),new Set(['gmail','drive','notion']));
 const page=first.pages[0];assert.equal(page.reviewed,false);assert.deepEqual(new Set(page.sourceIds),new Set(['mail','drive','notion']));
 for(const source of sources.filter(source=>!source.searchOnly)){assert.ok(page.content.includes(`[${source.title}](<${source.documentUrl}>)`));}
 assert.ok(!page.content.includes('https://www.notion.so/search-result'));
 assert.equal(page.evidenceRefs[0].parentRevision,1);assert.equal(page.evidenceRefs[0].capturedAt,123);
 assert.equal(page.contextSourceIds.length,3);assert.equal(page.sourceRevisions.length,3);
 const second=await compileWiki('owner');assert.equal(calls,1);assert.equal(second.coverage.reused,true);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='wiki-page'").get()?.count,1);
});

test('compiler rejects unknown evidence IDs and generated hyperlinks',async t=>{
 const {sqlite}=fixture(t,[{id:'drive',provider:'drive',title:'Plan',documentUrl:'https://drive.example/plan',content:'Indexed evidence.'}]);
 globalThis.fetch=(async()=>modelResponse({pages:[{title:'Unknown',content:'A note.',evidenceIds:['not-provided'],relatedTitles:[]}]})) as typeof fetch;
 await assert.rejects(compileWiki('owner'),/unknown or excessive source evidence/);
 globalThis.fetch=(async()=>modelResponse({pages:[{title:'Unverified link',content:'See [outside](javascript:alert(1)).',evidenceIds:['doc-drive'],relatedTitles:[]}]})) as typeof fetch;
 await assert.rejects(compileWiki('owner'),/unverified link/);
 globalThis.fetch=(async()=>modelResponse({pages:[{title:'Unverified embed',content:'A note. <img src="//unverified.example/pixel">',evidenceIds:['doc-drive'],relatedTitles:[]}]})) as typeof fetch;
 await assert.rejects(compileWiki('owner'),/unverified link or HTML/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='wiki-page'").get()?.count,0);
});

test('compiler never sends evidence after a source refresh replaces the selected capture',async t=>{
 const {sqlite,hooks}=fixture(t,[{id:'drive',provider:'drive',title:'Plan',documentUrl:'https://drive.example/plan',content:'Original evidence.'}]);
 hooks.beforeAll=sql=>{
  if(!sql.includes('WITH ranked AS'))return;
  hooks.beforeAll=undefined;
  sqlite.exec("BEGIN; UPDATE records SET data=json_set(data,'$.revision',2,'$.docSyncToken','sync-2') WHERE id='drive'; UPDATE records SET data=json_set(data,'$.parentRevision',2,'$.syncToken','sync-2','$.content','Replacement evidence.') WHERE id='doc-drive'; COMMIT");
 };
 let calls=0;
 globalThis.fetch=(async()=>{calls++;return modelResponse({pages:[{title:'Plan note',content:'A draft.',evidenceIds:['doc-drive'],relatedTitles:[]}]});}) as typeof fetch;
 const result=await compileWiki('owner').catch(error=>error);
 assert.equal(calls,0,'the model must not receive the replacement capture');
 assert.match(String(result),/index changed or expired/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='wiki-page'").get()?.count,0);
});

test('compiler save rejects a source revision changed during model generation',async t=>{
 const {sqlite}=fixture(t,[{id:'drive',provider:'drive',title:'Plan',documentUrl:'https://drive.example/plan',content:'Indexed evidence.'}]);
 globalThis.fetch=(async()=>{sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='drive'").run();return modelResponse({pages:[{title:'Plan note',content:'A source-backed note.',evidenceIds:['doc-drive'],relatedTitles:[]}]});}) as typeof fetch;
 await assert.rejects(compileWiki('owner'),/Sources changed or were revoked/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='wiki-page'").get()?.count,0);
});

test('compiler source labels stay on one line and repeated originals produce one canonical link',async t=>{
 const original='https://docs.google.com/document/d/original/edit';
 fixture(t,[
  {id:'first',provider:'drive',title:'Plan\n[extra](https://unverified.example)',documentUrl:original,content:'The saved plan.'},
  {id:'second',provider:'drive',title:'Plan appendix',documentUrl:original,content:'The saved appendix.'},
 ]);
 globalThis.fetch=(async(_url,init)=>{
  const input=JSON.parse(JSON.parse(String(init?.body)).input);
  return modelResponse({pages:[{title:'Plan note',content:'A draft from saved evidence.',evidenceIds:input.evidence.map((item:Data)=>item.evidenceId),relatedTitles:[]}]});
 }) as typeof fetch;
 const result=await compileWiki('owner');
 const sourceLines=String(result.pages[0].content).split('## Sources\n\n')[1].trim().split('\n');
 assert.equal(sourceLines.length,1);
 assert.match(sourceLines[0],/\]\(<https:\/\/docs\.google\.com\/document\/d\/original\/edit>\)$/);
 assert.equal((sourceLines[0].match(/\]\(/g)||[]).length,1);
});
