import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {exportJWK,generateKeyPair,SignJWT} from 'jose';
import {Log,LogLevel,Miniflare} from 'miniflare';
import {tickHeaders} from '../../scheduler-service/index.mjs';

// Run from site/ after build. All Google traffic is intercepted by this fixture.
const base='/api/student-workspace';
const origin='https://student-google-fixture.chatgpt.site';
const a='student-a',b='student-b';
const lanes={
 calendar:{path:base+'/google-calendar',env:'STUDENT_GOOGLE_',project:'771122',scope:'calendar.events.owned.readonly'},
 gmail:{path:base+'/gmail',env:'STUDENT_GMAIL_',project:'661144',scope:'gmail.metadata'},
 gmailContent:{path:base+'/gmail-content',env:'STUDENT_GMAIL_CONTENT_',project:'662244',scope:'gmail.readonly'},
 gmailDraft:{path:base+'/gmail-provider-draft',env:'STUDENT_GMAIL_DRAFT_WRITE_',project:'663355',scope:'gmail.compose'},
 gmailLabel:{path:base+'/gmail-label',env:'STUDENT_GMAIL_LABEL_WRITE_',project:'664455',scope:'gmail.modify'},
 contacts:{path:base+'/contacts',env:'STUDENT_CONTACTS_',project:'550011',scope:'contacts.readonly'},
 event:{path:base+'/google-event',env:'STUDENT_GOOGLE_WRITE_',project:'881133',scope:'calendar.events.owned'},
};
const client=lane=>lane.project+'-fixture.apps.googleusercontent.com';
const secret=lane=>'synthetic-client-secret-'+lane.project;
const grants=lane=>'openid https://www.googleapis.com/auth/'+lane.scope;
const redirect=body=>Response.json(body,{status:302,headers:{Location:'https://fixture-redirect.invalid/'}});
const tokenUrl='https://oauth2.googleapis.com/token';
const certsUrl='https://www.googleapis.com/oauth2/v3/certs';
const userInfo='https://openidconnect.googleapis.com/v1/userinfo';
const collection='/calendar/v3/calendars/primary/events';
const inbox='/gmail/v1/users/me/messages';
const labels='/gmail/v1/users/me/labels';
const fixtureLabel={id:'Label_1042',type:'user',name:'Coursework'};
const drafts='/gmail/v1/users/me/drafts';
const draftRelay='https://draft-runtime-fixture.invalid',relaySecret='synthetic-assist-relay-signing-secret-000';
const fixtureName='Ali Fixture';
const telegramBot='123456:fixture_token_abcdefghijklmnopqrstuvwxyz';
const telegramSecret='synthetic-calendar-telegram-webhook';
const agendaSchedulerSecret='compiled-calendar-agenda-scheduler-fixture';
const telegramWebhook=origin+'/api/telegram/webhook';
const eventListing='https://www.eventbrite.co.uk/e/workshop-fixture-tickets-20000300004';
const lumaListing='https://luma.com/fixture-lse-workshop';
const gmailNoticeDate=(new Date().getUTCFullYear()+1)+'-01-18';

async function setup(t,{study=false,assist=false,content=false,summary=false,groups=false,dynamicGroupMembers=false,groupAnswers=false,telegram=false,ledger=false,capture=false,publicEvent=null,publicEventLive=false,draftWrite=false,agendaScheduler=false,contactConfirmation=false,chatContact=false,labelWrite=false,eventMove=false,eventCancel=false}={}){
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(n=>n!==cfg.main&&/\.m?js$/.test(n))]
  .map(n=>({type:'ESModule',path:join(compiled,n)}));
 const {publicKey,privateKey}=await generateKeyPair('RS256');
 const jwk={...await exportJWK(publicKey),kid:'compiled-fixture-key',alg:'RS256',use:'sig'};
 const roster=JSON.stringify([a,b]),flows=new Map(),tokens=new Map(),events=new Map(),calls=[],unexpected=[];
 const publicListing=publicEvent?new URL(publicEvent.url):null;
 const providerDrafts=new Map(),eventOwners=new Map();
 const gmailBodies=new Map();
 const appliedLabels=new Set(),labelWrites=[];
 const blocked=new Set(),changedInbox=new Set(),archivedInbox=new Set(),telegramSends=[],dayReads=[];
 const received=String(Date.now());
 let calendarGate,groupAnswerGate;
 const bindings={SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,15).toString('base64'),
  STUDENT_JOURNAL_PARTICIPANTS:roster,STUDENT_GOOGLE_CALENDAR_PARTICIPANTS:roster,
  STUDENT_GOOGLE_EVENT_PARTICIPANTS:roster,STUDENT_GMAIL_PARTICIPANTS:roster,STUDENT_CONTACTS_PARTICIPANTS:roster,
  OWNER_GOOGLE_PROJECT_NUMBER:'991133'};
 if(study||telegram)bindings.STUDENT_STUDY_GOAL_PARTICIPANTS=roster;
 if(ledger)bindings.STUDENT_LEDGER_PARTICIPANTS=roster;
 if(capture)bindings.STUDENT_CALENDAR_CAPTURE_PARTICIPANTS=roster;
 if(groups)Object.assign(bindings,{GROUP_COORDINATION_PREVIEW:'pilot',GROUP_COORDINATION_PILOT_PARTICIPANTS:dynamicGroupMembers?JSON.stringify([a]):roster});
 if(groups&&telegram)bindings.STUDENT_GROUP_TELEGRAM_PARTICIPANTS=roster;
 if(telegram)Object.assign(bindings,{STUDENT_TELEGRAM_PARTICIPANTS:roster,TELEGRAM_BOT_TOKEN:telegramBot,
  TELEGRAM_WEBHOOK_URL:telegramWebhook,TELEGRAM_WEBHOOK_SECRET:telegramSecret});
 if(agendaScheduler)Object.assign(bindings,{SCHEDULER_SECRET:agendaSchedulerSecret,SERVICE_TICKS_ENABLED:'true'});
 if(content)bindings.STUDENT_GMAIL_CONTENT_PARTICIPANTS=roster;
 if(draftWrite)bindings.STUDENT_GMAIL_DRAFT_WRITE_PARTICIPANTS=roster;
 if(labelWrite)bindings.STUDENT_GMAIL_LABEL_WRITE_PARTICIPANTS=roster;
 if(assist)bindings.STUDENT_GMAIL_DRAFT_MODEL='gpt-6.1-terra';
 if(summary)bindings.STUDENT_GMAIL_SUMMARY_MODEL='gpt-6.1-terra';
 if(assist==='runtime')Object.assign(bindings,{ORON_AGENT_RUNTIME_URL:draftRelay,ORON_AGENT_RUNTIME_SECRET:relaySecret});
 else if(assist||summary||groupAnswers)bindings.OPENAI_API_KEY='synthetic-openai-draft-credential';
 if(groupAnswers)bindings.OPENAI_MODEL_INTERPRETATION='gpt-6.1-terra';
 const liveGroupModelKey=groupAnswers==='live'?process.env.OPENAI_API_KEY?.trim():undefined;
 if(liveGroupModelKey)bindings.OPENAI_API_KEY=liveGroupModelKey;
 const modelRequests=[],liveGroupStatuses=[];
 for(const lane of Object.values(lanes).filter(lane=>(content||lane!==lanes.gmailContent)&&
  (draftWrite||lane!==lanes.gmailDraft)&&(labelWrite||lane!==lanes.gmailLabel)))Object.assign(bindings,{
  [lane.env+'PROJECT_NUMBER']:lane.project,[lane.env+'CLIENT_ID']:client(lane),[lane.env+'CLIENT_SECRET']:secret(lane),
 });
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],log:new Log(LogLevel.WARN),bindings,
  async outboundService(request){
   const url=new URL(request.url),auth=request.headers.get('authorization');
   const identity=tokens.get(auth);
   if(publicListing&&url.origin===publicListing.origin){
    assert.equal(request.method,'GET');
    assert.equal(auth,null);
    assert.equal(request.headers.get('cookie'),null);
    assert.equal(request.headers.get('referer'),null);
    const robots=url.pathname==='/robots.txt';
    assert.equal(url.href,robots?publicListing.origin+'/robots.txt':publicListing.href);
    calls.push(robots?'event-robots':'event-listing');
    if(publicEventLive){
     const response=await fetch(url.href,{redirect:'manual',signal:AbortSignal.timeout(12_000),
      headers:{Accept:'text/html','User-Agent':'OronWatch'}});
     return new Response(response.body,{status:response.status,headers:{'content-type':response.headers.get('content-type')??''}});
    }
    if(robots)return new Response(`User-agent: *\n${blocked.has('event-robots')?'Disallow: /':'Allow: /'}`,{headers:{'content-type':'text/plain'}});
    const visibility=blocked.has('event-private')?'private':'public';
    const luma=publicListing.hostname==='luma.com'?'<link rel="canonical" href="'+url.href+'"><script id="__NEXT_DATA__" type="application/json">'+JSON.stringify({props:{pageProps:{initialData:{data:{event:{visibility}}}}}})+'</script>':'';
    return new Response(luma+'<script type="application/ld+json">'+JSON.stringify(publicEvent)+'</script><p>raw-page-body-must-stay-out-of-the-review</p>',{headers:{'content-type':'text/html'}});
   }
   if(telegram&&url.origin==='https://api.telegram.org'){
    assert.ok(url.pathname.startsWith('/bot'+telegramBot+'/'));
    const method=url.pathname.split('/').at(-1);
    if(method==='getMe')return Response.json({ok:true,result:{id:123456,is_bot:true,username:'CalendarFixtureBot'}});
    if(method==='getWebhookInfo')return Response.json({ok:true,result:{url:telegramWebhook}});
    if(method==='sendMessage'){
     const {chat_id,text,link_preview_options}=await request.json();
     if(text.includes('Seminar student-'))assert.deepEqual(link_preview_options,{is_disabled:true});
     telegramSends.push({chatId:String(chat_id),text});
     return Response.json({ok:true,result:{message_id:100+telegramSends.length,chat:{id:Number(chat_id),type:'private'}}});
    }
    throw Error('Unknown Telegram fixture method');
   }
   if((assist||summary||groupAnswers)&&(url.href==='https://api.openai.com/v1/responses'||url.href===draftRelay+'/v1/openai')){
    assert.equal(request.method,'POST');
    const raw=await request.text();
    let input;
    if(assist==='runtime'){
     assert.equal(url.href,draftRelay+'/v1/openai');
     assert.equal(auth,null);
     const timestamp=request.headers.get('x-oron-timestamp'),nonce=request.headers.get('x-oron-nonce');
     const signed=createHmac('sha256',relaySecret).update([timestamp,nonce,'POST','/v1/openai',raw].join('.')).digest('hex');
     assert.equal(request.headers.get('x-oron-signature'),signed);
     const envelope=JSON.parse(raw);
     assert.equal(envelope.path,'/v1/responses');
     assert.equal(envelope.method,'POST');
     input=JSON.parse(envelope.body);
    }else{
     assert.ok(auth==='Bearer '+(liveGroupModelKey??'synthetic-openai-draft-credential'),'the model request used the configured fixture connection');
     input=JSON.parse(raw);
    }
    modelRequests.push(input);
    if(liveGroupModelKey){
     try{
      const upstream=await fetch('https://api.openai.com/v1/responses',{
       method:'POST',redirect:'error',headers:{Authorization:'Bearer '+liveGroupModelKey,'Content-Type':'application/json'},
       body:raw,signal:AbortSignal.timeout(20_000),
      });
      liveGroupStatuses.push(upstream.status);
      if(upstream.ok)return new Response(await upstream.text(),{status:upstream.status,headers:{'Content-Type':'application/json'}});
      return Response.json({error:'The live fixture model returned an error.'},{status:upstream.status});
     }catch{
      liveGroupStatuses.push('connection-error');
      return Response.json({error:'The live fixture could not reach the model.'},{status:502});
     }
    }
    if(groupAnswers){
     const gate=groupAnswerGate;
     if(gate){groupAnswerGate=undefined;gate.markStarted();await gate.response;}
     const asksForPlan=JSON.stringify(input.input).includes('When is our next study session?');
     const selection={includePlan:asksForPlan,taskIndexes:blocked.has('group-answer-invalid')?[99]:asksForPlan?[]:[0]};
     return Response.json({id:'resp-fixture-group',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(selection)}]}]});
    }
    if(summary){
     if(blocked.has('summary-change-after-model'))blocked.add('gmail-content-changed-body');
     return Response.json({id:'resp-fixture-summary',status:'completed',output:[{type:'reasoning',id:'reasoning-fixture',summary:[]},{type:'message',role:'assistant',content:[{type:'output_text',text:'The message says to keep the marked text literal.'}]}]});
    }
    if(blocked.has('draft-model'))return redirect({error:'fixture redirected model'});
    return Response.json({id:'resp-fixture-draft',status:blocked.has('draft-incomplete')?'incomplete':'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Thanks for the invite. Wednesday works for me.'}]}]});
   }
   if(url.href===certsUrl){
    calls.push('certs');
    assert.equal(auth,null);
    return blocked.has('certs')?redirect({keys:[jwk]}):Response.json({keys:[jwk]});
   }
   if(url.href===tokenUrl){
    calls.push('exchange');
    assert.equal(request.method,'POST');
    assert.equal(auth,null);
    const form=new URLSearchParams(await request.text()),flow=flows.get(form.get('code'));
    assert.ok(flow);
    const {lane,nonce,challenge,sub}=flow;
    const computed=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(form.get('code_verifier')))).toString('base64url');
    assert.equal(computed,challenge);
    assert.equal(form.get('grant_type'),'authorization_code');
    assert.equal(form.get('client_id'),client(lane));
    assert.equal(form.get('client_secret'),secret(lane));
    assert.equal(form.get('redirect_uri'),origin+lane.path+'/callback');
    if(blocked.has('exchange'))return redirect({error:'invalid_grant'});
    const access='fixture-access-'+crypto.randomUUID();
    tokens.set('Bearer '+access,flow);
    const now=Math.floor(Date.now()/1000);
    const id=await new SignJWT({nonce}).setProtectedHeader({alg:'RS256',kid:jwk.kid}).setIssuer('https://accounts.google.com')
     .setAudience(client(lane)).setSubject(sub).setIssuedAt(now).setExpirationTime(now+300).sign(privateKey);
    return Response.json({access_token:access,token_type:'Bearer',expires_in:3600,id_token:id,scope:grants(lane),
     ...(lane===lanes.event||lane===lanes.gmailDraft||lane===lanes.gmailLabel?{}:{refresh_token:'fixture-refresh-'+crypto.randomUUID()})});
   }
   if(url.href===userInfo&&identity){
    calls.push('identity');
    return Response.json({sub:identity.sub});
   }
   if(labelWrite&&url.origin==='https://gmail.googleapis.com'&&identity?.lane===lanes.gmailLabel){
    assert.equal(request.method,'POST');
    assert.equal(url.pathname,inbox+'/fixture-header/modify');
    const body=await request.json();
    assert.deepEqual(body,{addLabelIds:[fixtureLabel.id]});
    labelWrites.push({actor:identity.actor,body});
    assert.equal(appliedLabels.has(identity.actor),false,'an approval must only dispatch once');
    appliedLabels.add(identity.actor);
    if(blocked.has('label-lost-ack'))return new Response(null,{status:502});
    return Response.json({id:'fixture-header',labelIds:['INBOX',fixtureLabel.id]});
   }
   if(url.origin==='https://gmail.googleapis.com'&&url.pathname===drafts&&request.method==='POST'&&identity?.lane===lanes.gmailDraft){
    calls.push('gmail-draft-create');
    assert.equal(request.headers.get('cookie'),null);
    const result=await request.json(),message=result.message;
    const mime=Buffer.from(message.raw,'base64url').toString('utf8'),separator=mime.indexOf('\r\n\r\n');
    assert.ok(separator>0);
    const headers=mime.slice(0,separator).replace(/\r\n([ \t])/g,'$1').split('\r\n').map(line=>{
     const index=line.indexOf(':');
     return {name:line.slice(0,index),value:line.slice(index+1).trimStart()};
    });
    const bytes=Buffer.from(mime.slice(separator+4).replace(/\s+/g,''),'base64');
    const id='fixture-draft-'+crypto.randomUUID();
    providerDrafts.set(id,{actor:identity.actor,id,message:{id:'message-'+id,threadId:message.threadId,labelIds:['DRAFT'],
     payload:{mimeType:'text/plain',headers,body:{data:bytes.toString('base64url')}}}});
    if(blocked.has('gmail-draft-lost-ack'))return new Response(null,{status:502});
    return Response.json({id});
   }
   if(url.origin==='https://gmail.googleapis.com'&&url.pathname.startsWith(drafts+'/')&&request.method==='GET'&&identity?.lane===lanes.gmailContent){
    calls.push('gmail-draft-readback');
    assert.equal(url.searchParams.get('format'),'full');
    const found=providerDrafts.get(url.pathname.split('/').at(-1));
    if(!found||found.actor!==identity.actor)return Response.json({error:{code:404}},{status:404});
    const message=blocked.has('gmail-draft-mismatch')?{...found.message,threadId:'unrelated-thread'}:found.message;
    return Response.json({id:found.id,message});
   }
   if(url.origin==='https://www.googleapis.com'&&url.pathname===collection&&request.method==='POST'&&identity?.lane===lanes.event){
    calls.push('create');
    const body=await request.json();
    assert.equal(body.visibility,'private');
    assert.deepEqual(body.reminders,{useDefault:false});
    assert.equal(body.attendees,undefined);
    assert.equal(events.has(body.id),false);
    events.set(body.id,{...body,status:'confirmed',...((eventMove||eventCancel)?{etag:'"fixture-1"'}:{}),...(eventCancel?{organizer:{self:true}}:{})});
    if(eventMove||eventCancel)eventOwners.set(body.id,identity.actor);
    return blocked.has('create')?redirect({id:body.id,error:{code:403}}):Response.json({id:body.id});
   }
   if(eventCancel&&url.origin==='https://www.googleapis.com'&&url.pathname.startsWith(collection+'/')&&request.method==='DELETE'&&identity?.lane===lanes.event){
    const id=url.pathname.slice(collection.length+1),found=events.get(id);
    assert.equal(eventOwners.get(id),identity.actor);
    assert.equal(url.searchParams.get('sendUpdates'),'none');
    assert.equal(request.headers.get('cookie'),null);
    assert.equal(await request.text(),'');
    calls.push('cancel-event');
    if(blocked.has('cancel-race')||request.headers.get('if-match')!==found?.etag)return Response.json({error:{code:412}},{status:412});
    events.set(id,{id,status:'cancelled'});
    return new Response(null,{status:blocked.has('lose-cancel-ack')?502:204});
   }
   if(eventMove&&url.origin==='https://www.googleapis.com'&&url.pathname.startsWith(collection+'/')&&request.method==='PATCH'&&identity?.lane===lanes.event){
    const id=url.pathname.slice(collection.length+1),found=events.get(id);
    assert.equal(eventOwners.get(id),identity.actor);
    assert.equal(url.searchParams.get('sendUpdates'),'none');
    assert.equal(request.headers.get('cookie'),null);
    calls.push('move');
    const proposed=await request.json();
    assert.deepEqual(Object.keys(proposed).sort(),['end','start']);
    assert.deepEqual(Object.keys(proposed.start).sort(),['dateTime','timeZone']);
    assert.deepEqual(Object.keys(proposed.end).sort(),['dateTime','timeZone']);
    if(request.headers.get('if-match')!==found.etag)return Response.json({error:{code:412}},{status:412});
    events.set(id,{...found,...proposed,etag:'"fixture-moved"'});
    return blocked.has('lose-move-ack')?new Response(null,{status:502}):Response.json({id,status:'confirmed'});
   }
   if(url.origin==='https://www.googleapis.com'&&identity?.lane===lanes.calendar&&request.method==='GET'){
    if(url.pathname===collection){
     calls.push('calendar');
     if(calendarGate){const current=calendarGate;calendarGate=undefined;current.markStarted();await current.response;}
     const {searchParams:q}=url;
     assert.equal(q.get('maxResults'),'50');
     assert.doesNotMatch(q.get('fields'),/attendees|description/);
     if(agendaScheduler)assert.doesNotMatch(q.get('fields'),/summary|location/);
     dayReads.push({actor:identity.actor,start:q.get('timeMin'),end:q.get('timeMax')});
     const item={summary:'Seminar '+identity.actor,start:{dateTime:q.get('timeMin')},end:{dateTime:q.get('timeMax')},
      status:'confirmed',description:'fixture detail excluded'};
     const items=blocked.has('unsafe-agenda-title')?[item,{...item,summary:'Untrusted\u202etitle'}]:[item];
     return blocked.has('calendar')?redirect({items}):Response.json({items,...(blocked.has('partial-agenda')?{nextPageToken:'fixture-more'}:{})});
    }
    if(url.pathname.startsWith(collection+'/')){
     calls.push('readback');
     const id=url.pathname.slice(collection.length+1),found=events.get(id);
     if((eventMove||eventCancel)&&eventOwners.get(id)!==identity.actor)return Response.json({error:{code:404}},{status:404});
     if(eventCancel&&url.searchParams.get('fields')==='id,status'&&blocked.has('cancel-tombstone-missing'))return Response.json({error:{code:404}},{status:404});
     if(blocked.has('readback'))return redirect(found);
     return found?Response.json(found):Response.json({error:{code:404}},{status:404});
    }
   }
   if(url.origin==='https://gmail.googleapis.com'&&identity?.lane===lanes.gmail&&request.method==='GET'){
    calls.push('gmail');
    if(labelWrite&&(url.pathname===labels||url.pathname.startsWith(labels+'/'))){
     if(url.pathname===labels)return Response.json({labels:[{id:'INBOX',name:'INBOX',type:'system'},fixtureLabel]});
     assert.equal(url.pathname,labels+'/'+fixtureLabel.id);
     return Response.json(blocked.has('label-renamed')?{...fixtureLabel,name:'Different folder'}:fixtureLabel);
    }
    if(url.pathname===inbox){
     assert.equal(url.searchParams.get('labelIds'),'INBOX');
     return blocked.has('gmail')?redirect({messages:[]}):Response.json({messages:[{id:'fixture-header'}]});
    }
    if(['/older-result','/second-result','/archived-result'].some(path=>url.pathname===inbox+path)){
     assert.equal(url.searchParams.get('format'),'metadata');
     const id=url.pathname.split('/').at(-1);
     return Response.json({id,labelIds:id==='archived-result'?[]:['INBOX'],internalDate:received,payload:{headers:[{name:'Subject',value:(id==='older-result'?'Older seminar ':id==='second-result'?'Second seminar ':'Archived seminar ')+identity.actor},{name:'From',value:'example@example.invalid'}]}});
    }
    assert.equal(url.pathname,inbox+'/fixture-header');
    assert.equal(url.searchParams.get('format'),'metadata');
    if(labelWrite&&appliedLabels.has(identity.actor)&&blocked.has('label-delayed-readback'))return new Response(null,{status:503});
    if(draftWrite&&url.searchParams.get('fields')==='id,threadId,labelIds,internalDate,payload/headers'){
     calls.push('gmail-draft-source');
     assert.deepEqual(url.searchParams.getAll('metadataHeaders'),['Subject','From','Reply-To','Message-ID']);
     return Response.json({id:'fixture-header',threadId:'fixture-thread-'+identity.actor,labelIds:archivedInbox.has(identity.actor)?[]:['INBOX'],internalDate:received,
      payload:{headers:[{name:'Subject',value:(changedInbox.has(identity.actor)?'Updated header ':'Header ')+identity.actor},
       {name:'From',value:'example@example.invalid'},{name:'Reply-To',value:'Course team <course@example.invalid>'},{name:'Message-ID',value:'<original-'+identity.actor+'@fixture.invalid>'}]}});
    }
    return Response.json({id:'fixture-header',labelIds:archivedInbox.has(identity.actor)?[]:['INBOX',...(appliedLabels.has(identity.actor)?[fixtureLabel.id]:[])],internalDate:received,
     payload:{headers:[{name:'Subject',value:(changedInbox.has(identity.actor)?'Updated header ':'Header ')+identity.actor},{name:'From',value:'example@example.invalid'}],body:{data:'fixture mail body excluded'}}});
   }
   if(url.origin==='https://gmail.googleapis.com'&&identity?.lane===lanes.gmailContent&&request.method==='GET'){
    if(url.pathname===inbox){
     calls.push('inbox-search');
     assert.equal(url.searchParams.get('q'),'Older fixture query in:anywhere');
     assert.equal(url.searchParams.get('labelIds'),'INBOX');
     assert.equal(url.searchParams.get('includeSpamTrash'),'false');
     assert.ok(Number(url.searchParams.get('maxResults'))>0&&Number(url.searchParams.get('maxResults'))<=25);
     if(blocked.has('inbox-search'))return redirect({messages:[]});
     const page=url.searchParams.get('pageToken');
     if(page==='fixture+search/next=')return Response.json({messages:[{id:'second-result'},{id:'older-result'}]});
     assert.equal(page,null);
     return Response.json({messages:[{id:'archived-result'},{id:'older-result'}],nextPageToken:'fixture+search/next='});
    }
    assert.equal(url.pathname,inbox+'/fixture-header');
    assert.equal(url.searchParams.get('format'),'full');
    calls.push('gmail-content');
    if(blocked.has('gmail-content'))return redirect({id:'fixture-header'});
    const body=blocked.has('gmail-content-changed-body')?'Private message for '+identity.actor+'\nThe body changed.':
     blocked.has('gmail-calendar-notice')?['Title: Algebra seminar','Date: '+gmailNoticeDate,'Time: 14:00-15:00 Europe/London','Location: Science Hall'].join('\r\n'):
     gmailBodies.get(identity.actor)??('Private message for '+identity.actor+'\nKeep <b>this literal</b>.');
    return Response.json({id:'fixture-header',labelIds:['INBOX'],internalDate:received,payload:{
     mimeType:'multipart/mixed',
     headers:[{name:'Subject',value:(blocked.has('gmail-content-new-header')?'Different header ':'Header ')+identity.actor},{name:'From',value:'example@example.invalid'}],parts:[
      {mimeType:'text/html',filename:'',body:{data:Buffer.from('<img src="https://fixture-pixel.invalid/">').toString('base64url')}},
      {mimeType:'text/plain',headers:[{name:'Content-Disposition',value:'attachment'}],body:{data:Buffer.from('fixture-attached-inline-data').toString('base64url')}},
      ...(blocked.has('gmail-content-html-only')?[]:[{mimeType:'text/plain',filename:'',body:{size:Buffer.byteLength(body),data:Buffer.from(body).toString('base64url')}}]),
      {mimeType:'text/plain',filename:'notes.txt',headers:[{name:'Content-Disposition',value:'attachment; filename="notes.txt"'}],body:{attachmentId:'fixture-attachment',size:123}},
     ]}});
   }
   if(url.origin==='https://people.googleapis.com'&&url.pathname==='/v1/people:searchContacts'&&identity?.lane===lanes.contacts&&request.method==='GET'){
    calls.push('contacts');
    assert.equal(url.searchParams.get('sources'),'READ_SOURCE_TYPE_CONTACT');
    const mask=url.searchParams.get('readMask');
    assert.ok(mask==='names'||(contactConfirmation||chatContact)&&mask==='names,emailAddresses');
    if(blocked.has('contacts'))return redirect({results:[]});
    if(!url.searchParams.get('query'))return Response.json({});
    if(contactConfirmation||chatContact){
     assert.equal(url.searchParams.get('query'),fixtureName);
     const contact=(suffix)=>({person:{
      resourceName:'people/'+identity.actor+'-'+suffix,
      metadata:{sources:[{type:'CONTACT',id:identity.actor+'-'+suffix}]},
      names:[{metadata:{source:{type:'CONTACT',id:identity.actor+'-'+suffix}},displayName:fixtureName}],
      ...(mask==='names,emailAddresses'?{emailAddresses:[{
       metadata:{source:{type:'CONTACT',id:identity.actor+'-'+suffix}},value:suffix+'-'+identity.actor+'@example.invalid',
      }]}:{})
     }});
     return Response.json({results:chatContact?[contact('chat')]:[contact('first'),contact('second')]});
    }
    return Response.json({results:[{person:{resourceName:'people/fixture',names:[{metadata:{source:{type:'CONTACT'}},displayName:fixtureName}]}}]});
   }
   if((contactConfirmation||chatContact)&&url.origin==='https://people.googleapis.com'&&identity?.lane===lanes.contacts&&request.method==='GET'){
    const id=identity.actor+(chatContact?'-chat':'-second');
    assert.equal(url.pathname,'/v1/people/'+id);
    assert.equal(url.searchParams.get('sources'),'READ_SOURCE_TYPE_CONTACT');
    const mask=url.searchParams.get('personFields').split(',');
    const withEmails=!chatContact||calls.includes('contact-confirm-'+identity.actor);
    assert.ok(mask.includes('names'));
    assert.equal(mask.includes('emailAddresses'),withEmails,'the first chat lookup only asks for the name');
    assert.ok(mask.every(field=>['names','emailAddresses','metadata'].includes(field)));
    calls.push('contact-confirm-'+identity.actor);
    if(blocked.has('contact-confirm-redirect'))return redirect({});
    const person={resourceName:'people/'+id,metadata:{sources:[{type:'CONTACT',id}]},
     names:[{metadata:{source:{type:'CONTACT',id}},displayName:fixtureName}],
     ...(withEmails?{emailAddresses:[{metadata:{source:{type:'CONTACT',id}},value:(blocked.has('contact-confirm-changed')?'changed-':chatContact?'chat-':'second-')+identity.actor+'@example.invalid'}]}:{})};
    return Response.json(person);
   }
   unexpected.push({host:url.host,path:url.pathname,hasCredential:!!auth});
   throw new Error('Unexpected fixture provider request');
  },
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 await db.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);');
 await db.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);');
 if(telegram)await db.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL);');
 await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner','fixture-owner',Date.now()).run();
 if(telegram)await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('settings:fixture-owner',
  JSON.stringify({telegramTransport:'webhook',telegramWebhookUrl:telegramWebhook,telegramChatId:'901',telegramUserId:'901'}),Date.now()).run();
 async function request(actor,path,body,expected=200,method=body?'POST':'GET'){
  const address=origin+path,form=body instanceof FormData?new Request(address,{method:'POST',body}):null;
  const res=await worker.dispatchFetch(origin+path,{method,redirect:'manual',
   headers:{origin,'content-type':form?form.headers.get('content-type'):'application/json','oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.invalid'},
   ...(body?{body:form?await form.arrayBuffer():JSON.stringify(body)}:{})});
  assert.match(res.headers.get('cache-control')||'',/no-store/);
  if(expected===303){
   assert.equal(res.status,expected);
   assert.match(res.headers.get('location')||'',/^\/#student-/);
   return;
  }
  if(res.headers.get('content-type')?.startsWith('text/calendar')){
   assert.equal(res.status,expected);
   assert.match(res.headers.get('content-disposition')||'',/attachment.*oron-event\.ics/);
   return res.text();
  }
  const data=await res.json();
  assert.equal(res.status,expected,JSON.stringify({status:res.status,error:data.error}));
  return data;
 }
 function callback(actor,lane,authUrl,subject=actor+'-synthetic-subject'){
  const auth=new URL(authUrl),q=auth.searchParams;
  assert.equal(auth.origin,'https://accounts.google.com');
  assert.equal(q.get('scope'),grants(lane));
  assert.equal(q.get('code_challenge_method'),'S256');
  assert.equal(q.get('include_granted_scopes'),'false');
  const code=crypto.randomUUID();
  flows.set(code,{lane,actor,challenge:q.get('code_challenge'),nonce:q.get('nonce'),sub:subject});
  return lane.path+'/callback?'+new URLSearchParams({state:q.get('state'),code});
 }
 async function start(actor,lane){
  const result=await request(actor,lane.path,{operation:'start'});
  return callback(actor,lane,result.url);
 }
 async function connect(actor,lane){
  await request(actor,await start(actor,lane),undefined,303);
  const review=await request(actor,lane.path);
  assert.equal(review.phase,'review');
  const ready=await request(actor,lane.path,{operation:'confirm',version:review.version});
  assert.equal(ready.phase,'connected');
  return ready.version;
 }
 function holdCalendarRead(){
  const started=Promise.withResolvers(),response=Promise.withResolvers();
  calendarGate={markStarted:started.resolve,response:response.promise};
  t.after(response.resolve);
  return {started:started.promise,release:response.resolve};
 }
 function holdGroupAnswer(){
  const started=Promise.withResolvers(),response=Promise.withResolvers();
  groupAnswerGate={markStarted:started.resolve,response:response.promise};
  t.after(response.resolve);
  return {started:started.promise,release:response.resolve};
 }
 async function sendTelegram(chat,id,text,extras={}){
  const before=telegramSends.length;
  const response=await worker.dispatchFetch(telegramWebhook,{method:'POST',headers:{'content-type':'application/json','x-telegram-bot-api-secret-token':telegramSecret},
   body:JSON.stringify({update_id:id,message:{date:Math.floor(Date.now()/1000),message_id:id,from:{id:chat,is_bot:false},
    chat:{id:chat,type:'private'},text,...extras}})});
  assert.equal(response.status,200,await response.text());
  return telegramSends.slice(before).filter(item=>item.chatId===String(chat)).map(item=>item.text).join('\n');
 }
 async function linkTelegram(actor,chat){
  const path=base+'/telegram';
  const {version}=await request(actor,path);
  const proposal=await request(actor,path,{operation:'start',version,consent:true});
  const token=new URL(proposal.url).searchParams.get('start');
  await sendTelegram(chat,41000+chat,'/start '+token);
  const review=await request(actor,path);
  assert.equal(review.status,'review');
  assert.equal((await request(actor,path,{operation:'confirm',version:review.version})).status,'linked');
 }
 const tick=()=>worker.dispatchFetch(origin+'/api/scheduler/tick',{method:'POST',headers:tickHeaders(agendaSchedulerSecret,Date.now(),{automationId:'compiled-calendar-agenda-fixture'}),body:'{}'});
 const groupPage=(path,actor)=>worker.dispatchFetch(origin+path,{redirect:'manual',headers:actor?
  {'oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.invalid'}:{}});
 return {request,start,connect,callback,blocked,calls,unexpected,db,events,providerDrafts,gmailBodies,changedInbox,archivedInbox,
  holdCalendarRead,holdGroupAnswer,modelRequests,liveGroupStatuses,sendTelegram,linkTelegram,dayReads,telegramSends,tick,labelWrites,groupPage,receivedAt:new Date(Number(received)).toISOString()};
}

