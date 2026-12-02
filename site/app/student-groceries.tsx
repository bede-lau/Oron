"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {GroceryView} from '@/lib/oron/student-grocery';
import {request} from './oron-shared';

type Choice={pack:''|'500g'|'1kg';quantity:number};
type Interpretation={items:{product:string;pack:'500g'|'1kg'|null;quantity:number}[];unmatched:string[];budget:{amount:string;strict:boolean}|null;notice?:string};
type RecipePreview={source:{title:string;url:string};matched:{ingredient:string;product:string}[];unmatched:string[]};
type Reminder={id:string;status:'active';title:string;date:string;time:string;timeZone:string;nextDueAt:number};
type FollowUp={phase:'review';version:string;token:string;expires:number;task:Omit<Reminder,'id'|'status'>}|{phase:'saved'|'conflict';reminder:Reminder}|{phase:'removed'}|{phase:'reviewable'|'changed'|'expired'};
const endpoint='/api/student-workspace/grocery',none:Choice={pack:'',quantity:0};
export default function StudentGroceries(){
 const [view,setView]=useState<GroceryView|null>(null),[choices,setChoices]=useState<Record<string,Choice>>({});
 const [budget,setBudget]=useState(''),[strict,setStrict]=useState(false),[consent,setConsent]=useState(false),[partialAcknowledged,setPartialAcknowledged]=useState(false),[requestText,setRequestText]=useState(''),[interpretation,setInterpretation]=useState<Interpretation|null>(null),[recipeUrl,setRecipeUrl]=useState(''),[recipe,setRecipe]=useState<RecipePreview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const preparationVersion=useRef(0);
 const [followUp,setFollowUp]=useState<FollowUp|null>(null),[followUpOpen,setFollowUpOpen]=useState(false),[followUpDate,setFollowUpDate]=useState(''),[followUpTime,setFollowUpTime]=useState(''),[followUpTimeZone,setFollowUpTimeZone]=useState('Europe/London');
 const [followUpUncertain,setFollowUpUncertain]=useState(false);
 useEffect(()=>{
  const controller=new AbortController();
  request<GroceryView>(endpoint,{signal:controller.signal}).then(response=>{
   if(controller.signal.aborted)return;
   setView(response);
   if(response.review){setChoices(Object.fromEntries(response.review.items.map(i=>[i.product,{pack:i.pack,quantity:i.quantity}])));setBudget(response.review.budget??'');setStrict(response.review.strict===true);}
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return ()=>controller.abort();
 },[]);
 function resetApproval(){setConsent(false);setPartialAcknowledged(false);}
 function clearPreparation(){preparationVersion.current++;setInterpretation(null);setRecipe(null);setChoices({});setBudget('');setStrict(false);resetApproval();}
 function setChoice(id:string,next:Partial<Choice>){resetApproval();setChoices(current=>({...current,[id]:{...(current[id]??none),...next}}));}
 async function interpret(){
  if(busy||!requestText.trim())return;
  setBusy(true);setError('');
  try{
   const result=await request<Interpretation>(endpoint,{method:'POST',body:JSON.stringify({operation:'interpret',text:requestText})});
   setInterpretation(result);setRecipe(null);setChoices(Object.fromEntries(result.items.map(item=>[item.product,{pack:item.pack??'',quantity:item.quantity}])));setBudget(result.budget?.amount??'');setStrict(result.budget?.strict===true);resetApproval();
  }catch(e){setError(e instanceof Error?e.message:'That grocery request could not be interpreted.');}
  finally{setBusy(false);}
 }
 async function previewRecipe(){
  if(busy||!recipeUrl.trim())return;
  const version=preparationVersion.current;
  setBusy(true);setError('');
  try{
   const result=await request<RecipePreview>(endpoint,{method:'POST',body:JSON.stringify({operation:'previewRecipe',url:recipeUrl.trim()})});
   if(version!==preparationVersion.current)return;
   // A recipe describes ingredients, not a retail basket. Every choice starts blank.
   setRecipe(result);setInterpretation(null);setChoices({});setBudget('');setStrict(false);resetApproval();
  }catch(e){if(version===preparationVersion.current)setError(e instanceof Error?e.message:'That recipe could not be previewed.');}
  finally{if(version===preparationVersion.current)setBusy(false);}
 }
 async function run(operation:'review'|'open'|'cancel'){
  if(busy||!view||operation==='review'&&!canReview)return;
  setBusy(true);setError('');
  try{
   const items=view.menu.map(p=>({product:p.id,...(choices[p.id]??none)})).filter(i=>i.quantity>0);
   const result=await request<GroceryView>(endpoint,{method:'POST',body:JSON.stringify({operation,version:view.version,consent:operation==='open'||consent,...(operation==='review'?{items,budget,...(strict?{strict:true}:{})}:{})})});
   setView(result);
   if(operation==='open'&&result.href&&/^https:\/\/hodmedods\.co\.uk\/buy\/\d+:\d+(?:,\d+:\d+){0,3}\?continue_to=%2Fcart$/.test(result.href)){
    // Only this explicit click can transfer reviewed items. Same-tab navigation avoids popup blocking.
    const link=document.createElement('a');link.href=result.href;link.rel='noreferrer noopener';link.referrerPolicy='no-referrer';document.body.appendChild(link);link.click();link.remove();
   }
   if(operation==='cancel')resetApproval();
  }catch(e){
   setError(e instanceof Error?e.message:'The basket could not be checked.');
   try{setView(await request<GroceryView>(endpoint));}catch{setView(null);}
  }finally{setBusy(false);}
 }
 async function followUpAction(operation:'review'|'confirm'|'status'){
  if(busy||!view)return;
  const token=followUp?.phase==='review'?followUp.token:'';
  if(operation==='review'&&(!view.version||!followUpDate||!followUpTime||!followUpTimeZone.trim()))return;
  if(operation!=='review'&&!token)return;
  setBusy(true);setError('');
  try{
   const body=operation==='review'?{operation:'reviewFollowUp',version:view.version,date:followUpDate,time:followUpTime,timeZone:followUpTimeZone.trim()}:operation==='confirm'?{operation:'confirmFollowUp',token,approved:true}:{operation:'followUpStatus',token};
   const result=await request<FollowUp>(endpoint,{method:'POST',body:JSON.stringify(body)});
   setFollowUp(result);setFollowUpUncertain(false);
   setFollowUpOpen(result.phase==='reviewable');
  }catch(e){if(operation==='confirm'&&followUp?.phase==='review'){setFollowUpUncertain(true);setError('This follow-up confirmation was not acknowledged. Check its status before trying again.');}else setError(e instanceof Error?e.message:'The private follow-up could not be reviewed.');}
  finally{setBusy(false);}
 }
 async function refreshBasket(){
  if(busy)return;
  setBusy(true);setError('');
  try{
   const next=await request<GroceryView>(endpoint);setView(next);setFollowUp(null);setFollowUpOpen(false);setFollowUpUncertain(false);
   if(next.review){setChoices(Object.fromEntries(next.review.items.map(i=>[i.product,{pack:i.pack,quantity:i.quantity}])));setBudget(next.review.budget??'');setStrict(next.review.strict===true);}
  }catch(e){setError(e instanceof Error?e.message:'The current grocery basket could not be refreshed.');}
  finally{setBusy(false);}
 }
 const selected=Object.values(choices).filter(v=>v.quantity>0),unmatched=recipe?.unmatched??interpretation?.unmatched??[],hasUnmatched=unmatched.length>0,hasNotice=!!interpretation?.notice,missingPack=selected.some(v=>!v.pack);
 const requestNeedsInterpretation=!!requestText.trim()&&!interpretation,recipeNeedsPreview=!!recipeUrl.trim()&&!recipe;
 const canReview=!requestNeedsInterpretation&&!recipeNeedsPreview&&!hasNotice&&consent&&!!budget&&selected.length>0&&!missingPack&&(!hasUnmatched||partialAcknowledged);
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-groceries-heading">
  <h2 id="student-groceries-heading" className="text-lg font-semibold">Grocery basket</h2>
  <p>Check packs from Hodmedod’s UK shop against your item budget. Shipping, delivery dates and the final total are confirmed in the shop.</p>
  {view&&!view.review&&<>
   <form className="grid gap-2" onSubmit={e=>{e.preventDefault();void interpret();}}>
    <label>Describe a grocery request from the supported catalogue<textarea value={requestText} maxLength={400} disabled={busy} onChange={e=>{setRequestText(e.currentTarget.value);setRecipeUrl('');clearPreparation();}} placeholder="2 bags of oats and lentils, under £10" rows={3}/></label>
    <p className="text-sm text-muted-foreground">Match your request to the four products below. Check current shop prices when you review the basket.</p>
    <Button type="submit" disabled={busy||!requestText.trim()}>Interpret grocery request</Button>
   </form>
   <form className="grid gap-2" onSubmit={e=>{e.preventDefault();void previewRecipe();}}>
    <label>Hodmedod’s recipe link<input type="url" inputMode="url" value={recipeUrl} maxLength={1000} disabled={busy} onChange={e=>{setRecipeUrl(e.currentTarget.value);setRequestText('');clearPreparation();}} placeholder="https://hodmedods.co.uk/blogs/recipes/..."/></label>
    <p className="text-sm text-muted-foreground">Preview the ingredient list first. Recipe amounts never select a pack or quantity for you.</p>
    <Button type="submit" disabled={busy||!recipeUrl.trim()}>Preview recipe ingredients</Button>
   </form>
   {interpretation&&<section aria-label="Interpreted grocery request" className="space-y-2">
    <h3 className="font-medium">Request to correct</h3>
    {interpretation.items.length>0&&<p>Matched supported items are filled into the controls below. Check their pack sizes and quantities before reviewing.</p>}
    {hasUnmatched&&<><p>Not included in a Hodmedod’s quote:</p><ul>{interpretation.unmatched.map(item=><li key={item}>{item}</li>)}</ul></>}
    {interpretation.notice&&<p role="alert">{interpretation.notice}</p>}
   </section>}
   {recipe&&<section aria-label="Recipe ingredient preview" className="space-y-2">
    <h3 className="font-medium">Recipe ingredients to check</h3>
    <p><a href={recipe.source.url} target="_blank" rel="noreferrer">{recipe.source.title}</a></p>
    {recipe.matched.length>0&&<><p>Supported product suggestions: choose any packs and quantities yourself below.</p><ul>{recipe.matched.map((item,index)=><li key={item.ingredient+'-'+item.product+'-'+index}>{item.ingredient} <span className="text-muted-foreground">→ {view.menu.find(product=>product.id===item.product)?.name??item.product}</span></li>)}</ul></>}
    {recipe.unmatched.length>0&&<><p>Ingredients not included in a Hodmedod’s quote:</p><ul>{recipe.unmatched.map((item,index)=><li key={item+'-'+index}>{item}</li>)}</ul></>}
    {recipe.matched.length===0&&recipe.unmatched.length===0&&<p>No ingredients were available to match. You can still choose supported products manually.</p>}
   </section>}
   <form className="grid gap-3" onSubmit={e=>{e.preventDefault();void run('review');}}>
   {view.menu.map(p=><fieldset key={p.id} disabled={busy||hasNotice} className="flex flex-wrap gap-2">
    <legend>{p.name}</legend>
    <label>Quantity <select aria-label={p.name+' quantity'} value={choices[p.id]?.quantity??0} onChange={e=>setChoice(p.id,{quantity:Number(e.target.value)})}>{[0,1,2,3,4,5,6].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
    <label>Pack <select aria-label={p.name+' pack'} value={choices[p.id]?.pack??''} onChange={e=>setChoice(p.id,{pack:e.target.value as Choice['pack']})}><option value="">Choose pack</option><option>500g</option><option>1kg</option></select></label>
   </fieldset>)}
   <label>Item budget (£)<input required type="number" inputMode="decimal" step="0.01" min="0.01" max="999.99" disabled={busy||hasNotice} value={budget} onChange={e=>{setBudget(e.target.value);if(!e.target.value)setStrict(false);resetApproval();}}/></label>
   <label><input type="checkbox" disabled={busy||hasNotice||!budget} checked={strict} onChange={e=>{setStrict(e.target.checked);resetApproval();}}/> {strict?'Total must be under this amount':'Total can be up to this amount'}</label>
   {hasUnmatched&&<label><input type="checkbox" disabled={busy||hasNotice} checked={partialAcknowledged} onChange={e=>setPartialAcknowledged(e.target.checked)}/> {recipe?'I understand these unmatched recipe ingredients are excluded from this review':'I understand these unmatched request lines are excluded from this review'}</label>}
   <label><input type="checkbox" disabled={busy||hasNotice} checked={consent} onChange={e=>setConsent(e.target.checked)}/> Allow Oron to check these selected product IDs against Hodmedod’s public catalogue. My budget stays in my workspace.</label>
   <Button type="submit" disabled={busy||!canReview}>Review grocery basket</Button>
  </form>
  </>}
  {view?.review&&<section aria-label="Reviewed grocery basket" className="space-y-2">
   <p>{view.review.strict?'Your item total must be under £'+view.review.budget+'.':'Your item budget is up to £'+view.review.budget+'.'}</p>
   {hasUnmatched&&<p>This quote includes supported items only. {recipe?'Excluded recipe ingredients:':'Excluded request lines:'} {unmatched.join(', ')}.</p>}
   {view.review.sections.map(s=><div key={s.title}><h3>{s.title}</h3><ul>{s.items.map(i=><li key={i}>{i}</li>)}</ul></div>)}
   <p>Open reviewed basket checks the offer again, then opens Hodmedod’s with the approved quantities. Complete any purchase in the shop.</p>
   <Button type="button" disabled={busy} onClick={()=>void run('open')}>Open reviewed basket</Button>
   {view.followUpAvailable&&!followUpOpen&&!followUp&&<Button type="button" variant="outline" disabled={busy} onClick={()=>setFollowUpOpen(true)}>Set a private basket follow-up</Button>}
   {view.followUpAvailable&&followUpOpen&&<section aria-label="Private basket follow-up"><h3>Check your basket later</h3><p>Your day · only you can see it.</p><label>Date <input type="date" disabled={busy} value={followUpDate} onChange={e=>{setFollowUp(null);setFollowUpUncertain(false);setFollowUpDate(e.target.value);}}/></label><label>Time <input type="time" disabled={busy} value={followUpTime} onChange={e=>{setFollowUp(null);setFollowUpUncertain(false);setFollowUpTime(e.target.value);}}/></label><label>Time zone <input maxLength={80} disabled={busy} value={followUpTimeZone} onChange={e=>{setFollowUp(null);setFollowUpUncertain(false);setFollowUpTimeZone(e.target.value);}}/></label><Button type="button" disabled={busy||!followUpDate||!followUpTime||!followUpTimeZone.trim()} onClick={()=>void followUpAction('review')}>Review private follow-up</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>{setFollowUpOpen(false);setFollowUp(null);setFollowUpUncertain(false);}}>Cancel follow-up</Button></section>}
   {view.followUpAvailable&&followUp?.phase==='review'&&<section aria-label="Review private basket follow-up"><h3>Review private follow-up</h3><p><strong>{followUp.task.title}</strong></p><p>{followUp.task.date} · {followUp.task.time} · {followUp.task.timeZone}</p><p>Your day · only you can see it.</p>{!followUpUncertain?<Button type="button" disabled={busy} onClick={()=>void followUpAction('confirm')}>Confirm and save follow-up</Button>:<Button type="button" variant="outline" disabled={busy} onClick={()=>void followUpAction('status')}>Check follow-up status</Button>}<Button type="button" variant="outline" disabled={busy} onClick={()=>{setFollowUp(null);setFollowUpOpen(true);setFollowUpUncertain(false);}}>Back and edit</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>{setFollowUp(null);setFollowUpOpen(false);setFollowUpUncertain(false);}}>Cancel follow-up</Button></section>}
   {view.followUpAvailable&&followUp&&'reminder' in followUp&&<section aria-label="Private basket follow-up receipt"><p>{followUp.phase==='saved'?'Private follow-up saved.':'A current private follow-up already exists for this basket. Check Your day for its current state.'}</p><p>{followUp.reminder.title} · {followUp.reminder.date} · {followUp.reminder.time} · {followUp.reminder.timeZone}</p></section>}
   {view.followUpAvailable&&followUp?.phase==='removed'&&<p role="status">That private follow-up was removed.</p>}
   {view.followUpAvailable&&followUp&&['reviewable','changed','expired'].includes(followUp.phase)&&<><p role="status">{followUp.phase==='reviewable'?'Review this follow-up again before saving.':followUp.phase==='changed'?'This basket changed. Refresh it before reviewing a new follow-up.':'This basket follow-up expired. Refresh it before reviewing a new one.'}</p>{followUp.phase!=='reviewable'&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void refreshBasket()}>Refresh grocery basket</Button>}</>}
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void run('cancel')}>Discard review</Button>
  </section>}
  {view?.message&&<p role="status">{view.message}</p>}{error&&<p role="alert">{error}</p>}
 </Card>;
}
