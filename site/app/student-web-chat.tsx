"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import StudentSocialRead,{type Review as SocialReview} from './student-social-read';
import OpenCommitmentResults,{parseCommitments} from './student-open-commitments';
import type {OpenCommitments} from '@/lib/oron/student-open-commitments';
import {startsWatchRequest} from '@/lib/oron/student-chat-watch';
import ChatWatch,{parseChatWatch} from './student-chat-watch';
import type {ChatWatchReview} from '@/lib/oron/student-public-watch';
import StudentChatContact,{parseChatContact} from './student-chat-contact';
import type {ChatContact} from '@/lib/oron/student-chat-contacts';
import StudentAttentionBrief,{parseAttentionBrief} from './student-attention-brief';
import type {AttentionBrief} from '@/lib/oron/student-attention-brief';
import StudentCalendarCapture from './student-calendar-capture';

const endpoint='/api/student-workspace/chat';
type PersonState='named'|'none'|'unresolved';
type CommitmentFields={task:string;person:string;personState:PersonState;date:string;time:string;timeZone:string};
type ChatMessage={id:string;role:'user'|'assistant';text:string};
type ChatReview={id:string;stage:'draft'|'ready';expiresAt:number;fields:CommitmentFields};
type ChatEnvelope={watchReview?:ChatWatchReview;contactLookup?:ChatContact;attentionBrief?:AttentionBrief;openCommitments?:OpenCommitments;socialReview?:SocialReview;messages:ChatMessage[];review:ChatReview|null;message?:string};

class ChatRequestError extends Error {constructor(readonly status:number,message:string){super(message);}}

function parseEnvelope(value:unknown):ChatEnvelope{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('The conversation could not be verified. Refresh and try again.');
 const row=value as Record<string,unknown>;
 if(!Array.isArray(row.messages)||!(row.review===null||typeof row.review==='object'&&!Array.isArray(row.review)))throw new Error('The conversation could not be verified. Refresh and try again.');
 const messages=row.messages.map(item=>{
  if(!item||typeof item!=='object'||Array.isArray(item))throw new Error('The conversation could not be verified. Refresh and try again.');
  const message=item as Record<string,unknown>;
  if(typeof message.id!=='string'||!message.id||!['user','assistant'].includes(String(message.role))||typeof message.text!=='string')throw new Error('The conversation could not be verified. Refresh and try again.');
  return {id:message.id,role:message.role as ChatMessage['role'],text:message.text};
 });
 let review:ChatReview|null=null;
 if(row.review){
  const value=row.review as Record<string,unknown>,fields=value.fields as Record<string,unknown>|null;
  if(typeof value.id!=='string'||!value.id||!['draft','ready'].includes(String(value.stage))||typeof value.expiresAt!=='number'||!Number.isFinite(value.expiresAt)||!fields||typeof fields!=='object'||Array.isArray(fields)||
   ['task','person','date','time','timeZone'].some(key=>typeof fields[key]!=='string')||!['named','none','unresolved'].includes(String(fields.personState)))throw new Error('The pending review could not be verified. Refresh and try again.');
  review={id:value.id,stage:value.stage as ChatReview['stage'],expiresAt:value.expiresAt,fields:{task:fields.task as string,person:fields.person as string,personState:fields.personState as PersonState,date:fields.date as string,time:fields.time as string,timeZone:fields.timeZone as string}};
 }
 const post=row.socialReview as Partial<SocialReview>|undefined;
 if(post!==undefined&&(!post||post.status!=='review'||typeof post.token!=='string'||!post.token||
  typeof post.url!=='string'||!post.url.startsWith('https://')||typeof post.platform!=='string'||
  typeof post.prompt!=='string'||typeof post.expires!=='number'||!Number.isFinite(new Date(post.expires).getTime())))
  throw new Error('The post review could not be verified. Paste the link again.');
 return {messages,review,...(row.watchReview!==undefined?{watchReview:parseChatWatch(row.watchReview)}:{}),...(row.contactLookup!==undefined?{contactLookup:parseChatContact(row.contactLookup)}:{}),...(row.attentionBrief!==undefined?{attentionBrief:parseAttentionBrief(row.attentionBrief)}:{}),...(row.openCommitments!==undefined?{openCommitments:parseCommitments(row.openCommitments)}:{}),...(post?{socialReview:post as SocialReview}:{}),...(typeof row.message==='string'?{message:row.message}:{})};
}