test('compiled student Gmail applies one exact label and recovers a lost response with a read',{timeout:45_000},async t=>{
 const f=await setup(t,{labelWrite:true}),lane=lanes.gmailLabel,path=lane.path;
 const version=await f.connect(a,lanes.gmail),other=await f.connect(b,lanes.gmail);
 const mailbox=await f.request(a,lanes.gmail.path,{operation:'read',version,mode:'recent'});
 const selected=mailbox.headers?.[0];
 assert.equal(typeof selected?.labelSelection,'string','an enrolled Inbox row must offer a purpose-bound selection');
 const proof={version,selection:selected.labelSelection};
 assert.equal(f.labelWrites.length,0);
 await f.request(b,path,{operation:'open',version:other,selection:proof.selection},409);
 const options=await f.request(a,path,{operation:'open',...proof});
 assert.equal(options.phase,'select');
 assert.equal(options.header.subject,'Header student-a');
 assert.equal(options.header.from,'example@example.invalid');
 assert.deepEqual(options.labels.map(({name,applied})=>({name,applied})),[{name:'Coursework',applied:false}]);
 assert.doesNotMatch(JSON.stringify(options),/Label_1042|fixture-header|body excluded/);
 const {selection:labelSelection}=options.labels[0];
 const review=await f.request(a,path,{operation:'review',...proof,labelSelection});
 assert.equal(review.phase,'review');
 assert.equal(review.review.label,'Coursework');
 assert.equal(review.review.header.subject,'Header student-a');
 const wrongAuth=await f.request(a,path,{operation:'authorize',...proof,revision:review.revision});
 const wrongCallback=f.callback(a,lane,wrongAuth.url,b+'-synthetic-subject');
 await f.request(a,wrongCallback,undefined,409);
 assert.equal(f.labelWrites.length,0,'the same student cannot authorize a different Google account');
 const retry=await f.request(a,path,{operation:'open',...proof});
 assert.equal(retry.phase,'review','a rejected account selection can return to the original review');
 const auth=await f.request(a,path,{operation:'authorize',...proof,revision:retry.revision});
 assert.equal(new URL(auth.url).searchParams.get('access_type'),'online');
 const exchanges=f.calls.filter(call=>call==='exchange').length;
 await f.request(a,wrongCallback,undefined,409);
 assert.equal(f.calls.filter(call=>call==='exchange').length,exchanges,'superseded callback is refused before OAuth exchange');
 await f.request(a,f.callback(a,lane,auth.url),undefined,303);
 const ready=await f.request(a,path,{operation:'open',...proof});
 assert.equal(ready.phase,'ready');
 assert.equal(f.labelWrites.length,0,'OAuth consent does not assign a label');
 f.blocked.add('label-lost-ack');f.blocked.add('label-delayed-readback');
 const pending=await f.request(a,path,{operation:'apply',...proof,revision:ready.revision,approved:true});
 assert.ok(['checking','uncertain'].includes(pending.phase));
 assert.deepEqual(f.labelWrites,[{actor:a,body:{addLabelIds:[fixtureLabel.id]}}]);
 f.blocked.delete('label-delayed-readback');
 const final=await f.request(a,path,{operation:'check',...proof,revision:pending.revision});
 assert.equal(final.phase,'applied');
 await f.request(a,path,{operation:'open',...proof});
 assert.equal(f.labelWrites.length,1,'readback and reopening must never repeat modify');
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student Contacts confirms only the explicitly chosen current saved contact',{timeout:35_000},async t=>{
 const f=await setup(t,{contactConfirmation:true}),path=lanes.contacts.path;
 const v1=await f.connect(a,lanes.contacts),peer=await f.connect(b,lanes.contacts);
 const search={operation:'search',version:v1,name:fixtureName,includeSelection:true};
 const hidden=await f.request(a,path,search);
 assert.deepEqual(hidden.matches,[{name:fixtureName},{name:fixtureName}]);
 assert.equal(f.calls.filter(call=>call.startsWith('contact-confirm-')).length,0);
 const shown=await f.request(a,path,{...search,includeEmail:true});
 assert.deepEqual(shown.matches.map(match=>match.emails),[
  ['first-student-a@example.invalid'],['second-student-a@example.invalid'],
 ]);
 const selected=shown.matches[1];
 assert.ok(typeof selected.selection==='string'&&selected.selection);
 assert.doesNotMatch(JSON.stringify(shown),/people\/student-a/);
 const choice={operation:'confirmMatch',version:v1,selection:selected.selection};
 await f.request(b,path,{...choice,version:peer},409);
 assert.equal(f.calls.filter(call=>call.startsWith('contact-confirm-')).length,0);
 const result=await f.request(a,path,choice);
 assert.ok(result.checkedAt>=shown.checkedAt);
 assert.deepEqual(result.match,{name:fixtureName,emails:['second-student-a@example.invalid']});
 assert.deepEqual(f.calls.filter(call=>call.startsWith('contact-confirm-')),['contact-confirm-student-a']);
 f.blocked.add('contact-confirm-changed');
 const changed=await f.request(a,path,choice,409);
 assert.equal(changed.match,undefined);assert.doesNotMatch(JSON.stringify(changed),/changed-student-a|example\.invalid/);
 const count=f.calls.length;
 await f.request(a,path,{operation:'disconnect',version:v1});
 const disconnected=await f.request(a,path,choice,409);
 assert.equal(disconnected.match,undefined);
 assert.equal(f.calls.length,count);
 assert.deepEqual(f.unexpected,[]);
 assert.equal((await f.db.prepare('SELECT count(*) AS count FROM records').first()).count,0);
});

