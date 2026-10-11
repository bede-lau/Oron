import {conversationStore} from './conversations';
import {db,remove,get,type Data} from './store';
import {HttpError} from './auth';

/** Remove referenced private records and all declared copies, including legacy chat rows. */
export async function forgetPrivateRecord(owner:string,kind:'memory'|'wiki-page',id:string){
 if(!await get(owner,kind,id))throw new HttpError(404,'That private note was not found.');
 const database=db();
 const chats=conversationStore(database);
 
 const rows=(await database.prepare('SELECT id,kind,data FROM records WHERE owner=?').bind(owner).all<{id:string;kind:string;data:string}>()).results||[];
 const deleted=new Set<string>([id]);
 let changed=true;
 while(changed){changed=false;for(const row of rows){
  if(deleted.has(row.id)||['message','conversation','source'].includes(row.kind))continue;
  const data=JSON.parse(row.data) as Data;
  const refs=[...(Array.isArray(data.memoryIds)?data.memoryIds:[]),...(Array.isArray(data.wikiIds)?data.wikiIds:[]),...(Array.isArray(data.outcomeIds)?data.outcomeIds:[]),data.memoryId,data.pageId,data.proposalId,data.skillId,data.draftId,data.taskCaptureId].filter(Boolean);
  if(refs.some(ref=>deleted.has(ref))){deleted.add(row.id);changed=true;}
 }}
 const memoryIds=rows.filter(row=>row.kind==='memory'&&deleted.has(row.id)).map(row=>row.id),wikiIds=rows.filter(row=>row.kind==='wiki-page'&&deleted.has(row.id)).map(row=>row.id);
 // Remove referenced records before purging chat copies: atomic append guards
 // must see the missing context while a concurrent model response completes.
 await remove(owner,kind,id);
 for(const row of rows)if(deleted.has(row.id))await remove(owner,row.kind,row.id);
 const memoryMessages=await chats.forgetMemories(owner,memoryIds),wikiMessages=await chats.forgetWiki(owner,wikiIds);
 return {ok:true,deletedRecords:deleted.size,memoryMessages,wikiMessages};
}
