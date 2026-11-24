'use client';

import {useCallback,useEffect,useState} from 'react';
import Link from 'next/link';
import FormReviews from './form-review';

type Evidence={kind:'owner'|'source'|'document'|'source-document'|'memory'|'wiki-page'|'composition-child';id?:string;revision?:number;quote?:string;sourceId?:string;sourceRevision?:number};
type Field={id:string;label:string;name:string;type:string;autocomplete?:string;options?:Array<{value:string;label:string}>};
type Inspection={id:string;deviceId:string;snapshot:{url:string;tabId:number;navigationId:string;form:{action:string;method:string};fields:Field[]}};
type Proposal={id:string;reviewId:string;inspectionId:string;compositionParentId:string;childId:string;scope?:string;selectedSourceIds?:string[]|null;fields:Array<{id:string;value:string;evidence:Evidence}>;status:string};
type Grant={id:string;inspectionId?:string;operation:string;status:string;receiptId?:string;detail?:string;proposalId?:string;expiresAt?:number};
type State={devices:{id:string;label:string;extensionId:string;revoked:boolean}[];inspections:Inspection[];grants:Grant[];proposals:Proposal[]};
type Reviewed={value:string;evidence?:Evidence;ownerConfirmed:boolean;origin:'empty'|'suggested'|'edited';sourceLabel?:string;quote?:string;reason?:string};
type Suggested={id:string;value:string;evidence?:Evidence;status:'sourced'|'needs_input';sourceLabel?:string;quote?:string;reason?:string};

const key=(reviewId:string,fieldId:string)=>`${reviewId}:${fieldId}`;
const inputStyle={display:'block',width:'100%',maxWidth:560,padding:8,marginTop:4,boxSizing:'border-box' as const};
const sectionStyle={border:'1px solid #c7c7c7',borderRadius:8,padding:18,marginTop:20};
function fieldName(field:Field){return field.label||field.name||field.id;}

