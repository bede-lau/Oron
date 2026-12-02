"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {merchantRequestTemplates,type MerchantRequestKind} from '@/lib/oron/merchant-request-copy';
import StudentMerchantFollowUp from './student-merchant-followup';

const endpoint='/api/student-workspace/merchant-requests';
type Fields={kind:MerchantRequestKind;merchant:string;recipient:string;subject:string;body:string};
type SavedDraft=Fields&{id:string;version:string;savedAt:number};
type Review={phase:'review';fields:Fields;token:string;expires:number};
type Status={phase:'reviewable'|'changed'|'expired'}|{phase:'saved';draft:SavedDraft};
class RequestError extends Error { constructor(readonly status:number,message:string){super(message);} }

const kinds=Object.keys(merchantRequestTemplates) as MerchantRequestKind[];
function initial(kind:MerchantRequestKind='refund'):Fields{
 const template=merchantRequestTemplates[kind];
 return {kind,merchant:'',recipient:'',subject:template.subject,body:''};
}
function saved(value:unknown):value is SavedDraft{
 if(!value||typeof value!=='object')return false;
 const draft=value as Record<string,unknown>;
 return typeof draft.id==='string'&&typeof draft.version==='string'&&typeof draft.savedAt==='number'&&
   kinds.includes(draft.kind as MerchantRequestKind)&&['merchant','recipient','subject','body'].every(key=>typeof draft[key]==='string');
}
async function api<T>(body?:object,signal?:AbortSignal):Promise<T>{
 const response=await fetch(endpoint,{method:body?'POST':'GET',cache:'no-store',headers:body?{'Content-Type':'application/json'}:undefined,...(body?{body:JSON.stringify(body)}:{}),signal});
 const data=await response.json().catch(()=>null) as {error?:unknown}|null;
 if(!response.ok)throw new RequestError(response.status,typeof data?.error==='string'?data.error:'Could not update this private draft.');
 if(!data||typeof data!=='object')throw new Error('The draft response was incomplete.');
 return data as T;
}
function title(kind:MerchantRequestKind){return merchantRequestTemplates[kind].label;}
function plainDraft(fields:Fields){return ['To: '+(fields.recipient||'(choose a recipient)'), 'Subject: '+fields.subject, '', fields.body].join('\n');}

