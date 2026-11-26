"use client";

import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';
import type {StudentMemory} from '@/lib/oron/student-memory';

const endpoint='/api/student-workspace/memory';
type Review={nonce:string;title:string;text:string;action:'save'|'forget'};
const post=<T,>(body:object)=>request<T>(endpoint,{method:'POST',body:JSON.stringify(body)});
export default function StudentMemoryPanel(){
 const [memories,setMemories]=useState<StudentMemory[]>([]),[filter,setFilter]=useState(''),[query,setQuery]=useState('');
 const [title,setTitle]=useState(''),[note,setNote]=useState(''),[target,setTarget]=useState<StudentMemory>(),[review,setReview]=useState<Review>();
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const c=new AbortController();
  request<{memories:StudentMemory[]}>(endpoint+'?'+new URLSearchParams({q:query}),{signal:c.signal})
   .then(data=>{if(!c.signal.aborted){setMemories(data.memories);setError('');}})
   .catch(e=>{if(!c.signal.aborted){setMemories([]);setError(e instanceof Error?e.message:'Could not read your memories.');}});
  return ()=>c.abort();
 },[query,revision]);
 async function run(work:()=>Promise<void>){
  setBusy(true);setError('');
  try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not update memory.');}
  finally{setBusy(false);}
 }
 function reset(){setTitle('');setNote('');setTarget(undefined);setReview(undefined);}
 function resolve(confirm:boolean){
  if(!review)return;
  return run(async()=>{
   await post({operation:confirm?'confirm':'cancel',nonce:review.nonce});
   if(confirm){setMemories([]);setRevision(n=>n+1);reset();}
   else setReview(undefined);
  });
 }
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-memory-heading">
  <h2 id="student-memory-heading" className="text-lg font-semibold">Private memory</h2>
  {review?<section aria-label="Memory review" className="space-y-2">
   <h3>{review.action==='forget'?'Forget this memory?':'Save this memory?'}</h3>
   <strong>{review.title}</strong><p className="whitespace-pre-line">{review.text}</p>
   <Button type="button" disabled={busy} onClick={()=>void resolve(true)}>{review.action==='forget'?'Confirm forget':'Confirm memory'}</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void resolve(false)}>Cancel review</Button>
  </section>:<form className="grid gap-2" onSubmit={e=>{e.preventDefault();void run(async()=>setReview(await post<Review>({operation:'review',title,text:note,id:target?.id,version:target?.version})));}}>
   <label>Memory title<input required maxLength={120} value={title} onChange={e=>setTitle(e.target.value)}/></label>
   <label>What to remember<textarea required maxLength={1000} value={note} onChange={e=>setNote(e.target.value)}/></label>
   <Button type="submit" disabled={busy}>Review memory</Button>
   {target&&<Button type="button" variant="outline" disabled={busy} onClick={reset}>Cancel edit</Button>}
  </form>}
  <form className="flex gap-2" onSubmit={e=>{e.preventDefault();setQuery(filter);setRevision(n=>n+1);}}>
   <label>Recall a memory<input maxLength={240} value={filter} onChange={e=>setFilter(e.target.value)}/></label>
   <Button type="submit" variant="outline">Recall</Button>
  </form>
  {!memories.length&&!error&&<p>{query?'No saved memory matches those words.':'You have no saved memories.'}</p>}
  {memories.map(m=><article key={m.id} aria-label={m.title} className="space-y-1"><h3>{m.title}</h3><p className="whitespace-pre-line">{m.text}</p><p>Saved by you · {new Date(m.updatedAt).toLocaleDateString()}</p>
   <Button type="button" variant="outline" disabled={busy||!!review} onClick={()=>{setTarget(m);setTitle(m.title);setNote(m.text);}}>Edit memory</Button>
   <Button type="button" variant="outline" disabled={busy||!!review} onClick={()=>void run(async()=>{setReview(await post<Review>({operation:'reviewForget',id:m.id,version:m.version}));})}>Forget memory</Button>
  </article>)}
  {error&&<p role="alert">{error}</p>}
 </Card>;
}