async function chatRequest(body?:object):Promise<ChatEnvelope>{
 const response=await fetch(endpoint,{method:body?'POST':'GET',cache:'no-store',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
 const payload=await response.json().catch(()=>({})) as {error?:unknown;message?:unknown};
 if(!response.ok)throw new ChatRequestError(response.status,typeof payload.error==='string'?payload.error:typeof payload.message==='string'?payload.message:'That conversation request could not be completed.');
 return parseEnvelope(payload);
}

function emptyFields():CommitmentFields{return {task:'',person:'',personState:'none',date:'',time:'',timeZone:'Europe/London'};}
function timeZone(){try{return Intl.DateTimeFormat().resolvedOptions().timeZone||'Europe/London';}catch{return 'Europe/London';}}
function fieldLabel(value:string){return value.trim()||'Not set';}

export default function StudentWebChat({watches=false,calendarCapture=false,googleEvent=false,socialRead=false}:{watches?:boolean;calendarCapture?:boolean;googleEvent?:boolean;socialRead?:boolean}={}){
 const [watch,setWatch]=useState<{review:ChatWatchReview;message:string}|null>(null);
 const [contact,setContact]=useState<ChatContact|null>(null);
 const [brief,setBrief]=useState<AttentionBrief|null>(null);
 const [lookup,setLookup]=useState<{result:OpenCommitments;key:string}|null>(null);
 const lookupRevision=useRef(0),briefRevision=useRef(0);
 const [postReview,setPostReview]=useState<SocialReview|null>(null);
 const [showCapture,setShowCapture]=useState(false);
 const [envelope,setEnvelope]=useState<ChatEnvelope>({messages:[],review:null});
 const [fields,setFields]=useState<CommitmentFields>(emptyFields);
 const [text,setText]=useState('');
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[unavailable,setUnavailable]=useState(false);
 const [error,setError]=useState(''),[composerError,setComposerError]=useState(''),[notice,setNotice]=useState('');
 const composer=useRef<HTMLTextAreaElement>(null),mounted=useRef(true),loadSequence=useRef(0);
 const pendingSend=useRef<{requestId:string;text:string}|null>(null);

 const apply=useCallback((next:ChatEnvelope)=>{
  setEnvelope(next);
  setFields(next.review?{...next.review.fields}:emptyFields());
  setUnavailable(false);
 },[]);
 const clearPrivateState=useCallback(()=>{
  setEnvelope({messages:[],review:null});setFields(emptyFields());setText('');pendingSend.current=null;setShowCapture(false);setPostReview(null);setLookup(null);setBrief(null);setContact(null);setWatch(null);setUnavailable(true);
 },[]);
 const refresh=useCallback(async()=>{
  const sequence=++loadSequence.current;
  try{
   const next=await chatRequest();
   if(mounted.current&&sequence===loadSequence.current)apply(next);
   return true;
  }catch(reason){
   if(!mounted.current||sequence!==loadSequence.current)return false;
   if(reason instanceof ChatRequestError&&[401,403,404].includes(reason.status)){clearPrivateState();return false;}
   setError(reason instanceof Error?reason.message:'The conversation could not be refreshed.');
   return false;
  }
 },[apply,clearPrivateState]);
 useEffect(()=>{
  mounted.current=true;
  void (async()=>{setLoading(true);await refresh();if(mounted.current)setLoading(false);})();
  const boardKey='oron-student-workspace-changed';
  const board=typeof BroadcastChannel==='function'?new BroadcastChannel(boardKey):null;
  const forgetTasks=()=>{lookupRevision.current++;setLookup(null);setBrief(null);};
  if(board)board.onmessage=forgetTasks;
  const invalidate=()=>{
   forgetTasks();
   if(board)board.postMessage('changed');
   else try{localStorage.setItem(boardKey,crypto.randomUUID());}catch{/* Storage may be disabled. */}
  };
  const clearBrief=()=>{briefRevision.current++;setBrief(null);setContact(null);};
  const changedElsewhere=(e:StorageEvent)=>{
   if(e.key===boardKey)forgetTasks();
   if(e.key?.startsWith('oron-student-google-changed:'))clearBrief();
  };
  window.addEventListener('storage',changedElsewhere);
  window.addEventListener('oron-student-contacts-changed',clearBrief);
  const hidePrivate=()=>{clearBrief();setWatch(null);};
  const hidden=()=>{if(document.visibilityState!=='visible')hidePrivate();};
  const channels=typeof BroadcastChannel==='function'?['google-calendar','gmail','contacts'].map(name=>{
   const channel=new BroadcastChannel('oron-student-google-changed:/api/student-workspace/'+name);
   channel.onmessage=clearBrief;return channel;
  }):[];
  window.addEventListener('oron-student-calendar-changed',clearBrief);
  window.addEventListener('oron-student-gmail-changed',clearBrief);
  window.addEventListener('pagehide',hidePrivate);
  document.addEventListener('visibilitychange',hidden);
  window.addEventListener('oron-student-goal-changed',invalidate);
  window.addEventListener('oron-day-commitment-changed',invalidate);
  return()=>{mounted.current=false;board?.close();
   window.removeEventListener('storage',changedElsewhere);
   window.removeEventListener('oron-student-contacts-changed',clearBrief);
   channels.forEach(channel=>channel.close());
   window.removeEventListener('oron-student-calendar-changed',clearBrief);
   window.removeEventListener('oron-student-gmail-changed',clearBrief);
   window.removeEventListener('pagehide',hidePrivate);
   document.removeEventListener('visibilitychange',hidden);
   window.removeEventListener('oron-student-goal-changed',invalidate);window.removeEventListener('oron-day-commitment-changed',invalidate);};
 },[refresh]);

 useEffect(()=>{
  if(!brief&&!contact)return;
  const sensitive=contact||brief?.googleCalendar.state==='checked'||brief?.gmail.state==='checked';
  const timer=setTimeout(()=>{setBrief(null);setContact(null);},sensitive?60_000:5*60_000);
  return ()=>clearTimeout(timer);
 },[brief,contact]);

 async function submit(body:object,clearComposer=false){
  if(busy||unavailable)return;
  setBusy(true);setError('');setComposerError('');setNotice('');setLookup(null);setBrief(null);setContact(null);
  try{
   const revision=lookupRevision.current,briefRequest=briefRevision.current;
   const next=await chatRequest(body);
   if(!mounted.current)return;
   if(next.watchReview){
    if(briefRequest!==briefRevision.current||document.visibilityState!=='visible'||!('text' in body)||typeof body.text!=='string'){
     setError('Your workspace changed. Ask for a fresh watch review.');return;
    }
    setWatch({review:next.watchReview,message:body.text});
   }else if(next.contactLookup){
    if(briefRequest!==briefRevision.current||document.visibilityState!=='visible'){
     setError('Your contact lookup changed while loading. Please ask again.');return;
    }
    setContact(next.contactLookup);
   }else if(next.attentionBrief){
    if(revision!==lookupRevision.current||briefRequest!==briefRevision.current||document.visibilityState!=='visible'){
     setError('Your brief changed while loading. Ask again to refresh it.');return;
    }
    setBrief(next.attentionBrief);
   }else if(next.openCommitments){
    if(revision!==lookupRevision.current){setError('Your tasks changed. Ask again to refresh the list.');return;}
    setLookup({result:next.openCommitments,key:crypto.randomUUID()});
   }else if(next.socialReview){
    // Leave unsaved task fields alone when opening an independent post review.
    setPostReview(next.socialReview);
    setNotice('Review the public post below before sharing it with the reader.');
   }else apply(next);
   if(clearComposer){setText('');pendingSend.current=null;}
   if(next.message)setNotice(next.message);
   else if(body&&'operation'in body&&body.operation==='confirm'){
    setNotice('Your task was saved in your private workspace.');
    window.dispatchEvent(new Event('oron-student-goal-changed'));
   }
   else if(body&&'operation'in body&&body.operation==='cancel')setNotice('Review cancelled.');
  }catch(reason){
   if(reason instanceof ChatRequestError&&[401,403,404].includes(reason.status)){clearPrivateState();setError('This student conversation is no longer available.');}
   else if(reason instanceof ChatRequestError&&reason.status===409){
    if('operation' in body&&body.operation==='send'&&'text' in body&&typeof body.text==='string'&&startsWatchRequest(body.text)){
     setError(reason.message);return;
    }
    if('operation' in body&&body.operation==='refresh-brief'){
     setError('The selected day changed. Ask again for a fresh brief.');return;
    }
    const loaded=await refresh();
    setNotice(loaded?'This conversation changed or the review expired. I refreshed it; your message is still here.':'The conversation changed. Refresh before continuing.');
   }else setError(reason instanceof Error?reason.message:'The conversation request could not be completed.');
  }finally{if(mounted.current)setBusy(false);}
 }
 function send(event:React.FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(watch){setComposerError('Finish or close the watch review first.');return;}
  if(!text.trim()){setComposerError('Write a message before sending.');composer.current?.focus();return;}
  setError('');setComposerError('');
  const message=text.trim(),pending=pendingSend.current?.text===message?pendingSend.current:{requestId:crypto.randomUUID(),text:message};
  pendingSend.current=pending;
  void submit({operation:'send',requestId:pending.requestId,text:message,timeZone:timeZone()},true);
 }
 function edit<K extends keyof CommitmentFields>(key:K,value:CommitmentFields[K]){
  setFields(current=>({...current,[key]:value,...(key==='person'?{personState:value?'named':'none'}:{}),...(key==='personState'&&value==='none'?{person:''}:{})}));
 }
 const review=envelope.review;

 return <Card render={<section/>} className="settings-card space-y-4 p-4" aria-labelledby="student-web-chat-title">
  <div className="space-y-1">
   <h2 id="student-web-chat-title" className="text-lg font-semibold">Talk with Oron</h2>
   <p className="text-sm text-muted-foreground">Chat history and task reviews are saved in your private workspace. Oron uses OpenAI to generate conversational replies.</p>
  </div>
  <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{notice}</div>
  {error&&<p role="alert">{error}</p>}
  {loading?<p role="status">Loading your conversation…</p>:unavailable?<p role="status">This student conversation is unavailable. Contact the Site owner if you need access restored.</p>:<>
   <ol aria-label="Conversation" role="log" aria-live="polite" aria-relevant="additions text" className="max-h-[34rem] space-y-4 overflow-y-auto rounded-xl border p-4">
    {envelope.messages.length?envelope.messages.map(message=><li key={message.id} className="min-w-0">
     <p className="mb-1 text-xs font-medium text-muted-foreground">{message.role==='user'?'You':'Oron'}</p>
     <p className="whitespace-pre-wrap break-words leading-relaxed">{message.text}</p>
    </li>):<li className="text-sm text-muted-foreground">Try “What needs my attention tomorrow?” or “What haven’t I finished?”</li>}
   </ol>
   {review&&<section aria-labelledby="student-chat-review-title" className="space-y-4 rounded-xl border bg-muted/30 p-4">
    <div className="space-y-1">
     <h3 id="student-chat-review-title" className="font-semibold">{review.stage==='draft'?'Review a task':'Ready to save this task'}</h3>
     <p className="text-sm text-muted-foreground">{review.stage==='draft'?'Check or edit these details, then review the exact task before saving.':'This is the exact task that will be saved to your private workspace.'}</p>
    </div>
    {review.stage==='draft'?<div className="grid gap-3 sm:grid-cols-2">
     <label className="grid gap-1 sm:col-span-2">Task<input value={fields.task} onChange={event=>edit('task',event.target.value)} maxLength={120} autoComplete="off"/></label>
     <label className="grid gap-1">Person<input value={fields.person} onChange={event=>edit('person',event.target.value)} maxLength={100} autoComplete="off"/></label>
     <label className="grid gap-1">Person match<select value={fields.personState} onChange={event=>edit('personState',event.target.value as PersonState)} aria-describedby={fields.personState==='unresolved'?'student-chat-person-help':undefined}><option value="named">Named</option><option value="none">No person</option><option value="unresolved">Needs clarification</option></select></label>
     <label className="grid gap-1">Date<input type="date" value={fields.date} onChange={event=>edit('date',event.target.value)}/></label>
     <label className="grid gap-1">Time<input type="time" value={fields.time} onChange={event=>edit('time',event.target.value)}/></label>
     <label className="grid gap-1 sm:col-span-2">Time zone<input value={fields.timeZone} onChange={event=>edit('timeZone',event.target.value)} maxLength={90} autoComplete="off"/></label>
     {fields.personState==='unresolved'&&<p id="student-chat-person-help" role="status" className="text-sm text-muted-foreground sm:col-span-2">Choose “No person” or enter a person’s name before reviewing this task.</p>}
    </div>:<dl className="grid gap-3 sm:grid-cols-2">
     <div className="sm:col-span-2"><dt className="text-sm text-muted-foreground">Task</dt><dd className="break-words font-medium">{fieldLabel(review.fields.task)}</dd></div>
     <div><dt className="text-sm text-muted-foreground">Person</dt><dd>{review.fields.personState==='none'?'None':review.fields.personState==='unresolved'?`Needs clarification${review.fields.person?`: ${review.fields.person}`:''}`:fieldLabel(review.fields.person)}</dd></div>
     <div><dt className="text-sm text-muted-foreground">Due</dt><dd>{fieldLabel(review.fields.date)}{review.fields.time?` · ${review.fields.time}`:''}</dd></div>
     <div className="sm:col-span-2"><dt className="text-sm text-muted-foreground">Time zone</dt><dd>{fieldLabel(review.fields.timeZone)}</dd></div>
    </dl>}
    <p className="text-xs text-muted-foreground">Review expires {new Date(review.expiresAt).toLocaleString()}.</p>
    <div className="flex flex-wrap gap-2">
     {review.stage==='draft'?<Button type="button" disabled={busy||fields.personState==='unresolved'} onClick={()=>void submit({operation:'review',reviewId:review.id,fields})}>Review exact task</Button>:<Button type="button" disabled={busy} onClick={()=>void submit({operation:'confirm',reviewId:review.id})}>Save task</Button>}
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void submit({operation:'cancel',reviewId:review.id})}>Cancel review</Button>
    </div>
   </section>}
   {socialRead&&<p className="text-sm text-muted-foreground">Paste an Instagram, Facebook, X or YouTube post here. You’ll review the link before Oron reads it.</p>}
   {watches&&<p className="text-sm text-muted-foreground">Try “Watch Google News for London gigs daily”. Add “and alert me on Telegram” for private alerts. You’ll review the details before it starts.</p>}
   <form className="space-y-2" onSubmit={send}>
    <label htmlFor="student-chat-message" className="font-medium">Message</label>
    <textarea ref={composer} id="student-chat-message" value={text} onChange={event=>{setText(event.target.value);setComposerError('');}} maxLength={600} rows={3} disabled={busy||review?.stage==='ready'} aria-describedby={`student-chat-message-help${composerError?' student-chat-message-error':''}`} aria-invalid={!!composerError} className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-base shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-64" placeholder={review?.stage==='ready'?'Save or cancel the reviewed task before continuing':'What would you like help with?'}/>
    <div className="flex flex-wrap items-center justify-between gap-2">
     <p id="student-chat-message-help" className="text-xs text-muted-foreground">{review?.stage==='draft'?'You can ask a follow-up before reviewing the exact task.':review?.stage==='ready'?'Save or cancel the reviewed task before continuing.':`${text.length}/600 characters`}</p>
     {calendarCapture&&<Button type="button" variant="outline" aria-expanded={showCapture} aria-controls="student-chat-capture" disabled={busy} onClick={()=>setShowCapture(open=>!open)}>{showCapture?'Hide notice':'Attach a notice'}</Button>}
     <Button type="submit" disabled={busy||loading||!!watch||review?.stage==='ready'||unavailable}>{busy?'Working…':'Send message'}</Button>
    </div>
    {composerError&&<p id="student-chat-message-error" role="alert">{composerError}</p>}
   </form>
   {watch&&<ChatWatch key={watch.review.token} review={watch.review}
    edit={text?null:()=>{setText(watch.message);setWatch(null);composer.current?.focus();}}
    close={()=>{setWatch(null);setComposerError('');composer.current?.focus();}}/>}
   {contact&&<StudentChatContact result={contact} close={()=>{setContact(null);composer.current?.focus();}}/>}
   {brief&&<StudentAttentionBrief brief={brief}
    close={()=>{setBrief(null);composer.current?.focus();}}
    refresh={(calendar,gmail)=>void submit({operation:'refresh-brief',day:brief.day,date:brief.date,timeZone:brief.timeZone,calendar,gmail})}/>}
   {lookup&&<OpenCommitmentResults key={lookup.key} result={lookup.result} close={()=>{setLookup(null);composer.current?.focus();}}/>}
   {postReview?<StudentSocialRead key={postReview.token} initialReview={postReview}/>:socialRead&&<details>
    <summary>Review a longer post question</summary>
    <StudentSocialRead/>
   </details>}
   {calendarCapture&&<div id="student-chat-capture" hidden={!showCapture}>
    {showCapture&&<p className="mb-2 text-sm text-muted-foreground">No message needed. Review a class notice, timetable or event link here. Your message draft stays separate.</p>}
    <StudentCalendarCapture googleEvent={googleEvent} privateReminder/>
   </div>}
  </>}
 </Card>;
}
