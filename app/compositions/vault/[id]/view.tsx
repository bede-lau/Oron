"use client";
import {useEffect,useState} from 'react';
import Link from 'next/link';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Input} from '@/components/ui/input';
type Review={id:string;status:string;revision:number;file?:{path:string;content:string;hash:string};target?:{repository:string;branch:string;prefix:string;expectedSha:string};receipt?:{path:string;sha:string}};
async function request<T>(url:string,body?:unknown):Promise<T>{const response=await fetch(url,{method:body?'POST':'GET',headers:body?{'content-type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,cache:'no-store'});const result=await response.json() as T&{error?:string};if(!response.ok)throw Error(result.error||'The export could not be loaded');return result;}
export default function VaultReview({id}:{id:string}){
 const [review,setReview]=useState<Review|null>(null),[files,setFiles]=useState<string[]>([]),[repository,setRepository]=useState(''),[branch,setBranch]=useState('main'),[prefix,setPrefix]=useState('Oron'),[path,setPath]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const base=`/api/compositions/vault/${encodeURIComponent(id)}`;
 useEffect(()=>{let active=true;request<{review:Review;files:string[]}>(base).then(result=>{if(active){setReview(result.review);setFiles(result.files);setPath(result.review.file?.path||result.files[0]||'');setRepository(result.review.target?.repository||'');setBranch(result.review.target?.branch||'main');setPrefix(result.review.target?.prefix||'Oron');}}).catch(cause=>{if(active)setError(cause instanceof Error?cause.message:'The export could not be loaded');});return()=>{active=false;};},[base]);
 async function perform(operation:'inspect'|'approve'|'execute'|'reconcile'){setBusy(true);setError('');try{const body=operation==='inspect'?{repository,branch,prefix,path}:operation==='approve'?{revision:review?.revision}:{};setReview(await request<Review>(`${base}/${operation}`,body));}catch(cause){setError(cause instanceof Error?cause.message:'The export could not continue');}finally{setBusy(false);}}
 return <main className="page review-page" style={{maxWidth:900,margin:'24px auto',padding:24}}><header className="page-header"><div><p className="eyebrow">Oron</p><h1>Review vault export</h1><p>Choose one app-owned note and inspect the destination before approving its exact contents</p><Link href="/compositions">Back to combined tasks</Link></div></header>
 {error&&<p role="alert">{error}</p>}{review&&<Card style={{padding:24,display:'grid',gap:16}}><p role="status">{review.status.replaceAll('_',' ')}</p>
 {review.status==='pending'&&<><label>GitHub repository<Input value={repository} onChange={event=>setRepository(event.target.value)} placeholder="owner/repository"/></label><label>Branch<Input value={branch} onChange={event=>setBranch(event.target.value)}/></label><label>App-owned folder<Input value={prefix} onChange={event=>setPrefix(event.target.value)}/></label><label>Note<select value={path} onChange={event=>setPath(event.target.value)}>{files.map(file=><option key={file} value={file}>{file}</option>)}</select></label><Button disabled={busy||!repository.trim()||!branch.trim()||!path} onClick={()=>void perform('inspect')}>{busy?'Inspecting…':'Inspect destination and prepare review'}</Button></>}
 {review.file&&<><h2>{review.file.path}</h2><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:450,overflow:'auto'}}>{review.file.content}</pre>{review.target&&<p>Destination: {review.target.repository} · {review.target.branch} · {review.target.prefix}<br/>Reviewed remote version: <code>{review.target.expectedSha}</code></p>}</>}
 {review.status==='pending'&&review.file&&<Button disabled={busy} onClick={()=>void perform('approve')}>Approve these exact contents</Button>}
 {review.status==='approved'&&<Button disabled={busy} onClick={()=>void perform('execute')}>Export approved note to GitHub</Button>}
 {['unknown','claimed'].includes(review.status)&&<><p>The previous export needs a receipt check before another action can run</p><Button disabled={busy} onClick={()=>void perform('reconcile')}>Check the existing export</Button></>}
 {review.receipt&&<p>Verified export: {review.receipt.path}<br/><code>{review.receipt.sha}</code></p>}
 </Card>}</main>;
}
