'use client';

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import type {ChatWatchReview,StudentWatchView} from '@/lib/oron/student-public-watch';
import {WatchReviewDetails} from './student-public-watches';

const text=(s:unknown):s is string=>typeof s==='string'&&!!s.trim();
const date=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&Number.isFinite(new Date(n).getTime());
const url=(s:unknown)=>{
 if(!text(s))return false;
 try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password;}catch{return false;}
};

export function parseChatWatch(input:unknown):ChatWatchReview{
 const r=input as ChatWatchReview;
 if(!r||!text(r.watchId)||!text(r.token)||!text(r.coverage)||typeof r.telegram!=='boolean'||!date(r.expiresAt)||
   (r.telegram?!text(r.chatSuffix):r.chatSuffix!==null)||'channel'in r||
   (r.source==='public-topic'?r.url!==''||!text(r.query):!url(r.url))||
   (r.source==='google-news'&&!text(r.query))||
   (r.source==='retail-price'&&(!text(r.terms?.title)||!text(r.terms?.size)||!Number.isSafeInteger(r.terms?.targetPence)))||
   (r.source?.startsWith('premier-league-')&&(!text(r.football?.name)||!Number.isInteger(r.football?.season)))||
   (r.source==='tfl-line'?![5/60,0.25,1].includes(r.hours):![1,6,24].includes(r.hours))||
   (r.end!==undefined&&(!r.end||!date(r.end.at)||!text(r.end.date)||!text(r.end.zone))))
  throw new Error('I couldn’t verify the watch details. Please ask again.');
 return r;
}

function matches(input:unknown,review:ChatWatchReview):input is StudentWatchView{
 const saved=input as StudentWatchView;
 return !!saved&&saved.id===review.watchId&&text(saved.version)&&saved.status==='active'&&date(saved.nextAt)&&
  saved.url===review.url&&saved.source===review.source&&saved.query===review.query&&saved.phrase===review.phrase&&
  saved.hours===review.hours&&saved.telegram===review.telegram&&saved.end?.at===review.end?.at&&
  saved.terms?.targetPence===review.terms?.targetPence&&saved.terms?.size===review.terms?.size&&
  saved.football?.id===review.football?.id;
}

export default function ChatWatch({review,edit,close}:{review:ChatWatchReview;edit:(()=>void)|null;close:()=>void}){
 const panel=useRef<HTMLElement>(null),attempt=useRef<AbortController|null>(null);
 const [pending,setPending]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false);
 const [saved,setSaved]=useState<StudentWatchView|null>(null);
 const [expired,setExpired]=useState(false);
 useEffect(()=>{
  panel.current?.focus();
  const timer=setTimeout(()=>setExpired(true),Math.max(0,review.expiresAt-Date.now()));
  return ()=>{clearTimeout(timer);attempt.current?.abort();};
 },[review]);
 async function confirm(){
  if(attempt.current||saved||expired&&!uncertain)return;
  const controller=new AbortController();
  attempt.current=controller;setPending(true);setError('');
  try{
   const response=await fetch('/api/student-workspace/watches',{method:'POST',cache:'no-store',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'confirm',token:review.token}),
    signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20_000)])});
   const data=await response.json();
   if(controller.signal.aborted)return;
   if(!response.ok&&response.status<500){
    const problem=(data as {error?:unknown}|null)?.error;
    setError(text(problem)?problem:'Check the saved watches and review the request again.');return;
   }
   if(!response.ok||!matches(data,review))throw new Error();
   setSaved(data);window.dispatchEvent(new Event('oron-student-watch-saved'));
   panel.current?.focus();
  }catch{
   if(controller.signal.aborted)return;
   setUncertain(true);
   setError('I couldn’t verify the save. Retry this same review or check your watch list before starting another.');
  }finally{
   if(!controller.signal.aborted){setPending(false);attempt.current=null;}
  }
 }
 return <section ref={panel} tabIndex={-1} aria-label="Watch setup" className="min-w-0 space-y-3 rounded-xl border p-4 text-sm break-words">
  {saved?<div role="status" className="space-y-1">
   <p className="font-semibold">Watch saved</p>
   <p>{saved.query??saved.football?.name??saved.url}</p>
   <p>Next check due {new Date(saved.nextAt!).toLocaleString('en-GB')}. {saved.checkedAt===null?'The first successful check sets a quiet baseline.':saved.outcome}</p>
   <p>{saved.telegram?'Private Telegram alerts and workspace updates.':'Updates in your workspace only.'}</p>
  </div>:<>
   <WatchReviewDetails review={review} telegram={review.telegram}/>
   <p>{expired?'This review expired.':'First check due after approval. Review expires '+new Date(review.expiresAt).toLocaleTimeString('en-GB')+'.'}</p>
   {error&&<p role="alert">{error}</p>}
  </>}
  <div className="flex flex-wrap gap-2">
   {!saved&&(!expired||uncertain)&&<Button type="button" disabled={pending} onClick={()=>void confirm()}>{pending?'Checking…':uncertain?'Retry same confirmation':'Confirm watch'}</Button>}
   {!saved&&!uncertain&&edit&&<Button type="button" variant="outline" disabled={pending} onClick={edit}>Edit request</Button>}
   <Button type="button" variant="ghost" disabled={pending} onClick={close}>{saved||uncertain?'Close watch':'Cancel watch review'}</Button>
  </div>
  {(saved||uncertain)&&<a className="underline" href="#student-watches-title">Manage your watches</a>}
 </section>;
}
