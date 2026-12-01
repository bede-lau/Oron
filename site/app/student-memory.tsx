"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {StudentMemory} from '@/lib/oron/student-memory';

const endpoint='/api/student-workspace/memory';
type Review={nonce:string;title:string;text:string;action:'save'|'forget'};
type RecapSource=Pick<StudentMemory,'id'|'version'|'title'|'updatedAt'|'source'>;
type RecapResponse={draft:string;sources:RecapSource[]};
type MemoryRequestError=Error&{status?:number};
async function memoryRequest<T>(path:string,init?:RequestInit):Promise<T>{
 const headers=new Headers(init?.headers);if(!(init?.body instanceof FormData)&&!headers.has('Content-Type'))headers.set('Content-Type','application/json');
 const response=await fetch(path,{...init,headers});
 const body=await response.json().catch(()=>({})) as {error?:string;message?:string};
 if(!response.ok){const error=new Error(body.error||body.message||'That request could not be completed.') as MemoryRequestError;error.status=response.status;throw error;}
 return body as T;
}
const post=<T,>(body:object)=>memoryRequest<T>(endpoint,{method:'POST',body:JSON.stringify(body)});
export default function StudentMemoryPanel({scope}:{scope:string}){
 const [memories,setMemories]=useState<StudentMemory[]>([]),[filter,setFilter]=useState(''),[query,setQuery]=useState('');
 const [title,setTitle]=useState(''),[note,setNote]=useState(''),[target,setTarget]=useState<StudentMemory>(),[review,setReview]=useState<Review>();
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 const [selected,setSelected]=useState<RecapSource[]>([]),[recap,setRecap]=useState<RecapResponse>(),[recapText,setRecapText]=useState(''),[recapBusy,setRecapBusy]=useState(false),[recapError,setRecapError]=useState(''),[copyStatus,setCopyStatus]=useState('');
 const [copyBusy,setCopyBusy]=useState(false);
 const recapController=useRef<AbortController|undefined>(undefined),recapSequence=useRef(0);
 const listController=useRef<AbortController|undefined>(undefined),updates=useRef<BroadcastChannel|undefined>(undefined);
 const invalidateRecap=useCallback(()=>{
  recapSequence.current++;recapController.current?.abort();recapController.current=undefined;
  setSelected([]);setRecap(undefined);setRecapText('');setRecapBusy(false);setRecapError('');setCopyStatus('');setCopyBusy(false);
 },[]);
 const refreshMemories=useCallback(()=>{
  listController.current?.abort();
  invalidateRecap();setMemories([]);setRevision(n=>n+1);
 },[invalidateRecap]);
 useEffect(()=>{
  const c=new AbortController();
  listController.current=c;
  memoryRequest<{memories:StudentMemory[]}>(endpoint+'?'+new URLSearchParams({q:query}),{signal:c.signal})
   .then(data=>{if(!c.signal.aborted){setMemories(data.memories);setError('');setSelected([]);setRecap(undefined);setRecapText('');setCopyStatus('');}})
   .catch(e=>{if(!c.signal.aborted){setMemories([]);invalidateRecap();setError(e instanceof Error?e.message:'Could not read your memories.');}});
  return ()=>c.abort();
 },[query,revision,invalidateRecap]);
 useEffect(()=>()=>{recapSequence.current++;recapController.current?.abort();},[]);
 useEffect(()=>{
  if(!scope||typeof BroadcastChannel!=='function')return;
  const channel=new BroadcastChannel('oron-student-memory:'+scope);
  updates.current=channel;
  channel.onmessage=event=>{if(event.data==='changed')refreshMemories();};
  return ()=>{updates.current=undefined;channel.close();};
 },[scope,refreshMemories]);
 useEffect(()=>{
  let lastRefresh=0;
  const refresh=()=>{
   if(document.visibilityState!=='visible'){invalidateRecap();return;}
   const now=Date.now();if(now-lastRefresh<500)return;lastRefresh=now;
   invalidateRecap();setRevision(n=>n+1);
  };
  window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);
  return ()=>{window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);};
 },[invalidateRecap]);
 async function run(work:()=>Promise<void>){
  setBusy(true);setError('');
  try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not update memory.');}
  finally{setBusy(false);}
 }
 function reset(){setTitle('');setNote('');setTarget(undefined);setReview(undefined);}
 function toggleSource(memory:StudentMemory,checked:boolean){
  recapSequence.current++;recapController.current?.abort();recapController.current=undefined;
  setRecap(undefined);setRecapText('');setRecapBusy(false);setRecapError('');setCopyStatus('');setCopyBusy(false);
  setSelected(current=>checked?[...current.filter(item=>item.id!==memory.id),{id:memory.id,version:memory.version,title:memory.title,updatedAt:memory.updatedAt,source:memory.source}]:current.filter(item=>item.id!==memory.id));
 }
 async function createRecap(){
  if(!selected.length||selected.length>10)return;
  const controller=new AbortController(),sequence=++recapSequence.current;
  recapController.current?.abort();recapController.current=controller;setRecapBusy(true);setCopyBusy(false);setRecapError('');setCopyStatus('');setRecap(undefined);setRecapText('');
  try{
   const result=await memoryRequest<RecapResponse>(endpoint,{method:'POST',body:JSON.stringify({operation:'recap',sources:selected.map(({id,version})=>({id,version}))}),signal:controller.signal});
   if(sequence!==recapSequence.current||controller.signal.aborted)return;
   setRecap(result);setRecapText(result.draft);
  }catch(e){
   if(sequence!==recapSequence.current||controller.signal.aborted)return;
   setRecapError(e instanceof Error?e.message:'Could not make a recap draft.');
   const status=(e as MemoryRequestError)?.status;
   if(status===401||status===403||status===404){setMemories([]);setSelected([]);setRecap(undefined);setRecapText('');setError(e instanceof Error?e.message:'Private memory is unavailable.');}
   else if(status===409){setSelected([]);setRevision(n=>n+1);}
  }finally{if(sequence===recapSequence.current){setRecapBusy(false);recapController.current=undefined;}}
 }
 function cancelRecap(){recapSequence.current++;recapController.current?.abort();recapController.current=undefined;setRecapBusy(false);setRecap(undefined);setRecapText('');setRecapError('');setCopyStatus('');setCopyBusy(false);}
 async function copyRecap(){
  if(!recap||recapController.current)return;
  const controller=new AbortController(),sequence=++recapSequence.current;
  const isCurrent=()=>sequence===recapSequence.current&&!controller.signal.aborted;
  recapController.current=controller;setCopyBusy(true);setCopyStatus('');
  const sources=recap.sources.map(({id,version})=>({id,version}));
  const verification=memoryRequest<{current:true}>(endpoint,{method:'POST',body:JSON.stringify({operation:'checkRecap',sources}),signal:controller.signal})
   .then(result=>{
    if(!isCurrent())throw new DOMException('Copy cancelled','AbortError');
    if(result?.current!==true)throw new Error('Could not verify the source notes.');
   });
  let clipboardWrite:Promise<boolean>|undefined;
  // Start during the click for browsers that require user activation. Release text only after verification.
  if(typeof ClipboardItem==='function'&&typeof navigator.clipboard?.write==='function'){
   const data=verification.then(()=>{
    if(!isCurrent())throw new DOMException('Copy cancelled','AbortError');
    return new Blob([recapText],{type:'text/plain'});
   });
   void data.catch(()=>{});
   try{clipboardWrite=navigator.clipboard.write([new ClipboardItem({'text/plain':data})]).then(()=>true,()=>false);}
   catch{}
  }
  try{
   await verification;
   if(!isCurrent())return;
   const copied=await (clipboardWrite??navigator.clipboard?.writeText(recapText).then(()=>true,()=>false));
   if(isCurrent())setCopyStatus(copied?'Copied to clipboard.':'Clipboard access is unavailable. Select and copy the draft text.');
  }catch(e){
   if(!isCurrent())return;
   const status=(e as MemoryRequestError)?.status;
   if(status===409||status===401||status===403||status===404){
    refreshMemories();
    setRecapError(status===409?'A source note changed. Choose current notes for a new recap.':'Private memory is unavailable.');
   }else setCopyStatus('Could not verify the source notes. Try again.');
  }finally{
   if(isCurrent()){recapController.current=undefined;setCopyBusy(false);}
  }
 }
 function resolve(confirm:boolean){
  if(!review)return;
  return run(async()=>{
   if(confirm)invalidateRecap();
   try{await post({operation:confirm?'confirm':'cancel',nonce:review.nonce});}
   catch(e){
    const status=(e as MemoryRequestError)?.status;
    if(confirm&&(status===undefined||status>=500)){refreshMemories();updates.current?.postMessage('changed');}
    throw e;
   }
   if(confirm){refreshMemories();updates.current?.postMessage('changed');reset();}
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
  <form className="flex gap-2" onSubmit={e=>{e.preventDefault();invalidateRecap();setQuery(filter);setRevision(n=>n+1);}}>
   <label>Recall a memory<input maxLength={240} value={filter} onChange={e=>setFilter(e.target.value)}/></label>
   <Button type="submit" variant="outline">Recall</Button>
  </form>
  {!memories.length&&!error&&<p>{query?'No saved memory matches those words.':'You have no saved memories.'}</p>}
  {!memories.length&&recapError&&<p role="alert">{recapError}</p>}
  {memories.length>0&&<section aria-label="Personal recap sources" className="space-y-2">
   <h3 className="font-medium">Choose notes for a personal recap</h3><p className="text-sm text-muted-foreground">Select the notes you want to use. Oron makes an editable draft from their literal wording. Nothing is sent or saved. Leaving this tab or refreshing notes clears the draft.</p>
   <ul className="space-y-2">{memories.map(m=><li key={m.id}>
    <label className="flex items-start gap-2"><input type="checkbox" checked={selected.some(item=>item.id===m.id&&item.version===m.version)} disabled={recapBusy||selected.length>=10&&!selected.some(item=>item.id===m.id)} onChange={e=>toggleSource(m,e.currentTarget.checked)}/><span><strong>{m.title}</strong><span className="block whitespace-pre-line">{m.text}</span><span className="block text-sm text-muted-foreground">Saved by you · {new Date(m.updatedAt).toLocaleDateString()}</span></span></label>
   </li>)}</ul>
   <p aria-live="polite" className="text-sm">{selected.length} of 10 notes selected.</p>
   <div className="flex flex-wrap gap-2"><Button type="button" disabled={!selected.length||selected.length>10||recapBusy||copyBusy} onClick={()=>void createRecap()}>Create recap draft</Button>{recapBusy&&<Button type="button" variant="outline" onClick={cancelRecap}>Cancel draft</Button>}</div>
   {recapError&&<p role="alert">{recapError}</p>}
   {recap&&<section aria-label="Personal recap draft" className="space-y-2">
    <h4 className="font-medium">Personal recap draft</h4><p className="text-sm text-muted-foreground">Editable and private. This draft is not saved and has not been sent.</p>
    <label className="block">Edit your recap draft<textarea aria-label="Edit your recap draft" value={recapText} readOnly={copyBusy} onChange={e=>setRecapText(e.currentTarget.value)} rows={5}/></label>
    <h5 className="font-medium">Based on these notes</h5><ul>{recap.sources.map(source=><li key={source.id}><strong>{source.title}</strong> · {new Date(source.updatedAt).toLocaleDateString()} · {source.source}</li>)}</ul>
    <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={copyBusy} onClick={()=>void copyRecap()}>{copyBusy?'Checking source notes…':'Copy recap'}</Button><Button type="button" variant="outline" onClick={cancelRecap}>Discard draft</Button></div>{copyStatus&&<p role="status">{copyStatus}</p>}
   </section>}
  </section>}
  {memories.map(m=><article key={m.id} aria-label={m.title} className="space-y-1"><h3>{m.title}</h3><p className="whitespace-pre-line">{m.text}</p><p>Saved by you · {new Date(m.updatedAt).toLocaleDateString()}</p>
   <Button type="button" variant="outline" disabled={busy||!!review} onClick={()=>{setTarget(m);setTitle(m.title);setNote(m.text);}}>Edit memory</Button>
   <Button type="button" variant="outline" disabled={busy||!!review} onClick={()=>void run(async()=>{setReview(await post<Review>({operation:'reviewForget',id:m.id,version:m.version}));})}>Forget memory</Button>
  </article>)}
  {error&&<p role="alert">{error}</p>}
 </Card>;
}
