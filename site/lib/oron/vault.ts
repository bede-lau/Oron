import type {Data} from './store';
import {sanitizeMarkdown} from './wiki.ts';
import {validateRepo} from './github.ts';
import {forgottenContextGuard} from './private-context-guard.ts';
import {sourceContextGuard} from './source-context-guard.ts';
type Row={id:string;data:string;created_at:number;updated_at:number};
type Page=Data;
export type VaultFile={path:string;content:string;baseHash?:string};
export async function vaultHash(page:Page){const text=JSON.stringify([page.title,page.content,page.sourceIds||[],page.links||[]]);const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');}
export function parseVaultFile(file:VaultFile){
 if(!file||typeof file.path!=='string'||!/^pages\/[a-zA-Z0-9_-]+\.md$/.test(file.path)||typeof file.content!=='string'||file.content.length>25000)throw new TypeError('Import a bounded Markdown file from the exported pages folder.');
 const match=file.content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);if(!match)throw new TypeError('Keep the exported Oron frontmatter.');
 const meta:Page={};for(const line of match[1].split('\n')){const index=line.indexOf(':');if(index<=0)throw new TypeError('Invalid vault frontmatter.');const key=line.slice(0,index);if(!['oron_id','title','base_hash','version','source_ids','links','reviewed'].includes(key))throw new TypeError('Unknown vault metadata.');if(key in meta)throw new TypeError('Duplicate vault metadata.');try{meta[key]=JSON.parse(line.slice(index+1).trim());}catch{throw new TypeError('Vault metadata must use the exported JSON scalar syntax.');}}
 if(typeof meta.oron_id!=='string'||!meta.oron_id||meta.oron_id.length>200||typeof meta.title!=='string'||!meta.title.trim()||meta.title.length>160||(!Number.isInteger(meta.version)||meta.version<1)||typeof meta.reviewed!=='boolean'||!Array.isArray(meta.source_ids)||!meta.source_ids.every((id:unknown)=>typeof id==='string')||!Array.isArray(meta.links)||!meta.links.every((id:unknown)=>typeof id==='string')||!/^([a-f0-9]{64})$/.test(meta.base_hash))throw new TypeError('Invalid vault revision metadata.');
 const content=sanitizeMarkdown(match[2]);if(content.length>20000)throw new TypeError('Notes must be under 20,000 characters.');
 return {id:meta.oron_id,title:meta.title,content,sourceIds:meta.source_ids,links:meta.links,version:meta.version,baseHash:file.baseHash||meta.base_hash};
}
/** Import uses optimistic comparison; conflict content is retained as a separate record. */
export function vaultStore(database:D1Database){
 async function exportVault(owner:string){
  const rows=(await database.prepare("SELECT * FROM records WHERE owner=? AND kind='wiki-page' ORDER BY id").bind(owner).all<Row>()).results||[];
  const files:VaultFile[]=[];
  for(const row of rows){const page=JSON.parse(row.data);const baseHash=await vaultHash(page);const fields={oron_id:row.id,title:page.title,base_hash:baseHash,version:page.version||1,source_ids:page.sourceIds||[],links:page.links||[],reviewed:page.reviewed===true};files.push({path:'pages/'+row.id.replace(/[^a-zA-Z0-9_-]/g,'_')+'.md',baseHash,content:'---\n'+Object.entries(fields).map(([key,value])=>key+': '+JSON.stringify(value)).join('\n')+'\n---\n'+page.content});}
  return {files,exportedAt:new Date().toISOString(),scope:'wiki-pages',note:'Imported edits return to review. Source captures and profile memory are managed separately.'};
 }
 async function importVault(owner:string,files:VaultFile[]){
  if(!Array.isArray(files)||files.length>50)throw new TypeError('Import at most 50 Markdown notes at once.');
  const imported:string[]=[],conflicts:Page[]=[];
  for(const file of files){
   const incoming=parseVaultFile(file);const row=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='wiki-page' AND id=?").bind(owner,incoming.id).first<Row>();
   if(!row){conflicts.push({path:file.path,reason:'Note no longer exists. Restore it explicitly as a new note.'});continue;}
   const context=[{kind:'wiki-page',id:incoming.id}],forgotten=forgottenContextGuard(owner,context);
   const current=JSON.parse(row.data);const currentHash=await vaultHash(current);
   let reason:string|null=null;
   if(incoming.baseHash!==currentHash||incoming.version!==(current.version||1))reason='The app note changed since this export.';
   // External edits cannot forge provenance or silently grant reviewed status.
   if(JSON.stringify(incoming.sourceIds)!==JSON.stringify(current.sourceIds||[])||JSON.stringify(incoming.links)!==JSON.stringify(current.links||[]))reason='Provenance changed. Review sources in the app before importing.';
   if(!reason){const next={...current,title:incoming.title,content:incoming.content,reviewed:false,version:(current.version||1)+1,vaultImportedAt:Date.now(),sourceIds:current.sourceIds||[]};
    const sources=sourceContextGuard(owner,context,Date.now());
    const result=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='wiki-page' AND id=? AND data=? ${forgotten.sql} ${sources.sql}`).bind(JSON.stringify(next),Date.now(),owner,incoming.id,row.data,...forgotten.bindings,...sources.bindings).run();
    if(result.meta.changes){imported.push(incoming.id);continue;}reason='The app note changed during import.';
   }
   const id=crypto.randomUUID(),now=Date.now();const conflict={pageId:incoming.id,path:file.path,reason,incoming:{title:incoming.title,content:incoming.content},currentHash,baseHash:incoming.baseHash,status:'open',sourceIds:current.sourceIds||[]};
   // Conflicts contain edited private text. Recheck the context in this write
   // so a Forget after the read cannot recreate it as an orphan.
   const sources=sourceContextGuard(owner,context,Date.now());
   const inserted=await database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'vault-conflict',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='wiki-page' AND id=?) ${forgotten.sql} ${sources.sql}`)
    .bind(id,owner,JSON.stringify(conflict),now,now,owner,incoming.id,...forgotten.bindings,...sources.bindings).run();
   if(!inserted.meta.changes)throw new TypeError('The note or its private context was forgotten during import.');
   conflicts.push({...conflict,id});
  }
  return {imported,conflicts};
 }
 async function conflicts(owner:string){return ((await database.prepare("SELECT * FROM records WHERE owner=? AND kind='vault-conflict' AND json_extract(data,'$.status')='open' ORDER BY updated_at DESC LIMIT 100").bind(owner).all<Row>()).results||[]).map(r=>({...JSON.parse(r.data),id:r.id}));}
 async function resolve(owner:string,id:string,decision:'keep-current'|'import-unreviewed'|'copy'){
  if(!['keep-current','import-unreviewed','copy'].includes(decision))throw new TypeError('Choose keep-current, import-unreviewed or copy.');
  const row=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='vault-conflict' AND id=?").bind(owner,id).first<Row>();
  if(!row)throw new TypeError('Conflict not found.');const conflict=JSON.parse(row.data);if(conflict.status!=='open')throw new TypeError('Conflict already resolved.');
  const pageRow=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='wiki-page' AND id=?").bind(owner,conflict.pageId).first<Row>();
  if(!pageRow)throw new TypeError('The original note no longer exists.');const page=JSON.parse(pageRow.data);
  if(await vaultHash(page)!==conflict.currentHash)throw new TypeError('The current note changed again. Export and review a fresh conflict.');
  const context=[{kind:'wiki-page',id:conflict.pageId}],forgotten=forgottenContextGuard(owner,context);
  // Claim once before resolution; failed writes restore the open state for review.
  const claim=await database.prepare("UPDATE records SET data=json_set(data,'$.status','resolving') WHERE owner=? AND kind='vault-conflict' AND id=? AND data=?").bind(owner,id,row.data).run();if(!claim.meta.changes)throw new TypeError('Conflict resolution already in progress.');
  let pageId=conflict.pageId;
  try{
   if(decision!=='keep-current'){
    const next={...page,title:conflict.incoming.title,content:conflict.incoming.content,reviewed:false,sourceIds:page.sourceIds||[],version:decision==='copy'?1:(page.version||1)+1};
    if(decision==='copy'){pageId=crypto.randomUUID();const now=Date.now();
     // Keep an explicit parent edge so later Forget snapshots include this copy.
     const copy={...next,title:next.title+' (vault copy)',wikiIds:[...new Set([...(page.wikiIds||[]),conflict.pageId])]};
     const sources=sourceContextGuard(owner,context,Date.now());
     const inserted=await database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,'wiki-page',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='wiki-page' AND id=? AND data=?) ${forgotten.sql} ${sources.sql}`)
      .bind(pageId,owner,JSON.stringify(copy),now,now,owner,conflict.pageId,pageRow.data,...forgotten.bindings,...sources.bindings).run();
     if(!inserted.meta.changes)throw new TypeError('The note or its private context was forgotten during resolution.');}
    else{const sources=sourceContextGuard(owner,context,Date.now());const result=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='wiki-page' AND id=? AND data=? ${forgotten.sql} ${sources.sql}`).bind(JSON.stringify(next),Date.now(),owner,pageId,pageRow.data,...forgotten.bindings,...sources.bindings).run();if(!result.meta.changes)throw new TypeError('The note or its private context changed during resolution.');}
   }
   await database.prepare("UPDATE records SET data=json_set(data,'$.status','resolved','$.decision',?,'$.resolvedPageId',?,'$.resolvedAt',?),updated_at=? WHERE owner=? AND kind='vault-conflict' AND id=?").bind(decision,pageId,Date.now(),Date.now(),owner,id).run();
  }catch(error){await database.prepare("UPDATE records SET data=json_set(data,'$.status','open') WHERE owner=? AND kind='vault-conflict' AND id=?").bind(owner,id).run();throw error;}
  return {id,decision,pageId,status:'resolved'};
 }
 return {export:exportVault,import:importVault,conflicts,resolve};
}
/** Fixed GitHub API bridge. Writes require explicit supplied files and matching remote SHA. */
export class GithubVaultBridge{
 private token:string;private repository:string;private branch:string;private prefix:string;private fetcher:typeof fetch;
 constructor(token:string,repository:string,branch:string,prefix='Oron',fetcher:typeof fetch=fetch){
  this.token=token;this.repository=validateRepo(repository).fullName;this.branch=branch;this.prefix=prefix;this.fetcher=fetcher;
  if(!token||!branch||branch.length>200||!/^[-\w]+$/.test(prefix))throw new TypeError('Choose a repository, branch and one vault folder.');
 }
 private url(path:string){if(!/^(pages\/[-\w]+\.md)$/.test(path))throw new TypeError('Only exported wiki note paths may sync.');const url=new URL('https://api.github.com/repos/'+this.repository+'/contents/'+this.prefix+'/'+path);url.searchParams.set('ref',this.branch);return url;}
 private async request(url:URL,init:RequestInit={}){const response=await this.fetcher(url,{...init,headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+this.token,'X-GitHub-Api-Version':'2026-03-10','Content-Type':'application/json'},redirect:'manual',signal:AbortSignal.timeout(15000)});if(!response.ok)throw new Error('GitHub vault request failed ('+response.status+'). Existing files were preserved.');return response.json() as Promise<Page>;}
 async read(paths:string[]){if(!Array.isArray(paths)||paths.length>50)throw new TypeError('Read at most 50 selected notes.');const files=[];for(const path of paths){const data=await this.request(this.url(path));if(data.type!=='file'||data.encoding!=='base64'||data.size>25000)throw new TypeError('Expected a bounded Markdown file.');const bytes=Uint8Array.from(atob(String(data.content).replace(/\s/g,'')),ch=>ch.charCodeAt(0));files.push({path,content:new TextDecoder().decode(bytes),sha:data.sha});}return {files};}
 async write(files:(VaultFile&{sha:string})[]){if(!Array.isArray(files)||files.length>50)throw new TypeError('Write at most 50 reviewed notes.');const written=[];for(const file of files){parseVaultFile(file);if(!/^[0-9a-f]{40,64}$/.test(file.sha))throw new TypeError('Each write needs the reviewed remote blob SHA.');let binary='';for(const byte of new TextEncoder().encode(file.content))binary+=String.fromCharCode(byte);const url=this.url(file.path);url.search='';const result=await this.request(url,{method:'PUT',body:JSON.stringify({message:'Sync reviewed Oron wiki note',content:btoa(binary),sha:file.sha,branch:this.branch})});written.push({path:file.path,sha:result.content?.sha,commit:result.commit?.sha});}return {written};}
}
