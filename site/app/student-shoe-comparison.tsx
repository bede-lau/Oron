"use client";

import {useEffect,useRef,useState} from 'react';
import type {FormEvent} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/shoe-comparison';
const sizes=Array.from({length:39},(_,index)=>String(1+index/2));
type Offer={title:string;size:string;pence:number;url:string;observedAt:number;availability:'in_stock'};
type Comparison={status:'complete'|'incomplete';scope:string;offers:Offer[];message:string;checkedAt:number};
type Search={size:string;capPence:number;inclusive:boolean};
const pound=(pence:number)=>'£'+(pence/100).toFixed(2);
const timeText=(value:number)=>new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(value));

export default function StudentShoeComparison(){
 const [size,setSize]=useState(''),[cap,setCap]=useState(''),[inclusive,setInclusive]=useState(true);
 const [result,setResult]=useState<{data:Comparison;search:Search}|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const requestSequence=useRef(0),controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>{requestSequence.current++;controller.current?.abort();},[]);
 function clear(){requestSequence.current++;controller.current?.abort();controller.current=null;setResult(null);setError('');setBusy(false);}
 function setField(change:()=>void){clear();change();}
 async function search(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy||!size||!/^\d{1,5}(?:\.\d{1,2})?$/.test(cap))return;
  const [whole,fraction='']=cap.split('.'),capPence=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(!Number.isSafeInteger(capPence)||capPence<1||capPence>9_999_999)return;
  const selected={size,capPence,inclusive},sequence=++requestSequence.current,c=new AbortController();
  controller.current?.abort();controller.current=c;setBusy(true);setError('');setResult(null);
  try{
   const data=await request<Comparison>(endpoint,{method:'POST',signal:c.signal,body:JSON.stringify(selected)});
   if(sequence!==requestSequence.current||c.signal.aborted)return;
   if(!data||!['complete','incomplete'].includes(data.status)||typeof data.scope!=='string'||!Array.isArray(data.offers)||typeof data.message!=='string'||!Number.isFinite(data.checkedAt))throw new Error('The shoe catalogue returned an incomplete result. Search again to refresh it.');
   setResult({data,search:selected});
  }catch(e){if(sequence===requestSequence.current&&!c.signal.aborted)setError(e instanceof Error?e.message:'Could not check the shoe catalogue.');}
  finally{if(sequence===requestSequence.current){controller.current=null;setBusy(false);}}
 }
 const searchLabel=result?`${result.search.inclusive?'At or below':'Under'} ${pound(result.search.capPence)} GBP`:'Your item-price cap';
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-shoes-heading">
  <h2 id="student-shoes-heading" className="text-lg font-semibold">Basketball shoes</h2>
  <p>Compare exact in-stock UK men’s basketball shoe variants from the checked catalogue. This is read-only research, with no basket or checkout. Delivery and final total are unknown.</p>
  <form className="grid gap-3" onSubmit={event=>void search(event)}>
   <label>UK men’s shoe size<select required value={size} onChange={event=>setField(()=>setSize(event.currentTarget.value))}>
    <option value="">Choose a UK size</option>{sizes.map(value=><option key={value} value={value}>UK {value}</option>)}
   </select></label>
   <label>Item-price cap in GBP<input required type="number" min="0.01" max="99999.99" step="0.01" inputMode="decimal" value={cap} onChange={event=>setField(()=>setCap(event.currentTarget.value))}/></label>
   <label className="flex items-start gap-2"><input type="checkbox" checked={inclusive} onChange={event=>setField(()=>setInclusive(event.currentTarget.checked))}/><span>Include shoes priced exactly at my cap</span></label>
   <Button type="submit" disabled={busy||!size||!cap}>{busy?'Checking UK shoe prices…':'Check shoe prices'}</Button>
  </form>
  {error&&<p role="alert">{error}</p>}
  {result&&<section aria-label="Basketball shoe comparison" className="space-y-3">
   <div role="status"><h3 className="font-medium">{result.data.status==='complete'?result.data.offers.length?'Checked offers':'No matching offers in the checked catalogue':result.data.offers.length?'Some offers could not be verified':'Could not verify this comparison'}</h3><p>{result.data.message}</p></div>
   <p>{result.data.scope}</p>
   <p>{result.search.size&&`UK size ${result.search.size} · `}{searchLabel} · Checked <time dateTime={new Date(result.data.checkedAt).toISOString()}>{timeText(result.data.checkedAt)} London time</time></p>
   <p>Prices exclude delivery. Stock and prices can change after this check.</p>
   {result.data.offers.length>0&&<ul className="space-y-3">{result.data.offers.map((offer,index)=><li key={`${offer.url}-${index}`} className="rounded-md border border-border p-3">
    <h4 className="font-medium">{offer.title}</h4><p>{offer.size} · {pound(offer.pence)} GBP</p>
    <p>{offer.availability==='in_stock'?'In stock when checked':'Stock not verified'} · Checked <time dateTime={new Date(offer.observedAt).toISOString()}>{timeText(offer.observedAt)} London time</time></p>
    <a href={offer.url} target="_blank" rel="noreferrer">Open retailer offer</a>
   </li>)}</ul>}
  </section>}
 </Card>;
}
