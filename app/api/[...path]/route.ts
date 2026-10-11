import {conversationStore} from '@/lib/oron/conversations';
import {exportObsidian} from '@/lib/oron/wiki';
import {googleStart,googleCallback} from '@/lib/oron/google';
import {ownerUser,HttpError,jsonBody,constantTimeEqual} from '@/lib/oron/auth';
import {list,get,put,remove,settings,saveSettings,seal,keyGet,keySet,runtime,db,deleteCaptures} from '@/lib/oron/store';
import {ask,draftForm,compileWiki} from '@/lib/oron/agent';
import {normalizeDraft,hashDraft} from '@/lib/oron/policy';
import {createSource,syncSource,syncAllSources} from '@/lib/oron/sources';
import {checkIntegrations} from '@/lib/oron/integrations';
import {saveBot,linkBot,pollBot,registerWebhook,sendReply,drainTelegram} from '@/lib/oron/telegram';
import {deleteChatAttachments,drainChatAttachmentCleanups,fetchChatAttachment,queueChatAttachmentCleanup,saveChatAttachments} from '@/lib/oron/attachments';
import {MAX_CHAT_ATTACHMENT_TOTAL_BYTES} from '@/lib/oron/attachment-types';
function json(data:unknown,status=200){return Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});}
const MAX_CHAT_MULTIPART_BYTES=MAX_CHAT_ATTACHMENT_TOTAL_BYTES+256*1024;
async function multipartBody(request:Request){
 const maxMegabytes=MAX_CHAT_ATTACHMENT_TOTAL_BYTES/1024/1024;
 const declared=Number(request.headers.get('content-length'));if(Number.isFinite(declared)&&declared>MAX_CHAT_MULTIPART_BYTES)throw new HttpError(413,`Attachments together must be ${maxMegabytes} MB or smaller.`);
 if(!request.body)throw new HttpError(400,'The attachment upload could not be read.');
 const reader=request.body.getReader();let size=0;
 const limited=new ReadableStream<Uint8Array>({
  async pull(controller){const next=await reader.read();if(next.done){controller.close();return;}size+=next.value.byteLength;if(size>MAX_CHAT_MULTIPART_BYTES){await reader.cancel();controller.error(new Error('Attachment payload too large.'));return;}controller.enqueue(next.value);},
  cancel(reason){return reader.cancel(reason);},
 });
 try{return await new Request(request.url,{method:'POST',headers:request.headers,body:limited}).formData();}catch(error){if(size>MAX_CHAT_MULTIPART_BYTES)throw new HttpError(413,`Attachments together must be ${maxMegabytes} MB or smaller.`);throw error;}
}
async function handle(request:Request){
 try{
  const path=new URL(request.url).pathname.replace(/^\/api\//,'').split('/');const method=request.method;
  if(path.join('/')==='telegram/webhook')return json({error:'Webhook handler not available.'},503);
  if(path[0]==='automation'&&method==='POST'){
   if(!constantTimeEqual(request.headers.get('Authorization')||'',`Bearer ${runtime().AUTOMATION_SECRET||'unset'}`)||!runtime().AUTOMATION_SECRET)throw new HttpError(401,'Unauthorized');
   const owner=await keyGet('owner');if(!owner)throw new HttpError(409,'Open the web app once to link the owner.');
   if(path[1]==='drain')return json(await drainTelegram());
   if(path[1]==='poll')return json(await pollBot(owner));
   if(path[1]==='sync'){
    const cursor=await keyGet('automation-sync-cursor:'+owner);
    const result=await syncAllSources(owner,cursor||undefined);
    await keySet('automation-sync-cursor:'+owner,result.hasMore?result.nextCursor||'':'');
    return json(result);
   }
   if(path[1]==='brief'){
    const runId=request.headers.get('Idempotency-Key');if(!runId||!/^[A-Za-z0-9_-]{8,100}$/.test(runId))throw new HttpError(400,'Include a unique Idempotency-Key for the scheduled brief.');
    const claim=await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('brief-run:'+runId,'started',Date.now()).run();if(!claim.meta.changes)return json({ok:true,duplicate:true});
    const result=await ask(owner,'Give me my morning brief from saved sources: priorities, upcoming items and outstanding decisions.');await sendReply(owner,result.reply);return json({ok:true});}
   throw new HttpError(404,'Not found.');
  }
  const user=await ownerUser(request,path[0]==='chat'&&method==='POST');const owner=user.userId;
  if(path[0]==='google'){
   if(path[1]==='start'&&method==='POST')return json(await googleStart(owner,new URL(request.url).origin));
   if(path[1]==='callback'&&method==='GET'){await googleCallback(owner,new URL(request.url));return Response.redirect(new URL('/?connected=google',request.url));}
  }
  if(path[0]==='state'&&method==='GET'){
   try{await drainChatAttachmentCleanups(owner);}catch{console.error('Attachment cleanup retry failed');}
   const chats=conversationStore(db());
   const history=await chats.list(owner);
   const active=history.conversations[0];
   const thread=active?await chats.messages(owner,active.id):null;
   const [memories,sources,drafts,s]=await Promise.all([list(owner,'memory'),list(owner,'source'),list(owner,'draft'),settings(owner)]);
   return json({user:{name:user.fullName||user.email.split('@')[0]},conversations:history.conversations,conversationCursor:history.nextCursor,activeConversationId:active?.id||null,messages:thread?.messages||[],olderCursor:thread?.olderCursor||null,memories,sources:sources.map(({content,captureKey,...rest})=>rest),drafts,settings:{telegramLinked:!!s.telegramChatId,telegramUsername:s.telegramUsername,hasTelegramToken:!!s.telegramToken,hasGithubToken:!!s.githubToken,hasNotionToken:!!s.notionToken,googleConnected:!!s.googleAccessToken,googleConfigured:!!(runtime().GOOGLE_CLIENT_ID||s.googleClientId)&&!!(runtime().GOOGLE_CLIENT_SECRET||s.googleClientSecret),models:{fast:runtime().OPENAI_MODEL_FAST||'gpt-6-luna',default:runtime().OPENAI_MODEL_DEFAULT||'gpt-6-sol'},briefTime:s.briefTime||'08:00',telegramMode:runtime().SITE_OWNER_PRIVATE==='true'?'private-polling':'webhook'},status:{openai:!!runtime().OPENAI_API_KEY}});
  }
  if(path[0]==='wiki'){
   if(path[1]==='export'&&method==='GET'){const [memories,sources,pages]=await Promise.all([list(owner,'memory'),list(owner,'source'),list(owner,'wiki-page')]);return json({files:exportObsidian({memories:memories.map(m=>({id:m.id,title:m.title,content:m.content})),sources:sources.map(s=>({id:s.id,title:s.title,url:s.url||'',content:s.content||'',updatedAt:new Date(s.updatedAt).toISOString()})),pages:pages.map(p=>({id:p.id,title:p.title,content:p.content,sourceIds:p.sourceIds||[],links:p.links||[],reviewed:p.reviewed===true}))})});}
   if(path[1]==='compile'&&method==='POST')return json(await compileWiki(owner));
   if(path[1]&&method==='DELETE')await remove(owner,'wiki-page',path[1]);
   if(path[1]&&method==='POST'){const old=await get(owner,'wiki-page',path[1]);if(!old)throw new HttpError(404,'Note not found.');const b=await jsonBody(request);if(typeof b.title!=='string'||typeof b.content!=='string'||!b.title.trim()||!b.content.trim()||b.content.length>20000)throw new HttpError(400,'Add a title and a note under 20,000 characters.');await put(owner,'wiki-page',{...old,title:b.title.slice(0,160),content:b.content,reviewed:true,version:(old.version||1)+1},old.id);}
   return json({pages:await list(owner,'wiki-page')});
  }
  if(path[0]==='conversations'){
   const chats=conversationStore(db());
   if(method==='GET'&&!path[1])return json(await chats.list(owner,new URL(request.url).searchParams.get('cursor')));
   if(method==='POST'&&!path[1])return json(await chats.create(owner),201);
   if(method==='GET'&&path[1]){const thread=await chats.messages(owner,decodeURIComponent(path[1]),new URL(request.url).searchParams.get('before'));if(!thread)throw new HttpError(404,'Conversation not found.');return json(thread);}
   if(method==='DELETE'&&path[1]){if(!await chats.remove(owner,decodeURIComponent(path[1])))throw new HttpError(404,'Conversation not found.');return json({ok:true});}
  }
  if(path[0]==='attachments'&&method==='GET'&&path[1]){
   const found=await conversationStore(db()).attachment(owner,decodeURIComponent(path[1]));
   if(!found)throw new HttpError(404,'Attachment not found.');
   return fetchChatAttachment(owner,found.conversationId,found.attachment);
  }
  if(path[0]==='chat'&&method==='POST'){
   const multipart=request.headers.get('content-type')?.includes('multipart/form-data');
   const body:Record<string,unknown>={};let files:File[]=[];
   if(multipart){
    const form=await multipartBody(request);body.message=form.get('message');body.conversationId=form.get('conversationId');body.web=form.get('web')==='true';
    const rawSourceIds=form.get('sourceIds');if(typeof rawSourceIds==='string')try{body.sourceIds=JSON.parse(rawSourceIds);}catch{throw new HttpError(400,'Choose valid sources.');}
    files=form.getAll('files').filter((item):item is File=>item instanceof File);
   }else Object.assign(body,await jsonBody(request));
   const conversationId=body.conversationId;
   if(typeof conversationId!=='string'||!conversationId||conversationId.length>200)throw new HttpError(400,'Choose a conversation before sending.');
   const message=typeof body.message==='string'?body.message:'';
   let attachments:Awaited<ReturnType<typeof saveChatAttachments>>=[];
   try{
    attachments=await saveChatAttachments(owner,conversationId,files);
    const result=await ask(owner,message,body.web===true,Array.isArray(body.sourceIds)?body.sourceIds:undefined,conversationId,attachments);
    return json({...result,attachments:attachments.map(({bytes,...attachment})=>attachment)});
   }catch(error){
    try{await deleteChatAttachments(owner,attachments,conversationId);}catch{try{await queueChatAttachmentCleanup(owner,conversationId,attachments.map(attachment=>attachment.id));}catch{console.error('Chat attachment cleanup failed');}}
    throw error;
   }
  }
  if(path[0]==='brief'&&method==='POST')return json(await ask(owner,'Give me my morning brief from saved sources. Prioritize time-sensitive items, useful updates and decisions. Tell me which sources are missing or stale.'));
  if(path[0]==='memory'){
   if(method==='POST'){
    const b=await jsonBody(request);if(typeof b.title!=='string'||!b.title.trim()||typeof b.content!=='string'||!b.content.trim()||b.content.length>20000)throw new HttpError(400,'Add a title and a note under 20,000 characters.');
    if(b.id&&!await get(owner,'memory',b.id))throw new HttpError(404,'Memory not found.');
    const previous=b.id?await get(owner,'memory',b.id):null;
    if(previous)await put(owner,'memory-version',{memoryId:b.id,title:previous.title,content:previous.content});
    return json(await put(owner,'memory',{title:b.title.slice(0,160),content:b.content,origin:'user',reviewed:true},b.id));
   }
   if(method==='DELETE'&&path[1]){await remove(owner,'memory',path[1]);const versions=await list(owner,'memory-version');for(const v of versions.filter(x=>x.memoryId===path[1]))await remove(owner,'memory-version',v.id);return json({ok:true});}
  }
  if(path[0]==='sources'){
   if(method==='POST'&&!path[1])return json(await createSource(owner,await jsonBody(request)));
   if(method==='POST'&&path[1]==='sync-all'){
    const body=await jsonBody(request);if(!body||typeof body!=='object'||Array.isArray(body))throw new HttpError(400,'Invalid source sync request.');if(body.cursor!==undefined&&(typeof body.cursor!=='string'||body.cursor.length>200))throw new HttpError(400,'Invalid source sync cursor.');
    return json(await syncAllSources(owner,body.cursor));
   }
   if(method==='POST'&&path[2]==='sync')return json(await syncSource(owner,path[1]));
   if(method==='DELETE'&&path[1]){await deleteCaptures(owner,path[1]);await remove(owner,'source',path[1]);return json({ok:true});}
  }
  if(path[0]==='integrations'&&path[1]==='check'&&method==='POST')return json(await checkIntegrations(owner));
  if(path[0]==='settings'&&method==='POST'){
   const b=await jsonBody(request);const s=await settings(owner);
   for(const k of ['githubToken','notionToken','googleClientSecret'])if(typeof b[k]==='string'&&b[k]){if(b[k].length>5000)throw new HttpError(400,'That token is too long.');s[k]=await seal(b[k],owner);}
   if(typeof b.googleClientId==='string'&&b.googleClientId)s.googleClientId=b.googleClientId.slice(0,300);
   if(b.briefTime!==undefined){if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(b.briefTime))throw new HttpError(400,'Choose a valid time.');s.briefTime=b.briefTime;}
   await saveSettings(owner,s);if(b.telegramToken)await saveBot(owner,b.telegramToken);return json({ok:true});
  }
  if(path[0]==='telegram'&&method==='POST'){
   if(path[1]==='link')return json(await linkBot(owner));
   if(path[1]==='poll')return json(await pollBot(owner));
   if(path[1]==='webhook-register')return json(await registerWebhook(owner));
  }
  if(path[0]==='export'&&method==='GET'){
   const memories=await list(owner,'memory');const sources=await list(owner,'source');
   const md=`# Oron knowledge\n\nExported ${new Date().toISOString()}\n\n`+memories.map(m=>`## ${m.title}\n\n${m.content}\n`).join('\n')+'\n## Sources\n\n'+sources.map(s=>`### ${s.title}\n\n${s.url||''}\n\nCaptured ${new Date(s.updatedAt).toISOString()}\n\n${s.content||''}\n`).join('\n');
   return new Response(md,{headers:{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':'attachment; filename="Oron.md"','Cache-Control':'no-store'}});
  }
  if(path[0]==='drafts'){
   if(path[1]==='suggest'&&method==='POST'){
    const b=await jsonBody(request);let url:URL;try{url=new URL(b.url);}catch{throw new HttpError(400,'Enter the form URL.');}
    // Validate destination without fetching arbitrary app-side URLs.
    normalizeDraft({title:'Form',url:url.href,fields:[{label:'Name',value:''}]});
    const labels=Array.isArray(b.labels)?b.labels.filter((x:unknown)=>typeof x==='string').slice(0,20).map((x:string)=>x.slice(0,120)):[];
    const result=await draftForm(owner,url.href,labels);
    if(!result.fields?.length)throw new HttpError(422,'The form fields are not visible. Paste the field labels to prepare your answers.');
    const draft=normalizeDraft({title:result.title,url:url.href,fields:result.fields});
    return json(await put(owner,'draft',{...draft,status:'draft',notes:result.notes,origin:'assistant'}));
   }
   if(method==='DELETE'&&path[1]){await remove(owner,'draft',path[1]);return json({ok:true});}
   if(method==='POST'){
    const b=await jsonBody(request);
    if(path[2]==='approve'){
     const d=await get(owner,'draft',path[1]);if(!d)throw new HttpError(404,'Draft not found.');
     const validated=normalizeDraft({title:d.title,url:d.url,fields:b.fields});const contentHash=await hashDraft(validated);return json(await put(owner,'draft',{...d,...validated,status:'ready_to_use',contentHash,reviewedAt:Date.now()},d.id));
    }
    let url:URL;try{url=new URL(b.url);}catch{throw new HttpError(400,'Enter the form’s full URL.');}
    if(url.protocol!=='https:'||url.username||url.password)throw new HttpError(400,'Use an HTTPS form link.');
    if(typeof b.title!=='string'||!b.title.trim())throw new HttpError(400,'Give the draft a title.');
    const draft=normalizeDraft({title:b.title,url:url.href,fields:b.fields});return json(await put(owner,'draft',{...draft,status:'draft'}));
   }
  }
  if(path[0]==='history'&&method==='DELETE'){throw new HttpError(400,'Choose a conversation from History to delete it.');}
  throw new HttpError(404,'That page was not found.');
 }catch(error){
  if(error instanceof HttpError)return json({error:error.message},error.status);
  if(error instanceof TypeError)return json({error:error.message},400);
  console.error('Oron request failed',error instanceof Error?error.name:'unknown');return json({error:'Something went wrong. Please try again.'},500);
 }
}
export const GET=handle;export const POST=handle;export const DELETE=handle;
