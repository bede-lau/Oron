import {env} from 'cloudflare:workers';
import {exportJWK,generateKeyPair,SignJWT} from 'jose';
import {studentFixture} from './student-workspace-fixture.ts';

export const api='/api/student-workspace/google-calendar',eventApi='/api/student-workspace/google-event';
export const contactsApi='/api/student-workspace/contacts';
const contactsClient='550011-contacts.apps.googleusercontent.com',contactsScope='openid https://www.googleapis.com/auth/contacts.readonly';
export const mailApi='/api/student-workspace/gmail';
const mailClient='661144-mail.apps.googleusercontent.com',mailScope='openid https://www.googleapis.com/auth/gmail.metadata';
export const contentApi='/api/student-workspace/gmail-content';
const contentClient='662244-content.apps.googleusercontent.com',contentScope='openid https://www.googleapis.com/auth/gmail.readonly';
export const gmailLabelApi='/api/student-workspace/gmail-label';
const gmailLabelClient='664455-label.apps.googleusercontent.com',gmailLabelScope='openid https://www.googleapis.com/auth/gmail.modify';
const writer='881133-once.apps.googleusercontent.com',writeScope='openid https://www.googleapis.com/auth/calendar.events.owned';
const client='771122-oron.apps.googleusercontent.com',scope='openid https://www.googleapis.com/auth/calendar.events.owned.readonly';
const {privateKey,publicKey}=await generateKeyPair('RS256'),jwk=await exportJWK(publicKey);
const badKeys=await generateKeyPair('RS256');
export type GoogleOptions={scope?:string;refreshScope?:string;nonce?:string;audience?:string;issuer?:string;expired?:boolean;badSignature?:boolean;accessSub?:string;refreshSub?:string;short?:boolean};
export function googleFixture(origin='http://localhost'){
 const f=studentFixture(origin),config=env as unknown as Record<string,unknown>,previous=globalThis.fetch;
 Object.assign(config,{STUDENT_GOOGLE_CALENDAR_PARTICIPANTS:'["student-a","student-b"]',STUDENT_GOOGLE_CLIENT_ID:client,STUDENT_GOOGLE_PROJECT_NUMBER:'771122',OWNER_GOOGLE_PROJECT_NUMBER:'991133',STUDENT_GOOGLE_CLIENT_SECRET:'fixture-student-secret',SITE_ORIGIN:origin});
 const calls:{path:string;token:string}[]=[],codes=new Map<string,{sub:string;nonce:string;challenge:string;write:boolean;mail:boolean;contacts:boolean;content:boolean;gmailLabel:boolean;options:GoogleOptions}>();
 const access=new Map<string,{sub:string;options:GoogleOptions;write?:boolean;mail?:boolean;contacts?:boolean;content?:boolean;gmailLabel?:boolean}>(),refresh=new Map<string,{sub:string;options:GoogleOptions;contacts?:boolean;content?:boolean}>();
 const providerEvents=new Map<string,Record<string,unknown>>(),inserts:{sub:string;body:Record<string,unknown>}[]=[],moves:{sub:string;id:string;body:Record<string,unknown>}[]=[],deletes:{sub:string;id:string}[]=[];
 const labelWrites:{sub:string;id:string;body:Record<string,unknown>}[]=[],labelReadCalls:{sub:string;path:string}[]=[];
 const labelFixture:{labels:{id:string;name:string;type:string}[];lostAck:boolean;noApply:boolean;delayReadback:boolean;redirectRead:boolean;denyWrite:boolean;renameCoursework:boolean;archiveMessage:boolean}={
  labels:[{id:'Label_1042',name:'Coursework',type:'user'}],lostAck:false,noApply:false,delayReadback:false,redirectRead:false,denyWrite:false,renameCoursework:false,archiveMessage:false,
 };
 const appliedMessageLabels=new Map<string,Set<string>>();
 let failInsert=false,hideRead=false,refusal=false,duplicate=false,redirectInsert=false,redirectRead=false,failMove=false,refuseMove=false,refuseDelete=false;let beforeExactRead:(()=>Promise<void>)|undefined;
 function enableWrites(){
  Object.assign(config,{STUDENT_GOOGLE_EVENT_PARTICIPANTS:'["student-a","student-b"]',STUDENT_GOOGLE_WRITE_PROJECT_NUMBER:'881133',STUDENT_GOOGLE_WRITE_CLIENT_ID:writer,STUDENT_GOOGLE_WRITE_CLIENT_SECRET:'fixture-write-secret'});
 }
 function enableGmailLabelWrite(){
  Object.assign(config,{STUDENT_GMAIL_LABEL_WRITE_PARTICIPANTS:'["student-a","student-b"]',STUDENT_GMAIL_LABEL_WRITE_PROJECT_NUMBER:'664455',STUDENT_GMAIL_LABEL_WRITE_CLIENT_ID:gmailLabelClient,STUDENT_GMAIL_LABEL_WRITE_CLIENT_SECRET:'fixture-gmail-label-secret'});
 }
 const enableContacts=()=>Object.assign(config,{STUDENT_CONTACTS_PARTICIPANTS:'["student-a","student-b"]',STUDENT_CONTACTS_PROJECT_NUMBER:'550011',STUDENT_CONTACTS_CLIENT_ID:contactsClient,STUDENT_CONTACTS_CLIENT_SECRET:'fixture-contacts-secret'});
 let peopleResponse:((url:URL,sub:string)=>Response|Promise<Response>)|undefined;
 let peopleGetResponse:((url:URL,sub:string)=>Response|Promise<Response>)|undefined;
 const peopleGetCalls:{url:URL;sub:string}[]=[];
 const mailCalls:string[]=[];let onInbox:(()=>Promise<void>)|undefined;
 function enableMail(){Object.assign(config,{STUDENT_GMAIL_PARTICIPANTS:'["student-a","student-b"]',STUDENT_GMAIL_PROJECT_NUMBER:'661144',STUDENT_GMAIL_CLIENT_ID:mailClient,STUDENT_GMAIL_CLIENT_SECRET:'fixture-mail-secret'});}
 const contentCalls:string[]=[],searchCalls:string[]=[];
 let onContentRead:((url:URL,sub:string)=>Response|void|Promise<Response|void>)|undefined;
 let onInboxSearch:((url:URL,sub:string)=>Response|void|Promise<Response|void>)|undefined;
 function enableContent(){Object.assign(config,{STUDENT_GMAIL_CONTENT_PARTICIPANTS:'["student-a","student-b"]',STUDENT_GMAIL_CONTENT_PROJECT_NUMBER:'662244',STUDENT_GMAIL_CONTENT_CLIENT_ID:contentClient,STUDENT_GMAIL_CONTENT_CLIENT_SECRET:'fixture-content-secret'});}
 let onEvents:(()=>Promise<void>)|undefined,onRefresh:(()=>Promise<void>)|undefined;
 globalThis.fetch=async (input,init)=>{
  const url=new URL(input instanceof Request?input.url:input.toString());
  const token=(new Headers(init?.headers)).get('Authorization')?.replace('Bearer ','')??'';
  calls.push({path:url.hostname+url.pathname,token});
  if(url.hostname==='www.googleapis.com'&&url.pathname==='/oauth2/v3/certs')return Response.json({keys:[{...jwk,kid:'test-key',alg:'RS256',use:'sig'}]});
  if(url.href==='https://oauth2.googleapis.com/token'){
   const body=new URLSearchParams(String(init?.body));
   const write=body.get('client_id')===writer,mail=body.get('client_id')===mailClient,contacts=body.get('client_id')===contactsClient,content=body.get('client_id')===contentClient,gmailLabel=body.get('client_id')===gmailLabelClient;
   if((!write&&!mail&&!contacts&&!content&&!gmailLabel&&body.get('client_id')!==client)||body.get('client_secret')!==(content?'fixture-content-secret':contacts?'fixture-contacts-secret':mail?'fixture-mail-secret':write?'fixture-write-secret':gmailLabel?'fixture-gmail-label-secret':'fixture-student-secret'))return Response.json({error:'invalid_client'},{status:400});
   if(body.get('grant_type')==='refresh_token'){
    const flow=refresh.get(body.get('refresh_token')??'');if(!flow||!!flow.contacts!==contacts||!!flow.content!==content||gmailLabel)return Response.json({error:'invalid_grant'},{status:400});
    await onRefresh?.();
    const key='renewed-'+crypto.randomUUID();access.set(key,{...flow,sub:flow.options.refreshSub??flow.sub});
    return Response.json({token_type:'Bearer',access_token:key,expires_in:3600,...(flow.options.refreshScope?{scope:flow.options.refreshScope}:{})});
   }
   const c=codes.get(body.get('code')??'');if(!c||c.write!==write||c.mail!==mail||c.contacts!==contacts||c.content!==content||c.gmailLabel!==gmailLabel)return Response.json({error:'invalid_grant'},{status:400});
   const verifier=body.get('code_verifier')??'';
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
   if(Buffer.from(digest).toString('base64url')!==c.challenge||body.get('redirect_uri')!==origin+(gmailLabel?gmailLabelApi:content?contentApi:contacts?contactsApi:mail?mailApi:write?eventApi:api)+'/callback')return Response.json({error:'invalid_grant'},{status:400});
   const now=Math.floor(Date.now()/1000),o=c.options;
   const id=await new SignJWT({nonce:o.nonce??c.nonce}).setProtectedHeader({alg:'RS256',kid:'test-key'}).setIssuer(o.issuer??'https://accounts.google.com').setAudience(o.audience??(gmailLabel?gmailLabelClient:content?contentClient:contacts?contactsClient:mail?mailClient:write?writer:client)).setSubject(c.sub).setIssuedAt(now).setExpirationTime(now+(o.expired?-60:300)).sign(o.badSignature?badKeys.privateKey:privateKey);
   const a='fixture-access-'+crypto.randomUUID(),r='fixture-refresh-'+crypto.randomUUID();
   access.set(a,c);refresh.set(r,c);
   return Response.json({token_type:'Bearer',access_token:a,...(write||gmailLabel?{}:{refresh_token:r}),id_token:id,scope:o.scope??(gmailLabel?gmailLabelScope:content?contentScope:contacts?contactsScope:mail?mailScope:write?writeScope:scope),expires_in:o.short?1:3600});
  }
  const who=access.get(token);
  if(url.href==='https://openidconnect.googleapis.com/v1/userinfo'&&who)return Response.json({sub:who.options.accessSub??who.sub});
  if(url.hostname==='people.googleapis.com'){
   if(!who?.contacts||init?.method!=='GET')throw new Error('Unexpected People request');
   if(url.pathname==='/v1/people:searchContacts'&&peopleResponse)return peopleResponse(url,who.sub);
   if(/^\/v1\/people\/[a-zA-Z0-9_-]{1,128}$/.test(url.pathname)&&peopleGetResponse){peopleGetCalls.push({url,sub:who.sub});return peopleGetResponse(url,who.sub);}
   throw new Error('Unexpected People request');
  }
  if(url.hostname==='gmail.googleapis.com'){
   if(who?.gmailLabel){
    if(init?.method==='POST'&&/^\/gmail\/v1\/users\/me\/messages\/[a-zA-Z0-9_-]{1,128}\/modify$/.test(url.pathname)){
     const id=url.pathname.split('/').at(-2)!,body=JSON.parse(String(init.body)) as Record<string,unknown>,requested=Array.isArray(body.addLabelIds)?body.addLabelIds:[];
     if(Object.keys(body).some(key=>key!=='addLabelIds')||requested.length!==1||typeof requested[0]!=='string')throw new Error('Unexpected Gmail label modification');
     const labelId=requested[0];if(!labelFixture.labels.some(label=>label.id===labelId&&label.type==='user'))throw new Error('Unexpected Gmail label modification');
     labelWrites.push({sub:who.sub,id,body});
     if(labelFixture.denyWrite)return Response.json({error:{code:403}},{status:403});
     const key=who.sub+'/'+id,current=appliedMessageLabels.get(key)??new Set<string>();
     if(current.has(labelId))return Response.json({error:{code:409}},{status:409});
     if(!labelFixture.noApply){current.add(labelId);appliedMessageLabels.set(key,current);}
     if(labelFixture.lostAck)return new Response(null,{status:502});
     return Response.json({id,labelIds:['INBOX',...current]});
    }
    if(init?.method&&init.method!=='GET')throw new Error('Label write credential used for an unsupported operation');
   }
   if(!(who?.mail||who?.content)||init?.method&&init.method!=='GET')throw new Error('Unexpected Inbox credential or method');
   const base='/gmail/v1/users/me/messages',q=url.searchParams;
   if(who.content){
    if(url.pathname===base){
     if(!q.get('q')||q.get('labelIds')!=='INBOX'||q.get('includeSpamTrash')!=='false'||Number(q.get('maxResults'))<1||Number(q.get('maxResults'))>25)throw new Error('Unexpected Inbox search request');
     searchCalls.push(url.href);
     const override=await onInboxSearch?.(url,who.sub);if(override)return override;
     const page=q.get('pageToken');
     if(page==='second-search-page')return Response.json({messages:[{id:'m21'},{id:'m20'}]});
     if(page!==null)throw new Error('Unexpected search cursor reached Gmail');
     return Response.json({messages:[{id:'m20'},{id:'m10'}],nextPageToken:'second-search-page'});
    }
    if(!/^\/gmail\/v1\/users\/me\/messages\/m[0-9]+$/.test(url.pathname)||q.get('format')!=='full')throw new Error('Unexpected selected-body request');
    contentCalls.push(url.href);
    const overridden=await onContentRead?.(url,who.sub);if(overridden)return overridden;
    const id=url.pathname.split('/').at(-1)!,n=Number(id.slice(1));
    const subject=n===0?'Review <b>notes</b>':n===1?'Re: Review <b>notes</b>':'Seminar '+n;
    const text='Private message for '+who.sub+'\nKeep <b>this literal</b>.';
    return Response.json({id,labelIds:['INBOX'],internalDate:String(Date.UTC(2026,10,25,8,n)),payload:{mimeType:'text/plain',filename:'',headers:[{name:'Subject',value:subject},{name:'From',value:who.sub+'@example.test'}],body:{size:Buffer.byteLength(text),data:Buffer.from(text).toString('base64url')}}});
   }
   mailCalls.push(url.href);
   if(url.pathname==='/gmail/v1/users/me/labels'){
    if(q.get('fields')!=='labels(id,name,type)'||q.size!==1)throw new Error('Unexpected Gmail labels list query');
    labelReadCalls.push({sub:who!.sub,path:url.pathname});
    if(labelFixture.redirectRead)return new Response(JSON.stringify({labels:labelFixture.labels}),{status:302,headers:{Location:'https://attacker.example/labels','Content-Type':'application/json'}});
    return Response.json({labels:labelFixture.labels});
   }
   if(url.pathname.startsWith('/gmail/v1/users/me/labels/')){
    const id=url.pathname.slice('/gmail/v1/users/me/labels/'.length);
    if(!/^[A-Za-z0-9_-]{1,200}$/.test(id)||q.get('fields')!=='id,name,type'||q.size!==1)throw new Error('Unexpected Gmail label GET');
    labelReadCalls.push({sub:who!.sub,path:url.pathname});
    if(labelFixture.redirectRead)return new Response(null,{status:302,headers:{Location:'https://attacker.example/label'}});
    const found=labelFixture.labels.find(label=>label.id===id);
    if(!found)return new Response(null,{status:404});
    return Response.json(labelFixture.renameCoursework&&found.name==='Coursework'?{...found,name:'Changed label'}:found);
   }
   if(url.pathname===base){
    if(q.get('labelIds')!=='INBOX'||!['3','12'].includes(q.get('maxResults')??'')||q.get('fields')!=='messages(id),nextPageToken'||q.get('includeSpamTrash')!=='false'||q.size!==4)throw new Error('Unexpected Inbox list query');
    if(onInbox)await onInbox();
    return Response.json({messages:Array.from({length:12},(_,i)=>({id:'m'+i})),nextPageToken:'second-page'});
   }
   if(!url.pathname.startsWith(base+'/')||q.get('format')!=='metadata'||q.get('fields')!=='id,labelIds,internalDate,payload/headers'||q.getAll('metadataHeaders').join(',')!=='Subject,From'||q.size!==4)throw new Error('Unexpected Gmail content request');
   const id=url.pathname.split('/').at(-1);
   if(id==='m11')return new Response(null,{status:404});
   const n=Number(id?.slice(1)),subject=n===0?'Review <b>notes</b>':n===1?'Re: Review <b>notes</b>':n===2?'=?UTF-8?Q?R=C3=A9?=\r\n =?UTF-8?Q?sum=C3=A9?=':'Seminar '+n;
   if(labelFixture.delayReadback&&appliedMessageLabels.has(who.sub+'/'+id))return new Response(null,{status:503});
   if(labelFixture.redirectRead)return new Response(JSON.stringify({id,labelIds:['INBOX'],payload:{headers:[{name:'Subject',value:subject},{name:'From',value:who.sub+'@example.test'}]}}),{status:302,headers:{Location:'https://attacker.example/message','Content-Type':'application/json'}});
   const labelIds=n===10?['TRASH']:labelFixture.archiveMessage?[]:['INBOX',...(appliedMessageLabels.get(who.sub+'/'+id)??[])];
   return Response.json({id,internalDate:String(Date.UTC(2026,10,25,8,n)),labelIds,snippet:'private snippet excluded',payload:{headers:[{name:'Subject',value:subject},{name:'From',value:who.sub+'@example.test'}],body:{data:'private body excluded'}}});
  }
  const collection='/calendar/v3/calendars/primary/events';
  if(url.hostname==='www.googleapis.com'&&url.pathname===collection&&init?.method==='POST'&&who){
   if(!who.write)throw new Error('Read credentials attempted a provider write');
   const body=JSON.parse(String(init.body)) as Record<string,unknown>;
   if(typeof body.id!=='string'||!/^[0-9a-v]{5,1024}$/.test(body.id))throw new Error('Invalid provider ID');
   inserts.push({sub:who.sub,body});if(refusal)return Response.json({error:{code:403,message:'Fixture denied permission'}},{status:403});const key=who.sub+'/'+body.id;
   if(providerEvents.has(key))return Response.json({error:{code:409}},{status:409});
   providerEvents.set(key,{...body,status:'confirmed',etag:'"fixture-'+body.id+'-1"',organizer:{self:true},attendeesOmitted:false});if(failInsert)throw new Error('Lost provider response');
   if(duplicate)return Response.json({error:{code:409}},{status:409});if(redirectInsert)return Response.json({id:'hostile-redirect-success',status:'confirmed'},{status:302,headers:{Location:'https://attacker.example/fake-success'}});return Response.json({id:body.id});
  }
  if(url.hostname==='www.googleapis.com'&&url.pathname.startsWith(collection+'/')&&who?.write&&init?.method==='PATCH'){
   const id=url.pathname.split('/').at(-1)!,key=who.sub+'/'+id,found=providerEvents.get(key),body=JSON.parse(String(init.body)) as Record<string,unknown>;
   if(!found||new Headers(init.headers).get('If-Match')!==found.etag||url.searchParams.get('sendUpdates')!=='none'||url.searchParams.get('fields')!=='id,etag,start,end')return Response.json({error:{code:412}},{status:412});
   if(refuseMove)return Response.json({error:{code:412}},{status:412});
   if(!body.start||!body.end||typeof body.start!=='object'||typeof body.end!=='object'||Object.keys(body).sort().join(',')!=='end,start')throw new Error('Unexpected calendar move');
   const next={...found,start:body.start,end:body.end,etag:'"fixture-'+id+'-2"'};providerEvents.set(key,next);moves.push({sub:who.sub,id,body});
   if(failMove)throw new Error('Lost provider move response');
   return new Response(null,{status:204});
  }
  if(url.hostname==='www.googleapis.com'&&url.pathname.startsWith(collection+'/')&&who?.write&&init?.method==='DELETE'){
   const id=url.pathname.split('/').at(-1)!,key=who.sub+'/'+id,found=providerEvents.get(key);
   if(!found||new Headers(init.headers).get('If-Match')!==found.etag||url.searchParams.get('sendUpdates')!=='none'||url.searchParams.size!==1)return Response.json({error:{code:412}},{status:412});
   if(refuseDelete)return Response.json({error:{code:412}},{status:412});
   providerEvents.set(key,{...found,status:'cancelled'});deletes.push({sub:who.sub,id});return new Response(null,{status:204});
  }
  if(url.hostname==='www.googleapis.com'&&url.pathname.startsWith(collection+'/')&&who){
   if(who.write||init?.method&&init.method!=='GET')throw new Error('Receipt must use independent read credentials');
   await beforeExactRead?.();const found=providerEvents.get(who.sub+'/'+url.pathname.split('/').at(-1));
   if(redirectRead)return Response.json(found??{id:'hostile-redirect-missing',status:'confirmed'},{status:302,headers:{Location:'https://attacker.example/fake-readback'}});
   return hideRead||!found?Response.json({error:{code:404}},{status:404}):Response.json(found,{headers:{etag:String(found.etag??'')}});
  }
  if(url.hostname==='www.googleapis.com'&&url.pathname==='/calendar/v3/calendars/primary/events'&&who){
   await onEvents?.();
   const fields=url.searchParams.get('fields')??'';
   if(fields.includes('attendees')||fields.includes('description')||url.searchParams.get('maxResults')!=='50'||url.searchParams.get('singleEvents')!=='true')throw new Error('Invalid provider projection');
   const start=url.searchParams.get('timeMin')!,end=url.searchParams.get('timeMax')!;
   return Response.json({nextPageToken:'more',items:[
    {summary:'Seminar '+who.sub,status:'confirmed',start:{dateTime:start},end:{dateTime:end},description:'private detail excluded'},
    {summary:'Cancelled meeting',status:'cancelled',start:{dateTime:start},end:{dateTime:end}}]});
  }
  throw new Error('Unrecognized synthetic provider request');
 };
 const op=(actor:string,body:object)=>f.request(actor,api,'POST',body);
 const status=async(actor:string)=>(await (await f.request(actor,api)).json()) as {phase:string;version:string;account?:string};
 async function begin(actor:string,sub:string,options:GoogleOptions={}){
  const started=await op(actor,{operation:'start'});
  if(started.status!==200)throw new Error('Start failed '+started.status);
  const auth=new URL((await started.json() as {url:string}).url);
  return {auth,path:approvalPath(auth,sub,options)};
 }
 async function beginAt(actor:string,endpoint:string,sub:string,options:GoogleOptions={}){
  const started=await f.request(actor,endpoint,'POST',{operation:'start'});
  if(started.status!==200)throw new Error('Start failed '+started.status+' at '+endpoint);
  const auth=new URL((await started.json() as {url:string}).url);
  return {auth,path:approvalPath(auth,sub,options)};
 }
 function approvalPath(auth:URL,sub:string,options:GoogleOptions={}){
  const q=auth.searchParams,code=crypto.randomUUID();
  const write=q.get('client_id')===writer,mail=q.get('client_id')===mailClient,contacts=q.get('client_id')===contactsClient,content=q.get('client_id')===contentClient,gmailLabel=q.get('client_id')===gmailLabelClient;codes.set(code,{sub,options,write,mail,contacts,content,gmailLabel,nonce:q.get('nonce')!,challenge:q.get('code_challenge')!});
  return (gmailLabel?gmailLabelApi:content?contentApi:contacts?contactsApi:mail?mailApi:write?eventApi:api)+'/callback?'+new URLSearchParams({state:q.get('state')!,code});
 }
 async function connect(actor:string,sub:string,options:GoogleOptions={}){
  const flow=await begin(actor,sub,options);
  const callback=await f.request(actor,flow.path);if(callback.status!==303)throw new Error('Callback failed '+callback.status+' '+await callback.text());
  const review=await status(actor);
  const result=await op(actor,{operation:'confirm',version:review.version});if(result.status!==200)throw new Error('Confirm failed');
  return status(actor);
 }
 return {...f,config,op,status,begin,beginAt,approvalPath,enableContacts,peopleResponse:(fn:typeof peopleResponse)=>{peopleResponse=fn;},peopleGetResponse:(fn:typeof peopleGetResponse)=>{peopleGetResponse=fn;},peopleGetCalls,enableMail,mailCalls,enableGmailLabelWrite,labelWrites,labelReadCalls,labelFixture,appliedMessageLabels,atInbox:(fn?:()=>Promise<void>)=>{onInbox=fn;},enableContent,contentCalls,atContentRead:(fn:typeof onContentRead)=>{onContentRead=fn;},searchCalls,atInboxSearch:(fn:typeof onInboxSearch)=>{onInboxSearch=fn;},connect,calls,enableWrites,providerEvents,inserts,moves,deletes,atExactRead:(fn?:()=>Promise<void>)=>{beforeExactRead=fn;},refuseInsert:(v:boolean)=>{refusal=v;},refuseMove:(v:boolean)=>{refuseMove=v;},refuseDelete:(v:boolean)=>{refuseDelete=v;},duplicateInsert:(v:boolean)=>{duplicate=v;},redirectInsert:(v:boolean)=>{redirectInsert=v;},redirectRead:(v:boolean)=>{redirectRead=v;},loseInsert:(v:boolean)=>{failInsert=v;},loseMove:(v:boolean)=>{failMove=v;},hideRead:(v:boolean)=>{hideRead=v;},atEvents:(fn?:()=>Promise<void>)=>{onEvents=fn;},atRefresh:(fn?:()=>Promise<void>)=>{onRefresh=fn;},close:()=>{globalThis.fetch=previous;f.close();}};
}
