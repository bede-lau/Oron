"use client";
import {useCallback,useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import Link from 'next/link';

type Child={id:string;lane:string;status:string;receiptRefs:string[];detail?:string;evidence:Array<{id:string;title:string;url?:string}>};
type Task={id:string;status:string;children:Child[]};
const label:Record<string,string>={private_reads:'Connected sources',calendar:'Calendar',gmail:'Gmail',drive:'Drive',notion:'Notion',github:'GitHub',vault:'Vault',vault_export:'Vault export',public_research:'Public research',browser_form:'Form fields',action_email:'Email',action_calendar:'Calendar event',action_task:'Task',action_notion:'Notion update',action_batch_a:'Action reviews',action_batch_b:'More action reviews',inbox_whatsapp:'WhatsApp reply',inbox_telegram_business:'Telegram Business reply'};
const words=(value:string)=>value.replaceAll('_',' ');
const terminal=new Set(['succeeded','failed','cancelled','stale']);
async function request<T>(url:string,method='GET'):Promise<T>{const response=await fetch(url,{method,headers:method==='POST'?{'content-type':'application/json'}:undefined,body:method==='POST'?'{}':undefined,cache:'no-store'});const data=await response.json() as T&{error?:string};if(!response.ok)throw Error(data.error||'The task could not be loaded');return data;}
export default function Compositions(){
 const [tasks,setTasks]=useState<Task[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false);
 const refresh=useCallback(async()=>{try{const result=await request<{compositions:(Task|null)[]}>('/api/compositions');setTasks(result.compositions.filter((value):value is Task=>!!value));setError('');setLoaded(true);}catch(cause){setError(cause instanceof Error?cause.message:'Tasks could not be loaded');}},[]);
 useEffect(()=>{let active=true;request<{compositions:(Task|null)[]}>('/api/compositions').then(result=>{if(active){setTasks(result.compositions.filter((value):value is Task=>!!value));setLoaded(true);}}).catch(cause=>{if(active)setError(cause instanceof Error?cause.message:'Tasks could not be loaded');});return()=>{active=false;};},[]);
 async function perform(id:string,operation:'advance'|'cancel'){setBusy(true);try{await request(`/api/compositions/${encodeURIComponent(id)}/${operation}`,'POST');await refresh();}catch(cause){setError(cause instanceof Error?cause.message:'The task could not continue');}finally{setBusy(false);}}
 return <main className="page review-page" style={{maxWidth:1000,margin:'24px auto',padding:24}}>
  <header className="page-header"><div><p className="eyebrow">Oron</p><h1>Combined tasks</h1><p>Review each action, then check its result to continue the rest of your task</p><Link href="/#settings">Back to Oron</Link></div><Button variant="outline" disabled={busy} onClick={()=>void refresh()}>Refresh</Button></header>
  {error&&<p role="alert">{error}</p>}{loaded&&!tasks.length&&<p>No combined tasks yet. Ask Oron for a task that uses several connected services</p>}
  <div style={{display:'grid',gap:16}}>{tasks.map(task=><Card key={task.id} style={{padding:20}}>
   <h2>Combined task · {words(task.status)}</h2><p>{task.children.filter(child=>child.status==='succeeded').length} of {task.children.length} steps complete</p>
   <ul>{task.children.map(child=><li key={child.id} style={{marginBlock:12}}><strong>{label[child.lane]||words(child.lane)}</strong> · {words(child.status)}{child.detail&&<p>{child.detail}</p>}
    {child.status==='awaiting_approval'&&child.lane.startsWith('action_')&&child.receiptRefs.map(id=><p key={id}><a href={`/?action=${encodeURIComponent(id)}#drafts`}>Review action</a></p>)}
    {child.status==='awaiting_approval'&&child.lane==='browser_form'&&<p><Link href="/browser">Review form fields</Link></p>}
    {child.status==='awaiting_approval'&&child.lane.startsWith('inbox_')&&<p><Link href="/#settings">Review inbox reply</Link></p>}
    {['awaiting_approval','paused_unknown'].includes(child.status)&&child.lane==='vault_export'&&child.receiptRefs.map(id=><p key={id}><Link href={`/compositions/vault/${encodeURIComponent(id)}`}>Review vault export</Link></p>)}
    {child.evidence.map(item=>item.url&&/^https:\/\//i.test(item.url)?<p key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a></p>:null)}
   </li>)}</ul>
   {!terminal.has(task.status)&&<div style={{display:'flex',gap:12,flexWrap:'wrap'}}><Button disabled={busy} onClick={()=>void perform(task.id,'advance')}>{busy?'Checking…':'Check approved actions and continue'}</Button><Button variant="outline" disabled={busy} onClick={()=>void perform(task.id,'cancel')}>Cancel remaining steps</Button></div>}
  </Card>)}</div>
 </main>;
}