test('compiled signed agenda reads an opted-in Calendar count with no provider title projection',{timeout:40_000},async t=>{
 const f=await setup(t,{telegram:true,agendaScheduler:true});
 const path=base+'/daily-agenda';
 await f.connect(a,lanes.calendar);await f.connect(b,lanes.calendar);
 await f.linkTelegram(a,101);await f.linkTelegram(b,202);
 const offset=12-new Date().getUTCHours();
 const zone=offset===0?'UTC':'Etc/GMT'+(offset>0?'-':'+')+Math.abs(offset);
 const options={operation:'review',version:null,day:'today',time:'18:00',timeZone:zone};
 const accepted=await f.request(a,path,{...options,includeCalendar:true}),local=await f.request(b,path,options);
 await f.request(b,path,{operation:'confirm',token:accepted.token},409);
 await f.request(a,path,{operation:'confirm',token:accepted.token});
 await f.request(b,path,{operation:'confirm',token:local.token});
 assert.deepEqual(f.dayReads,[]);
 const due=Date.now()-1_000;
 await f.db.prepare("UPDATE records SET data=json_set(data,'$.telegram.dueAt',?,'$.telegram.readyAt',?) WHERE kind='student-daily-agenda'").bind(due,due).run();
 f.blocked.add('partial-agenda');
 const tick=await f.tick();assert.equal(tick.status,200,await tick.text());
 assert.deepEqual(f.dayReads.map(v=>v.actor),[a]);
 assert.deepEqual(f.telegramSends.map(v=>v.chatId),['101']);
 assert.match(f.telegramSends[0].text,/At least 1 Google Calendar event/);
 assert.doesNotMatch(f.telegramSends[0].text,/Seminar|fixture detail|student-a/);
 const state=await f.request(a,path),other=await f.request(b,path);
 assert.equal(state.latest.calendarStatus,'partial');assert.ok(state.latest.calendarCheckedAt>=due);
 assert.equal(other.latest.status,'empty');assert.equal(other.latest.calendarStatus,undefined);
 const retry=await f.tick();assert.equal(retry.status,200);assert.equal(f.telegramSends.length,1);assert.equal(f.dayReads.length,1);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled private Telegram calendar consent binds one exact day and suppresses revoked-event delivery',{timeout:45_000},async t=>{
 const f=await setup(t,{telegram:true});
 const version=await f.connect(a,lanes.calendar);
 await f.connect(b,lanes.calendar);
 await f.linkTelegram(a,101);
 await f.linkTelegram(b,202);
 await f.sendTelegram(101,48001,'tomorrow');
 assert.deepEqual(f.dayReads,[]);
 const command='my Google Calendar tomorrow in Europe/London';
 const review=await f.sendTelegram(101,48002,command);
 const code=/confirm calendar day ([a-f0-9]{8})/i.exec(review)?.[1];
 assert.ok(code,'The explicit Calendar command should return an expiring code before any read');
 const approvedDate=/\b(\d{4}-\d{2}-\d{2})\b/.exec(review)?.[1];
 assert.ok(approvedDate&&review.includes('Europe/London'));
 assert.doesNotMatch(review,/Seminar student-a/);
 const confirmation='confirm calendar day '+code;
 assert.doesNotMatch(await f.sendTelegram(202,48003,confirmation),/Seminar student-a/);
 assert.doesNotMatch(await f.sendTelegram(101,48004,confirmation,{forward_date:Math.floor(Date.now()/1000)}),/Seminar student-a/);
 assert.deepEqual(f.dayReads,[]);
 f.blocked.add('partial-agenda');
 f.blocked.add('unsafe-agenda-title');
 const result=await f.sendTelegram(101,48005,confirmation);
 assert.match(result,/00:00 · Seminar student-a/);
 assert.match(result,/00:00 · Private event/);
 assert.doesNotMatch(result,/Untrusted|\u202e/);
 assert.match(result,/partial|additional events|more events|only part/i);
 assert.doesNotMatch(result,/Seminar student-b|fixture detail excluded/);
 assert.equal(f.dayReads.length,1);
 assert.equal(f.dayReads[0].actor,a);
 const localParts=utc=>Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',
  month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(utc))
  .filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 const dayText=({year,month,day})=>year+'-'+month+'-'+day;
 const {start,end}=f.dayReads[0],from=localParts(start),to=localParts(end);
 assert.equal(dayText(from),approvedDate);
 assert.equal(dayText(to),new Date(Date.parse(approvedDate+'T00:00:00Z')+86_400_000).toISOString().slice(0,10));
 assert.deepEqual([from.hour,from.minute,to.hour,to.minute],['00','00','00','00']);
 f.blocked.delete('partial-agenda');
 f.blocked.delete('unsafe-agenda-title');
 await f.sendTelegram(101,48006,confirmation);
 assert.equal(f.dayReads.length,1);
 const next=await f.sendTelegram(101,48007,command);
 const nextCode=/confirm calendar day ([a-f0-9]{8})/i.exec(next)?.[1];
 assert.ok(nextCode&&nextCode!==code);
 const pending=f.holdCalendarRead();
 const delivery=f.sendTelegram(101,48008,'confirm calendar day '+nextCode);
 await pending.started;
 try{await f.request(a,lanes.calendar.path,{operation:'disconnect',version});}finally{pending.release();}
 assert.doesNotMatch(await delivery,/Seminar student-a/);
 const second=await f.sendTelegram(202,48009,command);
 const otherCode=/confirm calendar day ([a-f0-9]{8})/i.exec(second)?.[1];
 assert.ok(otherCode&&otherCode!==nextCode);
 const other=await f.sendTelegram(202,48010,'confirm calendar day '+otherCode);
 assert.match(other,/Seminar student-b/);
 assert.doesNotMatch(other,/Seminar student-a|fixture detail excluded/);
 assert.deepEqual(f.dayReads.map(item=>item.actor),[a,a,b]);
 const [keys,records,updates]=await Promise.all([f.db.prepare('SELECT value FROM keys').all(),f.db.prepare('SELECT data FROM records').all(),
  f.db.prepare('SELECT payload,reply FROM telegram_updates').all()]);
 assert.doesNotMatch(JSON.stringify([keys.results,records.results,updates.results]),/Seminar student-|fixture detail excluded/);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled provider Inbox search finds older headers and binds the next page to both grants',{timeout:45_000},async t=>{
 const f=await setup(t,{content:true}),metadata=lanes.gmail.path,path=lanes.gmailContent.path;
 const metadataVersion=await f.connect(a,lanes.gmail),otherMeta=await f.connect(b,lanes.gmail);
 const version=await f.connect(a,lanes.gmailContent),otherVersion=await f.connect(b,lanes.gmailContent);
 const recent=await f.request(a,metadata,{operation:'read',version:metadataVersion,mode:'recent'});
 assert.deepEqual(recent.headers.map(h=>h.subject),['Header '+a]);
 const searches=()=>f.calls.filter(call=>call==='inbox-search').length;
 assert.equal(searches(),0);
 const input={operation:'searchInbox',version,metadataVersion,query:'Older fixture query in:anywhere',consent:'search'};
 await f.request(a,path,{...input,consent:'read'},400);
 const first=await f.request(a,path,input);
 assert.deepEqual(first.headers.map(h=>h.subject),['Older seminar '+a]);
 assert.ok(first.headers[0].resultKey);
 assert.ok(first.headers[0].draftSelection);
 assert.ok(first.headers[0].contentSelection);
 assert.equal(first.skipped,1);
 assert.ok(Number.isFinite(first.checkedAt));
 assert.equal(typeof first.cursor,'string');
 assert.equal(first.cursor.includes('fixture+search/next='),false);
 assert.doesNotMatch(JSON.stringify(first),/Archived seminar|private body|student-b/);

 const next={...input,cursor:first.cursor};
 await f.request(a,path,{...next,query:'Modified fixture query'},409);
 await f.request(b,path,{...next,version:otherVersion,metadataVersion:otherMeta},409);
 await f.request(a,path,{...next,cursor:'fixture+search/next='},409);
 assert.equal(searches(),1);
 const second=await f.request(a,path,next);
 assert.ok(second.headers.some(h=>h.subject==='Second seminar '+a));
 const repeated=second.headers.find(h=>h.subject==='Older seminar '+a);
 if(repeated)assert.equal(repeated.resultKey,first.headers[0].resultKey);
 assert.equal(second.cursor??null,null);
 assert.equal(searches(),2);
 f.blocked.add('inbox-search');
 await f.request(a,path,input,502);
 f.blocked.delete('inbox-search');
 await f.request(a,path,{operation:'disconnect',version});
 await f.request(a,path,next,409);
 assert.equal(searches(),3);
 assert.equal(f.calls.includes('gmail-content'),false);
 assert.deepEqual(f.modelRequests,[]);
 const records=await f.db.prepare('SELECT data FROM records').all();
 const keys=await f.db.prepare('SELECT value FROM keys').all();
 assert.doesNotMatch(JSON.stringify([records.results,keys.results]),/Older fixture query|Older seminar|fixture\+search\/next=/);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled Gmail summary requires the exact displayed source and separate model consent',{timeout:45_000},async t=>{
 const f=await setup(t,{content:true,summary:true}),metadata=lanes.gmail.path,bodyPath=lanes.gmailContent.path;
 const metaA=await f.connect(a,lanes.gmail),metaB=await f.connect(b,lanes.gmail);
 const bodyA=await f.connect(a,lanes.gmailContent),bodyB=await f.connect(b,lanes.gmailContent);
 const selection=(await f.request(a,metadata,{operation:'read',mode:'recent',version:metaA})).headers[0].contentSelection;
 const read={operation:'readContent',version:bodyA,metadataVersion:metaA,selection,consent:'read'};
 const shown=await f.request(a,bodyPath,read);
 assert.match(shown.body,/Keep <b>this literal<\/b>/);
 assert.equal(f.modelRequests.length,0);
 const input={operation:'summarizeContent',version:bodyA,metadataVersion:metaA,selection,summaryProof:shown.summaryProof,consent:'summarize'};
 await f.request(a,bodyPath,{...input,consent:'read'},400);
 assert.equal(typeof shown.summaryProof,'string');
 await f.request(b,bodyPath,{...input,version:bodyB,metadataVersion:metaB},409);
 f.blocked.add('gmail-content-changed-body');
 await f.request(a,bodyPath,input,409);
 f.blocked.delete('gmail-content-changed-body');
 assert.equal(f.modelRequests.length,0,'none of the unconsented, cross-student or stale cases reach the model');

 const result=await f.request(a,bodyPath,input);
 assert.equal(result.summary,'The message says to keep the marked text literal.');
 assert.ok(Number.isFinite(result.checkedAt));
 assert.equal(f.modelRequests.length,1);
 const [sent]=f.modelRequests;
 assert.equal(sent.model,'gpt-6.1-terra');
 assert.equal(sent.store,false);
 assert.ok(!sent.tools?.length);
 const outbound=JSON.stringify(sent);
 assert.match(outbound,/Keep <b>this literal<\/b>/);
 assert.doesNotMatch(outbound,/Header student-a|example@example.invalid|fixture-attachment|fixture-pixel|student-b/);

 f.blocked.add('summary-change-after-model');
 await f.request(a,bodyPath,input,409);
 assert.equal(f.modelRequests.length,2);
 f.blocked.delete('summary-change-after-model');
 f.blocked.delete('gmail-content-changed-body');
 await f.request(a,bodyPath,{operation:'disconnect',version:bodyA});
 await f.request(a,bodyPath,input,409);
 assert.equal(f.modelRequests.length,2);
 const keys=await f.db.prepare('SELECT value FROM keys').all();
 const rows=await f.db.prepare('SELECT data FROM records').all();
 assert.doesNotMatch(JSON.stringify([keys.results,rows.results]),/Keep <b>this literal|marked text literal/);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled Gmail content consent reads only the exact selected message for each student',{timeout:45_000},async t=>{
 const f=await setup(t,{content:true}),metadata=lanes.gmail.path,bodyPath=lanes.gmailContent.path;
 const metadataA=await f.connect(a,lanes.gmail),metadataB=await f.connect(b,lanes.gmail);
 const bodyA=await f.connect(a,lanes.gmailContent),bodyB=await f.connect(b,lanes.gmailContent);
 const pick=async(actor,version)=>(await f.request(actor,metadata,{operation:'read',version,mode:'recent'})).headers[0];
 const chosenA=await pick(a,metadataA),chosenB=await pick(b,metadataB);
 assert.equal(typeof chosenA.contentSelection,'string');
 assert.notEqual(chosenA.contentSelection,chosenB.contentSelection);
 const contentReads=()=>f.calls.filter(x=>x==='gmail-content').length;
 assert.equal(contentReads(),0);
 const input={operation:'readContent',version:bodyA,metadataVersion:metadataA,selection:chosenA.contentSelection,consent:'read'};
 const {consent,...unreviewed}=input;
 assert.equal(consent,'read');
 await f.request(a,bodyPath,unreviewed,400);
 await f.request(b,bodyPath,{...input,version:bodyB,metadataVersion:metadataB},409);
 assert.equal(contentReads(),0);
 const left=await f.request(a,bodyPath,input);
 assert.equal(left.header.subject,'Header '+a);
 assert.equal(left.body,'Private message for '+a+'\nKeep <b>this literal</b>.');
 assert.ok(Number.isFinite(left.checkedAt));
 assert.equal(left.summaryProof,undefined);
 assert.doesNotMatch(JSON.stringify(left),/fixture-pixel|notes\.txt|fixture-attachment|fixture-attached-inline-data|Private message for student-b/);
 const right=await f.request(b,bodyPath,{...input,version:bodyB,metadataVersion:metadataB,selection:chosenB.contentSelection});
 assert.match(right.body,/Private message for student-b/);

 f.blocked.add('gmail-content');
 await f.request(a,bodyPath,input,502);
 f.blocked.delete('gmail-content');
 f.blocked.add('gmail-content-new-header');
 await f.request(a,bodyPath,input,409);
 f.blocked.delete('gmail-content-new-header');
 f.blocked.add('gmail-content-html-only');
 await f.request(a,bodyPath,input,422);
 f.blocked.delete('gmail-content-html-only');
 await f.request(a,bodyPath,{operation:'disconnect',version:bodyA});
 const before=contentReads();
 await f.request(a,bodyPath,input,409);
 assert.equal(contentReads(),before);
 assert.equal((await pick(a,metadataA)).subject,'Header '+a,'the separate metadata grant remains usable');
 const records=await f.db.prepare('SELECT data FROM records').all();
 const keys=await f.db.prepare('SELECT value FROM keys').all();
 assert.doesNotMatch(JSON.stringify({records:records.results,keys:keys.results}),/Private message for|this literal|fixture-attachment/);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled selected Gmail body opens an editable private commitment and saves one verified receipt',{timeout:45_000},async t=>{
 const f=await setup(t,{study:true,content:true,capture:true});
 const day=base+'/day?day=tomorrow&zone=UTC',headerPath=lanes.gmail.path,contentPath=lanes.gmailContent.path;
 const deadline=gmailNoticeDate,quote='Private forwarded quote with unrelated fixture instructions';
 f.gmailBodies.set(a,'Maya asked me to share the seminar slides by '+deadline+' at 14:00 UTC.\n\n> '+quote);
 f.gmailBodies.set(b,'Could you share the lab summary?');
 async function open(actor){
  const metadataVersion=await f.connect(actor,lanes.gmail),version=await f.connect(actor,lanes.gmailContent);
  const {headers}=await f.request(actor,headerPath,{operation:'read',version:metadataVersion,mode:'recent'});
  return {version,metadataVersion,selection:headers[0].contentSelection};
 }
 const own=await open(a),peer=await open(b);
 const fullReads=()=>f.calls.filter(call=>call==='gmail-content').length;
 assert.equal(fullReads(),0);
 const read=(actor,binding)=>f.request(actor,contentPath,{operation:'readContent',...binding,consent:'read'});
 const exact=await read(a,own),other=await read(b,peer);
 assert.equal(typeof exact.commitmentProof,'string');assert.equal(typeof exact.calendarProof,'string');
 assert.notEqual(exact.commitmentProof,other.commitmentProof);
 const language={operation:'draftBodyCommitment',commitmentProof:exact.commitmentProof,timeZone:'UTC'};
 const beforeProofRejections=fullReads();
 await f.request(a,contentPath,{...language,commitmentProof:exact.calendarProof},409);
 await f.request(b,contentPath,language,409);
 assert.equal(fullReads(),beforeProofRejections,'foreign and wrong-purpose proofs are refused before requesting email content');
 const preview=await f.request(a,contentPath,language);
 assert.equal(preview.phase,'draft');assert.equal(preview.fields.person,'Maya');
 assert.equal(preview.fields.date,deadline);assert.equal(preview.fields.time,'14:00');
 assert.doesNotMatch(JSON.stringify(preview.fields),/example@example\.invalid|unrelated fixture instructions/);
 const otherDraft=await f.request(b,contentPath,{...language,commitmentProof:other.commitmentProof});
 assert.equal(otherDraft.fields.personState,'unresolved');assert.equal(otherDraft.fields.date,'');assert.equal(otherDraft.fields.time,'');
 assert.deepEqual((await f.request(a,day)).commitments,[]);
 const fields={task:'Share the updated seminar slides',person:preview.fields.person,personState:'named',date:preview.fields.date,time:preview.fields.time,timeZone:preview.fields.timeZone,followUp:null};
 const reviewBody={operation:'reviewBodyCommitment',draftToken:preview.draftToken,fields};
 const first=await f.request(a,contentPath,reviewBody);
 assert.equal(first.phase,'review');assert.equal(first.fields.task,fields.task);
 const confirm=(actor,token,status=200,approved=true)=>f.request(actor,contentPath,{operation:'confirmBodyCommitment',token,approved},status);
 await confirm(a,first.token,400,false);
 await confirm(b,first.token,409);
 f.blocked.add('gmail-content-changed-body');await confirm(a,first.token,409);f.blocked.delete('gmail-content-changed-body');
 assert.deepEqual((await f.request(a,day)).commitments,[]);
 const fresh=await read(a,own),freshDraft=await f.request(a,contentPath,{...language,commitmentProof:fresh.commitmentProof});
 const second=await f.request(a,contentPath,{...reviewBody,draftToken:freshDraft.draftToken});
 const saved=await confirm(a,second.token);
 assert.equal(saved.phase,'saved');
 const beforeReceipt=fullReads();
 f.blocked.add('gmail-content-changed-body');assert.equal((await confirm(a,second.token)).phase,'saved');
 assert.equal(fullReads(),beforeReceipt,'the exact local receipt does not depend on rereading the body');
 const ownDay=await f.request(a,day);
 assert.equal(ownDay.commitments.length,1);
 const commitment=ownDay.commitments[0];
 assert.equal(commitment.fields.task,fields.task);assert.equal(commitment.fields.person,'Maya');assert.equal(commitment.gmailSource,true);
 const source={operation:'followupSource',id:commitment.id,itemVersion:commitment.version};
 await f.request(b,headerPath,source,409);
 assert.deepEqual(await f.request(a,headerPath,source),{header:exact.header});
 assert.equal(fullReads(),beforeReceipt,'saved provenance reopens the verified header without the email body');
 assert.deepEqual(ownDay.reminders,[],'the approved deadline-only commitment has no scheduled follow-up');
 assert.deepEqual((await f.request(b,day)).commitments,[]);
 f.blocked.delete('gmail-content-changed-body');
 const followUp={date:deadline,time:'09:00',timeZone:'UTC'};
 const peerFields={task:'Share the lab summary',person:'',personState:'none',date:deadline,time:'17:00',timeZone:'UTC',followUp};
 const peerReview=await f.request(b,contentPath,{operation:'reviewBodyCommitment',draftToken:otherDraft.draftToken,fields:peerFields});
 const peerSaved=await confirm(b,peerReview.token);
 assert.equal(peerSaved.fields.time,'17:00','the receipt identifies the deadline');
 assert.deepEqual(peerSaved.fields.followUp,followUp);
 const peerDay=await f.request(b,day);
 assert.equal(peerDay.commitments.length,1);assert.equal(peerDay.commitments[0].fields.personState,'none');
 assert.equal(peerDay.reminders[0].at,Date.parse(deadline+'T09:00:00Z'));
 assert.equal(peerDay.reminders[0].telegram,false);
 assert.equal((await f.request(a,day)).commitments.length,1);
 const stored=await f.db.prepare('SELECT value FROM keys').all(),records=await f.db.prepare('SELECT data FROM records').all();
 assert.doesNotMatch(JSON.stringify([stored.results,records.results]),/unrelated fixture instructions|The body changed|Could you share the lab summary/);
 assert.deepEqual(f.modelRequests,[]);assert.equal(f.events.size,0);assert.deepEqual(f.telegramSends,[]);assert.deepEqual(f.unexpected,[]);
});

