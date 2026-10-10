import {NotionClient,GoogleClient} from './providers';
import {googleToken} from './google';
import {GitHubClient,validateRepo} from './github';
import {get,list,put,settings,saveSettings,seal,unseal,capture,type Data} from './store';
import {HttpError} from './auth';
import {selectSyncBatch} from './sync-queue';
export async function createSource(owner:string,data:Data){
 if(['github','notion'].includes(data.provider)&&data.token){const cfg=await settings(owner);cfg[data.provider+'Token']=await seal(String(data.token),owner);await saveSettings(owner,cfg);}
 if(data.provider==='notion'){
  const raw=String(data.repo||'');const id=raw.match(/(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i)?.[0];if(!id)throw new HttpError(400,'Paste a Notion page link or page ID.');
  const source=await put(owner,'source',{provider:'notion',pageId:id,title:'Notion page',url:'',content:'',status:'syncing'});return syncSource(owner,source.id);
 }
 if(data.provider==='gmail'||data.provider==='drive'){
  const source=await put(owner,'source',{provider:data.provider,title:data.provider==='gmail'?'Recent Gmail inbox':'Recent Google Docs',url:data.provider==='gmail'?'https://mail.google.com/':'https://drive.google.com/',content:'',status:'syncing'});return syncSource(owner,source.id);
 }

 if(data.provider==='note'){
  if(typeof data.title!=='string'||!data.title.trim()||typeof data.content!=='string'||!data.content.trim())throw new HttpError(400,'Add a title and some source text.');
  if(data.content.length>60000)throw new HttpError(400,'Use a source under 60,000 characters.');
  const result=await put(owner,'source',{provider:'note',title:data.title.slice(0,160),content:data.content,status:'ready',url:'',syncMode:'manual',syncedAt:Date.now()});await capture(owner,result.id,data.content);return result;
 }
 if(data.provider==='github'){
  const repo=validateRepo(String(data.repo||''));const s=await put(owner,'source',{provider:'github',repo:repo.fullName,title:repo.fullName,status:'syncing',url:`https://github.com/${repo.fullName}`,content:''});return syncSource(owner,s.id);
 }
 throw new HttpError(400,'Choose a supported source.');
}
export async function syncSource(owner:string,id:string){
 const source=await get(owner,'source',id);if(!source)throw new HttpError(404,'Source not found.');
 if(source.provider==='note')return source;
 try{
  const config=await settings(owner);
  if(source.provider==='notion'){
   const token=await unseal(config.notionToken,owner);if(!token)throw new HttpError(409,'Add a Notion integration token and share this page with it.');
   const doc=await new NotionClient(token).readPage(source.pageId);const captureKey=await capture(owner,id,doc.content);
   const syncedAt=Date.now();return put(owner,'source',{...source,title:doc.title,url:doc.url,content:doc.content,status:'ready',error:null,syncError:null,syncedAt,syncAttemptAt:syncedAt,captureKey,partial:doc.metadata.partial,syncMode:'manual',coverage:'Page blocks; nested or long content may be partial'},id);
  }
  if(source.provider==='gmail'||source.provider==='drive'){
   const client=new GoogleClient(await googleToken(owner));let docs;
   if(source.provider==='gmail')docs=await client.listGmail('in:inbox newer_than:30d',10);
   else{const files=await client.listDrive(10);docs=[];for(const file of files.filter(x=>x.metadata.mimeType==='application/vnd.google-apps.document').slice(0,5))docs.push(await client.readDrive(String(file.metadata.fileId)));}
   const content=docs.map(d=>`## ${d.title}\n${d.url}\nUpdated: ${d.updatedAt||'unknown'}\n${d.content}`).join('\n\n').slice(0,60000);
   const captureKey=await capture(owner,id,content);
   const syncedAt=Date.now();return put(owner,'source',{...source,content,status:'ready',error:null,syncError:null,syncedAt,syncAttemptAt:syncedAt,captureKey,syncMode:'manual',coverage:source.provider==='gmail'?'Latest 10 inbox messages from 30 days':'Up to 5 Google Docs among 10 recent files',documentCount:docs.length,links:docs.map(d=>({title:d.title,url:d.url}))},id);
  }
  if(source.provider==='github'){
   const client=new GitHubClient({token:await unseal(config.githubToken,owner)});
   const doc=await client.readRepository(source.repo);
   const releases=await client.listReleases(source.repo);
   const content=[doc.content,...releases.slice(0,3).map(r=>`Release: ${r.title}\n${r.url}\n${r.content.slice(0,4000)}`)].join('\n\n');
   const captureKey=await capture(owner,id,content);
   const syncedAt=Date.now();return put(owner,'source',{...source,title:doc.title,url:doc.metadata.sourceUrl||doc.url,content,status:'ready',error:null,syncError:null,syncedAt,syncAttemptAt:syncedAt,commit:doc.metadata.commit,captureKey,syncMode:'manual',coverage:'README and latest three releases'},id);
  }
  throw new HttpError(400,'This source needs to be connected first.');
 }catch(e){const message=e instanceof Error?e.message:'Source sync failed.';const hasSnapshot=typeof source.content==='string'&&source.content.trim().length>0;await put(owner,'source',{...source,status:hasSnapshot?'stale':'error',error:message,syncError:message,syncAttemptAt:Date.now()},id);throw new HttpError(502,message);}
}

const BULK_SYNC_LIMIT=10;
const BULK_SYNC_CONCURRENCY=3;

export async function syncAllSources(owner:string,afterId?:string){
 const all=await list(owner,'source',100);
 const {batch,total,remaining,nextCursor}=selectSyncBatch(all,afterId,BULK_SYNC_LIMIT);
 const results:{id:string;title:string;ok:boolean;error?:string}[]=new Array(batch.length);
 let workerIndex=0;
 const worker=async()=>{while(true){const index=workerIndex++;if(index>=batch.length)return;const source=batch[index];try{await syncSource(owner,source.id);results[index]={id:source.id,title:source.title,ok:true};}catch(error){results[index]={id:source.id,title:source.title,ok:false,error:error instanceof Error?error.message:'Sync failed.'};}}};
 await Promise.all(Array.from({length:Math.min(BULK_SYNC_CONCURRENCY,batch.length)},worker));
 const synced=results.filter(result=>result.ok).length;
 const failed=results.length-synced;
 return {total,attempted:batch.length,synced,failed,remaining,hasMore:remaining>0,nextCursor,notes:all.filter(source=>source.provider==='note').length,results};
}