export default function StudentMerchantRequests(){
 const [drafts,setDrafts]=useState<SavedDraft[]>([]),[fields,setFields]=useState<Fields>(initial),[target,setTarget]=useState<SavedDraft|null>(null);
 const [review,setReview]=useState<Review|null>(null),[uncertain,setUncertain]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const mounted=useRef(false),sequence=useRef(0),busyRef=useRef(false),reviewHeading=useRef<HTMLHeadingElement>(null);
 const invalidate=useCallback(()=>{sequence.current++;},[]);
 const refresh=useCallback(async(signal?:AbortSignal,requestSequence?:number)=>{
  const current=requestSequence??++sequence.current;
  const result=await api<{drafts:unknown}>(undefined,signal);
  if(signal?.aborted||!mounted.current||sequence.current!==current)return;
  if(!Array.isArray(result.drafts)||!result.drafts.every(saved))throw new Error('The saved drafts response was incomplete.');
  setDrafts(result.drafts);setError('');
 },[]);
 useEffect(()=>{
  mounted.current=true;const controller=new AbortController();
  void refresh(controller.signal).catch(failure=>{if(!controller.signal.aborted&&mounted.current)setError(failure instanceof Error?failure.message:'Could not load private drafts.');});
  return ()=>{mounted.current=false;controller.abort();invalidate();};
 },[invalidate,refresh]);
 useEffect(()=>{if(review)reviewHeading.current?.focus();},[review]);
 function reset(message='',invalidateRequest=true){
  if(invalidateRequest)invalidate();setReview(null);setUncertain(false);setTarget(null);setFields(initial());setError('');setNotice(message);
 }
 function change<K extends keyof Fields>(key:K,value:Fields[K]){
  if(review||busy)return;
  setFields(current=>{
   if(key==='kind'){
    const next=value as MerchantRequestKind,template=merchantRequestTemplates[next];
    return {...current,kind:next,subject:template.subject,body:''};
   }
   return {...current,[key]:value};
  });
 }
 async function reviewDraft(){
  if(busyRef.current||review||uncertain)return;
  const current=++sequence.current,controller=new AbortController();busyRef.current=true;setBusy(true);setError('');setNotice('');
  try{
   const result=await api<Review>({operation:'review',...fields,...(target?{target:{id:target.id,version:target.version}}:{})},controller.signal);
   if(!mounted.current||sequence.current!==current)return;
   if(result.phase!=='review'||!result.token||!result.fields)throw new Error('The review response was incomplete.');
   setReview(result);
  }catch(failure){
   if(!mounted.current||sequence.current!==current)return;
   if(failure instanceof RequestError&&failure.status===409){setReview(null);setTarget(null);await refresh(undefined,current).catch(()=>{});setError('That saved draft changed. The current list was refreshed. Review your edit again.');}
   else setError(failure instanceof Error?failure.message:'Could not prepare this private draft.');
  }finally{if(mounted.current&&sequence.current===current){busyRef.current=false;setBusy(false);}}
 }
 async function confirm(){
  if(busyRef.current||!review||uncertain)return;
  const pending=review,current=++sequence.current;busyRef.current=true;setBusy(true);setError('');setNotice('');
  try{
   const result=await api<{phase:'saved';draft:unknown}>({operation:'confirm',token:pending.token,approved:true});
   if(!mounted.current||sequence.current!==current)return;
   if(result.phase!=='saved'||!saved(result.draft))throw new Error('The saved draft response was incomplete.');
   const draft=result.draft;
   setDrafts(previous=>[draft,...previous.filter(item=>item.id!==draft.id)]);reset('Private draft saved. Nothing was sent to the merchant.',false);
  }catch(failure){
   if(!mounted.current||sequence.current!==current)return;
   if(failure instanceof RequestError&&failure.status<500&&failure.status!==408){
    if(failure.status===409){setReview(null);setTarget(null);await refresh(undefined,current).catch(()=>{});setError('That review is no longer current. Refresh the details and review again.');}
    else setError(failure.message);
   }else{setUncertain(true);setError('The save response is unclear. Check the private draft status before trying again.');}
  }finally{if(mounted.current&&sequence.current===current){busyRef.current=false;setBusy(false);}}
 }
 async function check(){
  if(busyRef.current||!review)return;
  const pending=review,current=++sequence.current;busyRef.current=true;setBusy(true);setError('');
  try{
   const result=await api<Status>({operation:'status',token:pending.token});
   if(!mounted.current||sequence.current!==current)return;
   if(result.phase==='saved'&&saved(result.draft)){const draft=result.draft;setDrafts(previous=>[draft,...previous.filter(item=>item.id!==draft.id)]);reset('Private draft saved. Nothing was sent to the merchant.',false);}
   else if(result.phase==='reviewable'){setUncertain(false);setNotice('The review is still current. You can save this exact private draft.');}
   else {setReview(null);setUncertain(false);setTarget(null);await refresh(undefined,current).catch(()=>{});setError(result.phase==='changed'?'The details changed. Refresh the draft before reviewing again.':'This review expired. Review the current details again.');}
  }catch(failure){if(mounted.current&&sequence.current===current)setError(failure instanceof Error?failure.message:'Could not check the private draft status.');}
  finally{if(mounted.current&&sequence.current===current){busyRef.current=false;setBusy(false);}}
 }
 async function copy(value:Fields){
  setError('');setNotice('');
  try{if(!navigator.clipboard?.writeText)throw new Error();await navigator.clipboard.writeText(plainDraft(value));setNotice('Plain draft copied. It was not sent.');}
  catch{setError('Could not copy the draft. Check clipboard access and try again.');}
 }
 async function copySaved(draft:SavedDraft){
  if(busyRef.current)return;
  const current=++sequence.current;busyRef.current=true;setBusy(true);setError('');setNotice('');
  try{
   const result=await api<{drafts:unknown}>();
   if(!mounted.current||sequence.current!==current)return;
   if(!Array.isArray(result.drafts)||!result.drafts.every(saved))throw new Error('The saved drafts response was incomplete.');
   const exact=result.drafts.find(item=>item.id===draft.id&&item.version===draft.version);
   if(!exact){setError('This saved draft changed. Refresh it before copying.');return;}
   await copy(exact);
  }catch(failure){if(mounted.current&&sequence.current===current)setError(failure instanceof Error?failure.message:'Could not check this saved draft before copying.');}
  finally{if(mounted.current&&sequence.current===current){busyRef.current=false;setBusy(false);}}
 }
 function edit(draft:SavedDraft){
  if(busy||review)return;
  invalidate();setTarget(draft);setFields({kind:draft.kind,merchant:draft.merchant,recipient:draft.recipient,subject:draft.subject,body:draft.body});setError('');setNotice('Edit the private draft, then review the exact replacement.');setUncertain(false);
 }
 const visible=review?.fields??fields,editing=!!target;
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-merchant-requests-heading">
  <h2 id="student-merchant-requests-heading" className="text-lg font-semibold">Merchant request drafts</h2>
  <p>Prepare a private refund, cancellation, bill-review or service-rescheduling request. Copying or saving a draft does not contact a merchant.</p>
  {review?<section aria-label="Review private merchant request" className="grid gap-3 rounded-md border p-3">
   <h3 ref={reviewHeading} tabIndex={-1} className="font-medium">Review private {title(review.fields.kind).toLowerCase()} draft</h3>
   <p>Check every field. Saving keeps this draft only in Oron. It does not send an email or make a request to the merchant.</p>
   <dl className="grid gap-1"><dt>Merchant</dt><dd>{visible.merchant}</dd><dt>Recipient</dt><dd>{visible.recipient||'No recipient added'}</dd><dt>Subject</dt><dd>{visible.subject}</dd><dt>Body</dt><dd className="whitespace-pre-wrap">{visible.body}</dd></dl>
   {uncertain?<><p role="status">The save outcome is unclear. Check the private draft status before saving again.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>void check()}>Check private draft status</Button></>:<div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void confirm()}>Save private draft</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>void copy(visible)}>Copy plain draft</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>{setReview(null);setError('');setNotice('Review closed. Edit the draft before making another review.');}}>Edit draft</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>reset(editing?'Edit cancelled. The saved draft is unchanged.':'Draft cancelled. Nothing was saved.')}>Cancel draft</Button></div>}
  </section>:<form className="grid gap-3" onSubmit={event=>{event.preventDefault();void reviewDraft();}}>
   <label className="grid gap-1">Request type<select value={fields.kind} disabled={busy} onChange={event=>change('kind',event.target.value as MerchantRequestKind)}>{kinds.map(kind=><option key={kind} value={kind}>{title(kind)}</option>)}</select></label>
   <p className="text-sm">{merchantRequestTemplates[fields.kind].recipientHint} {merchantRequestTemplates[fields.kind].details}</p>
   <label className="grid gap-1">Merchant<input required maxLength={100} value={fields.merchant} disabled={busy} onChange={event=>change('merchant',event.target.value)}/></label>
   <label className="grid gap-1">Recipient email (optional)<input type="email" maxLength={254} value={fields.recipient} disabled={busy} onChange={event=>change('recipient',event.target.value)}/></label>
   <label className="grid gap-1">Subject<input required maxLength={160} value={fields.subject} disabled={busy} onChange={event=>change('subject',event.target.value)}/></label>
   <label className="grid gap-1">Draft body<textarea required maxLength={3500} placeholder={merchantRequestTemplates[fields.kind].question} rows={8} value={fields.body} disabled={busy} onChange={event=>change('body',event.target.value)}/></label>
   <p className="text-sm">Review checks the fields in Oron. Save keeps a private draft.</p>
   <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy||!fields.merchant.trim()||!fields.subject.trim()||!fields.body.trim()}>Review private draft</Button><Button type="button" variant="outline" disabled={busy||!fields.body} onClick={()=>void copy(fields)}>Copy plain draft</Button>{(editing||fields.merchant||fields.body!==initial(fields.kind).body)&&<Button type="button" variant="outline" disabled={busy} onClick={()=>reset(editing?'Edit cancelled. The saved draft is unchanged.':'Draft cancelled. Nothing was saved.')}>Cancel draft</Button>}</div>
  </form>}
  <section aria-label="Saved private merchant request drafts" className="grid gap-2">
   <h3 className="font-medium">Saved private drafts</h3>
   {drafts.length?<ul className="grid gap-2">{drafts.map(draft=><li key={draft.id} className="rounded-md border p-3"><strong>{title(draft.kind)} · {draft.merchant}</strong><p>{draft.subject}</p><p className="text-sm">Saved {new Date(draft.savedAt).toLocaleString()}</p><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy||!!review} onClick={()=>edit(draft)}>Edit private draft</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>void copySaved(draft)}>Copy plain draft</Button></div><StudentMerchantFollowUp key={draft.version} draft={{id:draft.id,version:draft.version}} disabled={busy||!!review}/></li>)}</ul>:<p>No private merchant request drafts saved yet.</p>}
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void refresh().catch(failure=>setError(failure instanceof Error?failure.message:'Could not refresh private drafts.'))}>Refresh private drafts</Button>
  </section>
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 </Card>;
}
