import {readdir,mkdir,realpath,lstat,open,rename,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import {execFileSync} from 'node:child_process';

export const VAULT=join(homedir(),'Desktop','2nd Brain');
const ORIGIN='https://oron-assistant-260929.bedelau59.chatgpt.site';
const hash=text=>createHash('sha256').update(text).digest('hex');
export async function vaultIdentity(root=VAULT){
 const info=await lstat(root);
 if(info.isSymbolicLink()||!info.isDirectory())throw new Error('The configured vault must be an ordinary directory.');
 return `${info.dev}:${info.ino}`;
}
export async function collectVaultNotes(root=VAULT){
 const identity=await vaultIdentity(root),base=await realpath(root),notes=[];
 async function visit(directory){
  if(await realpath(directory)!==directory)throw new Error('A vault folder was moved during the scan.');
  for(const item of (await readdir(directory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
   if(item.name.startsWith('.')||item.name==='Oron'||item.name==='AGENTS.md')continue;
   const path=join(directory,item.name);
   if(item.isSymbolicLink())continue;
   if(item.isDirectory())await visit(path);
   else if(item.isFile()&&item.name.endsWith('.md')){
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    let content;
    try{
     const before=await file.stat();
     if(!before.isFile()||before.size>240000)throw new Error('A vault note exceeds the source limit; split it before sync.');
     content=await file.readFile('utf8');
     const after=await lstat(path);
     if(await realpath(path)!==path||before.ino!==after.ino||before.dev!==after.dev||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)
      throw new Error('A vault note changed during the scan.');
    }finally{await file.close();}
    if(!content.trim())continue;
    if(content.length>60000)throw new Error('A vault note exceeds the source limit; split it before sync.');
    const reference='vault:Desktop/2nd Brain/'+relative(base,path);
    const title=item.name.slice(0,-3).slice(0,160);
    if(reference.length>1024||/[\\:\x00-\x1f]/.test(relative(base,path))||!title.trim())throw new Error('A vault note has an unsupported path.');
    notes.push({title,content,reference});
   }
   if(notes.length>200)throw new Error('The bridge limit is 200 notes. Select a smaller vault scope.');
  }
 }
 await visit(base);
 if(await vaultIdentity(root)!==identity)throw new Error('The configured vault changed during the scan.');
 return notes;
}
const inventoryDigest=notes=>hash(JSON.stringify(notes.map(({reference,title,content})=>[reference,hash(JSON.stringify([title,content]))])
 .sort(([a],[b])=>a<b?-1:a>b?1:0)));
export const MAX_SERVICE_TOKEN_BYTES=8192;
export function validServiceToken(value){
 return typeof value==='string'&&value.length<=MAX_SERVICE_TOKEN_BYTES&&/^[\x21-\x7e]+$/.test(value);
}

export async function readHiddenVaultInput(prompt){
 const terminal=process.stdin.isTTY
  ?execFileSync('stty',['-g'],{stdio:['inherit','pipe','ignore'],encoding:'utf8'}).trim()
  :null;
 const lines=createInterface({input:process.stdin,terminal:false});
 const stop=()=>lines.close();
 process.once('SIGINT',stop);
 process.once('SIGTERM',stop);
 try{
  if(terminal)execFileSync('stty',['-echo'],{stdio:['inherit','ignore','ignore']});
  console.log(prompt);
  for await(const line of lines)return line;
  throw new Error('No credential was read from stdin.');
 }finally{
  process.removeListener('SIGINT',stop);
  process.removeListener('SIGTERM',stop);
  lines.close();
  if(terminal)execFileSync('stty',[terminal],{stdio:['inherit','ignore','ignore']});
 }
}

export async function syncVault(token,fetcher=fetch,root=VAULT,{expectedIdentity,sourcesOnly=false,serviceToken}={}){
 if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))throw new Error('Provide the paired Oron vault token through stdin.');
 if(!validServiceToken(serviceToken))throw new Error('Provide the private Sites service token through stdin.');
 const request=async(path,data)=>{
  const response=await fetcher(ORIGIN+'/api/service/'+path,{method:'POST',headers:{
   'Content-Type':'application/json',
   'OAI-Sites-Authorization':'Bearer '+serviceToken,
   'X-Oron-Vault-Token':token,
  },body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(90000)});
  const result=await response.json();if(!response.ok)throw new Error(result.error||'Vault service request failed. No local notes were overwritten.');return result;
 };
 const rootIdentity=await vaultIdentity(root);
 if(expectedIdentity!==undefined&&expectedIdentity!==rootIdentity)throw new Error('The enrolled vault is missing or was replaced.');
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
 let manifest={written:{}};
 if(!sourcesOnly){
  await safeDirectory(stateDir);
  const savedManifest=await safeRead(manifestPath);if(savedManifest){manifest=JSON.parse(savedManifest);if(!manifest||!manifest.written||typeof manifest.written!=='object'||Array.isArray(manifest.written))throw new Error('Invalid vault sync manifest.');}
 }
 const sources=await collectVaultNotes(root);
 const encoded=sources.map(source=>({source,length:Buffer.byteLength(JSON.stringify(source),'utf8')}));
 if(encoded.some(item=>item.length>125000))throw new Error('A vault note exceeds the request byte limit; split it before sync.');
 const digest=inventoryDigest(sources);
 const scan=await request('vault/begin',{digest,count:sources.length});
 if(scan.status==='staging'&&typeof scan.scanId==='string'){
  const scanId=scan.scanId;
  try{
   let batch=[],size=0;
   for(const {source,length} of encoded){
    if(batch.length&&(batch.length===20||size+length>125000)){await request('vault/stage',{scanId,sources:batch});batch=[];size=0;}
    batch.push(source);size+=length;
   }
   if(batch.length)await request('vault/stage',{scanId,sources:batch});
   if(await vaultIdentity(root)!==rootIdentity||inventoryDigest(await collectVaultNotes(root))!==digest)
    throw new Error('The vault changed during sync. Its previous snapshot is still current.');
   const receipt=await request('vault/commit',{scanId});
   if(receipt.status!=='current'||receipt.count!==sources.length)throw new Error('The vault snapshot could not be verified.');
  }catch(error){
   await request('vault/abort',{scanId}).catch(()=>{});
   throw error;
  }
 }else if(scan.status!=='unchanged'||scan.count!==sources.length)throw new Error('The Site did not accept the vault snapshot protocol.');
 let remaining=true;
 for(let batch=0;remaining&&batch<50;batch++){
  const cleanup=await request('vault/cleanup',{});
  if(typeof cleanup.remaining!=='boolean')throw new Error('The Site did not confirm vault cleanup progress.');
  remaining=cleanup.remaining;
 }
 if(remaining)throw new Error('Vault cleanup will resume on the next sync.');
 if(sourcesOnly)return {sources:sources.length,originalVaultFilesChanged:0};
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
  if(local!==file.content)await safeWrite(path,file.content);
  manifest.written[file.path]=hash(file.content);
 }
 await safeWrite(manifestPath,JSON.stringify(manifest));
 return {sources:sources.length,exported:state.vault.files.length,conflicts:conflicts.length,originalVaultFilesChanged:0};
}
if(process.argv[1]&&resolve(process.argv[1])===resolve(new URL(import.meta.url).pathname)){
 if(process.argv.includes('--check'))console.log(JSON.stringify({notes:(await collectVaultNotes()).length,scope:'Desktop/2nd Brain',originalVaultFilesChanged:0}));
 else{
  try{
   const input=JSON.parse(await readHiddenVaultInput('Enter private JSON with serviceToken and vaultToken. Input is hidden.'));
   if(!validServiceToken(input?.serviceToken)){
    console.error('Provide the private Sites service token in the serviceToken field.');
    process.exitCode=1;
   }else{
    console.log(JSON.stringify(await syncVault(input.vaultToken,fetch,VAULT,{serviceToken:input.serviceToken})));
   }
  }catch{
   console.error('Vault sync failed. Check the private Sites service token, Mac pairing, and preserved conflicts.');
   process.exitCode=1;
  }
 }
}