test('compiled selected Gmail event capture stays private, rechecks its proof, and requires a separate reviewed Google write',{timeout:45_000},async t=>{
 const f=await setup(t,{content:true,capture:true}),metadata=lanes.gmail.path,content=lanes.gmailContent.path,capture='/api/student-workspace/calendar-capture',event=lanes.event.path;
 const metadataA=await f.connect(a,lanes.gmail),metadataB=await f.connect(b,lanes.gmail);
 const contentA=await f.connect(a,lanes.gmailContent),contentB=await f.connect(b,lanes.gmailContent);
 const calendarA=await f.connect(a,lanes.calendar),calendarB=await f.connect(b,lanes.calendar);
 const pick=async(actor,version)=>(await f.request(actor,metadata,{operation:'read',version,mode:'recent'})).headers[0].contentSelection;
 const selectionA=await pick(a,metadataA),selectionB=await pick(b,metadataB);
 f.blocked.add('gmail-calendar-notice');
 const read={operation:'readContent',version:contentA,metadataVersion:metadataA,selection:selectionA,consent:'read'};
 const message=await f.request(a,content,read);
 assert.equal(typeof message.calendarProof,'string');
 assert.match(message.body,/Title: Algebra seminar/);
 assert.equal(f.modelRequests.length,0,'capture never sends Gmail content to a model');
 await f.request(a,capture,{operation:'captureGmailMessage'},409);
 await f.request(a,capture,{operation:'captureGmailMessage',calendarProof:message.calendarProof,extra:true},400);
 await f.request(b,capture,{operation:'captureGmailMessage',calendarProof:message.calendarProof},409);
 const preview=await f.request(a,capture,{operation:'captureGmailMessage',calendarProof:message.calendarProof});
 assert.deepEqual(preview.fields,{title:'Algebra seminar',start:gmailNoticeDate+'T14:00:00.000Z',end:gmailNoticeDate+'T15:00:00.000Z',timeZone:'Europe/London',location:'Science Hall',allDay:false});
 assert.equal(f.events.size,0,'capture is review-only');
 await f.request(a,capture,{operation:'export',approved:false,token:preview.token},409);
 const exported=await f.request(a,capture,{operation:'export',approved:true,token:preview.token});
 assert.match(exported,/BEGIN:VCALENDAR/);assert.match(exported,/SUMMARY:Algebra seminar/);
 const changed=await f.request(a,content,read);
 f.blocked.add('gmail-content-changed-body');
 await f.request(a,capture,{operation:'captureGmailMessage',calendarProof:changed.calendarProof},409);
 f.blocked.delete('gmail-content-changed-body');
 const fresh=await f.request(a,content,read);
 const reviewed=await f.request(a,event,{operation:'review-capture',token:(await f.request(a,capture,{operation:'captureGmailMessage',calendarProof:fresh.calendarProof})).token,readVersion:calendarA,version:null});
 assert.equal(reviewed.source,'capture');assert.equal(reviewed.fields.title,'Algebra seminar');assert.equal(f.events.size,0);
 const authorization=await f.request(a,event,{operation:'authorize',version:reviewed.version});
 await f.request(a,f.callback(a,lanes.event,authorization.url),undefined,303);
 const ready=await f.request(a,event);assert.equal(ready.phase,'ready');
 const created=await f.request(a,event,{operation:'create',version:ready.version});
 assert.equal(created.phase,'verified');assert.equal(f.events.size,1);
 assert.equal([...f.events.values()][0].summary,'Algebra seminar');
 await f.request(a,content,{operation:'disconnect',version:contentA});
 await f.request(a,capture,{operation:'captureGmailMessage',calendarProof:fresh.calendarProof},409);
 assert.equal((await f.request(a,event)).phase,'verified','revoking Gmail preserves an existing receipt');
 const otherMessage=await f.request(b,content,{...read,version:contentB,metadataVersion:metadataB,selection:selectionB});
 const otherPreview=await f.request(b,capture,{operation:'captureGmailMessage',calendarProof:otherMessage.calendarProof});
 const otherReview=await f.request(b,event,{operation:'review-capture',token:otherPreview.token,readVersion:calendarB,version:null});
 const otherAuthorization=await f.request(b,event,{operation:'authorize',version:otherReview.version});
 await f.request(b,f.callback(b,lanes.event,otherAuthorization.url),undefined,303);
 const otherReady=await f.request(b,event);
 assert.equal(otherReady.phase,'ready');
 await f.request(b,content,{operation:'disconnect',version:contentB});
 await f.request(b,capture,{operation:'export',approved:true,token:otherPreview.token},409);
 await f.request(b,event,{operation:'create',version:otherReady.version},409);
 assert.equal(f.events.size,1,'the revoked pending approval receives no provider insertion');
 assert.equal(f.modelRequests.length,0,'every calendar path remains model-free');
 const persisted=JSON.stringify((await f.db.prepare('SELECT value FROM keys').all()).results)+JSON.stringify((await f.db.prepare('SELECT data FROM records').all()).results);
 assert.doesNotMatch(persisted,/Algebra seminar|Science Hall|Title: Algebra seminar|Private message/);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled assisted Inbox drafting uses only consented text and saves only a reviewed edit',{timeout:45_000},async t=>{
 const f=await setup(t,{assist:true}),path=lanes.gmail.path;
 const aVersion=await f.connect(a,lanes.gmail),bVersion=await f.connect(b,lanes.gmail);
 const read=(actor,version)=>f.request(actor,path,{operation:'read',version,mode:'recent'});
 const selection=(await read(a,aVersion)).headers[0].draftSelection;
 const other=(await read(b,bVersion)).headers[0].draftSelection;
 const open=(actor,version,pick)=>f.request(actor,path,{operation:'openReplyDraft',version,selection:pick});
 const request={operation:'suggestReplyDraft',version:aVersion,selection,instructions:'Confirm Wednesday and thank them.',context:'The invitation offers Wednesday or Thursday.',consent:'generate'};
 const opened=await open(a,aVersion,selection);
 assert.equal(opened.body,null);
 const {consent:unused,...withoutConsent}=request;
 assert.equal(unused,'generate');
 await f.request(a,path,withoutConsent,400);
 await f.request(b,path,{...request,version:bVersion},409);
 assert.equal(f.modelRequests.length,0);
 const response=await f.request(a,path,request);
 assert.deepEqual(response,{body:'Thanks for the invite. Wednesday works for me.'});
 assert.equal(opened.suggestionEnabled,true);
 assert.equal(f.modelRequests.length,1);
 const [sent]=f.modelRequests;
 assert.equal(sent.model,'gpt-6.1-terra');
 assert.equal(sent.store,false);
 assert.ok(!sent.tools?.length);
 const forwarded=JSON.stringify(sent);
 assert.match(forwarded,/Confirm Wednesday and thank them/);
 assert.match(forwarded,/The invitation offers Wednesday or Thursday/);
 assert.doesNotMatch(forwarded,/Header student-a|example@example.invalid|fixture-header|fixture mail body excluded/);
 assert.equal((await open(a,aVersion,selection)).body,null);
 assert.equal((await open(b,bVersion,other)).body,null);
 const beforeSave=await f.db.prepare("SELECT COUNT(*) AS total FROM records WHERE kind='student-gmail-reply-draft'").first();
 assert.equal(beforeSave.total,0);

 const body='Thank you. Wednesday afternoon works for me.';
 const edited=await f.request(a,path,{operation:'reviewReplyDraft',version:aVersion,selection,body});
 assert.deepEqual(await f.request(a,path,{operation:'confirmReplyDraft',version:aVersion,token:edited.token,confirmed:true}),{saved:true,body});
 assert.equal((await open(a,aVersion,selection)).body,body);
 assert.equal((await open(b,bVersion,other)).body,null);

 f.blocked.add('draft-model');
 await f.request(a,path,request,502);
 f.blocked.delete('draft-model');
 f.blocked.add('draft-incomplete');
 await f.request(a,path,request,502);
 assert.equal((await open(a,aVersion,selection)).body,body);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled assisted Inbox drafting can use the signed model runtime without a local key',{timeout:30_000},async t=>{
 const f=await setup(t,{assist:'runtime'}),path=lanes.gmail.path;
 const version=await f.connect(a,lanes.gmail);
 const selection=(await f.request(a,path,{operation:'read',version,mode:'recent'})).headers[0].draftSelection;
 assert.equal((await f.request(a,path,{operation:'openReplyDraft',version,selection})).suggestionEnabled,true);
 const suggestion=await f.request(a,path,{operation:'suggestReplyDraft',version,selection,consent:'generate',instructions:'Confirm Wednesday without adding facts.'});
 assert.match(suggestion.body,/Wednesday/);
 assert.equal(f.modelRequests.length,1);
 assert.equal(f.modelRequests[0].store,false);
 assert.match(JSON.stringify(f.modelRequests[0].input),/Confirm Wednesday without adding facts/);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled explicit private brief includes current Calendar evidence and survives provider failure',{timeout:45_000},async t=>{
 const f=await setup(t,{study:true}),path=base+'/day',calendarPath=lanes.calendar.path;
 const link=await f.connect(a,lanes.calendar);
 await f.connect(b,lanes.calendar);
 const reminder='return the lab notebook';
 const draft=await f.request(a,path,{text:'Remind me to '+reminder+' tomorrow at 16:00 UTC',timeZone:'UTC'});
 assert.equal(draft.stage,'review');
 assert.equal((await f.request(a,path,{text:'confirm reminder',version:draft.version})).stage,'saved');
 const calls=()=>f.calls.filter(x=>x==='calendar').length;
 const before=calls(),ordinary=await f.request(a,path+'?day=tomorrow&zone=UTC');
 assert.equal(ordinary.items.length,1);
 assert.equal(ordinary.googleCalendar,undefined);
 assert.equal(calls(),before);
 const input={operation:'calendar-brief',day:'tomorrow',zone:'UTC',expectedDate:ordinary.date};
 f.blocked.add('partial-agenda');
 const left=await f.request(a,path,input);
 assert.equal(left.googleCalendar.state,'checked');
 assert.equal(left.googleCalendar.partial,true);
 assert.ok(Number.isFinite(left.googleCalendar.checkedAt));
 assert.deepEqual(left.googleCalendar.events,[{title:'Seminar '+a,time:'00:00'}]);
 assert.equal(left.items[0].title,reminder);
 assert.doesNotMatch(JSON.stringify(left),/fixture detail excluded/);
 f.blocked.delete('partial-agenda');
 const right=await f.request(b,path,input);
 assert.deepEqual(right.items,[]);
 assert.deepEqual(right.googleCalendar.events,[{title:'Seminar '+b,time:'00:00'}]);
 assert.equal(right.googleCalendar.partial,false);

 const beforeStale=calls();
 await f.request(a,path,{...input,expectedDate:'2020-01-01'},409);
 assert.equal(calls(),beforeStale);
 f.blocked.add('calendar');
 const failed=await f.request(a,path,input);
 assert.deepEqual(failed.googleCalendar,{state:'unavailable'});
 assert.equal(failed.items[0].title,reminder);
 f.blocked.delete('calendar');
 const pending=f.holdCalendarRead(),inFlight=f.request(a,path,input);
 await Promise.race([pending.started,inFlight.then(()=>assert.fail('Calendar request did not reach the provider'))]);
 try{await f.request(a,calendarPath,{operation:'disconnect',version:link});}finally{pending.release();}
 const retired=await inFlight;
 assert.ok(['disconnected','unavailable'].includes(retired.googleCalendar.state));
 assert.equal(retired.googleCalendar.events,undefined);
 assert.equal(retired.items[0].title,reminder);
 const disconnected=await f.request(a,path,input);
 assert.deepEqual(disconnected.googleCalendar,{state:'disconnected'});
 assert.equal(calls(),beforeStale+2);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled day Inbox check stays scoped, uses metadata only and leaves other sources independent',{timeout:45_000},async t=>{
 const f=await setup(t,{study:true}),path=base+'/day',input={operation:'gmail-brief'};
 assert.deepEqual(await f.request(a,path,input),{state:'disconnected'});
 const av=await f.connect(a,lanes.gmail);await f.connect(b,lanes.gmail);await f.connect(a,lanes.calendar);
 const ordinary=await f.request(a,path+'?day=tomorrow&zone=UTC');assert.equal(ordinary.googleCalendar,undefined);
 assert.equal(f.calls.filter(call=>call==='gmail').length,0);
 const calendar={operation:'calendar-brief',day:'tomorrow',zone:'UTC',expectedDate:ordinary.date};
 const expected=(await f.request(a,path,calendar)).googleCalendar.events;
 const before=f.calls.length;
 const first=await f.request(a,path,input),second=await f.request(b,path,input);
 assert.equal(first.state,'checked');assert.ok(Number.isFinite(first.checkedAt));assert.equal(first.partial,false);
 assert.deepEqual(first.headers,[{subject:'Header '+a,from:'example@example.invalid',received:f.receivedAt}]);
 assert.equal(second.headers[0].subject,'Header '+b);
 assert.deepEqual(f.calls.slice(before),['gmail','gmail','gmail','gmail']);
 f.blocked.add('gmail');
 assert.deepEqual(await f.request(a,path,input),{state:'unavailable'});
 assert.deepEqual((await f.request(a,path,calendar)).googleCalendar.events,expected);
 f.blocked.delete('gmail');
 await f.request(a,lanes.gmail.path,{operation:'disconnect',version:av});
 assert.deepEqual(await f.request(a,path,input),{state:'disconnected'});
 assert.equal((await f.request(b,path,input)).headers[0].subject,'Header '+b);
 assert.deepEqual(f.modelRequests,[]);assert.deepEqual(f.unexpected,[]);
});

test('compiled student chat keeps a private attention brief local and reads named Calendar and Gmail sources once',{timeout:45_000},async t=>{
 const f=await setup(t,{study:true}),chat=base+'/chat',day=base+'/day';
 const tomorrow=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
 const capture=await f.request(a,day,{text:'I promised Maya I would return the attention briefing notes tomorrow at 16:00',timeZone:'UTC'});
 const fields={task:'Return the attention briefing notes',person:'Maya',personState:'named',date:tomorrow,time:'16:00',timeZone:'UTC',followUp:null};
 const reviewed=await f.request(a,day,{operation:'review-commitment',version:capture.version,fields});
 assert.equal((await f.request(a,day,{text:'confirm reminder',version:reviewed.version})).stage,'saved');
 const send=(actor,text)=>f.request(actor,chat,{operation:'send',text,timeZone:'UTC',requestId:crypto.randomUUID()});
 const local=await send(a,'What needs my attention tomorrow?');
 assert.deepEqual(local.messages,[]);assert.equal(local.review,null);
 assert.equal(local.attentionBrief.day,'tomorrow');assert.equal(local.attentionBrief.date,tomorrow);assert.equal(local.attentionBrief.timeZone,'UTC');assert.ok(Number.isFinite(local.attentionBrief.checkedAt));
 assert.deepEqual(local.attentionBrief.items,[{time:'16:00',title:'Return the attention briefing notes',kind:'Commitment deadline'}]);
 assert.deepEqual(local.attentionBrief.overdue,[]);
 assert.deepEqual(local.attentionBrief.googleCalendar,{state:'not-requested'});
 assert.deepEqual(local.attentionBrief.gmail,{state:'not-requested'});
 assert.equal(f.calls.filter(call=>call==='calendar'||call==='gmail').length,0,'a local attention question does not read providers');
 assert.deepEqual(f.modelRequests,[]);
 assert.deepEqual(await f.request(a,chat),{messages:[],review:null});

 const calendarA=await f.connect(a,lanes.calendar),gmailA=await f.connect(a,lanes.gmail);
 await f.connect(b,lanes.calendar);await f.connect(b,lanes.gmail);
 const detailed=await send(a,'Show my schedule tomorrow with Google Calendar and Gmail');
 assert.deepEqual(detailed.messages,[]);assert.equal(detailed.review,null);
 assert.equal(detailed.attentionBrief.day,'tomorrow');assert.equal(detailed.attentionBrief.date,tomorrow);assert.equal(detailed.attentionBrief.timeZone,'UTC');assert.ok(Number.isFinite(detailed.attentionBrief.checkedAt));
 assert.deepEqual(detailed.attentionBrief.items,local.attentionBrief.items);assert.deepEqual(detailed.attentionBrief.overdue,[]);
 assert.equal(detailed.attentionBrief.googleCalendar.state,'checked');assert.ok(Number.isFinite(detailed.attentionBrief.googleCalendar.checkedAt));assert.equal(detailed.attentionBrief.googleCalendar.partial,false);
 assert.deepEqual(detailed.attentionBrief.googleCalendar.events,[{title:'Seminar '+a,time:'00:00'}]);
 assert.equal(detailed.attentionBrief.gmail.state,'checked');assert.ok(Number.isFinite(detailed.attentionBrief.gmail.checkedAt));assert.equal(detailed.attentionBrief.gmail.partial,false);
 assert.deepEqual(detailed.attentionBrief.gmail.headers,[{subject:'Header '+a,from:'example@example.invalid',received:f.receivedAt}]);
 assert.deepEqual(f.modelRequests,[]);assert.equal(f.events.size,0,'an attention brief creates no Calendar event');
 assert.deepEqual(await f.request(a,chat),{messages:[],review:null});

 const peer=await send(b,'Show my schedule tomorrow with Google Calendar and Gmail');
 assert.deepEqual(peer.attentionBrief.items,[]);assert.deepEqual(peer.attentionBrief.overdue,[]);
 assert.deepEqual(peer.attentionBrief.googleCalendar.events,[{title:'Seminar '+b,time:'00:00'}]);
 assert.deepEqual(peer.attentionBrief.gmail.headers,[{subject:'Header '+b,from:'example@example.invalid',received:f.receivedAt}]);
 assert.doesNotMatch(JSON.stringify(peer.attentionBrief),/student-a|attention briefing notes|Maya/);

 await f.request(a,lanes.calendar.path,{operation:'disconnect',version:calendarA});
 await f.request(a,lanes.gmail.path,{operation:'disconnect',version:gmailA});
 const disconnected=await send(a,'Show my schedule tomorrow with Google Calendar and Gmail');
 assert.deepEqual(disconnected.attentionBrief.googleCalendar,{state:'disconnected'});
 assert.deepEqual(disconnected.attentionBrief.gmail,{state:'disconnected'});
 assert.deepEqual(disconnected.attentionBrief.items,local.attentionBrief.items);assert.deepEqual(disconnected.attentionBrief.overdue,[]);
 assert.deepEqual(await f.request(a,chat),{messages:[],review:null});
 assert.deepEqual(f.modelRequests,[]);assert.deepEqual(f.unexpected,[]);
});

test('compiled Calendar day brief requires a current opt-in and drops a response after opt-out',{timeout:45_000},async t=>{
 const f=await setup(t,{study:true}),dayPath=base+'/day',calendarPath=lanes.calendar.path;
 const version=await f.connect(a,lanes.calendar);
 const peerVersion=await f.connect(b,lanes.calendar);
 const reminder='bring the seminar handout';
 const draft=await f.request(a,dayPath,{text:'Remind me to '+reminder+' tomorrow at 16:00 UTC',timeZone:'UTC'});
 assert.equal((await f.request(a,dayPath,{text:'confirm reminder',version:draft.version})).stage,'saved');
 const local=await f.request(a,dayPath+'?day=tomorrow&zone=UTC');
 const manual={operation:'calendar-brief',day:'tomorrow',zone:'UTC',expectedDate:local.date};
 const setting={operation:'set-day-brief-preference',version,revision:null,enabled:true};
 const eventReads=()=>f.calls.filter(call=>call==='calendar').length;
 const before=eventReads();
 assert.deepEqual((await f.request(a,calendarPath)).dayBriefPreference,{enabled:false,revision:null});
 assert.deepEqual((await f.request(b,calendarPath)).dayBriefPreference,{enabled:false,revision:null});
 await f.request(a,dayPath,{...manual,automaticRevision:'00000000-0000-4000-8000-000000000001'},409);
 await f.request(b,calendarPath,setting,409);
 const enabled=await f.request(a,calendarPath,setting);
 assert.equal(enabled.dayBriefPreference.enabled,true);
 const revision=enabled.dayBriefPreference.revision;
 assert.equal(typeof revision,'string');
 await f.request(a,calendarPath,{...setting,enabled:false},409);
 const automatic={...manual,automaticRevision:revision};
 await f.request(b,dayPath,automatic,409);
 assert.equal(eventReads(),before,'only reading the selected day with current consent may query events');
 const checked=await f.request(a,dayPath,automatic);
 assert.equal(checked.googleCalendar.state,'checked');
 assert.ok(Number.isFinite(checked.googleCalendar.checkedAt));
 assert.deepEqual(checked.googleCalendar.events,[{title:'Seminar '+a,time:'00:00'}]);
 assert.equal(checked.items[0].title,reminder);
 const peer=await f.request(b,dayPath,manual);
 assert.deepEqual(peer.googleCalendar.events,[{title:'Seminar '+b,time:'00:00'}]);
 assert.deepEqual(peer.items,[]);

 f.blocked.add('calendar');
 const unavailable=await f.request(a,dayPath,automatic);
 assert.deepEqual(unavailable.googleCalendar,{state:'unavailable'});
 assert.equal(unavailable.items[0].title,reminder);
 f.blocked.delete('calendar');
 const hold=f.holdCalendarRead(),pending=f.request(a,dayPath,automatic,409);
 await Promise.race([hold.started,pending.then(()=>assert.fail('Automatic read did not reach the fixture provider'))]);
 try{
  const disabled=await f.request(a,calendarPath,{...setting,revision,enabled:false});
  assert.equal(disabled.dayBriefPreference.enabled,false);
  assert.notEqual(disabled.dayBriefPreference.revision,revision);
 }finally{hold.release();}
 const retired=await pending;
 assert.equal(retired.googleCalendar,undefined);
 const afterDisable=eventReads();
 await f.request(a,dayPath,automatic,409);
 assert.equal(eventReads(),afterDisable);
 assert.equal((await f.request(a,dayPath+'?day=tomorrow&zone=UTC')).items[0].title,reminder);
 assert.equal((await f.request(a,dayPath,manual)).googleCalendar.state,'checked');
 const current=await f.request(a,calendarPath);
 const reenabled=await f.request(a,calendarPath,{...setting,revision:current.dayBriefPreference.revision});
 await f.request(a,calendarPath,{operation:'disconnect',version});
 const nextVersion=await f.connect(a,lanes.calendar);
 assert.notEqual(nextVersion,version);
 assert.deepEqual((await f.request(a,calendarPath)).dayBriefPreference,{enabled:false,revision:null});
 const afterReconnect=eventReads();
 await f.request(a,dayPath,{...manual,automaticRevision:reenabled.dayBriefPreference.revision},409);
 assert.equal(eventReads(),afterReconnect);
 assert.equal((await f.request(b,calendarPath)).version,peerVersion);
 assert.deepEqual((await f.request(b,calendarPath)).dayBriefPreference,{enabled:false,revision:null});
 assert.deepEqual(f.unexpected,[]);
});

