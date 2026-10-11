import {readFile,readdir,mkdir,realpath,lstat,open,rename,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';

const VAULT='/Users/bedelau/Desktop/2nd Brain';
const ORIGIN='https://oron-assistant-260929.bedelau59.chatgpt.site';
const hash=text=>createHash('sha256').update(text).digest('hex');
export async function collectVaultNotes(root=VAULT){
 const base=await realpath(root),notes=[];
 async function visit(directory){
  for(const item of (await readdir(directory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
   if(item.name.startsWith('.')||item.name==='Oron'||item.name==='AGENTS.md')continue;
   const path=join(directory,item.name);
   if(item.isSymbolicLink())continue;
   if(item.isDirectory())await visit(path);
   else if(item.isFile()&&item.name.endsWith('.md')){
    const content=await readFile(path,'utf8');
    if(!content.trim())continue;
    if(content.length>60000)throw new Error('A vault note exceeds the source limit; split it before sync.');
    notes.push({title:item.name.replace(/\.md$/,''),content,reference:'vault:Desktop/2nd Brain/'+relative(base,path).split('\\').join('/')});
   }
   if(notes.length>200)throw new Error('The bridge limit is 200 notes. Select a smaller vault scope.');
  }
 }
 await visit(base);return notes;
}
export async function syncVault(token,fetcher=fetch,root=VAULT){
 if(typeof token!=='string'||!token||/[\r\n]/.test(token))throw new Error('Provide private Site service access through stdin.');
 const request=async(path,data)=>{
  const response=await fetcher(ORIGIN+'/api/service/'+path,{method:'POST',headers:{'Content-Type':'application/json','OAI-Sites-Authorization':'Bearer '+token},body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(90000)});
  const result=await response.json();if(!response.ok)throw new Error(result.error||'Vault service request failed. No local notes were overwritten.');return result;
 };
 const base=await realpath(root),stateDir=join(base,'Oron'),manifestPath=join(stateDir,'.sync-state.json');
 const within=path=>path===base||path.startsWith(base+'/');
 async function safeDirectory(path){
  if(!within(path))throw new Error('Vault path escapes the configured folder.');
  if(path===base)return;
  await safeDirectory(resolve(path,'..'));
  try{await mkdir(path,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const info=await lstat(path);
  if(info.isSymbolicLink()||!info.isDirectory()||!within(await realpath(path)))throw new Error('Vault export directories must not be symbolic links.');
 }
 async function safeRead(path){
  if(!within(path))throw new Error('Vault path escapes the configured folder.');
  await safeDirectory(resolve(path,'..'));
  let file;
  try{file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);return await file.readFile('utf8');}
  catch(error){if(error.code==='ENOENT')return undefined;throw error;}
  finally{await file?.close();}
 }
 async function safeWrite(path,content){
  await safeDirectory(resolve(path,'..'));
  try{if((await lstat(path)).isSymbolicLink())throw new Error('Vault export files must not be symbolic links.');}catch(error){if(error.code!=='ENOENT')throw error;}
  const temp=path+'.'+crypto.randomUUID()+'.tmp';let file;
  try{file=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);await file.writeFile(content);await file.close();file=undefined;await rename(temp,path);}
  finally{await file?.close();await unlink(temp).catch(()=>{});}
 }
 await safeDirectory(stateDir);
 let manifest={written:{}};
 const savedManifest=await safeRead(manifestPath);if(savedManifest){manifest=JSON.parse(savedManifest);if(!manifest||typeof manifest.written!=='object'||!manifest.written)throw new Error('Invalid vault sync manifest.');}
 const sources=await collectVaultNotes(root);let batch=[];let size=0;
 const encoded=sources.map(source=>({source,length:Buffer.byteLength(JSON.stringify(source),'utf8')}));
 if(encoded.some(item=>item.length>125000))throw new Error('A vault note exceeds the request byte limit; split it before sync.');
 for(const {source,length} of encoded){if(batch.length&&(batch.length===20||size+length>125000)){await request('vault',{sources:batch});batch=[];size=0;}batch.push(source);size+=length;}
 if(batch.length)await request('vault',{sources:batch});
 let state=await request('state',{}),edits=[];
 for(const file of state.vault.files){
  if(!/^pages\/[-\w]+\.md$/.test(file.path))throw new Error('The Site returned an invalid vault path.');
  const path=join(stateDir,file.path);let local;
  local=await safeRead(path);if(local===undefined)continue;
  const last=manifest.written[file.path];
  if(!last||hash(local)!==last){edits.push({path:file.path,content:local});}
 }
 const conflicts=[];
 // App notes and source files have distinct ownership. Only app-exported notes are sent as edits.
 let editBatch=[],editBytes=0;
 const sendEdits=async()=>{if(!editBatch.length)return;const result=await request('vault',{sources:[],files:editBatch});conflicts.push(...result.edits.conflicts);editBatch=[];editBytes=0;};
 for(const file of edits){const bytes=Buffer.byteLength(JSON.stringify(file),'utf8');if(bytes>125000)throw new Error('An app note exceeds the request byte limit; split it before sync.');if(editBatch.length&&(editBatch.length===4||editBytes+bytes>125000))await sendEdits();editBatch.push(file);editBytes+=bytes;}
 await sendEdits();
 if(edits.length)state=await request('state',{});
 await safeDirectory(stateDir);
 for(const file of state.vault.files){
  if(!/^pages\/[-\w]+\.md$/.test(file.path))throw new Error('Invalid exported vault path.');
  if(conflicts.some(conflict=>conflict.path===file.path))continue;
  const path=join(stateDir,file.path);await safeDirectory(join(stateDir,'pages'));
  const local=await safeRead(path);
  if(local!==undefined&&local!==file.content){
   const previousHash=hash(local),history=join(stateDir,'.history',previousHash+'.md');await safeDirectory(join(stateDir,'.history'));await safeWrite(history,local);
  }
  await safeWrite(path,file.content);manifest.written[file.path]=hash(file.content);
 }
 await safeWrite(manifestPath,JSON.stringify(manifest));
 return {sources:sources.length,exported:state.vault.files.length,conflicts:conflicts.length,originalVaultFilesChanged:0};
}
if(process.argv[1]&&resolve(process.argv[1])===resolve(new URL(import.meta.url).pathname)){
 if(process.argv.includes('--check'))console.log(JSON.stringify({notes:(await collectVaultNotes()).length,scope:'Desktop/2nd Brain',originalVaultFilesChanged:0}));
 else{
  // Credential is never a command argument or a saved file. Disable terminal echo for a PTY.
  if(process.stdin.isTTY){const {execFileSync}=await import('node:child_process');execFileSync('stty',['-echo'],{stdio:['inherit','ignore','ignore']});}
  console.log('Ready for private vault sync JSON on stdin (input is hidden).');
  const lines=createInterface({input:process.stdin});for await(const line of lines){try{const input=JSON.parse(line);console.log(JSON.stringify(await syncVault(input.serviceToken)));}catch{console.error('Vault sync failed. Review the private Site connection and preserved conflicts.');process.exitCode=1;}finally{lines.close();if(process.stdin.isTTY){const {execFileSync}=await import('node:child_process');execFileSync('stty',['echo'],{stdio:['inherit','ignore','ignore']});}}break;}
 }
}
