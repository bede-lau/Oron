import assert from 'node:assert/strict';
import {test} from 'node:test';
import {normalizeImportArguments,noArguments,runOnboardingTool,type OnboardingDependencies} from '../lib/oron/mcp-operations.ts';
import type {Data} from '../lib/oron/store.ts';
function fixture(){
 const rows:Data[]=[];const keys=new Map<string,string>();const calls:string[]=[];
 const deps:OnboardingDependencies={check:async owner=>{calls.push('check:'+owner);return {integrations:[{provider:'google',status:'connected'}]};},sources:async()=>rows,lookup:async key=>keys.get(key)??null,claim:async key=>{calls.push('claim');if(keys.has(key))return false;keys.set(key,'pending:'+Date.now());return true;},remember:async(key,id)=>{keys.set(key,id);},create:async(owner,input)=>{calls.push('create:'+owner);const source={...input,id:'source-1',title:'Imported',status:'ready',content:'private body',documents:[{secret:'private'}],captureKey:'private',token:'secret',documentCount:1};rows.push(source);return source;},sync:async(owner,id)=>{calls.push('sync:'+owner+':'+id);return {...rows.find(row=>row.id===id),status:'ready'};}};
 return {deps,rows,keys,calls};
}
test('strict validation rejects unsupported and credential-bearing arguments before dependencies or mutation',async()=>{
 const {deps,calls}=fixture();
 for(const input of [null,[],{},'gmail',{provider:'manual'},{provider:'gmail',token:'secret'},{provider:'gmail',content:'private'},{provider:'drive',query:'hello'},{provider:'gmail',reference:'anything'},{provider:'github'},{provider:'notion',reference:'https://evil.com/0123456789abcdef0123456789abcdef'},{provider:'github',reference:'owner/repo',limit:21},{provider:'gmail',limit:1.2},{provider:'gmail',limit:null},{provider:'gmail',title:'x'.repeat(161)},{provider:'gmail',query:'x'.repeat(1001)},{provider:'github',reference:'https://github.com/owner/repo?token=x'}])await assert.rejects(runOnboardingTool('owner','oron_import_source',input,deps));
 assert.deepEqual(calls,[]);
});
test('health checks require no arguments and preserve owner dispatch',async()=>{
 const {deps,calls}=fixture();assert.deepEqual(await runOnboardingTool('owner','oron_check_connections',{},deps),{integrations:[{provider:'google',status:'connected'}]});
 await runOnboardingTool('owner','oron_check_connections',undefined,deps);
 for(const args of [null,[],{token:'no'},true])await assert.rejects(runOnboardingTool('owner','oron_check_connections',args,deps));
 assert.deepEqual(calls,['check:owner','check:owner']);noArguments({});noArguments(undefined);
});
test('normalizers scope imports and preserve bounded provider defaults',()=>{
 assert.equal(normalizeImportArguments({provider:'github',reference:'https://github.com/Owner/Repo/'}).repo,'owner/repo');
 assert.equal(normalizeImportArguments({provider:'notion',reference:'https://www.notion.so/Page-0123456789abcdef0123456789abcdef'}).pageId,'0123456789abcdef0123456789abcdef');
 assert.deepEqual(normalizeImportArguments({provider:'drive'}).selection,{limit:10,mimeTypes:['application/vnd.google-apps.document']});
 assert.deepEqual(normalizeImportArguments({provider:'calendar',limit:2}).selection,{limit:2,calendarId:'primary'});
 assert.equal(normalizeImportArguments({provider:'gmail',query:'from:person@example.com'}).selection.query,'from:person@example.com');
});
test('retries reuse normalized imports and return an explicit metadata allowlist',async()=>{
 const {deps,calls}=fixture();const first=await runOnboardingTool('owner','oron_import_source',{provider:'github',reference:'Owner/Repo'},deps);
 assert.deepEqual(first,{id:'source-1',provider:'github',title:'Imported',status:'ready',documentCount:1});
 assert.deepEqual(await runOnboardingTool('owner','oron_import_source',{provider:'github',reference:'https://github.com/owner/repo',title:'Changed title'},deps),first);
 assert.deepEqual(calls,['claim','create:owner']);
});
test('persisted UI failures refresh in place while revoked and removed imports stay blocked',async()=>{
 const {deps,rows,calls}=fixture();rows.push({...normalizeImportArguments({provider:'notion',reference:'0123456789abcdef0123456789abcdef'}),id:'existing',status:'error'});
 const args={provider:'notion',reference:'01234567-89ab-cdef-0123-456789abcdef'};
 await runOnboardingTool('owner','oron_import_source',args,deps);assert.deepEqual(calls,['sync:owner:existing']);
 rows[0].status='revoked';await assert.rejects(runOnboardingTool('owner','oron_import_source',args,deps),/Restore source access/);
 rows.splice(0);await assert.rejects(runOnboardingTool('owner','oron_import_source',args,deps),/was removed/);assert.deepEqual(calls,['sync:owner:existing']);
});
test('provider failure retains its source ID and retries refresh without duplicate creation',async()=>{
 const {deps,rows,calls}=fixture();deps.create=async(_owner,input)=>{calls.push('create');rows.push({...input,id:'failed',status:'error'});throw new Error('Provider unavailable');};
 const args={provider:'gmail',limit:2};await assert.rejects(runOnboardingTool('owner','oron_import_source',args,deps),/Provider unavailable/);
 await runOnboardingTool('owner','oron_import_source',args,deps);assert.deepEqual(calls,['claim','create','sync:owner:failed']);
});
test('Notion imports reuse a page saved in the UI despite its unused legacy item limit',async()=>{
 const {deps,rows,calls}=fixture();
 rows.push({provider:'notion',pageId:'01234567-89ab-cdef-0123-456789abcdef',selection:{limit:50},id:'ui-page',title:'Existing page',status:'ready',documentCount:1});
 const result=await runOnboardingTool('owner','oron_import_source',{provider:'notion',reference:'0123456789abcdef0123456789abcdef',limit:10},deps);
 assert.deepEqual(result,{id:'ui-page',provider:'notion',title:'Existing page',status:'ready',documentCount:1});
 assert.deepEqual(calls,[]);
});
test('interrupted claims never recreate uncertain imports and can recover an existing old syncing record',async()=>{
 const {deps,rows,keys,calls}=fixture();deps.create=async()=>{throw new Error('Interrupted');};const args={provider:'drive'};
 await assert.rejects(runOnboardingTool('owner','oron_import_source',args,deps),/Interrupted/);
 await assert.rejects(runOnboardingTool('owner','oron_import_source',args,deps),/was interrupted/);
 rows.push({...normalizeImportArguments(args),id:'interrupted',status:'syncing'});
 await assert.rejects(runOnboardingTool('owner','oron_import_source',args,deps),/still syncing/);
 for(const key of keys.keys())keys.set(key,'pending:'+(Date.now()-600001));
 await runOnboardingTool('owner','oron_import_source',args,deps);assert.deepEqual(calls,['claim','sync:owner:interrupted']);
});
test('private service guard blocks unauthenticated tool calls before onboarding work',async()=>{
 const {POST}=await import('../app/mcp/route.ts');
 const response=await POST(new Request('https://oron.example/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'oron_check_connections',arguments:{}}})}));
 assert.equal(response.status,403);const body=await response.json() as {error:{message:string}};assert.match(body.error.message,/Private Site service access/);
});
