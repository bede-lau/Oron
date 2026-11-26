"use client";

import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {GroceryView} from '@/lib/oron/student-grocery';
import {request} from './oron-shared';

type Choice={pack:''|'500g'|'1kg';quantity:number};
const endpoint='/api/student-workspace/grocery',none:Choice={pack:'',quantity:0};
export default function StudentGroceries(){
 const [view,setView]=useState<GroceryView|null>(null),[choices,setChoices]=useState<Record<string,Choice>>({});
 const [budget,setBudget]=useState(''),[consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{
  const controller=new AbortController();
  request<GroceryView>(endpoint,{signal:controller.signal}).then(response=>{
   if(controller.signal.aborted)return;
   setView(response);
   if(response.review){setChoices(Object.fromEntries(response.review.items.map(i=>[i.product,{pack:i.pack,quantity:i.quantity}])));setBudget(response.review.budget);}
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return ()=>controller.abort();
 },[]);
 function setChoice(id:string,next:Partial<Choice>){setConsent(false);setChoices(current=>({...current,[id]:{...(current[id]??none),...next}}));}
 async function run(operation:'review'|'open'|'cancel'){
  if(busy||!view)return;
  setBusy(true);setError('');
  try{
   const items=view.menu.map(p=>({product:p.id,...(choices[p.id]??none)})).filter(i=>i.quantity>0);
   const result=await request<GroceryView>(endpoint,{method:'POST',body:JSON.stringify({operation,version:view.version,consent:operation==='open'||consent,...(operation==='review'?{items,budget}:{})})});
   setView(result);
   if(operation==='open'&&result.href&&/^https:\/\/hodmedods\.co\.uk\/buy\/\d+:\d+(?:,\d+:\d+){0,3}\?continue_to=%2Fcart$/.test(result.href)){
    // Only this explicit click can transfer reviewed items. Same-tab navigation avoids popup blocking.
    const link=document.createElement('a');link.href=result.href;link.rel='noreferrer noopener';link.referrerPolicy='no-referrer';document.body.appendChild(link);link.click();link.remove();
   }
   if(operation==='cancel')setConsent(false);
  }catch(e){
   setError(e instanceof Error?e.message:'The basket could not be checked.');
   try{setView(await request<GroceryView>(endpoint));}catch{setView(null);}
  }finally{setBusy(false);}
 }
 const selected=Object.values(choices).filter(v=>v.quantity>0);
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-groceries-heading">
  <h2 id="student-groceries-heading" className="text-lg font-semibold">Grocery basket</h2>
  <p>Check packs from Hodmedod’s UK shop against your item budget. Shipping, delivery dates and the final total are confirmed in the shop.</p>
  {view&&!view.review&&<form className="grid gap-3" onSubmit={e=>{e.preventDefault();void run('review');}}>
   {view.menu.map(p=><fieldset key={p.id} disabled={busy} className="flex flex-wrap gap-2">
    <legend>{p.name}</legend>
    <label>Quantity <select aria-label={p.name+' quantity'} value={choices[p.id]?.quantity??0} onChange={e=>setChoice(p.id,{quantity:Number(e.target.value)})}>{[0,1,2,3,4,5,6].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
    <label>Pack <select aria-label={p.name+' pack'} value={choices[p.id]?.pack??''} onChange={e=>setChoice(p.id,{pack:e.target.value as Choice['pack']})}><option value="">Choose pack</option><option>500g</option><option>1kg</option></select></label>
   </fieldset>)}
   <label>Item budget (£)<input required type="number" step="0.01" min="0.01" max="999.99" disabled={busy} value={budget} onChange={e=>{setBudget(e.target.value);setConsent(false);}}/></label>
   <label><input type="checkbox" disabled={busy} checked={consent} onChange={e=>setConsent(e.target.checked)}/> Allow Oron to check these product IDs against Hodmedod’s public catalogue. My budget stays in my workspace.</label>
   <Button type="submit" disabled={busy||!consent||!selected.length||selected.some(v=>!v.pack)}>Review grocery basket</Button>
  </form>}
  {view?.review&&<section aria-label="Reviewed grocery basket" className="space-y-2">
   <p>Your item budget is £{view.review.budget}.</p>
   {view.review.sections.map(s=><div key={s.title}><h3>{s.title}</h3><ul>{s.items.map(i=><li key={i}>{i}</li>)}</ul></div>)}
   <p>Open reviewed basket checks the offer again, then opens Hodmedod’s with the approved quantities. Complete any purchase in the shop.</p>
   <Button type="button" disabled={busy} onClick={()=>void run('open')}>Open reviewed basket</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void run('cancel')}>Discard review</Button>
  </section>}
  {view?.message&&<p role="status">{view.message}</p>}{error&&<p role="alert">{error}</p>}
 </Card>;
}
