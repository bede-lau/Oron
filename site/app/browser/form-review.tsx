'use client';

import {useCallback,useEffect,useState} from 'react';

type Field={id:string;label:string;required:boolean;class:'fillable'|'choice'|'consent'|'sensitive';value:string;status:string;provenance:'private'|'public'|'owner'|'none';evidence?:{kind:string;quote:string;title?:string};publicSource?:string;options?:{value:string;label:string}[]};
type Review={id:string;revision:number;status:'awaiting_owner'|'approved'|'declined'|'stale';submission:'fixture_auto'|'manual_final_click';grantId:string|null;url:string;fields:Field[];research:{query:string;urls:string[]}|null;handoff:{url:string;entries:{fieldId:string;label:string;value:string}[];manual:string[]}|null};
const searchAddress=(value:string)=>{try{const url=new URL(value.trim());return url.protocol==='https:'?`${url.origin}${url.pathname}`:null;}catch{return null;}};
const inputStyle={display:'block',width:'100%',maxWidth:560,padding:8,marginTop:4,boxSizing:'border-box' as const};
const sectionStyle={border:'1px solid #c7c7c7',borderRadius:8,padding:18,marginTop:20};

const call=async(action:string,body?:unknown)=>{const response=await fetch('/api/browser/'+action,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{})});const value=await response.json() as Record<string,unknown>;if(!response.ok)throw Error(String(value.error||'That did not work'));return value;};
const fetchReviews=async()=>{const wanted=new URLSearchParams(window.location.search).get('review');let list=(await call('form-reviews') as {reviews:Review[]}).reviews;if(wanted&&!list.some(review=>review.id===wanted)){try{list=[...(await call('form-reviews?id='+encodeURIComponent(wanted)) as {reviews:Review[]}).reviews,...list];}catch{/* an unknown id shows nothing */}}return list;};
/** The signed-in owner's exact review: every value, its evidence, edits and the approval for one revision. */
export default function FormReviews({onChanged}:{onChanged:()=>void}){
 const [reviews,setReviews]=useState<Review[]>([]);const [url,setUrl]=useState('');const [message,setMessage]=useState('');const [busy,setBusy]=useState('');
 const [edits,setEdits]=useState<Record<string,string>>({});const [search,setSearch]=useState(false);const [copied,setCopied]=useState('');
 const address=searchAddress(url);
 const load=useCallback(async()=>{try{setReviews(await fetchReviews());}catch(error){setMessage((error as Error).message);}},[]);
 useEffect(()=>{let active=true;void (async()=>{try{const list=await fetchReviews();if(active)setReviews(list);}catch(error){if(active)setMessage((error as Error).message);}})();return()=>{active=false;};},[]);
 const run=async(label:string,fn:()=>Promise<string|void>)=>{try{setBusy(label);setMessage('');const text=await fn();setEdits({});await load();onChanged();if(text)setMessage(text);}catch(error){setMessage((error as Error).message);await load();}finally{setBusy('');}};
 const key=(review:Review,field:Field)=>`${review.id}:${review.revision}:${field.id}`;
 const pending=(review:Review)=>review.fields.filter(field=>edits[key(review,field)]!==undefined&&edits[key(review,field)]!==field.value).map(field=>({fieldId:field.id,value:edits[key(review,field)]}));
 return <section style={sectionStyle} aria-labelledby="oron-drafts"><h2 id="oron-drafts">Draft a form with Oron</h2>
  <p>Open the form in your paired browser and press Inspect in the companion, then paste its exact address here. If the page needs a sign-in, do that in your browser yourself first.</p>
  <label htmlFor="form-url">Form address<input id="form-url" style={inputStyle} value={url} onChange={event=>setUrl(event.target.value)} placeholder="https://" autoComplete="off"/></label>
  {address&&<p><label htmlFor="form-search"><input id="form-search" type="checkbox" checked={search} onChange={event=>setSearch(event.target.checked)}/> Also search the public web about this page. This sends <code>{address}</code> and the form’s non-personal question labels to a web search. Leave it off if the address is a private invite link.</label></p>}
  <button type="button" disabled={busy==='draft'||!url.trim()} onClick={()=>void run('draft',async()=>{await call('form-draft',{url:url.trim(),...(search&&address?{publicSearch:address}:{})});setUrl('');setSearch(false);return 'Draft ready. Check every value below before approving';})}>{busy==='draft'?'Drafting…':'Draft this form'}</button>
  <p role="status" aria-live="polite">{message}</p>
  {reviews.map(review=>{const changed=pending(review),open=review.status==='awaiting_owner';return <article key={review.id} style={{borderTop:'1px solid #ddd',marginTop:20,paddingTop:16}}>
   <h3>Draft {review.revision}</h3><p><strong>Destination:</strong> <code>{review.url}</code><br/><strong>Status:</strong> {review.status==='awaiting_owner'?'Waiting for your review':review.status==='approved'?'Approved':review.status==='declined'?'Dropped':'Out of date, inspect the form again'}</p>
   {review.fields.map(field=>{const id=`review-${review.id}-${field.id}`,value=edits[key(review,field)]??field.value;return <fieldset key={field.id} style={{margin:'16px 0',padding:12}}><legend>{field.label}{field.required?' (required)':''}</legend>
    {field.class==='sensitive'?<p>Type this into the page yourself. Oron never handles it.</p>:field.class==='consent'?<p>Tick this on the page yourself. Oron never ticks terms or consent boxes.</p>:<>
     <label htmlFor={id}>Value{field.options?.length||field.class==='choice'?<select id={id} disabled={!open} value={value} onChange={event=>setEdits(previous=>({...previous,[key(review,field)]:event.target.value}))}><option value="">Not set</option>{(field.options?.length?field.options:[{value:'true',label:'Checked'},{value:'false',label:'Unchecked'}]).map(option=><option key={option.value} value={option.value}>{option.label||option.value}</option>)}</select>:<input id={id} style={inputStyle} disabled={!open} value={value} onChange={event=>setEdits(previous=>({...previous,[key(review,field)]:event.target.value}))}/>}</label>
     {field.provenance==='private'&&field.evidence&&<p><strong>From your saved info{field.evidence.title?` (${field.evidence.title})`:''}:</strong> <q>{field.evidence.quote}</q></p>}
     {field.provenance==='public'&&<p><strong>Public source:</strong> <code>{field.publicSource}</code></p>}
     {field.provenance==='owner'&&<p><small>You entered this.</small></p>}
     {!field.value&&<p><small>Oron does not know this.</small></p>}
    </>}
   </fieldset>;})}
   {open&&<p>
    <button type="button" disabled={!changed.length||busy===`edit:${review.id}`} onClick={()=>void run(`edit:${review.id}`,async()=>{await call('form-reply',{reviewId:review.id,revision:review.revision,edits:changed});return 'Saved as a new draft. Check it again before approving';})}>Save changes as a new draft</button>
    <button type="button" style={{marginLeft:8}} disabled={!!changed.length||busy===`yes:${review.id}`} onClick={()=>void run(`yes:${review.id}`,async()=>{const result=await call('form-reply',{reviewId:review.id,revision:review.revision,answer:'yes'});return `Approved draft ${review.revision}. In the companion, run approval ${String(result.grantId)}`;})}>{review.submission==='fixture_auto'?'Approve fill and test-form submit':'Approve these values'}</button>
    <button type="button" style={{marginLeft:8}} disabled={busy===`no:${review.id}`} onClick={()=>void run(`no:${review.id}`,async()=>{await call('form-reply',{reviewId:review.id,revision:review.revision,answer:'no'});return 'Dropped, nothing was filled';})}>Drop</button>
    {!!changed.length&&<small> Save your changes first: approval always applies to a draft you have seen.</small>}
   </p>}
   {review.research&&<p><small>Public search sent: <q>{review.research.query}</q></small></p>}
   {review.handoff&&<div style={{border:'1px solid #c7c7c7',borderRadius:8,padding:12,margin:'12px 0'}}><h4>Finish it yourself</h4>
    <p>Oron cannot send this form. If you run the approval in the companion, that tab shows a filled preview and stays locked: it cannot submit or load anything. To send the form, open it in a fresh tab, copy each value in, and press the page’s own button.</p>
    <p><a href={review.handoff.url} target="_blank" rel="noopener noreferrer">Open the form in a fresh tab</a></p>
    <ul>{review.handoff.entries.map(entry=><li key={entry.fieldId}><strong>{entry.label}:</strong> <code>{entry.value}</code> <button type="button" onClick={()=>void navigator.clipboard.writeText(entry.value).then(()=>setCopied(`${review.id}:${entry.fieldId}`),()=>setMessage('Copy was blocked. Select the value and copy it by hand'))}>{copied===`${review.id}:${entry.fieldId}`?'Copied':'Copy'}</button></li>)}</ul>
    {!!review.handoff.manual.length&&<p>Fill these yourself on the page: {review.handoff.manual.join(', ')}</p>}
   </div>}
   {review.status==='approved'&&<p>{review.submission==='manual_final_click'?<>Optional preview: in the companion, choose approval <code>{review.grantId}</code> and run it.</>:<>In the companion, choose approval <code>{review.grantId}</code> and run it. This is Oron’s own test form, so the companion also submits it.</>} <button type="button" onClick={()=>void run(`reopen:${review.id}`,async()=>{await call('form-reply',{reviewId:review.id,revision:review.revision,answer:'no'});return 'Approval withdrawn';})}>Withdraw approval</button></p>}
  </article>;})}
 </section>;
}