test('compiled signed self-leave disconnects one student and restoration requires a fresh connection',{timeout:45_000},async t=>{
 const f=await setup(t),self=base+'/self-access',admin='/api/student-workspace-access',owner='fixture-owner';
 await f.connect(a,lanes.gmail);await f.connect(b,lanes.gmail);
 const labelPrefix=async actor=>{
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['student-journal-v1',owner,actor])));
  return 'student-gmail-label:student-journal:'+Buffer.from(digest).toString('hex');
 };
 const own=await labelPrefix(a),peer=await labelPrefix(b);
 const removed=[own+':one',own+':two'],retained=[own,own+';adjacent',peer+':one'];
 for(const key of [...removed,...retained])await f.db.prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?)').bind(key,'{}',Date.now()).run();
 const review=await f.request(a,self,{operation:'review'});
 assert.equal(review.status,'review');
 assert.equal((await f.request(a,lanes.gmail.path)).phase,'connected');
 await f.request(b,self,{operation:'leave',token:review.token},409);
 assert.deepEqual(await f.request(a,self,{operation:'leave',token:review.token}),{status:'left'});
 for(const key of removed)assert.equal(await f.db.prepare('SELECT key FROM keys WHERE key=?').bind(key).first(),null);
 for(const key of retained)assert.equal((await f.db.prepare('SELECT key FROM keys WHERE key=?').bind(key).first()).key,key);
 await f.request(a,lanes.gmail.path,undefined,404);
 assert.equal((await f.request(b,lanes.gmail.path)).phase,'connected');
 const state=(await f.request(owner,admin)).participants.find(item=>item.actor===a);
 assert.equal(state.active,false);
 await f.request(owner,admin,{actor:a,active:true,generation:state.generation});
 assert.equal((await f.request(a,lanes.gmail.path)).phase,'disconnected');
 await f.request(a,self,{operation:'leave',token:review.token},409);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student Gmail draft copies require exact approval and survive readback uncertainty without a second create',{timeout:45_000},async t=>{
 const f=await setup(t,{content:true,draftWrite:true}),mail=lanes.gmail.path,draftApi=lanes.gmailDraft.path;
 const versions={};
 for(const actor of [a,b]){
  versions[actor]=await f.connect(actor,lanes.gmail);
  await f.connect(actor,lanes.gmailContent);
 }
 const privateOp=(actor,operation,fields={})=>f.request(actor,mail,{operation,version:versions[actor],...fields});
 const selection={};
 for(const actor of [a,b])selection[actor]=(await privateOp(actor,'read',{mode:'recent'})).headers[0].draftSelection;
 const copy=(actor,operation,revision,expected=200,selected=selection[actor])=>f.request(actor,draftApi,
  {operation,version:versions[actor],selection:selected,...(revision?{revision}:{})},expected);
 const save=async(actor,body)=>{
  const result=await privateOp(actor,'reviewReplyDraft',{selection:selection[actor],body});
  await privateOp(actor,'confirmReplyDraft',{token:result.token,confirmed:true});
 };
 const creates=()=>f.calls.filter(call=>call==='gmail-draft-create').length;
 const reads=()=>f.calls.filter(call=>call==='gmail-draft-readback').length;
 const first='I’ll bring the revised slides.\n\nThanks,\nA';
 await save(a,first);await save(b,'B has a different reply.');
 assert.equal(creates(),0);
 const opened=await privateOp(a,'openReplyDraft',{selection:selection[a]});
 assert.equal(opened.providerDraftEnabled,true);
 await copy(b,'review',undefined,409,selection[a]);
 const stale=await copy(a,'review');
 assert.equal(stale.phase,'review');
 assert.deepEqual(stale.review,{recipient:'course@example.invalid',subject:'Re: Header '+a,sourceSubject:'Header '+a,
  threadId:'fixture-thread-'+a,body:first,account:'ubject'});
 await copy(a,'create',stale.revision,409);
 await save(a,first+' updated');
 await copy(a,'authorize',stale.revision,409);
 const cancelled=await copy(a,'review');assert.notEqual(cancelled.revision,stale.revision);
 assert.deepEqual(await copy(a,'cancel',cancelled.revision),{phase:'empty'});
 await copy(a,'create',cancelled.revision,409);
 const approve=async actor=>{
  const review=await copy(actor,'review');
  assert.equal(review.phase,'review');
  const result=await copy(actor,'authorize',review.revision);
  const auth=new URL(result.url);
  assert.equal(auth.searchParams.get('access_type'),'online');
  await f.request(actor,f.callback(actor,lanes.gmailDraft,result.url),undefined,303);
  const ready=await copy(actor,'status');
  assert.equal(ready.phase,'ready');
  return ready;
 };
 const readyA=await approve(a);
 assert.equal(readyA.review.body,first+' updated');
 assert.equal(creates(),0,'OAuth exchange does not copy the draft');
 f.blocked.add('gmail-draft-mismatch');
 const racing=await Promise.allSettled([copy(a,'create',readyA.revision),copy(a,'create',readyA.revision)]);
 for(const result of racing){
  if(result.status==='rejected')assert.match(result.reason.message,/409|connection changed/i);
 }
 const pending=racing.find(result=>result.status==='fulfilled'&&result.value.phase==='uncertain')?.value;
 assert.ok(pending,'one confirmation recorded the outcome');
 assert.equal(pending.phase,'uncertain');assert.equal(pending.canCheck,true);
 assert.equal(creates(),1);assert.equal(reads(),1);
 assert.equal((await copy(a,'create',readyA.revision)).phase,'uncertain');
 assert.equal(creates(),1);
 f.blocked.delete('gmail-draft-mismatch');
 const verified=await copy(a,'check',pending.revision);
 assert.equal(verified.phase,'verified');assert.ok(verified.draftId);
 const saved=f.providerDrafts.get(verified.draftId);
 assert.equal(saved.actor,a);
 assert.equal(saved.message.threadId,'fixture-thread-'+a);
 assert.equal(Buffer.from(saved.message.payload.body.data,'base64url').toString().replaceAll('\r\n','\n'),first+' updated');
 assert.equal(saved.message.payload.headers.find(h=>h.name==='To').value,'course@example.invalid');
 assert.equal(saved.message.payload.headers.find(h=>h.name==='In-Reply-To').value,'<original-'+a+'@fixture.invalid>');
 assert.equal(reads(),2);
 assert.equal((await copy(a,'review')).draftId,verified.draftId);
 assert.equal(reads(),2);
 await copy(b,'check',verified.revision,409);
 const wrongAccount=await copy(b,'review');
 const differentConsent=await copy(b,'authorize',wrongAccount.revision);
 await f.request(b,f.callback(a,lanes.gmailDraft,differentConsent.url),undefined,409);
 assert.equal(creates(),1,'the wrong Google account cannot authorize a draft');
 const interrupted=await copy(b,'status');
 assert.equal(interrupted.phase,'oauth');
 assert.deepEqual(await copy(b,'cancel',interrupted.revision),{phase:'empty'});
 const readyB=await approve(b);
 f.blocked.add('gmail-draft-lost-ack');
 const lost=await copy(b,'create',readyB.revision);
 assert.equal(lost.phase,'uncertain');assert.equal(lost.canCheck,false);assert.equal(lost.draftId,undefined);
 await copy(b,'check',lost.revision,409);
 assert.equal((await copy(b,'create',readyB.revision)).phase,'uncertain');
 assert.equal((await copy(b,'review')).phase,'uncertain');
 assert.equal(creates(),2,'each exact mailbox message got one create even after an uncertain response');
 assert.equal(f.providerDrafts.size,2);assert.equal(reads(),2,'unknown IDs never trigger a whole mailbox search');
 assert.equal(f.modelRequests.length,0);
 assert.deepEqual(f.unexpected,[]);
 const keys=await f.db.prepare('SELECT value FROM keys').all(),records=await f.db.prepare('SELECT data FROM records').all();
 assert.doesNotMatch(JSON.stringify([keys.results,records.results]),/revised slides|course@example.invalid|B has a different reply|fixture-access-/);
});

test('compiled student reply drafts save and reopen privately without any mailbox write',{timeout:45_000},async t=>{
 const f=await setup(t),path=lanes.gmail.path;
 const versionA=await f.connect(a,lanes.gmail),versionB=await f.connect(b,lanes.gmail);
 const action=(actor,operation,fields={},expected=200)=>f.request(actor,path,{operation,version:actor===a?versionA:versionB,...fields},expected);
 const pick=async actor=>(await action(actor,'read',{mode:'recent'})).headers[0].draftSelection;
 const apply=(actor,token,expected)=>action(actor,'confirmReplyDraft',{token,confirmed:true},expected);
 const review=(actor,selection,body,expected)=>action(actor,'reviewReplyDraft',{selection,body},expected);
 const open=(actor,selection,expected)=>action(actor,'openReplyDraft',{selection},expected);
 const original='Thanks for checking.\n\n  I can bring the revised notes.';
 const second='Could we use the original time? <fixture-tag>';
 const savedRows=()=>f.db.prepare("SELECT data FROM records WHERE kind='student-gmail-reply-draft'").all();
 const selectionA=await pick(a),selectionB=await pick(b);
 assert.equal(typeof selectionA,'string');
 assert.equal(typeof selectionB,'string');
 assert.notEqual(selectionA,selectionB);
 assert.deepEqual(await open(a,selectionA),{body:null});
 await open(b,selectionA,409);
 const superseded=await review(a,selectionA,'First pass');
 assert.equal(superseded.header.subject,'Header '+a);
 const pending=await review(a,selectionA,original);
 assert.equal(pending.body,original);
 assert.equal((await savedRows()).results.length,0);
 await apply(a,superseded.token,409);
 await apply(b,pending.token,409);
 const written=await Promise.all([apply(a,pending.token),apply(a,pending.token)]);
 assert.deepEqual(written,[{saved:true,body:original},{saved:true,body:original}]);
 assert.deepEqual(await open(a,await pick(a)),{body:original});
 assert.deepEqual(await open(b,selectionB),{body:null});

 const edit=await review(a,selectionA,second);
 assert.equal(edit.body,second);
 assert.deepEqual(await action(a,'cancelReplyDraft',{token:edit.token}),{cancelled:true});
 assert.deepEqual(await action(a,'cancelReplyDraft',{token:edit.token}),{cancelled:true});
 await apply(a,edit.token,409);
 assert.deepEqual(await open(a,await pick(a)),{body:original});
 const changed=await review(a,selectionA,second);
 f.changedInbox.add(a);
 await apply(a,changed.token,409);
 assert.deepEqual(await open(a,await pick(a)),{body:null});
 f.changedInbox.delete(a);
 const archived=await review(a,selectionA,second);
 f.archivedInbox.add(a);
 await apply(a,archived.token,409);
 f.archivedInbox.delete(a);
 assert.deepEqual(await open(a,await pick(a)),{body:original});

 const records=await savedRows();
 assert.equal(records.results.length,1);
 assert.doesNotMatch(JSON.stringify(records.results),/bring the revised notes|fixture-tag|example@example\.invalid/);
 assert.deepEqual(f.unexpected,[]);
 assert.ok(f.calls.includes('gmail'));
});

test('compiled Google consent, private reads and independently verified calendar mutation',{timeout:45_000},async t=>{
 const f=await setup(t);
 const denied=await f.start(b,lanes.calendar);
 await f.request(a,denied,undefined,409);
 assert.deepEqual(f.calls,[]);
 f.blocked.add('exchange');
 await f.request(b,denied,undefined,502);
 assert.equal((await f.request(b,lanes.calendar.path)).phase,'disconnected');
 f.blocked.clear();
 f.blocked.add('certs');
 await f.request(b,await f.start(b,lanes.calendar),undefined,409);
 assert.equal((await f.request(b,lanes.calendar.path)).phase,'disconnected');
 f.blocked.clear();
 const calendar=await f.connect(a,lanes.calendar);
 const gmail=await f.connect(b,lanes.gmail);
 const contacts=await f.connect(a,lanes.contacts);
 const reads=[
  [a,lanes.calendar,{operation:'read',version:calendar,day:'today',zone:'Europe/London'},/Seminar student-a/],
  [b,lanes.gmail,{operation:'read',version:gmail,mode:'recent'},/Header student-b/],
  [a,lanes.contacts,{operation:'search',version:contacts,name:fixtureName},/Ali Fixture/],
 ];
 for(const [actor,lane,input,expected] of reads){
  const data=JSON.stringify(await f.request(actor,lane.path,input));
  assert.match(data,expected);
  assert.doesNotMatch(data,/fixture-access|fixture detail excluded|fixture mail body excluded/);
 }
 for(const [actor,lane,input] of reads){
  const key=Object.keys(lanes).find(name=>lanes[name]===lane);
  f.blocked.add(key);
  await f.request(actor,lane.path,input,502);
  assert.equal((await f.request(actor,lane.path)).version,input.version);
  f.blocked.delete(key);
 }
 await f.request(b,lanes.calendar.path,reads[0][2],409);

 const year=new Date().getUTCFullYear()+1;
 const fields={title:'Reviewed seminar',start:year+'-06-15T15:00',end:year+'-06-15T16:15',zone:'Europe/London',location:'Fixture Library'};
 const review=await f.request(a,lanes.event.path,{operation:'review',version:null,readVersion:calendar,fields});
 const auth=await f.request(a,lanes.event.path,{operation:'authorize',version:review.version});
 await f.request(a,f.callback(a,lanes.event,auth.url),undefined,303);
 const ready=await f.request(a,lanes.event.path);
 assert.equal(ready.phase,'ready');
 assert.equal(f.events.size,0);
 f.blocked.add('create');f.blocked.add('readback');
 const waiting=await f.request(a,lanes.event.path,{operation:'create',version:ready.version});
 assert.equal(waiting.phase,'checking');
 assert.equal(f.events.size,1);
 await f.request(a,lanes.event.path,{operation:'create',version:ready.version},409);
 await f.request(b,lanes.event.path,{operation:'check',version:waiting.version},409);
 assert.equal((await f.request(a,lanes.event.path,{operation:'check',version:waiting.version})).phase,'checking');
 f.blocked.delete('readback');
 const verified=await f.request(a,lanes.event.path,{operation:'check',version:waiting.version});
 assert.equal(verified.phase,'verified');
 assert.equal(f.events.get(verified.eventId).summary,fields.title);
 assert.equal(f.calls.filter(value=>value==='create').length,1);
 assert.equal((await f.request(b,lanes.event.path)).phase,'empty');
 assert.deepEqual(f.unexpected,[]);
 const persisted=JSON.stringify((await f.db.prepare('SELECT value FROM keys').all()).results);
 assert.doesNotMatch(persisted,/fixture-access-|fixture-refresh-|Reviewed seminar|fixture mail body excluded/);
});

