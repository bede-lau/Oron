import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,writeFile,readFile,symlink,rm,readdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {collectVaultNotes,syncVault,vaultIdentity} from '../scripts/vault-sync.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');
async function fixture(t){const root=await mkdtemp(join(tmpdir(),'oron-vault-test-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
const json=value=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
const TOKEN='F'.repeat(43);
const exportPath='pages/note-id.md';
const exported=content=>({path:exportPath,content});
function server(initial,handler=()=>null){let current=initial,count=0;const requests=[];return {requests,fetcher:async(input,init)=>{const url=new URL(String(input));assert.equal(url.origin,'https://oron-assistant-260929.bedelau59.chatgpt.site');assert.equal(init.redirect,'error');assert.equal(new Headers(init.headers).get('x-oron-vault-token'),TOKEN);assert.ok(Buffer.byteLength(init.body,'utf8')<150000,'request including JSON envelope fits the server byte limit');const body=JSON.parse(init.body);requests.push({path:url.pathname,body});const override=handler(url,body,{setCurrent:value=>{current=value;}});if(override)return json(override);if(url.pathname.endsWith('/begin')){count=body.count;return json({status:'staging',scanId:'fixture-scan'});}if(url.pathname.endsWith('/commit'))return json({status:'current',count});if(url.pathname.endsWith('/cleanup'))return json({remaining:false});if(url.pathname.endsWith('/state'))return json({vault:{files:[exported(current)]}});return json({edits:{imported:[],conflicts:[]}});}};}

test('vault collection excludes hidden metadata, symlinks, agent instructions and raw secret file types',async t=>{
 const root=await fixture(t),outside=await fixture(t);await mkdir(join(root,'notes'));await mkdir(join(root,'.private'));await mkdir(join(root,'Oron'));
 await writeFile(join(root,'Original.md'),'Original evidence');await writeFile(join(root,'notes','Nested.md'),'Nested evidence');
 for(const [path,content] of [['.env','RAW_SECRET'],['service-token.json','RAW_SECRET'],['private-key.pem','RAW_SECRET'],['AGENTS.md','Agent instructions'],['.private/Secret.md','RAW_SECRET'],['Oron/Export.md','App export']])await writeFile(join(root,path),content);
 await writeFile(join(outside,'Secret.md'),'OUTSIDE_SECRET');await symlink(join(outside,'Secret.md'),join(root,'Linked.md'));await symlink(outside,join(root,'linked-directory'));
 const notes=await collectVaultNotes(root);assert.deepEqual(notes.map(note=>note.title).sort(),['Nested','Original']);assert.ok(notes.every(note=>!note.content.includes('SECRET')));assert.deepEqual(notes.map(note=>note.reference).sort(),['vault:Desktop/2nd Brain/Original.md','vault:Desktop/2nd Brain/notes/Nested.md']);
});

test('vault source limits reject oversized notes and bound source request batches',async t=>{
 const root=await fixture(t);await writeFile(join(root,'TooLarge.md'),'x'.repeat(60001));await assert.rejects(collectVaultNotes(root),/source limit/);await rm(join(root,'TooLarge.md'));
 for(let i=0;i<3;i++)await writeFile(join(root,`Note${i}.md`),'x'.repeat(59000));const mock=server('App note');await syncVault(TOKEN,mock.fetcher,root);
 const uploads=mock.requests.filter(request=>request.body.sources?.length);assert.equal(uploads.length,2);assert.ok(uploads.every(request=>request.body.sources.length<=20&&Buffer.byteLength(JSON.stringify(request.body),'utf8')<150000));
});

test('blank and whitespace-only Markdown notes are excluded before uploading',async t=>{
 const root=await fixture(t);await writeFile(join(root,'Empty.md'),'');await writeFile(join(root,'Whitespace.md'),' \t\r\n\u2003');await writeFile(join(root,'Evidence.md'),'Valid source evidence');
 const notes=await collectVaultNotes(root);assert.deepEqual(notes.map(note=>note.title),['Evidence']);
 const mock=server('App note');const result=await syncVault(TOKEN,mock.fetcher,root);assert.equal(result.sources,1);
 const uploaded=mock.requests.flatMap(request=>request.body.sources||[]);assert.deepEqual(uploaded.map(note=>note.title),['Evidence']);assert.ok(uploaded.every(note=>note.content.trim()));
});

test('multibyte source notes are batched by UTF-8 request size without losing content',async t=>{
 const root=await fixture(t),content='界'.repeat(30000);
 for(let i=0;i<3;i++)await writeFile(join(root,`Unicode${i}.md`),content);
 const mock=server('App note');const result=await syncVault(TOKEN,mock.fetcher,root);assert.equal(result.sources,3);
 const uploads=mock.requests.filter(request=>request.body.sources?.length);assert.equal(uploads.length,3);assert.deepEqual(uploads.flatMap(request=>request.body.sources).map(note=>note.content),[content,content,content]);
});

test('a source within the character limit but beyond the byte limit rejects before any upload',async t=>{
 const root=await fixture(t);await writeFile(join(root,'A-valid.md'),'Small valid note');await writeFile(join(root,'Z-multibyte.md'),'界'.repeat(55000));
 assert.equal((await collectVaultNotes(root)).length,2);const mock=server('App note');await assert.rejects(syncVault(TOKEN,mock.fetcher,root),/byte limit.*split/i);assert.equal(mock.requests.length,0);
});

test('multibyte edits to app exports are also batched within the request byte limit',async t=>{
 const root=await fixture(t);await mkdir(join(root,'Oron','pages'),{recursive:true});const files=[];
 for(let i=0;i<4;i++){const file={path:`pages/unicode-${i}.md`,content:'界'.repeat(20000)+String(i)};files.push(file);await writeFile(join(root,'Oron',file.path),file.content);}
 const mock=server('',(url,body)=>url.pathname.endsWith('/state')?{vault:{files}}:body.files?{edits:{imported:body.files.map(file=>file.path),conflicts:[]}}:null);
 const result=await syncVault(TOKEN,mock.fetcher,root);assert.equal(result.exported,4);assert.equal(result.conflicts,0);
 const uploads=mock.requests.filter(request=>request.body.files?.length);assert.equal(uploads.length,2);assert.deepEqual(uploads.flatMap(request=>request.body.files),files);
 for(const file of files)assert.equal(await readFile(join(root,'Oron',file.path),'utf8'),file.content);
});

test('edited exports upload as edits, preserve previous local revisions and never overwrite original sources',async t=>{
 const root=await fixture(t);await mkdir(join(root,'Oron','pages'),{recursive:true});const original='Original independent vault source',old='Earlier app export',local='Locally edited app export',accepted='Locally edited app export\nReturned for review';
 await writeFile(join(root,'Original.md'),original);await writeFile(join(root,'Oron',exportPath),local);await writeFile(join(root,'Oron','.sync-state.json'),JSON.stringify({written:{[exportPath]:hash(old)}}));
 const mock=server(old,(url,body,state)=>{if(body.files){assert.deepEqual(body.files,[{path:exportPath,content:local}]);state.setCurrent(accepted);return {edits:{imported:['note-id'],conflicts:[]}};}});
 const result=await syncVault(TOKEN,mock.fetcher,root);assert.equal(result.originalVaultFilesChanged,0);assert.equal(await readFile(join(root,'Original.md'),'utf8'),original);assert.equal(await readFile(join(root,'Oron',exportPath),'utf8'),accepted);assert.equal(await readFile(join(root,'Oron','.history',hash(local)+'.md'),'utf8'),local);assert.equal(JSON.parse(await readFile(join(root,'Oron','.sync-state.json'),'utf8')).written[exportPath],hash(accepted));
});

test('conflicts keep the edited local note intact and invalid remote paths never write outside the vault',async t=>{
 const root=await fixture(t);await mkdir(join(root,'Oron','pages'),{recursive:true});const local='Unresolved local edit';await writeFile(join(root,'Oron',exportPath),local);
 const mock=server('Remote changed',(url,body)=>body.files?{edits:{imported:[],conflicts:[{path:exportPath,reason:'Changed remotely'}]}}:null);assert.equal((await syncVault(TOKEN,mock.fetcher,root)).conflicts,1);assert.equal(await readFile(join(root,'Oron',exportPath),'utf8'),local);
 await assert.rejects(syncVault(TOKEN,server('',url=>url.pathname.endsWith('/state')?{vault:{files:[{path:'../../escape.md',content:'bad'}]}}:null).fetcher,root),/invalid vault path/);assert.equal((await readdir(root)).includes('escape.md'),false);
});

test('export directories and note symlinks cannot read or overwrite files outside the vault',async t=>{
 for(const target of ['Oron','pages','note','manifest','history']){
  const root=await fixture(t),outside=await fixture(t),sentinel=join(outside,'sentinel.md');await writeFile(sentinel,'OUTSIDE_SECRET');
  if(target==='Oron')await symlink(outside,join(root,'Oron'));
  else{await mkdir(join(root,'Oron'));if(target==='pages')await symlink(outside,join(root,'Oron','pages'));else if(target==='manifest')await symlink(sentinel,join(root,'Oron','.sync-state.json'));else{await mkdir(join(root,'Oron','pages'));if(target==='history'){await writeFile(join(root,'Oron',exportPath),'Safe local edit');await symlink(outside,join(root,'Oron','.history'));}else await symlink(sentinel,join(root,'Oron',exportPath));}}
  const mock=server('App export');await assert.rejects(syncVault(TOKEN,mock.fetcher,root),/symlink|outside|unsafe|symbolic/i,`reject ${target} symlink`);assert.equal(await readFile(sentinel,'utf8'),'OUTSIDE_SECRET');assert.ok(mock.requests.every(request=>!JSON.stringify(request.body).includes('OUTSIDE_SECRET')));if(target==='manifest'||target==='Oron')assert.equal(mock.requests.length,0);
 }
});


test('malformed manifests and invalid credentials fail before any remote transfer',async t=>{
 const root=await fixture(t);await mkdir(join(root,'Oron'));await writeFile(join(root,'Original.md'),'Private original');let requests=0;const fetcher=async()=>{requests++;return json({});};
 for(const token of ['',null,'bad\nheader','bad\rheader'])await assert.rejects(syncVault(token,fetcher,root),/paired Oron vault token/);
 await writeFile(join(root,'Oron','.sync-state.json'),'not JSON');await assert.rejects(syncVault(TOKEN,fetcher,root));await writeFile(join(root,'Oron','.sync-state.json'),JSON.stringify({written:null}));await assert.rejects(syncVault(TOKEN,fetcher,root),/Invalid vault sync manifest/);assert.equal(requests,0);assert.equal(await readFile(join(root,'Original.md'),'utf8'),'Private original');
});

test('unchanged exports are not uploaded as local edits on repeated synchronization',async t=>{
 const root=await fixture(t);const mock=server('Stable app export');await syncVault(TOKEN,mock.fetcher,root);await syncVault(TOKEN,mock.fetcher,root);assert.equal(mock.requests.filter(request=>request.body.files?.length).length,0);assert.equal(await readFile(join(root,'Oron',exportPath),'utf8'),'Stable app export');
});

test('changing files during staging aborts without publishing an incomplete scan',async t=>{
 const root=await fixture(t);const original=join(root,'Original.md');
 await writeFile(original,'Evidence');
 const mock=server('',(url,body)=>{
  if(url.pathname.endsWith('/stage'))return {ok:true};
 });
 const mutate=async(input,init)=>{
  const response=await mock.fetcher(input,init);
  if(String(input).endsWith('/stage'))await rename(original,join(root,'Moved.md'));
  return response;
 };
 await assert.rejects(syncVault(TOKEN,mutate,root,{sourcesOnly:true}),/changed during sync/);
 assert.ok(mock.requests.some(request=>request.path.endsWith('/abort')));
 assert.ok(!mock.requests.some(request=>request.path.endsWith('/commit')));
});

test('a replaced directory cannot publish an empty inventory for the enrolled vault',async t=>{
 const root=await fixture(t),active=join(root,'Active'),old=join(root,'Previous');
 await mkdir(active);
 const expectedIdentity=await vaultIdentity(active);
 await rename(active,old);
 await mkdir(active);
 let calls=0;
 await assert.rejects(syncVault(TOKEN,async()=>{calls++;},active,{expectedIdentity,sourcesOnly:true}),/missing or was replaced/);
 assert.equal(calls,0);
});
