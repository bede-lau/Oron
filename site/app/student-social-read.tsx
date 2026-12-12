"use client";
import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/social-read';
const recoveryMessage='I couldn’t confirm whether the read finished. Review the link again before trying again.';
export type Review={status:'review';token:string;url:string;platform:string;prompt:string;expires:number};
type Result={status:'complete';reply:{summary:string;sections:{title:string;items:string[]}[];sources:{title:string;url:string}[]};limitations:string[]};
function cancelToken(token:string){void fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'cancel',token}),keepalive:true}).catch(()=>{});}
export default function StudentSocialRead({initialReview=null}:{initialReview?:Review|null}={}){
 const [message,setMessage]=useState(''),[review,setReview]=useState<Review|null>(initialReview),[result,setResult]=useState<{data:Result;url:string}|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const controller=useRef<AbortController|null>(null),token=useRef<string|null>(initialReview?.token??null),generation=useRef(0);
 const heading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{
  if(initialReview)heading.current?.focus();
  // Strict Mode immediately replays mount effects. Cancel only a real unmount.
  const lifecycle=generation;
  lifecycle.current++;
  return ()=>{
   const ending=++lifecycle.current,old=token.current;
   controller.current?.abort();
   if(old)queueMicrotask(()=>{if(lifecycle.current===ending)cancelToken(old);});
  };
 },[initialReview]);
 function clear(){
  generation.current++;controller.current?.abort();controller.current=null;
  if(token.current)cancelToken(token.current);token.current=null;
  setReview(null);setResult(null);setError('');setBusy(false);
 }
 async function prepare(){
  if(!message.trim()||busy)return;clear();const serial=++generation.current,c=new AbortController();controller.current=c;setBusy(true);
  try{const data=await request<Review>(endpoint,{method:'POST',signal:c.signal,body:JSON.stringify({operation:'review',message})});
   if(serial===generation.current&&!c.signal.aborted){token.current=data.token;setReview(data);}
  }catch(e){if(serial===generation.current&&!c.signal.aborted)setError(e instanceof Error?e.message:'Could not review this link.');}
  finally{if(serial===generation.current){controller.current=null;setBusy(false);}}
 }
 async function confirm(){
  if(!review||busy)return;const serial=++generation.current,c=new AbortController();controller.current=c;setBusy(true);setError('');
  try{const data=await request<Result>(endpoint,{method:'POST',signal:c.signal,body:JSON.stringify({operation:'confirm',token:review.token})});
   if(serial===generation.current&&!c.signal.aborted){
    const candidate=data as Partial<Result>|null;
    if(candidate?.status!=='complete'||!candidate.reply||typeof candidate.reply.summary!=='string'||!Array.isArray(candidate.reply.sections)||!Array.isArray(candidate.reply.sources)||!Array.isArray(candidate.limitations)){
     token.current=null;setReview(null);setError(recoveryMessage);return;
    }
    token.current=null;setResult({data:candidate as Result,url:review.url});setReview(null);
   }
  }catch(e){if(serial===generation.current&&!c.signal.aborted){
   token.current=null;setReview(null);
   setError(e instanceof TypeError?recoveryMessage:e instanceof Error?e.message:recoveryMessage);
  }}
  finally{if(serial===generation.current){controller.current=null;setBusy(false);}}
 }
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="student-social-title">
  <h2 ref={heading} tabIndex={-1} id="student-social-title" className="text-lg font-semibold">Summarise a public post</h2>
  {(!initialReview||!review&&!result)&&<><p>Paste one public Instagram, Facebook, X or YouTube post link, with an optional question.</p>
  <form className="grid gap-3" onSubmit={e=>{e.preventDefault();void prepare();}}>
   <label>Post link and question <textarea required maxLength={1200} value={message} onChange={e=>{clear();setMessage(e.target.value);}} /></label>
   <Button type="submit" disabled={!message.trim()||busy}>{busy&&!review?'Preparing review…':'Review link'}</Button>
  </form></>}
  {review&&<section aria-label="Review public post" className="space-y-2">
   <h3 className="font-semibold">Review this {review.platform} post</h3>
   <p className="break-all">{review.url}</p>{review.prompt&&<p>Question: {review.prompt}</p>}
   <p>Confirming sends this link to the public post reader once. OpenAI may process your question, post text, up to five video frames or three images, and audio from the first 90 seconds for transcription and a summary. A title-only result skips the model. Fetched media is not saved.</p>
   <p>Review by <time dateTime={new Date(review.expires).toISOString()}>{new Date(review.expires).toLocaleTimeString(undefined,{timeStyle:'short'})}</time>. This read stays out of chat history.</p>
   <div className="flex flex-wrap gap-2"><Button type="button" onClick={()=>void confirm()} disabled={busy}>{busy?'Reading post…':'Confirm read'}</Button><Button type="button" variant="outline" onClick={clear}>Cancel</Button></div>
  </section>}
  {error&&<p role="alert">{error}</p>}
  <div aria-live="polite">{result&&<section aria-label="Public post summary" className="space-y-2">
   <h3 className="font-semibold">Summary</h3><p>{result.data.reply.summary}</p>
   {result.data.reply.sections.filter(s=>s.title!=='What I could verify').map((s,i)=><div key={i}><h4 className="font-semibold">{s.title}</h4><ul>{s.items.map((item,j)=><li key={j}>{item}</li>)}</ul></div>)}
   {result.data.limitations.length>0&&<div><h4 className="font-semibold">What I could verify</h4><ul>{result.data.limitations.map((item,i)=><li key={i}>{item}</li>)}</ul></div>}
   {result.data.reply.sources[0]?.url===result.url&&<p><a href={result.url} rel="noreferrer">{result.data.reply.sources[0].title}</a></p>}
   <Button type="button" variant="outline" onClick={clear}>Close summary</Button>
  </section>}</div>
 </Card>;
}