test('compiled My groups shows only the current student’s live memberships and pending invites',{timeout:60_000},async t=>{
 const f=await setup(t,{groups:true}),page='/group-coordination',endpoint='/api/group-coordination';
 const title='Revision group for student A',otherTitle='Private group for student B',privateTask='GROUP_TASK_PRIVATE_CANARY';
 const list=actor=>f.request(actor,endpoint);
 const groupA=await f.request(a,endpoint,{title},201),groupB=await f.request(b,endpoint,{title:otherTitle},201);
 const path=endpoint+'/'+groupA.id;
 assert.deepEqual(await list(a),{entries:[{id:groupA.id,title,access:'owner'}],next:null});
 assert.deepEqual(await list(b),{entries:[{id:groupB.id,title:otherTitle,access:'owner'}],next:null});
 await f.request('unlisted',endpoint,undefined,404);
 assert.equal((await f.groupPage(page,'unlisted')).status,404);
 const unnamed=await f.groupPage(page);
 assert.ok([302,303,307,308].includes(unnamed.status));
 const task=await f.request(a,path,{operation:'add-task',revision:groupA.revision,title:privateTask});
 const invited=await f.request(a,path,{operation:'invite',participant:b,revision:task.revision});
 const pending=(await list(b)).entries.find(entry=>entry.id===groupA.id);
 assert.equal(pending.access,'invited');
 assert.deepEqual(Object.keys(pending).sort(),['access','expiresAt','id','title']);
 assert.ok(pending.expiresAt>Date.now());
 const rendered=await f.groupPage(page,b);
 assert.equal(rendered.status,200);
 assert.match(rendered.headers.get('cache-control')||'',/no-store/);
 const html=await rendered.text();
 assert.match(html,new RegExp('href="'+page+'/'+groupA.id+'"'));
 assert.match(html,new RegExp('href="'+page+'/'+groupB.id+'"'));
 assert.doesNotMatch(html,new RegExp(privateTask));
 const badCursor=await f.groupPage(page+'?after=invalid-group-cursor',b);
 assert.equal(badCursor.status,200);
 assert.match(await badCursor.text(),new RegExp(groupA.id));
 const joined=await f.request(b,path,{operation:'join',revision:invited.revision});
 assert.deepEqual((await list(b)).entries.find(entry=>entry.id===groupA.id),{id:groupA.id,title,access:'member'});
 await f.request(b,path,{operation:'leave',revision:joined.revision});
 assert.deepEqual(await list(b),{entries:[{id:groupB.id,title:otherTitle,access:'owner'}],next:null});
 const refreshed=await f.groupPage(page,b);
 assert.equal(refreshed.status,200);
 assert.doesNotMatch(await refreshed.text(),new RegExp(groupA.id+'|'+privateTask));
 assert.equal((await f.groupPage(page+'/'+groupA.id,b)).status,404);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled My groups binds an F00 invitee to the signed group invitation and current workspace grant',{timeout:60_000},async t=>{
 const f=await setup(t,{groups:true,dynamicGroupMembers:true});
 const endpoint='/api/group-coordination',page='/group-coordination',studentOwner='fixture-owner';
 const invitee='student-c',stranger='student-d',taskTitle='GROUP_SHARED_TASK_CANARY';
 const enrol=async(actor)=>{
  const issued=await f.request(studentOwner,'/api/student-invitations',{operation:'create',email:actor+'@example.invalid'});
  const code=issued.code;
  await f.request(actor,'/api/student-workspace/invitation',{operation:'preview',code});
  await f.request(actor,'/api/student-workspace/invitation',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
 };
 await enrol(invitee);await enrol(stranger);
 const group=await f.request(a,endpoint,{title:'Dynamic invitation study group'},201),path=endpoint+'/'+group.id;
 assert.deepEqual(await f.request(invitee,endpoint),{entries:[],next:null},'F00 consent alone does not show any group');
 const beforeInvite=await f.groupPage(page,invitee);
 assert.equal(beforeInvite.status,200);
 assert.doesNotMatch(await beforeInvite.text(),new RegExp(group.id));
 const task=await f.request(a,path,{operation:'add-task',revision:group.revision,title:taskTitle});
 const invitation=await f.request(a,path,{operation:'invite',revision:task.revision,participant:invitee});
 const pending=await f.request(invitee,path);
 assert.equal(pending.access,'invited');
 assert.deepEqual(Object.keys(pending).sort(),['access','expiresAt','id','revision','title']);
 assert.doesNotMatch(JSON.stringify(pending),new RegExp(taskTitle));
 const invitedGroups=await f.request(invitee,endpoint);
 assert.deepEqual(invitedGroups.entries,[{id:group.id,title:'Dynamic invitation study group',access:'invited',expiresAt:pending.expiresAt}]);
 const invitedPage=await f.groupPage(page,invitee);
 assert.equal(invitedPage.status,200);
 assert.match(await invitedPage.text(),new RegExp('href="'+page+'/'+group.id+'"'));
 assert.deepEqual(await f.request(stranger,endpoint),{entries:[],next:null});
 await f.request(stranger,path,undefined,404);
 await f.request(stranger,path+'/ask',{revision:invitation.revision,question:'What is the task?'},404);
 const joined=await f.request(invitee,path,{operation:'join',revision:invitation.revision});
 assert.equal(joined.access,'member');
 const shared=await f.request(invitee,path);
 assert.ok(shared.tasks.some(item=>item.title===taskTitle),'the shared task becomes visible after exact join');
 assert.deepEqual(f.modelRequests,[]);assert.deepEqual(f.unexpected,[]);

 const access=await f.request(studentOwner,'/api/student-workspace-access');
 const member=access.participants.find(item=>item.actor===invitee);
 assert.ok(member);
 await f.request(studentOwner,'/api/student-workspace-access',{actor:invitee,active:false,generation:member.generation});
 await f.request(invitee,path,undefined,404);
 assert.equal((await f.groupPage(page+'/'+group.id,invitee)).status,404,'compiled group page stops serving the board after F00 revocation');
 assert.deepEqual(f.unexpected,[]);
});

test('compiled My groups stays unavailable while the pilot flag is off',{timeout:30_000},async t=>{
 const f=await setup(t);
 await f.request(a,'/api/group-coordination',undefined,404);
 assert.equal((await f.groupPage('/group-coordination',a)).status,404);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled group answers use only current shared facts and discard a reply after membership ends',{timeout:60_000},async t=>{
 const f=await setup(t,{groups:true,groupAnswers:true});
 const endpoint='/api/group-coordination',taskTitle='Bring the lab exercise sheet';
 const other='OTHER_GROUP_PRIVATE_CANARY',question='Which task is still open?';
 const group=await f.request(a,endpoint,{title:'Biology revision'},201);
 await f.request(b,endpoint,{title:other},201);
 const path=endpoint+'/'+group.id;
 const task=await f.request(a,path,{operation:'add-task',title:taskTitle,revision:group.revision});
 const invited=await f.request(a,path,{operation:'invite',participant:b,revision:task.revision});
 const ask=(actor,revision,expected=200)=>f.request(actor,path+'/ask',{revision,question},expected);
 await ask(b,invited.revision,404);
 await ask('unlisted',invited.revision,404);
 assert.equal(f.modelRequests.length,0);
 const joined=await f.request(b,path,{operation:'join',revision:invited.revision});
 await ask(a,task.revision,409);
 assert.equal(f.modelRequests.length,0);
 let revision=joined.revision;
 const change=async(actor,input)=>{
  const view=await f.request(actor,path,{...input,revision});
  revision=view.revision;
  return view;
 };
 const start=Math.ceil(Date.now()/60_000)*60_000+86_400_000,end=start+3_600_000;
 const availabilityStart=start-900_000;
 for(const actor of [a,b])await change(actor,{operation:'share-availability',start:availabilityStart,end:end+900_000});
 const proposed=await change(a,{operation:'propose-plan',title:'Biology study session',start,end,format:'in-person',place:'Library room 4'});
 for(const actor of [a,b])await change(actor,{operation:'accept-plan',planId:proposed.plan.id});
 const before=(await f.db.prepare('SELECT id,owner,kind,data FROM records ORDER BY id').all()).results;
 const answer=await ask(b,revision);
 assert.equal(answer.kind,'answer');assert.equal(answer.revision,revision);
 assert.deepEqual(answer.tasks,[{title:taskTitle,status:'open',assignee:'owner'}]);
 assert.equal(answer.plan,null);
 const planAnswer=await f.request(b,path+'/ask',{revision,question:'When is our next study session?'});
 assert.equal(planAnswer.kind,'answer');
 assert.deepEqual(planAnswer.plan,{title:'Biology study session',start,end,format:'in-person',place:'Library room 4',agreed:true});
 assert.deepEqual(planAnswer.tasks,[]);
 assert.deepEqual((await f.db.prepare('SELECT id,owner,kind,data FROM records ORDER BY id').all()).results,before);
 const [sent]=f.modelRequests,wire=JSON.stringify(sent.input);
 assert.match(wire,new RegExp(taskTitle));assert.match(wire,/Which task is still open/);
 assert.doesNotMatch(wire,new RegExp(other+'|student-a|student-b|'+group.id+'|'+availabilityStart));
 assert.equal(sent.store,false);assert.equal(sent.tools,undefined);assert.equal(sent.previous_response_id,undefined);
 f.blocked.add('group-answer-invalid');
 await ask(b,revision,502);
 f.blocked.delete('group-answer-invalid');
 const gate=f.holdGroupAnswer();
 const pending=ask(b,revision,404);
 try {
  await Promise.race([gate.started,pending.then(()=>{throw Error('The group answer did not reach the fixture provider');})]);
  await f.request(b,path,{operation:'leave',revision});
 } finally {gate.release();}
 const discarded=await pending;
 assert.equal(discarded.tasks,undefined);
 assert.equal(f.modelRequests.length,4);
 assert.deepEqual(f.telegramSends,[]);assert.deepEqual(f.calls,[]);assert.deepEqual(f.unexpected,[]);
});

test('compiled group fact sharing confirms an exact snapshot once for current joined members',{timeout:60_000},async t=>{
 const f=await setup(t,{groups:true,groupAnswers:true});
 const groups='/api/group-coordination',title='Prepare the biology worksheet',question='Do I need to prepare the biology worksheet?';
 const group=await f.request(a,groups,{title:'Biology lab group'},201),path=groups+'/'+group.id;
 const task=await f.request(a,path,{operation:'add-task',revision:group.revision,title});
 const taskId=task.tasks[0].id;
 const invited=await f.request(a,path,{operation:'invite',revision:task.revision,participant:b});
 const joined=await f.request(b,path,{operation:'join',revision:invited.revision});
 const answer=await f.request(a,path+'/ask',{revision:joined.revision,question});
 assert.equal(answer.kind,'answer');assert.equal(typeof answer.shareToken,'string');assert.ok(answer.shareToken.length>32);
 assert.equal((await f.request(b,path)).sharedAnswer,undefined);
 assert.equal((await f.request(a,path)).revision,joined.revision);
 const confirm=token=>({approved:true,token});
 await f.request(a,path+'/share-answer',{approved:false,token:answer.shareToken},400);
 await f.request(b,path+'/share-answer',confirm(answer.shareToken),409);
 assert.equal((await f.request(b,path)).sharedAnswer,undefined);
 const [first,replay]=await Promise.all([
  f.request(a,path+'/share-answer',confirm(answer.shareToken)),
  f.request(a,path+'/share-answer',confirm(answer.shareToken)),
 ]);
 assert.deepEqual(replay,first);assert.notEqual(first.revision,joined.revision);
 const own=await f.request(a,path),peer=await f.request(b,path);
 assert.equal(own.revision,first.revision);assert.equal(own.sharedAnswer.id,first.id);assert.equal(peer.sharedAnswer.id,first.id);
 assert.deepEqual(own.sharedAnswer.tasks,[{title,status:'open',assignee:'you'}]);
 assert.deepEqual(peer.sharedAnswer.tasks,[{title,status:'open',assignee:'owner'}]);
 assert.equal(peer.sharedAnswer.plan,null);
 assert.doesNotMatch(JSON.stringify(peer),new RegExp(question.slice(0,-1)));
 const raw=await f.db.prepare('SELECT data FROM records WHERE id=?').bind(group.id).first();
 const stored=JSON.parse(raw.data).sharedAnswer;
 assert.ok(stored);assert.doesNotMatch(JSON.stringify(stored),new RegExp(title+'|Do I need to|Authorization'));
 const completed=await f.request(a,path,{operation:'complete-task',taskId,revision:first.revision});
 assert.equal(completed.sharedAnswer,undefined);
 await f.request(a,path+'/share-answer',confirm(answer.shareToken),409);
 assert.equal((await f.request(b,path)).sharedAnswer,undefined);
 assert.equal(f.modelRequests.length,1);assert.deepEqual(f.telegramSends,[]);assert.deepEqual(f.unexpected,[]);
});

test('optional live model selects exact facts for a synthetic study group', {
 timeout:60_000,skip:process.env.ORON_TEST_LIVE_GROUP_ANSWER!=='1'||!process.env.OPENAI_API_KEY?.trim(),
},async t=>{
 const f=await setup(t,{groups:true,groupAnswers:'live'});
 const endpoint='/api/group-coordination',title='Algebra study session',place='Library table 7',taskTitle='Bring the algebra practice sheet';
 const group=await f.request(a,endpoint,{title:'Synthetic algebra group'},201),path=endpoint+'/'+group.id;
 let revision=group.revision;
 async function change(actor,input){
  const result=await f.request(actor,path,{...input,revision});
  revision=result.revision;
  return result;
 }
 await change(a,{operation:'invite',participant:b});
 await change(b,{operation:'join'});
 const start=Math.ceil((Date.now()+86_400_000)/60_000)*60_000,end=start+3_600_000;
 for(const actor of [a,b])await change(actor,{operation:'share-availability',start,end});
 const proposed=await change(a,{operation:'propose-plan',title,start,end,format:'in-person',place});
 for(const actor of [a,b])await change(actor,{operation:'accept-plan',planId:proposed.plan.id});
 await change(a,{operation:'add-task',title:taskTitle});
 await change(b,{operation:'add-task',title:'Print the geometry handout'});
 const before=await f.db.prepare('SELECT data FROM records WHERE id=?').bind(group.id).first();
 try{
  const answer=await f.request(b,path+'/ask',{revision,question:'When and where is our agreed algebra study session, and who is bringing the algebra practice sheet?'});
  const {shareToken,...facts}=answer;
  assert.ok(typeof shareToken==='string'&&shareToken.length>32);
  assert.deepEqual(facts,{revision,kind:'answer',plan:{title,start,end,agreed:true,format:'in-person',place},tasks:[{title:taskTitle,status:'open',assignee:'owner'}]});
  const unrelated=await f.request(b,path+'/ask',{revision,question:'What time does my private train leave for Brighton?'});
  assert.deepEqual(unrelated,{revision,kind:'no-match',plan:null,tasks:[]});
 }finally{t.diagnostic('Provider statuses '+JSON.stringify(f.liveGroupStatuses));}
 assert.deepEqual(f.liveGroupStatuses,[200,200]);
 assert.deepEqual(await f.db.prepare('SELECT data FROM records WHERE id=?').bind(group.id).first(),before);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled agreed group plan verifies one private event and fences a changed meeting place',{timeout:45_000},async t=>{
 const f=await setup(t,{groups:true});
 const page='/group-coordination',access=page+'/access';
 const denied=await f.groupPage(access);
 assert.ok([302,303,307,308].includes(denied.status));
 assert.equal(new URL(denied.headers.get('location'),'https://fixture.invalid').searchParams.get('return_to'),access);
 const own=await f.groupPage(access,a);
 assert.equal(own.status,200);
 const ownHtml=await own.text();
 assert.match(ownHtml,/Your Oron account ID/);
 assert.match(ownHtml,/value="student-a"/);
 assert.doesNotMatch(ownHtml,/student-b/);
 const other=await f.groupPage(access,'unlisted');
 assert.equal(other.status,200);
 assert.match(await other.text(),/value="unlisted"/);
 assert.equal((await f.groupPage(page,'unlisted')).status,404);
 const endpoint='/api/group-coordination';
 await f.request('unlisted',endpoint,{title:'Not admitted'},404);
 const group=await f.request(a,endpoint,{title:'Fixture study group'},201);
 assert.equal((await f.groupPage(page+'/'+group.id,'unlisted')).status,404);
 let revision=group.revision;
 async function groupAction(actor,body){
  const result=await f.request(actor,endpoint+'/'+group.id,{revision,...body});
  revision=result.revision;
  return result;
 }
 await groupAction(a,{operation:'invite',participant:b});
 const invitedPage=await f.groupPage(page+'/'+group.id,b);
 assert.equal(invitedPage.status,200);
 assert.match(await invitedPage.text(),/Join group/);
 await groupAction(b,{operation:'join'});
 const start=Math.ceil(Date.now()/60_000)*60_000+86_400_000;
 const end=start+3_600_000;
 for(const actor of [a,b])await groupAction(actor,{operation:'share-availability',start,end});
 const title='Group biology review',place='Learning Commons, Room 4',location='In person · '+place;
 const proposed=await groupAction(a,{operation:'propose-plan',title,start,end,format:'in-person',place});
 assert.equal(proposed.plan.format,'in-person');
 assert.equal(proposed.plan.place,place);
 const planId=proposed.plan.id;
 for(const actor of [a,b])await groupAction(actor,{operation:'accept-plan',planId});

 const readA=await f.connect(a,lanes.calendar);
 const readB=await f.connect(b,lanes.calendar);
 const event=lanes.event.path;
 const input=readVersion=>({operation:'review-group-plan',groupId:group.id,groupRevision:revision,planId,readVersion,version:null});
 async function authorize(actor,review){
  const authorization=await f.request(actor,event,{operation:'authorize',version:review.version});
  await f.request(actor,f.callback(actor,lanes.event,authorization.url),undefined,303);
  const ready=await f.request(actor,event);
  assert.equal(ready.phase,'ready');
  return ready;
 }
 await f.request(b,event,input(readA),409);
 const reviewA=await f.request(a,event,input(readA));
 const reviewB=await f.request(b,event,input(readB));
 assert.equal(reviewA.source,'group-plan');
 assert.equal(reviewA.fields.title,title);
 assert.equal(reviewA.fields.location,location);
 assert.equal(reviewB.fields.location,location);
 const readyA=await authorize(a,reviewA);
 const readyB=await authorize(b,reviewB);
 assert.equal(f.events.size,0);
 f.blocked.add('readback');
 const pending=await f.request(a,event,{operation:'create',version:readyA.version});
 assert.equal(pending.phase,'checking');

 const replaced=await groupAction(a,{operation:'reschedule-plan',planId,start,end,format:'in-person',place:'Learning Commons, Room 8'});
 assert.notEqual(replaced.plan.id,planId);
 assert.deepEqual(replaced.plan.acceptedBy,[]);
 assert.equal(replaced.plan.agreed,false);
 await f.request(b,event,{operation:'create',version:readyB.version},409);
 f.blocked.delete('readback');
 const [[createdId,original]]=f.events;
 assert.equal(original.location,location);
 f.events.set(createdId,{...original,location:'Wrong room'});
 const mismatched=await f.request(a,event,{operation:'check',version:pending.version});
 assert.equal(mismatched.phase,'checking');
 f.events.set(createdId,original);
 const verified=await f.request(a,event,{operation:'check',version:mismatched.version});
 assert.equal(verified.phase,'verified');
 const saved=f.events.get(verified.eventId);
 assert.equal(saved.summary,title);
 assert.equal(saved.location,location);
 assert.equal(Date.parse(saved.start.dateTime),start);
 assert.equal(Date.parse(saved.end.dateTime),end);
 assert.equal(f.events.size,1);
 assert.equal(f.calls.filter(call=>call==='create').length,1);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled invited chat capture saves one private reminder from a workbook with no Google enrollment',{timeout:60_000},async t=>{
 const f=await setup(t),capture=base+'/calendar-capture',goals=base+'/study-goals';
 const who='student-c',peer='student-d';
 for(const actor of [who,peer]){
  const {code}=await f.request('fixture-owner','/api/student-invitations',{operation:'create',email:actor+'@example.invalid'});
  await f.request(actor,base+'/invitation',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
 }
 const form=new FormData(),bytes=await readFile(new URL('./fixtures/student-capture/event-rows.xlsx',import.meta.url));
 form.set('file',new File([bytes],'class-list.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
 form.set('consent','inspect-workbook');
 const workbook=await f.request(who,capture,form);
 assert.equal(workbook.kind,'workbook');
 const row=await f.request(who,capture,{operation:'selectRow',token:workbook.rows[2].token});
 const fields={title:'Study hour',start:'2030-02-14T15:00:00Z',end:'2030-02-14T16:00:00Z',location:'Library',allDay:false,timeZone:'Europe/London'};
 const revised=await f.request(who,capture,{operation:'correct',token:row.token,fields});
 const approve={operation:'saveEventReminder',token:revised.token,approved:true};
 await f.request(peer,capture,approve,409);
 await f.request(who,capture,{...approve,token:row.token},409);
 assert.deepEqual((await f.request(who,goals)).goals,[]);
 const saved=await f.request(who,capture,approve);
 assert.deepEqual(await f.request(who,capture,approve),saved);
 const {goals:items}=await f.request(who,goals);
 assert.equal(items.length,1);assert.equal(items[0].title,fields.title);
 assert.equal(items[0].workspaceOnly,true);assert.equal(items[0].deadlineSource.name,'class-list.xlsx');
 assert.equal(items[0].nextDueAt,Date.parse(fields.start));
 assert.deepEqual((await f.request(peer,goals)).goals,[]);
 await f.request(who,base+'/google-calendar',undefined,404);
 assert.deepEqual(f.unexpected,[]);assert.equal(f.modelRequests.length,0);
});

test('compiled selected workbook event enters a private Google review and fences a discarded source',{timeout:45_000},async t=>{
 const f=await setup(t,{capture:true});
 const capture=base+'/calendar-capture',event=lanes.event.path;
 const bytes=await readFile(new URL('./fixtures/student-capture/event-rows.xlsx',import.meta.url));
 const filename='private-signed-test-workbook.xlsx',mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
 const upload=async actor=>{
  const form=new FormData();
  form.set('file',new File([bytes],filename,{type:mime}));
  form.set('consent','inspect-workbook');
  return f.request(actor,capture,form);
 };
 const future=new Date(Date.now()+45*86_400_000).toISOString().slice(0,10);
 const dayAfter=new Date(Date.parse(future+'T00:00Z')+86_400_000).toISOString().slice(0,10);
 const readA=await f.connect(a,lanes.calendar),readB=await f.connect(b,lanes.calendar);
 const first=await upload(a),second=await upload(b);
 assert.equal(first.kind,'workbook');
 const originalA=await f.request(a,capture,{operation:'selectRow',token:first.rows[2].token});
 const originalB=await f.request(b,capture,{operation:'selectRow',token:second.rows[3].token});
 const title='Reviewed signed workbook session';
 const correctA={...originalA.fields,title,start:future+'T14:00:00+01:00',end:future+'T15:15:00+01:00',timeZone:'Europe/Paris'};
 const correctedA=await f.request(a,capture,{operation:'correct',token:originalA.token,fields:correctA});
 const allDayFields={...originalB.fields,title:'Signed private date workshop',start:future,end:dayAfter};
 const correctedB=await f.request(b,capture,{operation:'correct',token:originalB.token,fields:allDayFields});
 const input=(token,readVersion,version=null)=>({operation:'review-capture',token,readVersion,version});
 await f.request(b,event,input(correctedA.token,readB),409);
 await f.request(a,event,input(originalA.token,readA),409);
 const reviewA=await f.request(a,event,input(correctedA.token,readA));
 assert.equal(reviewA.source,'capture');
 assert.equal(reviewA.fields.title,title);
 const reviewB=await f.request(b,event,input(correctedB.token,readB));
 assert.equal(reviewB.source,'capture');
 assert.equal(reviewB.fields.title,allDayFields.title);
 for(const review of [reviewA,reviewB])assert.doesNotMatch(JSON.stringify(review),/private-signed-test-workbook|fingerprint|token/);
 async function authorize(actor,review){
  const proof=await f.request(actor,event,{operation:'authorize',version:review.version});
  await f.request(actor,f.callback(actor,lanes.event,proof.url),undefined,303);
  const ready=await f.request(actor,event);
  assert.equal(ready.phase,'ready');
  return ready;
 }
 const readyA=await authorize(a,reviewA),readyB=await authorize(b,reviewB);
 assert.equal(f.events.size,0);
 f.blocked.add('readback');
 const checking=await f.request(a,event,{operation:'create',version:readyA.version});
 assert.equal(checking.phase,'checking');
 await f.request(a,event,input(correctedA.token,readA,checking.version),409);
 await f.request(a,capture,{operation:'discard',token:correctedA.token});
 await f.request(b,capture,{operation:'discard',token:correctedB.token});
 await f.request(b,event,{operation:'create',version:readyB.version},409);
 f.blocked.delete('readback');
 const confirmed=await f.request(a,event,{operation:'check',version:checking.version});
 assert.equal(confirmed.phase,'verified');
 const saved=f.events.get(confirmed.eventId);
 assert.equal(saved.summary,title);
 assert.equal(saved.location,correctA.location);
 assert.equal(Date.parse(saved.start.dateTime),Date.parse(correctA.start));
 assert.equal(Date.parse(saved.end.dateTime),Date.parse(correctA.end));
 assert.equal(f.calls.filter(value=>value==='create').length,1);
 assert.doesNotMatch(JSON.stringify(saved),/private-signed-test-workbook|fingerprint|sourceIndexes/);
 const latest=await upload(b);
 const selectedB=await f.request(b,capture,{operation:'selectRow',token:latest.rows[3].token});
 const correctedDay=await f.request(b,capture,{operation:'correct',token:selectedB.token,fields:allDayFields});
 const prior=await f.request(b,event);
 const nextReview=await f.request(b,event,input(correctedDay.token,readB,prior.version??null));
 assert.equal(nextReview.fields.allDay,true);
 const nextReady=await authorize(b,nextReview);
 const nextVerified=await f.request(b,event,{operation:'create',version:nextReady.version});
 assert.equal(nextVerified.phase,'verified');
 const savedDay=f.events.get(nextVerified.eventId);
 assert.deepEqual([savedDay.start,savedDay.end],[{date:future},{date:dayAfter}]);
 assert.equal(savedDay.summary,allDayFields.title);
 assert.equal(f.calls.filter(value=>value==='create').length,2);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student checks one public event before private Google review',{timeout:30_000},async t=>{
 const begin=new Date(Date.now()+45*86400_000);begin.setUTCHours(13,0,0,0);
 const start=begin.toISOString(),end=new Date(begin.getTime()+3*3600_000).toISOString();
 const title='Fixture student winter arts fair';
 const publicEvent={'@context':'https://schema.org','@type':'Festival',name:title,url:eventListing,startDate:start,endDate:end,
  eventStatus:'https://schema.org/EventScheduled',location:{'@type':'Place',name:'Fixture arts centre'}};
 const f=await setup(t,{capture:true,publicEvent});
 const capture=base+'/calendar-capture',event=lanes.event.path;
 const body={operation:'readPublicEvent',url:eventListing,consent:true,timeZone:'Europe/London'};
 await f.request('unenrolled-student',capture,body,404);
 assert.deepEqual(f.calls,[]);
 const checked=await f.request(a,capture,body);
 assert.equal(checked.source.url,eventListing);
 assert.ok(Number.isFinite(checked.source.checkedAt));
 assert.deepEqual(checked.fields,{title,start,end,timeZone:'Europe/London',allDay:false,location:'Fixture arts centre'});
 assert.doesNotMatch(JSON.stringify(checked),/raw-page-body-must-stay-out-of-the-review/);
 await f.request(a,capture,{...body,url:eventListing+'?sig=private'},400);
 await f.request(a,capture,{...body,consent:false},400);
 assert.deepEqual(f.calls,['event-robots','event-listing']);
 const readA=await f.connect(a,lanes.calendar),readB=await f.connect(b,lanes.calendar);
 await f.request(b,event,{operation:'review-capture',token:checked.token,readVersion:readB,version:null},409);
 const review=await f.request(a,event,{operation:'review-capture',token:checked.token,readVersion:readA,version:null});
 assert.equal(review.source,'capture');
 assert.equal(review.fields.title,title);
 assert.equal(f.events.size,0);
 const proof=await f.request(a,event,{operation:'authorize',version:review.version});
 await f.request(a,f.callback(a,lanes.event,proof.url),undefined,303);
 const ready=await f.request(a,event);
 const receipt=await f.request(a,event,{operation:'create',version:ready.version});
 assert.equal(receipt.phase,'verified');
 assert.equal(f.events.get(receipt.eventId).summary,title);
 assert.doesNotMatch(JSON.stringify(f.events.get(receipt.eventId)),/eventbrite|raw-page-body-must-stay-out-of-the-review/);
 assert.deepEqual(f.calls.filter(call=>call.startsWith('event-')),['event-robots','event-listing']);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student checks a canonical public Luma snapshot and separately approves an exact private Google event',{timeout:35_000},async t=>{
 const begin=new Date(Date.now()+35*86400_000);begin.setUTCHours(15,0,0,0);
 const start=begin.toISOString(),end=new Date(begin.getTime()+3600_000).toISOString(),title='Fixture student research workshop';
 const publicEvent={'@context':'https://schema.org','@type':'Event',name:title,url:lumaListing,startDate:start,endDate:end,
  eventStatus:'https://schema.org/EventScheduled',location:{'@type':'Place',name:'Lecture suite',address:{addressLocality:'London'}}};
 const f=await setup(t,{capture:true,publicEvent}),capture=base+'/calendar-capture',event=lanes.event.path;
 const body={operation:'readPublicEvent',url:lumaListing.replace('luma.com','lu.ma'),consent:true,timeZone:'Europe/London'};
 await f.request(a,capture,{...body,consent:false},400);
 await f.request(a,capture,{...body,url:body.url+'?ticket=private'},400);
 await f.request('unenrolled-student',capture,body,404);
 assert.deepEqual(f.calls,[]);
 const checked=await f.request(a,capture,body);
 assert.equal(checked.source.name,'Public Luma listing');
 assert.equal(checked.source.url,lumaListing);
 assert.ok(Number.isFinite(checked.source.checkedAt));
 assert.deepEqual(checked.fields,{title,start,end,timeZone:'Europe/London',allDay:false,location:'Lecture suite, London'});
 assert.doesNotMatch(JSON.stringify(checked),/raw-page-body-must-stay-out-of-the-review/);
 f.blocked.add('event-private');
 await f.request(b,capture,body,502);
 f.blocked.delete('event-private');
 const reopened=await f.request(a,capture,{...body,url:lumaListing});
 assert.equal(reopened.source.fingerprint,checked.source.fingerprint);
 await f.request(a,capture,{operation:'export',token:checked.token,approved:true},409);
 await f.request(b,capture,{operation:'export',token:reopened.token,approved:true},409);
 const edited=await f.request(a,capture,{operation:'correct',token:reopened.token,fields:{...reopened.fields,location:'Lecture suite, Room 2'}});
 const exported=await f.request(a,capture,{operation:'export',token:edited.token,approved:true});
 assert.match(exported,/LOCATION:Lecture suite\\, Room 2/);
 const readVersion=await f.connect(a,lanes.calendar);
 const review=await f.request(a,event,{operation:'review-capture',token:edited.token,readVersion,version:null});
 assert.equal(review.fields.location,'Lecture suite, Room 2');
 assert.equal(f.events.size,0);
 const proof=await f.request(a,event,{operation:'authorize',version:review.version});
 await f.request(a,f.callback(a,lanes.event,proof.url),undefined,303);
 const ready=await f.request(a,event);
 const receipt=await f.request(a,event,{operation:'create',version:ready.version});
 assert.equal(receipt.phase,'verified');
 assert.equal(f.events.get(receipt.eventId).summary,title);
 assert.equal(f.events.get(receipt.eventId).location,'Lecture suite, Room 2');
 assert.doesNotMatch(JSON.stringify(f.events.get(receipt.eventId)),/luma|raw-page-body-must-stay-out-of-the-review/);
 assert.deepEqual(f.calls.filter(call=>call.startsWith('event-')),Array.from({length:3},()=>['event-robots','event-listing']).flat());
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student reads a real public Luma workshop without issuing a Calendar write',{
 timeout:30_000,skip:process.env.ORON_VERIFY_LUMA_CAPTURE_LIVE!=='1',
},async t=>{
 const url='https://luma.com/xqp75m8n';
 const f=await setup(t,{capture:true,publicEvent:{url},publicEventLive:true});
 const preview=await f.request(a,base+'/calendar-capture',{operation:'readPublicEvent',url,consent:true,timeZone:'Europe/London'});
 assert.equal(preview.source.url,url);
 assert.match(preview.fields.title,/Build a Research Agent with ChatGPT Work/i);
 assert.equal(preview.fields.start,'2026-12-03T18:00:00.000Z');
 assert.equal(preview.fields.end,'2026-12-03T19:00:00.000Z');
 assert.match(preview.fields.location,/LSE Centre Building/i);
 assert.deepEqual(f.calls,['event-robots','event-listing']);
 assert.equal(f.events.size,0);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled shared task release leaves the agreed plan and membership intact',{timeout:30_000},async t=>{
 const f=await setup(t,{groups:true});
 const group=await f.request(a,'/api/group-coordination',{title:'Fixture study group'},201);
 const path='/api/group-coordination/'+group.id;
 let revision=group.revision;
 async function act(actor,body){
  const result=await f.request(actor,path,{revision,...body});
  revision=result.revision;
  return result;
 }
 await act(a,{operation:'invite',participant:b});
 await act(b,{operation:'join'});
 await act(b,{operation:'set-plan-notices',enabled:true});
 const start=Math.ceil(Date.now()/60_000)*60_000+86_400_000,end=start+3_600_000;
 for(const actor of [a,b])await act(actor,{operation:'share-availability',start,end});
 const {plan}=await act(a,{operation:'propose-plan',title:'Study together',start,end});
 for(const actor of [a,b])await act(actor,{operation:'accept-plan',planId:plan.id});
 await act(a,{operation:'add-task',title:'Bring study notes',participant:b});
 const previous=await f.request(b,path);
 const [{id:taskId}]=previous.tasks;
 const accepted=await act(b,{operation:'accept-task',taskId});
 await f.request(a,path,{revision,operation:'release-task',taskId},404);
 const released=await act(b,{operation:'release-task',taskId});
 assert.equal(released.access,'member');
 assert.deepEqual(released.members,accepted.members);
 assert.deepEqual(released.plan,accepted.plan);
 assert.deepEqual(released.notices,accepted.notices);
 assert.deepEqual(released.tasks,[{id:taskId,title:'Bring study notes',assignee:null,status:'open',ownership:{state:'unassigned'}}]);
 const other=await f.request(a,path);
 assert.deepEqual(other.tasks,released.tasks);
 assert.equal(other.plan.agreed,true);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled scheduler sends only withdrawal after a group plan changes and is withdrawn',{timeout:35_000},async t=>{
 const f=await setup(t,{groups:true,telegram:true,agendaScheduler:true});
 await f.linkTelegram(a,101);await f.linkTelegram(b,202);
 const offset=12-new Date().getUTCHours();
 const timeZone=offset===0?'UTC':'Etc/GMT'+(offset>0?'-':'+')+Math.abs(offset);
 await f.request(b,base+'/notification-preferences',{grantVersion:null,version:null,timeZone,quietHours:{start:'22:00',end:'07:00'}});
 const group=await f.request(a,'/api/group-coordination',{title:'Private fixture group'},201);
 const path='/api/group-coordination/'+group.id;
 let revision=group.revision;
 async function act(actor,operation,fields={}){
  const result=await f.request(actor,path,{operation,revision,...fields});
  revision=result.revision;
  return result;
 }
 await act(a,'invite',{participant:b});await act(b,'join');
 await act(b,'set-plan-notices',{enabled:true});
 const route=await f.request(b,path);
 await act(b,'set-telegram-notices',{enabled:true,binding:route.telegramDestination.version});
 const start=Math.ceil(Date.now()/60_000)*60_000+86_400_000,hour=3_600_000;
 for(const actor of [a,b])await act(actor,'share-availability',{start,end:start+3*hour});
 const first=await act(a,'propose-plan',{title:'Private fixture plan',start,end:start+hour,format:'in-person',place:'Hidden Library Room A'});
 const second=await act(a,'reschedule-plan',{planId:first.plan.id,start:start+hour,end:start+2*hour});
 const third=await act(a,'reschedule-plan',{planId:second.plan.id,start:start+hour,end:start+2*hour,format:'in-person',place:'Hidden Library Room B'});
 await act(a,'withdraw-plan',{planId:third.plan.id});
 const before=await f.request(b,path);
 assert.equal(before.plan,null);
 assert.equal(before.notices.filter(notice=>notice.delivery==='queued').length,4);
 const outbound=f.telegramSends.length;
 for(let count=0;count<2;count++){
  const response=await f.tick();assert.equal(response.status,200,await response.text());
 }
 assert.deepEqual(f.telegramSends.slice(outbound),[{chatId:'202',text:'There is a new plan update on one of your Oron group boards. Open the board to review it.'}]);
 const after=await f.request(b,path);
 assert.deepEqual(after.notices.map(notice=>[notice.kind,notice.delivery]).sort(),[
  ['details-changed','cancelled'],['proposed','cancelled'],['time-changed','cancelled'],['withdrawn','sent'],
 ]);
 assert.deepEqual((await f.request(a,path)).notices,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled group keeps an agreed plan after an unrelated availability withdrawal',{timeout:30_000},async t=>{
 const f=await setup(t,{groups:true});
 const group=await f.request(a,'/api/group-coordination',{title:'Fixture availability'},201);
 const path='/api/group-coordination/'+group.id;
 let revision=group.revision;
 async function act(actor,operation,body={}){
  const result=await f.request(actor,path,{revision,operation,...body});
  revision=result.revision;
  return result;
 }
 await act(a,'invite',{participant:b});
 await act(b,'join');
 await act(b,'set-plan-notices',{enabled:true});
 const start=Math.ceil(Date.now()/60_000)*60_000+86_400_000;
 const shared={start,end:start+3_600_000},other={start:start+7_200_000,end:start+10_800_000};
 for(const actor of [a,b])await act(actor,'share-availability',shared);
 await act(a,'share-availability',other);
 const {plan}=await act(a,'propose-plan',{title:'Agreed fixture session',...shared});
 for(const actor of [a,b])await act(actor,'accept-plan',{planId:plan.id});
 const before=await f.request(b,path),withdraw='withdraw-availability-window';
 assert.equal(before.plan.agreed,true);
 const priorRevision=revision;
 const preserved=await act(a,withdraw,other);
 assert.deepEqual(preserved.members.find(member=>member.actor===a).availability,[shared]);
 assert.equal(preserved.plan.id,plan.id);
 assert.equal(preserved.plan.agreed,true);
 const privatePeer=await f.request(b,path);
 assert.deepEqual(privatePeer.notices,before.notices);
 assert.deepEqual(privatePeer.members.find(member=>member.actor===b).availability,[shared]);
 await f.request(a,path,{revision:priorRevision,operation:withdraw,...shared},409);
 await f.request(b,path,{revision,operation:withdraw,...other},409);
 await f.request(a,path,{revision,operation:withdraw,...shared,participant:b},400);
 const removed=await act(a,withdraw,shared);
 assert.equal(removed.plan,null);
 const after=await f.request(b,path);
 assert.equal(after.plan,null);
 assert.deepEqual(after.members.find(member=>member.actor===b).availability,[shared]);
 assert.equal(after.notices.filter(notice=>notice.kind==='withdrawn').length,1);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled invited ledger stays separate from the bank sandbox, owner and other students',{timeout:35_000},async t=>{
 const f=await setup(t),ledger=base+'/spending-ledger',student='ledger-c',peer='ledger-d';
 for(const actor of [student,peer]){
  await f.request(actor,ledger,undefined,404);
  const {code}=await f.request('fixture-owner','/api/student-invitations',{operation:'create',email:actor+'@example.invalid'});
  await f.request(actor,base+'/invitation',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
  await f.request(actor,'/api/bank-sandbox',undefined,403);
  await f.request(actor,'/api/spending-ledger',undefined,403);
 }
 const fields={date:'2026-12-01',amount:'1.235',currency:'KWD',kind:'expense',basis:'estimated',category:'Campus bus'};
 const draft=await f.request(student,ledger+'/review',{operation:'add',id:crypto.randomUUID(),expectedVersion:null,fields});
 const approve={confirmed:true,token:draft.token};
 await f.request(peer,ledger+'/confirm',approve,409);
 const result=await f.request(student,ledger+'/confirm',approve);
 assert.deepEqual(await f.request(student,ledger+'/confirm',approve),result);
 assert.equal(result.entries.length,1);assert.equal(result.entries[0].amountMinor,1235);
 assert.equal(result.entries[0].basis,'estimated');assert.equal(result.entries[0].currency,'KWD');
 assert.deepEqual((await f.request(peer,ledger)).entries,[]);
 const path=ledger+'/budgets',target=await f.request(student,path,{operation:'review',month:'2026-12',currency:'KWD',category:'Campus bus',limit:'8',buffer:'0.005',expectedVersion:null});
 await f.request(peer,path,{operation:'confirm',token:target.token,approved:true},409);
 await f.request(student,path,{operation:'confirm',token:target.token,approved:true});
 const saved=await f.request(student,path+'?month=2026-12');
 assert.equal(saved.targets[0].bufferMinor,5);
 assert.deepEqual((await f.request(peer,path+'?month=2026-12')).targets,[]);
 assert.deepEqual(f.unexpected,[]);assert.deepEqual(f.calls,[]);assert.equal(f.modelRequests.length,0);
});

test('compiled student subscription forecast keeps recurring estimates separate from recorded spending',{timeout:30_000},async t=>{
 const f=await setup(t,{ledger:true});
 const ledger='/api/student-workspace/spending-ledger',path=ledger+'/subscriptions';
 const year=new Date().getUTCFullYear()+1,february=year+'-02',march=year+'-03';
 const read=(actor,month=february)=>f.request(actor,path+'?month='+month);
 const initial=await read(a);
 assert.match(initial.asOf,/^\d{4}-\d{2}-\d{2}$/);
 assert.deepEqual(initial.items,[]);
 const expense=await f.request(a,ledger+'/review',{operation:'add',id:crypto.randomUUID(),expectedVersion:null,
  fields:{date:initial.asOf,amount:'15.00',currency:'GBP',kind:'expense',basis:'recorded',category:'Books'}});
 const actual=await f.request(a,ledger+'/confirm',{confirmed:true,token:expense.token});
 const review=(actor,action,id,expectedVersion,fields)=>f.request(actor,path,{operation:'review',action,id,expectedVersion,...(fields?{fields}:{})});
 const confirm=(actor,token,status=200)=>f.request(actor,path,{operation:'confirm',confirmed:true,token},status);
 const monthly={name:'Fixture monthly subscription',amount:'9.99',currency:'GBP',billingDate:year+'-01-31',cadence:'monthly'};
 let lastLeap=year;
 while(new Date(Date.UTC(lastLeap,1,29)).getUTCMonth()!==1)lastLeap--;
 const annual={name:'Fixture yearly subscription',amount:'24',currency:'EUR',billingDate:lastLeap+'-02-29',cadence:'yearly'};
 const ids=[crypto.randomUUID(),crypto.randomUUID()];
 const first=await review(a,'add',ids[0],null,monthly);
 assert.equal(first.item.amountMinor,999);
 assert.deepEqual((await read(a)).items,[]);
 await confirm(b,first.token,409);
 assert.deepEqual(await Promise.all([confirm(a,first.token),confirm(a,first.token)]),[{saved:true},{saved:true}]);
 await confirm(a,(await review(a,'add',ids[1],null,annual)).token);
 const forecast=await read(a);
 const lastDay=new Date(Date.UTC(year,2,0)).toISOString().slice(0,10);
 assert.equal(forecast.items.length,2);
 assert.deepEqual(forecast.occurrences.map(o=>o.date),[lastDay,lastDay]);
 assert.deepEqual(forecast.totals,[{currency:'EUR',amountMinor:2400},{currency:'GBP',amountMinor:999}]);
 assert.deepEqual((await read(a,march)).occurrences.map(o=>o.date),[year+'-03-31']);
 assert.deepEqual((await read(a,'2000-02')).occurrences,[]);
 assert.deepEqual((await read(b)).items,[]);
 await f.request('fixture-owner',path,undefined,404);
 const original=forecast.items.find(i=>i.id===ids[0]);
 const oldStop=await review(a,'stop',original.id,original.version);
 const edited=await review(a,'edit',original.id,original.version,{...monthly,amount:'11.49'});
 await confirm(a,edited.token);
 await confirm(a,oldStop.token,409);
 const changed=await read(a,march);
 assert.deepEqual(changed.totals,[{currency:'GBP',amountMinor:1149}]);
 const updated=changed.items.find(i=>i.id===ids[0]);
 const stop=await review(a,'stop',updated.id,updated.version);
 await confirm(a,stop.token);
 const stopped=await read(a,march);
 assert.deepEqual(stopped.totals,[]);
 assert.equal(stopped.items.find(i=>i.id===ids[0]).status,'stopped');
 assert.deepEqual(await f.request(a,ledger),actual);
 assert.deepEqual((await f.request(a,ledger+'/bills')).reminders,[]);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled subscription review records one student-reported expense and can read its receipt',{timeout:35_000},async t=>{
 const f=await setup(t,{ledger:true});
 const ledger='/api/student-workspace/spending-ledger',path=ledger+'/subscriptions';
 const {asOf}=await f.request(a,path);
 const id=crypto.randomUUID(),fields={name:'Fixture campus tools',amount:'9.99',currency:'GBP',billingDate:asOf,cadence:'monthly'};
 const plan=await f.request(a,path,{operation:'review',action:'add',id,expectedVersion:null,fields});
 await f.request(a,path,{operation:'confirm',confirmed:true,token:plan.token});
 const before=await f.request(a,path),[renewal]=before.items;
 assert.equal(before.recordableOccurrences[0].date,asOf);
 const input={operation:'reviewExpense',id,version:renewal.version,occurrenceDate:asOf,date:asOf,amount:'10.25',category:'Student tools'};
 const review=await f.request(a,path,input);
 assert.equal(review.source.occurrenceDate,asOf);
 assert.equal(review.source.amountMinor,999);assert.equal(review.entry.amountMinor,1025);
 assert.deepEqual((await f.request(a,ledger)).entries,[]);
 const confirm={operation:'confirmExpense',token:review.token};
 await f.request(b,path,confirm,409);
 await f.request(a,path,confirm);
 const saved=await f.request(a,ledger);
 assert.deepEqual(saved.entries.map(item=>[item.id,item.amountMinor,item.basis,item.kind]),[[review.entryId,1025,'recorded','expense']]);
 assert.doesNotMatch(JSON.stringify(saved),/subscriptionSource|occurrenceDate|Fixture campus tools/);
 const reopened=await f.request(a,path+'?month='+asOf.slice(0,7));
 assert.deepEqual(reopened.recordableOccurrences[0].ledgerEntry,saved.entries[0]);
 assert.doesNotMatch(JSON.stringify(reopened.recordableOccurrences[0].ledgerEntry),/subscriptionSource|lastReview|token/);
 assert.deepEqual((await f.request(b,path+'?month='+asOf.slice(0,7))).recordableOccurrences,[]);
 const changed=await f.request(a,path,{operation:'review',action:'edit',id,expectedVersion:renewal.version,fields:{...fields,amount:'11.49'}});
 await f.request(a,path,{operation:'confirm',confirmed:true,token:changed.token});
 const known=await f.request(a,path,confirm);
 assert.equal(known.entry.id,review.entryId);
 assert.deepEqual(await f.request(a,ledger),saved);
 const afterEdit=await f.request(a,path);
 assert.deepEqual(afterEdit.totals,[{currency:'GBP',amountMinor:1149}]);
 assert.deepEqual(afterEdit.recordableOccurrences[0].ledgerEntry,saved.entries[0]);
 assert.deepEqual((await f.request(b,ledger)).entries,[]);
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.unexpected,[]);
});

test('compiled subscription renewal saves one private reminder for the exact forecast date',{timeout:35_000},async t=>{
 const f=await setup(t,{ledger:true,telegram:true});
 const ledger='/api/student-workspace/spending-ledger',path=ledger+'/subscriptions',goals='/api/student-workspace/study-goals';
 const year=new Date().getUTCFullYear()+1,period=year+'-02',occurrenceDate=new Date(Date.UTC(year,2,0)).toISOString().slice(0,10);
 const view=actor=>f.request(actor,path+'?month='+period);
 const plan={name:'Fixture shared renewal label',amount:'9.99',currency:'GBP',billingDate:year+'-01-31',cadence:'monthly'};
 const edit=(actor,action,id,expectedVersion,fields)=>f.request(actor,path,{operation:'review',action,id,expectedVersion,...(fields?{fields}:{})});
 const save=(actor,token)=>f.request(actor,path,{operation:'confirm',confirmed:true,token});
 for(const actor of [a,b])await save(actor,(await edit(actor,'add',crypto.randomUUID(),null,plan)).token);
 const [first]= (await view(a)).items;
 assert.equal((await view(a)).occurrences[0].date,occurrenceDate);
 const review=(actor,item,time='09:30')=>f.request(actor,path,{operation:'review-reminder',id:item.id,version:item.version,occurrenceDate,date:occurrenceDate,time});
 const approve=(actor,token,status=200)=>f.request(actor,path,{operation:'confirm-reminder',token},status);
 const stale=await review(a,first);
 assert.equal(stale.phase,'review');
 assert.deepEqual(stale.source,{name:plan.name,amountMinor:999,currency:'GBP',occurrenceDate});
 await approve(b,stale.token,409);
 assert.deepEqual((await f.request(a,goals)).goals,[]);
 await save(a,(await edit(a,'edit',first.id,first.version,{...plan,amount:'11.49'})).token);
 await approve(a,stale.token,409);
 const [updated]=(await view(a)).items;
 const draft=await review(a,updated),later=await review(a,updated,'10:45');
 assert.deepEqual(draft.source,{name:plan.name,amountMinor:1149,currency:'GBP',occurrenceDate});
 assert.equal(draft.reminder.timeZone,'Europe/London');
 const confirmed=await approve(a,draft.token);
 assert.equal(confirmed.phase,'saved');
 assert.deepEqual([confirmed.reminder.date,confirmed.reminder.time,confirmed.reminder.timeZone],[occurrenceDate,'09:30','Europe/London']);
 assert.deepEqual(await approve(a,draft.token),confirmed);
 assert.deepEqual(await approve(a,later.token),confirmed);
 const list=await f.request(a,goals);
 assert.equal(list.goals.length,1);
 const [reminder]=list.goals;
 assert.equal(reminder.id,confirmed.reminder.id);
 assert.equal(reminder.workspaceOnly,true);
 await f.linkTelegram(a,101);
 await f.request(a,goals,{operation:'enableTelegram',id:reminder.id,version:reminder.version},400);
 await save(a,(await edit(a,'stop',updated.id,updated.version)).token);
 assert.deepEqual((await view(a)).occurrences,[]);
 assert.equal((await f.request(a,goals)).goals[0].id,reminder.id);
 assert.equal((await view(b)).occurrences[0].amountMinor,999);
 assert.deepEqual((await f.request(b,goals)).goals,[]);
 assert.deepEqual((await f.request(a,ledger+'/bills')).reminders,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled journal next step becomes one private workspace reminder and stays out of Telegram',{timeout:35_000},async t=>{
 const f=await setup(t,{telegram:true});
 const journal='/api/student-workspace/journal',path=journal+'/growth-reminder';
 const prefs=journal+'/preferences',goalPath='/api/student-workspace/study-goals';
 const setPreference=(actor,enabled)=>f.request(actor,prefs,{enabled,overview:false});
 const readDay=actor=>f.request(actor,'/api/student-workspace/day?day=tomorrow&zone=Europe%2FLondon');
 const step='Pack a sketchbook for the morning';
 async function seed(actor){
  await setPreference(actor,true);
  const {today}=await f.request(actor,journal);
  return f.request(actor,journal,{date:today,mood:2, note:'Journal fixture reflection kept separate '+actor,
   prompt:'Prompt stays in journal',growthGoal:'Goal stays in journal',nextStep:step,requestId:crypto.randomUUID()},201);
 }
 const first=await seed(a),second=await seed(b);
 await f.linkTelegram(a,101);
 const date=(await readDay(a)).date,time='12:00',timeZone='Europe/London';
 const review=(actor,entry,title)=>f.request(actor,path,{operation:'review',id:entry.id,revision:entry.revision,title,date,time,timeZone});
 const edited='Pack my sketchbook';
 const preview=await review(a,first,edited);
 assert.equal(preview.title,edited);
 assert.deepEqual([preview.date,preview.time,preview.timeZone],[date,time,timeZone]);
 assert.doesNotMatch(JSON.stringify(preview),/Journal fixture reflection|Goal stays|Prompt stays|mood/);
 assert.deepEqual((await f.request(a,goalPath)).goals,[]);
 const approved={operation:'confirm',token:preview.token};
 await f.request(b,path,approved,409);
 await f.request(a,goalPath,approved,409);
 const replies=await Promise.all([f.request(a,path,approved),f.request(a,path,approved)]);
 assert.deepEqual(replies,[{saved:true},{saved:true}]);
 const ownDay=await readDay(a);
 assert.equal(ownDay.items.length,1);
 assert.equal(ownDay.items[0].title,edited);
 assert.equal(ownDay.items[0].time,time);
 const [reminder]=ownDay.reminders;
 assert.equal(reminder.workspaceOnly,true);
 await f.request(a,goalPath,{operation:'enableTelegram',id:reminder.id,version:reminder.version},400);
 assert.deepEqual((await readDay(b)).items,[]);
 assert.doesNotMatch(await f.sendTelegram(101,49001,'tomorrow'),/sketchbook/i);
 assert.doesNotMatch(await f.sendTelegram(101,49002,'dismiss reminder: '+edited),/Dismissed|sketchbook/i);
 assert.equal((await readDay(a)).items.length,1);
 const stale=await review(b,second,step);
 await setPreference(b,false);
 await setPreference(b,true);
 await f.request(b,path,{operation:'confirm',token:stale.token},409);
 assert.deepEqual((await f.request(b,goalPath)).goals,[]);
 assert.equal((await f.request(a,goalPath)).goals.length,1);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled journal consent keeps a paused report off after old and repeated requests',{timeout:35_000},async t=>{
 const f=await setup(t,{study:true});
 const journal='/api/student-workspace/journal',preferences=journal+'/preferences';
 const read=actor=>f.request(actor,journal);
 const save=(actor,view,enabled,overview,status=200)=>
  f.request(actor,preferences,{enabled,overview,preferencesRevision:view.preferencesRevision},status);
 const emptyA=await read(a),emptyB=await read(b);
 await save(a,emptyA,true,true);
 await save(b,emptyB,true,true);
 const first=await read(a);
 const add=(actor,date,note)=>f.request(actor,journal,{date,mood:3,note,requestId:crypto.randomUUID()},201);
 await add(a,first.today,'Private paused reflection');
 await add(b,emptyB.today,'Independent current reflection');
 assert.equal((await read(a)).overview.ratingCount,1);
 await save(a,first,false,false);
 await save(a,first,true,true,409);
 const paused=await read(a);
 assert.deepEqual(paused.preferences,{enabled:false,overview:false});
 assert.deepEqual(paused.entries.map(row=>row.note),['Private paused reflection']);
 assert.equal(paused.overview,null);
 await save(a,paused,true,false);
 await save(a,paused,true,true,409);
 const resumed=await read(a);
 assert.deepEqual(resumed.preferences,{enabled:true,overview:false});
 assert.equal(resumed.overview,null);
 await save(a,resumed,true,true);
 assert.equal((await read(a)).overview.ratingCount,1);
 const other=await read(b);
 assert.equal(other.overview.ratingCount,1);
 assert.deepEqual(other.entries.map(row=>row.note),['Independent current reflection']);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled journal clear is private, reviewed, atomic and safe to retry',{timeout:35_000},async t=>{
 const f=await setup(t,{study:true});
 const journal='/api/student-workspace/journal',preferences=journal+'/preferences';
 const clear=journal+'/clear',reminder=journal+'/growth-reminder',goals='/api/student-workspace/study-goals';
 const read=actor=>f.request(actor,journal);
 const enable=(actor,view,overview=true)=>f.request(actor,preferences,{enabled:true,overview,preferencesRevision:view.preferencesRevision});
 const add=(actor,view,note,status=201)=>f.request(actor,journal,{date:view.today,mood:3,note,
  growthGoal:'Fixture goal',nextStep:'Fixture next step',requestId:crypto.randomUUID(),preferencesRevision:view.preferencesRevision},status);
 const review=(actor,view)=>f.request(actor,clear,{operation:'review',preferencesRevision:view.preferencesRevision});
 const confirm=(actor,token,status=200)=>f.request(actor,clear,{operation:'confirm',token},status);

 await enable(a,await read(a));
 await enable(b,await read(b));
 const aBefore=await read(a),bBefore=await read(b);
 const first=await add(a,aBefore,'Synthetic original reflection');
 const peer=await add(b,bBefore,'Synthetic peer reflection');
 const day=await f.request(a,'/api/student-workspace/day?day=tomorrow&zone=Europe%2FLondon');
 const followUp=await f.request(a,reminder,{operation:'review',id:first.id,revision:first.revision,
  title:'Separate scheduled reminder',date:day.date,time:'12:00',timeZone:'Europe/London'});
 assert.deepEqual(await f.request(a,reminder,{operation:'confirm',token:followUp.token}),{saved:true});

 const staged=await review(a,await read(a));
 assert.equal(staged.phase,'review');
 assert.equal(staged.count,1);
 assert.ok(staged.expiresAt>Date.now());
 await confirm(b,staged.token,409);
 assert.deepEqual((await read(a)).entries.map(entry=>entry.id),[first.id]);
 await add(a,aBefore,'Synthetic late reflection');
 await confirm(a,staged.token,409);
 const newer=await read(a);
 assert.equal(newer.entries.length,2);
 assert.ok(newer.overview);
 const exact=await review(a,newer);
 assert.equal(exact.count,2);
 const [receipt,recovered]=await Promise.all([confirm(a,exact.token),confirm(a,exact.token)]);
 assert.equal(receipt.phase,'cleared');
 assert.ok(Number.isFinite(receipt.clearedAt));
 assert.deepEqual(recovered,receipt);
 assert.deepEqual(Object.keys(receipt).sort(),['clearedAt','phase']);

 const cleared=await read(a);
 assert.deepEqual(cleared.preferences,{enabled:false,overview:false});
 assert.deepEqual(cleared.entries,[]);
 assert.equal(cleared.overview,null);
 assert.deepEqual((await read(b)).entries.map(entry=>entry.id),[peer.id]);
 assert.deepEqual((await f.request(a,goals)).goals.map(item=>item.title),['Separate scheduled reminder']);
 await enable(a,cleared,false);
 await add(a,aBefore,'Stale browser reflection',409);
 const resumed=await read(a);
 const fresh=await add(a,resumed,'Synthetic new reflection');
 assert.deepEqual(await confirm(a,exact.token),receipt);
 assert.deepEqual((await read(a)).entries.map(entry=>entry.id),[fresh.id]);

 for(let index=1;index<200;index++)await add(a,resumed,'Synthetic capacity reflection '+index);
 const full=await review(a,await read(a));
 assert.equal(full.count,200);
 const second=await confirm(a,full.token);
 assert.equal(second.phase,'cleared');
 assert.ok(second.clearedAt>receipt.clearedAt);
 assert.deepEqual(await confirm(a,exact.token),receipt);
 assert.deepEqual((await read(a)).entries,[]);
 assert.deepEqual((await read(b)).entries.map(entry=>entry.id),[peer.id]);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled journal withdrawal removes exact evidence and invalidates its unapproved reminder',{timeout:35_000},async t=>{
 const f=await setup(t,{study:true});
 const journal='/api/student-workspace/journal';
 const reminder=journal+'/growth-reminder';
 const preferences={enabled:true,overview:true};
 await f.request(a,journal+'/preferences',preferences);
 await f.request(b,journal+'/preferences',preferences);
 const {today}=await f.request(a,journal);
 const yesterday=new Date(Date.parse(today+'T12:00:00Z')-86400_000).toISOString().slice(0,10);
 const growthGoal='Read for fun';
 const add=(actor,date,note,nextStep)=>f.request(actor,journal,{date,note,nextStep,growthGoal,mood:3,requestId:crypto.randomUUID()},201);
 const previous=await add(a,yesterday,'Earlier reflection','Read one page');
 const current=await add(a,today,'Selected reflection','Try a new book');
 const peer=await add(b,today,'Separate reflection','Choose one poem');
 const before=await f.request(a,journal);
 assert.deepEqual(before.overview.growth[0].evidence.map(item=>item.id),[current.id,previous.id]);
 const date=(await f.request(a,'/api/student-workspace/day?day=tomorrow&zone=Europe%2FLondon')).date;
 const review=await f.request(a,reminder,{operation:'review',id:current.id,revision:current.revision,title:current.nextStep,date,time:'12:00',timeZone:'Europe/London'});
 const remove=(actor,id,revision,status=200)=>f.request(actor,journal+'/'+id,{revision},status,'DELETE');
 assert.deepEqual(await remove(b,current.id,current.revision),{ok:true});
 await remove(a,current.id,crypto.randomUUID(),409);
 assert.deepEqual((await f.request(a,journal)).entries.map(item=>item.id),[current.id,previous.id]);
 assert.deepEqual(await remove(a,current.id,current.revision),{ok:true});
 assert.deepEqual(await remove(a,current.id,current.revision),{ok:true});
 await f.request(a,reminder,{operation:'confirm',token:review.token},409);
 const fresh=await f.request(a,journal);
 assert.deepEqual(fresh.entries.map(item=>item.id),[previous.id]);
 assert.deepEqual(fresh.overview.growth[0].evidence.map(item=>item.id),[previous.id]);
 assert.equal(fresh.overview.growth[0].nextStep.text,previous.nextStep);
 assert.doesNotMatch(JSON.stringify(fresh),/Selected reflection|Try a new book|Separate reflection/);
 const other=await f.request(b,journal);
 assert.deepEqual(other.entries.map(item=>item.id),[peer.id]);
 assert.equal(other.overview.growth[0].nextStep.text,peer.nextStep);
 assert.deepEqual((await f.request(a,'/api/student-workspace/study-goals')).goals,[]);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.unexpected,[]);
});


test('compiled student moves one verified private Google Calendar event after exact approval',{timeout:45_000},async t=>{
 const f=await setup(t,{eventMove:true}),path=lanes.event.path;
 const date=new Date(Date.now()+3*86_400_000).toISOString().slice(0,10),zone='UTC';
 const start=date+'T14:00',end=date+'T15:00',nextStart=date+'T16:00',nextEnd=date+'T17:15';
 const fields={title:'Private study planning',location:'Library',start,end,zone};
 const read=await f.connect(a,lanes.calendar),peer=await f.connect(b,lanes.calendar);
 const proof=await f.request(a,path,{operation:'review',version:null,readVersion:read,fields});
 async function ready(review){
  const oauth=await f.request(a,path,{operation:'authorize',version:review.version});
  await f.request(a,f.callback(a,lanes.event,oauth.url),undefined,303);
  const receipt=await f.request(a,path);assert.equal(receipt.phase,'ready');
  return receipt;
 }
 const created=await f.request(a,path,{operation:'create',version:(await ready(proof)).version});
 assert.equal(created.phase,'verified');assert.equal(created.canMove,true);
 const id=created.eventId,original=f.events.get(id),moveCount=()=>f.calls.filter(call=>call==='move').length;
 const content={operation:'reviewMove',version:created.version,readVersion:read,start:nextStart,end:nextEnd,zone};
 await f.request(b,path,{...content,readVersion:peer},409);
 await f.request(a,path,{...content,start,end},400);
 await f.request(a,path,{...content,id:'unrelated'},400);
 f.events.set(id,{...original,summary:'Changed elsewhere'});
 await f.request(a,path,content,409);
 assert.equal(moveCount(),0);
 f.events.set(id,original);
 const draft=await f.request(a,path,content);
 assert.equal(draft.phase,'review');
 assert.deepEqual(draft.move.previous,{start:new Date(start+'Z').toISOString(),end:new Date(end+'Z').toISOString(),zone});
 assert.equal(draft.fields.start,nextStart);assert.equal(draft.fields.end,nextEnd);
 assert.equal(draft.eventId,undefined);
 assert.equal(moveCount(),0);
 const restored=await f.request(a,path,{operation:'discard',version:draft.version});
 assert.equal(restored.phase,'verified');assert.equal(restored.eventId,id);
 assert.equal(restored.fields.start,start);
 await f.request(a,path,content,409);
 const conflicted=await ready(await f.request(a,path,{...content,version:restored.version}));
 f.events.set(id,{...original,etag:'"fixture-concurrent"'});
 await f.request(a,path,{operation:'create',version:conflicted.version},409);
 const conflict=await f.request(a,path,{operation:'move',version:conflicted.version});
 assert.equal(conflict.phase,'rejected');assert.equal(moveCount(),1);
 assert.deepEqual(f.events.get(id).start,original.start);
 const afterConflict=await f.request(a,path,{operation:'discard',version:conflict.version});
 assert.equal(afterConflict.phase,'verified');
 const approved=await ready(await f.request(a,path,{...content,version:afterConflict.version}));
 f.blocked.add('lose-move-ack');f.blocked.add('readback');
 const attempts=await Promise.allSettled([
  f.request(a,path,{operation:'move',version:approved.version}),
  f.request(a,path,{operation:'move',version:approved.version}),
 ]);
 const winner=attempts.filter(x=>x.status==='fulfilled'),refused=attempts.filter(x=>x.status==='rejected');
 assert.equal(winner.length,1);assert.equal(winner[0].value.phase,'checking');
 assert.equal(refused.length,1);assert.match(refused[0].reason.message,/"status":409/);
 const checking=await f.request(a,path);
 assert.equal(checking.phase,'checking');
 assert.equal(moveCount(),2);
 assert.equal(f.events.get(id).start.dateTime,new Date(nextStart+'Z').toISOString());
 await f.request(a,path,{operation:'move',version:approved.version},409);
 f.blocked.delete('readback');
 const expected=f.events.get(id);
 f.events.set(id,{...expected,location:'Provider readback mismatch'});
 const mismatch=await f.request(a,path,{operation:'check',version:checking.version});
 assert.equal(mismatch.phase,'checking');
 f.events.set(id,expected);
 const moved=await f.request(a,path,{operation:'check',version:checking.version});
 assert.equal(moved.phase,'verified');
 assert.equal(moved.eventId,id);assert.equal(moved.fields.start,nextStart);assert.equal(moved.canMove,true);
 const final=f.events.get(id);
 assert.deepEqual(final,{...original,etag:'"fixture-moved"',start:{dateTime:new Date(nextStart+'Z').toISOString(),timeZone:zone},end:{dateTime:new Date(nextEnd+'Z').toISOString(),timeZone:zone}});
 assert.equal(f.events.size,1);assert.equal(moveCount(),2);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled group changes owner only after the joined successor accepts and keeps shared data',{timeout:30_000},async t=>{
 const f=await setup(t,{groups:true});
 const group=await f.request(a,'/api/group-coordination',{title:'Fixture ownership handoff'},201);
 const path='/api/group-coordination/'+group.id;
 let revision=group.revision;
 async function change(actor,operation,fields={}){
  const view=await f.request(actor,path,{operation,revision,...fields});
  revision=view.revision;
  return view;
 }
 await change(a,'invite',{participant:b});
 await f.request(a,path,{operation:'offer-ownership',revision,participant:b},400);
 await change(b,'join');
 const {tasks}=await change(b,'add-task',{title:'Bring the exercise sheet'});
 assert.equal(tasks.length,1);
 const offered=await change(a,'offer-ownership',{participant:b});
 assert.equal(offered.access,'owner');
 assert.equal(offered.ownerHandoff.to,b);
 assert.deepEqual((await f.request(b,path)).ownerHandoff,offered.ownerHandoff);
 await f.request(a,path,{operation:'accept-ownership',revision,handoffId:offered.ownerHandoff.id},403);
 const accepted=await change(b,'accept-ownership',{handoffId:offered.ownerHandoff.id});
 assert.equal(accepted.access,'owner');
 assert.equal(accepted.ownerHandoff,undefined);
 assert.deepEqual(accepted.tasks,tasks);
 assert.equal((await f.db.prepare('SELECT owner FROM records WHERE id=?').bind(group.id).first()).owner,b);
 await f.request(b,path,{operation:'accept-ownership',revision,handoffId:offered.ownerHandoff.id},404);
 assert.equal((await f.request(a,path)).access,'member');
 await f.request(a,path,{operation:'revoke',revision,participant:b},403);
 assert.equal((await change(a,'leave')).access,'left');
 await f.request(a,path,undefined,404);
 assert.deepEqual((await f.request(b,path)).tasks,tasks);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student event cancellation requires the exact review and verifies only a matching tombstone',{timeout:45_000},async t=>{
 const f=await setup(t,{eventCancel:true}),path=lanes.event.path;
 const date=new Date(Date.now()+3*86_400_000).toISOString().slice(0,10),zone='UTC';
 const fields={title:'Private fixture study date',location:'Library',start:date+'T14:00',end:date+'T15:00',zone};
 const read=await f.connect(a,lanes.calendar),peer=await f.connect(b,lanes.calendar);
 async function ready(review){
  const oauth=await f.request(a,path,{operation:'authorize',version:review.version});
  await f.request(a,f.callback(a,lanes.event,oauth.url),undefined,303);
  const result=await f.request(a,path);
  assert.equal(result.phase,'ready');
  return result;
 }
 const draft=await f.request(a,path,{operation:'review',version:null,readVersion:read,fields});
 const created=await f.request(a,path,{operation:'create',version:(await ready(draft)).version});
 assert.equal(created.phase,'verified');
 assert.equal(created.canCancel,true);
 const id=created.eventId,original=f.events.get(id);
 const attempts=()=>f.calls.filter(call=>call==='cancel-event').length;
 const review={operation:'reviewCancel',version:created.version,readVersion:read};
 await f.request(b,path,{...review,readVersion:peer},409);
 await f.request(a,path,{...review,eventId:'injected-id'},400);
 f.events.set(id,{...original,attendeesOmitted:true});
 await f.request(a,path,review,409);
 f.events.set(id,original);
 const proposed=await f.request(a,path,review);
 assert.equal(proposed.cancellation,true);
 assert.deepEqual(proposed.fields,fields);
 assert.equal(attempts(),0);
 const restored=await f.request(a,path,{operation:'discard',version:proposed.version});
 assert.equal(restored.phase,'verified');assert.equal(restored.eventId,id);
 assert.deepEqual(restored.fields,fields);
 const reviewed=await ready(await f.request(a,path,{...review,version:restored.version}));
 await f.request(a,path,{operation:'create',version:reviewed.version},409);
 f.events.set(id,{...original,etag:'"concurrent-provider-edit"'});
 await f.request(a,path,{operation:'cancel',version:reviewed.version},409);
 assert.equal(attempts(),0);
 const rejected=await f.request(a,path);assert.equal(rejected.phase,'rejected');
 const recovered=await f.request(a,path,{operation:'discard',version:rejected.version});
 f.events.set(id,original);
 const racing=await ready(await f.request(a,path,{...review,version:recovered.version}));
 f.blocked.add('cancel-race');
 const refused=await f.request(a,path,{operation:'cancel',version:racing.version});
 assert.equal(refused.phase,'rejected');
 assert.equal(attempts(),1);
 assert.deepEqual(f.events.get(id),original);
 f.blocked.delete('cancel-race');
 const fresh=await f.request(a,path,{operation:'discard',version:refused.version});
 const approved=await ready(await f.request(a,path,{...review,version:fresh.version}));
 f.blocked.add('lose-cancel-ack');f.blocked.add('cancel-tombstone-missing');
 const request={operation:'cancel',version:approved.version};
 const responses=await Promise.allSettled([f.request(a,path,request),f.request(a,path,request)]);
 const winners=responses.filter(result=>result.status==='fulfilled'),losers=responses.filter(result=>result.status==='rejected');
 assert.equal(winners.length,1);assert.equal(losers.length,1);assert.match(losers[0].reason.message,/"status":409/);
 const checking=winners[0].value;
 assert.equal(checking.phase,'checking');
 assert.equal(checking.cancellation,true);
 assert.equal(attempts(),2);
 await f.request(a,path,{operation:'cancel',version:approved.version},409);
 const check={operation:'check',version:checking.version};
 assert.equal((await f.request(a,path,check)).phase,'checking');
 f.blocked.delete('cancel-tombstone-missing');
 f.events.set(id,{id:'different-cancelled-event',status:'cancelled'});
 assert.equal((await f.request(a,path,check)).phase,'checking');
 f.events.set(id,{id,status:'cancelled'});
 const cancelled=await f.request(a,path,check);
 assert.equal(cancelled.phase,'cancelled');
 assert.equal(cancelled.eventId,id);
 assert.equal(typeof cancelled.verifiedAt,'number');
 assert.equal(cancelled.canCancel,undefined);
 assert.equal(attempts(),2);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled signed student chat verifies one current private contact without storing the lookup',{timeout:45_000},async t=>{
 const f=await setup(t,{chatContact:true,study:true}),chat=base+'/chat';
 const send=(actor,text)=>f.request(actor,chat,{operation:'send',requestId:crypto.randomUUID(),text,timeZone:'UTC'});
 await f.connect(a,lanes.contacts);

 const named=await send(a,'Find '+fixtureName+' in my contacts');
 assert.deepEqual(named.messages,[]);assert.equal(named.review,null);
 assert.equal(named.contactLookup.state,'verified');assert.ok(Number.isFinite(named.contactLookup.checkedAt));
 assert.deepEqual(named.contactLookup.match,{name:fixtureName});
 assert.doesNotMatch(JSON.stringify(named.contactLookup),/people\/|resourceName|selection|proof/i);
 assert.deepEqual(f.calls.filter(call=>call.startsWith('contact-confirm-')),['contact-confirm-'+a]);
 assert.deepEqual(await f.request(a,chat),{messages:[],review:null},'a contact lookup stays out of durable chat history');

 const email=await send(a,"What’s "+fixtureName+"’s email?");
 assert.equal(email.contactLookup.state,'verified');assert.ok(Number.isFinite(email.contactLookup.checkedAt));
 assert.deepEqual(email.contactLookup.match,{name:fixtureName,emails:['chat-'+a+'@example.invalid']});
 assert.doesNotMatch(JSON.stringify(email.contactLookup),/people\/|resourceName|selection|proof/i);
 assert.deepEqual(f.calls.filter(call=>call.startsWith('contact-confirm-')),['contact-confirm-'+a,'contact-confirm-'+a],
  'each chat answer re-reads the selected current contact');
 assert.deepEqual(await f.request(a,chat),{messages:[],review:null});

 const peer=await send(b,"What’s "+fixtureName+"’s email?");
 assert.deepEqual(peer.contactLookup,{state:'disconnected'});
 assert.doesNotMatch(JSON.stringify(peer),new RegExp('chat-'+a+'@example\\.invalid|'+a));
 assert.deepEqual(f.modelRequests,[]);assert.deepEqual(f.unexpected,[]);
});