export default function BrowserCompanion(){
 const [state,setState]=useState<State>({devices:[],inspections:[],grants:[],proposals:[]});
 const [message,setMessage]=useState('');const [code,setCode]=useState('');const [codeExpiry,setCodeExpiry]=useState<number>();
 const [deviceId,setDeviceId]=useState(()=>typeof window==='undefined'?'':new URLSearchParams(window.location.search).get('deviceId')||'');const [extensionId,setExtensionId]=useState(()=>typeof window==='undefined'?'':new URLSearchParams(window.location.search).get('extensionId')||'');const [deviceLabel,setDeviceLabel]=useState('This browser');
 const [reviewed,setReviewed]=useState<Record<string,Reviewed>>({});const [loading,setLoading]=useState<string>();
 const call=async(action:string,body?:unknown)=>{const response=await fetch('/api/browser/'+action,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{})});const value=await response.json() as Record<string,unknown>;if(!response.ok)throw Error(String(value.error||'The browser operation failed'));return value;};
 const refresh=useCallback(async()=>{try{const response=await fetch('/api/browser/state');const value=await response.json() as State&{error?:string};if(!response.ok)throw Error(value.error||'Sign in to Oron');setState(value);}catch(error){setMessage((error as Error).message);}},[]);
 useEffect(()=>{let active=true;void (async()=>{try{const response=await fetch('/api/browser/state'),value=await response.json() as State&{error?:string};if(!response.ok)throw Error(value.error||'Sign in to Oron');if(active)setState(value);}catch(error){if(active)setMessage((error as Error).message);}})();return()=>{active=false;};},[]);
 const perform=async(label:string,fn:()=>Promise<void>)=>{try{setMessage('');setLoading(label);await fn();await refresh();}catch(error){setMessage((error as Error).message);}finally{setLoading(undefined);}};
 const valueFor=(reviewId:string,field:Field):Reviewed=>reviewed[key(reviewId,field.id)]||{value:'',ownerConfirmed:false,origin:'empty'};
 const change=(reviewId:string,field:Field,value:string)=>setReviewed(previous=>({...previous,[key(reviewId,field.id)]:{value,evidence:value?{kind:'owner'}:undefined,ownerConfirmed:false,origin:value?'edited':'empty'}}));
 const confirmOwner=(reviewId:string,field:Field,ownerConfirmed:boolean)=>setReviewed(previous=>({...previous,[key(reviewId,field.id)]:{...valueFor(reviewId,field),ownerConfirmed}}));
 const suggest=async(inspection:Inspection,proposal?:Proposal)=>perform(`suggest:${inspection.id}:${proposal?.id||''}`,async()=>{
  const result=await call('suggest',{inspectionId:inspection.id,...(proposal?{proposalId:proposal.id}:{})}) as {fields?:Suggested[];notes?:string[]};
  const reviewId=proposal?.id||inspection.id,next:Record<string,Reviewed>={};for(const suggestion of result.fields||[]){next[key(reviewId,suggestion.id)]={value:suggestion.value,evidence:suggestion.evidence,ownerConfirmed:false,origin:suggestion.value?'suggested':'empty',sourceLabel:suggestion.sourceLabel,quote:suggestion.quote,reason:suggestion.reason};}
  setReviewed(previous=>({...previous,...next}));setMessage(result.notes?.join(' ')||'Suggestions are ready for your review.');
 });
 const approve=async(inspection:Inspection,operation:'browser.form.fill'|'browser.form.submit_owned',proposal?:Proposal)=>perform(`approve:${inspection.id}:${operation}`,async()=>{
  if(state.grants.some(grant=>grant.inspectionId===inspection.id&&grant.status==='unknown'))throw Error('This fill outcome is unknown. Inspect its receipt before creating another approval.');
  const reviewId=proposal?.id||inspection.id,fields=inspection.snapshot.fields.flatMap(field=>{const current=valueFor(reviewId,field);if(!current.value)return [];if(!current.evidence)throw Error(`Give ${fieldName(field)} a value and confirm it.`);if(current.evidence.kind==='owner'&&!current.ownerConfirmed)throw Error(`Confirm that you want to use your edited value for ${fieldName(field)}.`);return [{id:field.id,value:current.value,evidence:current.evidence}];});
  if(!fields.length)throw Error('Add at least one reviewed value before approving a fill.');
  const grant=await call('approve',{inspectionId:inspection.id,operation,fields,...(proposal?{proposalId:proposal.id}:{})});setMessage(`Approved ${operation==='browser.form.fill'?'the fill':'the owned-fixture submission'}. In the companion, run approval ${String(grant.id)}.`);
 });
 const reviews:Array<{inspection:Inspection;proposal?:Proposal}>=state.inspections.flatMap(inspection=>{const proposals=state.proposals.filter(proposal=>proposal.inspectionId===inspection.id);return proposals.length?proposals.map(proposal=>({inspection,proposal})):([{inspection}]);});
 return <main className="review-page" style={{maxWidth:900,margin:'24px auto',padding:24}}>
  <Link href="/">← Oron</Link><h1>Browser companion</h1><p>Pair a browser, inspect a form from the companion toolbar, then review the exact destination, fields, and provenance here. External websites can be filled only; Oron never submits them.</p><p><a href="/downloads/oron-browser-companion.zip" download>Download the browser companion</a> · Unzip it, then choose Load unpacked in Chrome’s extension settings</p>
  <p role="status" aria-live="polite">{message}</p>
  <section style={sectionStyle} aria-labelledby="pair-browser"><h2 id="pair-browser">Pair this browser</h2><p>A pairing code is single-use and expires in five minutes.</p>
   <label htmlFor="device-id">Device ID<input id="device-id" style={inputStyle} value={deviceId} onChange={event=>setDeviceId(event.target.value)} autoComplete="off"/></label>
   <label htmlFor="extension-id">Extension ID<input id="extension-id" style={inputStyle} value={extensionId} onChange={event=>setExtensionId(event.target.value)} autoComplete="off"/></label>
   <label htmlFor="device-label">Browser label<input id="device-label" style={inputStyle} value={deviceLabel} onChange={event=>setDeviceLabel(event.target.value)} autoComplete="off"/></label>
   <button type="button" disabled={loading==='pair'} onClick={()=>void perform('pair',async()=>{const paired=await call('pairing',{deviceId,extensionId,label:deviceLabel});setCode(String(paired.code));setCodeExpiry(Number(paired.expiresAt));})}>{loading==='pair'?'Creating…':'Create one-use pairing code'}</button>
   {code&&<p><strong>Copy this code into the companion:</strong> <code>{code}</code>{codeExpiry&&<> <small>(expires {new Date(codeExpiry).toLocaleTimeString()})</small></>}</p>}
   <ul>{state.devices.map(device=><li key={device.id}><strong>{device.label}</strong> <small>({device.id})</small> · {device.revoked?'Revoked':'Paired'} {!device.revoked&&<button type="button" disabled={loading===`revoke:${device.id}`} onClick={()=>void perform(`revoke:${device.id}`,async()=>{await call('revoke',{deviceId:device.id});})}>Revoke browser</button>}</li>)}</ul>
  </section>
  <FormReviews onChanged={()=>void refresh()}/>
  <section style={sectionStyle} aria-labelledby="reviews"><h2 id="reviews">Review inspected forms</h2><button type="button" onClick={()=>void refresh()}>Refresh inspections</button>{!reviews.length&&<p>No forms have been inspected yet. Use the companion toolbar on the form you want to review.</p>}
   {reviews.map(({inspection,proposal})=>{const destination=new URL(inspection.snapshot.url),owned=destination.origin===location.origin&&destination.pathname==='/browser-fixture',unknown=state.grants.find(grant=>grant.inspectionId===inspection.id&&grant.status==='unknown');return <article key={`${inspection.id}:${proposal?.id||'direct'}`} style={{borderTop:'1px solid #ddd',marginTop:20,paddingTop:16}}>
    <h3>{proposal?'Form fields for your combined task':'Inspected form'}</h3>{proposal&&<p><Link href="/compositions">View combined task</Link><br/><small>{proposal.selectedSourceIds===undefined?'Only verified task fields are available.':proposal.selectedSourceIds===null?'Suggestions use the sources allowed for this task.':`Restricted to ${proposal.selectedSourceIds.length} selected source${proposal.selectedSourceIds.length===1?'':'s'}.`}</small></p>}
    <p><strong>Destination:</strong> <code>{inspection.snapshot.url}</code><br/><strong>Form action:</strong> <code>{inspection.snapshot.form.method.toUpperCase()} {inspection.snapshot.form.action}</code><br/><strong>Browser/device:</strong> {inspection.deviceId}</p>
    <button type="button" disabled={loading===`suggest:${inspection.id}:${proposal?.id||''}`} onClick={()=>void suggest(inspection,proposal)}>{loading===`suggest:${inspection.id}:${proposal?.id||''}`?'Finding suggestions…':'Suggest from my sources'}</button>
    {inspection.snapshot.fields.map(field=>{const reviewId=proposal?.id||inspection.id,current=valueFor(reviewId,field),isOwner=current.evidence?.kind==='owner';return <fieldset key={field.id} style={{margin:'16px 0',padding:12}}><legend>{fieldName(field)} <small>({field.type})</small></legend><label htmlFor={`${reviewId}-${field.id}`}>Reviewed value{field.type==='select'||field.type==='checkbox'?<select id={`${reviewId}-${field.id}`} value={current.value} onChange={event=>change(reviewId,field,event.target.value)}><option value="">Choose a value</option>{(field.type==='checkbox'?[{value:'true',label:'Checked'},{value:'false',label:'Unchecked'}]:field.options||[]).map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>:<input id={`${reviewId}-${field.id}`} style={inputStyle} value={current.value} onChange={event=>change(reviewId,field,event.target.value)}/>}</label>
     {current.quote&&<p><strong>{current.evidence?.kind==='composition-child'&&!current.evidence.sourceId?'Task evidence excerpt:':'Source quote:'}</strong> <q>{current.quote}</q>{current.sourceLabel&&<> — {current.sourceLabel}</>}</p>}
     {current.reason&&<p><small>{current.reason}</small></p>}
     {isOwner&&current.value&&<label><input type="checkbox" checked={current.ownerConfirmed} onChange={event=>confirmOwner(reviewId,field,event.target.checked)}/> I confirm this edited value is mine to use for this fill.</label>}
     {!current.evidence&&current.value&&<p><small>Confirm this value before approving it.</small></p>}
    </fieldset>;})}
    {unknown?<p role="alert"><strong>Outcome unknown.</strong> {unknown.detail||'Do not approve or resend this fill. Inspect the companion and its receipt first.'}</p>:<p><button type="button" disabled={loading===`approve:${inspection.id}:browser.form.fill`} onClick={()=>void approve(inspection,'browser.form.fill',proposal)}>{loading===`approve:${inspection.id}:browser.form.fill`?'Approving…':'Approve reviewed values for fill'}</button>{owned&&<button type="button" style={{marginLeft:8}} disabled={loading===`approve:${inspection.id}:browser.form.submit_owned`} onClick={()=>void approve(inspection,'browser.form.submit_owned',proposal)}>Approve owned-fixture submission</button>}</p>}
    {!owned&&<p><small>Submission controls are intentionally unavailable for this external destination.</small></p>}
   </article>;})}
  </section>
  <section style={sectionStyle} aria-labelledby="receipts"><h2 id="receipts">Approvals and receipts</h2>{!state.grants.length?<p>No browser approvals yet.</p>:<ul>{state.grants.map(grant=><li key={grant.id}><code>{grant.id}</code> · {grant.operation} · <strong>{grant.status}</strong>{grant.receiptId?<> · receipt <code>{grant.receiptId}</code></>:null}{grant.detail?<> · {grant.detail}</>:null}{grant.status==='unknown'?<span> — do not retry blindly; reconcile in the companion first.</span>:null}</li>)}</ul>}</section>
  <p><a href="/browser-fixture">Open the owned test form</a></p>
 </main>;
}
