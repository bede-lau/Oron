import {browserForms,BrowserFormError,type BrowserReviewedField,type BrowserGrant} from './browser-forms';
import {suggestBrowserFields,facts} from './browser-suggestions';
import {FormReviewError,createFormReview,decideFormReview,draftFormWithTwoRoles,editFormReview,formHandoff,formReviewText,publicSearchAddress,interpretFormReply,invalidateFormReview,submissionPolicy,type FormDraftInput,type FormEvidence,type PublicResearch,type FormReply,type FormReview} from './form-terra';
import {schemaHash} from '../../browser-companion/protocol.mjs';
/** Test seams for the Forms review flow; production uses the owner's saved memories and the Terra roles. */
export type FormFlowDeps={evidence?:(owner:string)=>Promise<FormEvidence[]>;/** null turns public retrieval off. */research?:((query:string)=>Promise<PublicResearch>)|null;draft?:(input:FormDraftInput)=>ReturnType<typeof draftFormWithTwoRoles>;interpret?:(text:string,review:FormReview)=>Promise<FormReply>;now?:()=>number;/** Test seams for the shopping device actions. */shopping?:import('./shopping-store').ShoppingDeps};
async function body(request:Request){const text=await request.text();if(text.length>(/\/shop-(?:report|read)$/.test(new URL(request.url).pathname)?400000:60000))throw new BrowserFormError(413,'This form is too large.');try{return JSON.parse(text);}catch{throw new BrowserFormError(400,'Use a JSON request.');}}
export const BROWSER_FIXTURE_HTML='<!doctype html><html><head><meta charset="utf-8"><title>Oron owned form fixture</title></head><body><h1>Owned form fixture</h1><p>Synthetic test data only</p><form id="fixture" method="post" action="/api/browser/fixture-submit"><label>Name<input name="name" autocomplete="name" required></label><label>Email<input type="email" name="email" autocomplete="email" required></label><label>Message<textarea name="message"></textarea></label><button type="submit">Submit test form</button></form><output id="attempts"></output><script>window.fixtureSubmitAttempts=0;document.querySelector("form").addEventListener("submit",()=>{window.fixtureSubmitAttempts++;});</script></body></html>';
export function browserApi(database:D1Database,siteOrigin:string,flow:FormFlowDeps={}){
 const forms=browserForms(database,{siteOrigin,...(flow.now?{now:flow.now}:{})});
 const clock=flow.now??Date.now;
 const reviewRow=async(owner:string,id:string)=>{const row=typeof id==='string'&&/^[a-zA-Z0-9_-]{8,120}$/.test(id)?await database.prepare("SELECT data FROM records WHERE owner=? AND kind='browser-form-review' AND id=?").bind(owner,id).first<{data:string}>():null;if(!row)throw new BrowserFormError(404,'Form review not found.');return {raw:row.data,review:JSON.parse(row.data) as FormReview};};
 // Compare-and-swap on the stored record: two replies to the same draft cannot both apply.
 const saveReview=async(owner:string,previous:string,next:FormReview)=>{const changed=await database.prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='browser-form-review' AND id=? AND data=?").bind(JSON.stringify(next),clock(),owner,next.id,previous).run();if(!changed.meta.changes)throw new BrowserFormError(409,'That draft just changed. Check the latest one.');};
 const isTelegram=(conversationId:string)=>conversationId.startsWith('tg:');
 /** `exact` views carry every value and its evidence, and are returned only to the signed-in owner on web. */
 const reviewView=(review:FormReview,exact:boolean)=>({id:review.id,revision:review.revision,status:review.status,submission:review.submission,grantId:review.grantId,inspectionId:review.inspectionId,url:review.url,text:formReviewText(review,{maskPrivate:!exact}),blockers:review.blockers??[],...(exact?{fields:review.fields,research:review.research??null,handoff:formHandoff(review)}:{})});
 const reviewed=async<T>(run:()=>Promise<T>)=>{try{return await run();}catch(error){if(error instanceof FormReviewError)throw new BrowserFormError(error.status,error.message,error.code);throw error;}};
 const currentSchema=async(owner:string,review:FormReview)=>{const inspection=(await forms.state(owner)).inspections.find(item=>item.id===review.inspectionId);return inspection?schemaHash(inspection.snapshot):'';};
 const exactUrl=(value:unknown)=>{try{const url=new URL(String(value));if(url.protocol!=='https:'&&url.origin!==new URL(siteOrigin).origin||url.username||url.password)return null;url.hash='';return url.href;}catch{return null;}};
 /**
  * Finds the inspection for the exact form the owner named. The newest inspection must be for that exact
  * address and still fresh: an older match behind a different tab's inspection is refused, never guessed.
  */
 async function inspectionFor(owner:string,input:{inspectionId?:unknown;url?:unknown}){
  const state=await forms.state(owner);
  if(!state.devices.some(device=>!device.revoked))throw new BrowserFormError(409,'No browser is paired yet. Open Oron’s Browser companion page, pair your browser, then inspect the form.','needs_pairing');
  const wanted=input.url===undefined?null:exactUrl(input.url);
  if(input.url!==undefined&&!wanted)throw new BrowserFormError(400,'Send the form’s full https address.','invalid_url');
  const fresh=(createdAt:number)=>createdAt+10*60_000>clock();
  if(typeof input.inspectionId==='string'){
   const inspection=state.inspections.find(item=>item.id===input.inspectionId);
   if(!inspection)throw new BrowserFormError(404,'Form inspection not found.','needs_inspection');
   if(!fresh(inspection.createdAt))throw new BrowserFormError(409,'That inspection is too old. Inspect the form again in your browser.','stale_inspection');
   if(wanted&&exactUrl(inspection.snapshot.url)!==wanted)throw new BrowserFormError(409,'That inspection is for a different page than the address you sent.','url_mismatch');
   return inspection;
  }
  if(!wanted)throw new BrowserFormError(400,'Send the form’s address, or inspect it in your browser first.','invalid_url');
  const newest=state.inspections[0];
  if(!newest)throw new BrowserFormError(409,'Open that page in your paired browser and press Inspect in the Oron companion. If the page asks you to sign in, sign in there yourself first.','needs_inspection');
  if(exactUrl(newest.snapshot.url)!==wanted)throw new BrowserFormError(409,state.inspections.some(item=>exactUrl(item.snapshot.url)===wanted)?'Your browser has moved to a different page since that form was inspected. Open the form again and press Inspect.':'The form your browser last inspected is a different page. Open the address you sent and press Inspect in the Oron companion. If it asks you to sign in, do that there yourself first.','url_mismatch');
  if(!fresh(newest.createdAt))throw new BrowserFormError(409,'That inspection is too old. Inspect the form again in your browser.','stale_inspection');
  return newest;
 }
 const loadEvidence=async(owner:string):Promise<FormEvidence[]>=>flow.evidence?flow.evidence(owner):(await facts(database,owner)).slice(0,200).map(fact=>({id:fact.id,kind:fact.kind==='composition-child'?'memory':fact.kind,revision:fact.revision,text:fact.content.slice(0,20_000),title:fact.title,...(fact.sourceId?{sourceId:fact.sourceId,sourceRevision:fact.sourceRevision}:{})}));
 const research=flow.research===null?undefined:flow.research??(async(query:string)=>{const found=await (await import('./web-research')).researchWeb(query);return {content:found.content,urls:found.urls};});
 /** Draft with the two Terra roles for the exact inspected form, bound to the conversation that asked. */
 async function formDraft(owner:string,input:{inspectionId?:unknown;url?:unknown;conversationId?:unknown;/** Owner approval to search the public web for exactly this address. */publicSearch?:unknown},options:{protectedReview?:boolean}={}){
  if(typeof input.conversationId!=='string'||!input.conversationId||input.conversationId.length>200)throw new BrowserFormError(400,'Inspect a form in your browser first.');
  const inspection=await inspectionFor(owner,input);
  const draft=await (flow.draft??draftFormWithTwoRoles)({url:inspection.snapshot.url,controls:inspection.snapshot.fields,evidence:await loadEvidence(owner),research,...(options.protectedReview&&input.publicSearch===publicSearchAddress(inspection.snapshot.url)?{publicSearchApproved:publicSearchAddress(inspection.snapshot.url)}:{}),revision:1});
  const review=createFormReview({id:crypto.randomUUID(),inspectionId:inspection.id,schemaHash:await schemaHash(inspection.snapshot),url:inspection.snapshot.url,conversationId:input.conversationId,draft,submission:submissionPolicy(inspection.snapshot,siteOrigin),now:clock(),blockers:inspection.snapshot.blockers});
  await database.prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(review.id,owner,'browser-form-review',JSON.stringify(review),clock(),clock()).run();
  return reviewView(review,!!options.protectedReview&&!isTelegram(input.conversationId));
 }
 /** The signed-in owner's exact view of one review, or of every open one. */
 async function formReviews(owner:string,id?:string){
  if(id)return {reviews:[reviewView((await reviewRow(owner,id)).review,true)]};
  const rows=await database.prepare("SELECT data FROM records WHERE owner=? AND kind='browser-form-review' AND json_extract(data,'$.status') IN ('awaiting_owner','approved') ORDER BY created_at DESC LIMIT 10").bind(owner).all<{data:string}>();
  return {reviews:(rows.results||[]).map(row=>JSON.parse(row.data) as FormReview).filter(review=>review.expiresAt>clock()).map(review=>reviewView(review,true))};
 }
 /**
  * One owner reply to a review: edits, yes or no, bound to the revision the owner saw. `protectedReview` marks the
  * signed-in web review, which shows exact values; without it the reply must come from the review's own conversation
  * and cannot approve values that were masked there.
  */
 async function formReply(owner:string,input:{reviewId?:unknown;conversationId?:unknown;revision?:unknown;text?:unknown;edits?:unknown;answer?:unknown},options:{protectedReview?:boolean}={}){
  const protectedReview=!!options.protectedReview;
  if(!Number.isSafeInteger(input.revision)||(!protectedReview&&typeof input.conversationId!=='string'))throw new BrowserFormError(400,'Reply to the current form draft.');
  const {raw,review}=await reviewRow(owner,String(input.reviewId));
  const conversationId=protectedReview?review.conversationId:input.conversationId as string,exact=protectedReview;
  const at={conversationId,revision:input.revision as number,now:clock(),protectedReview};
  return reviewed(async()=>{
   // Conversation and revision are checked before any model reads the reply.
   if(!protectedReview&&conversationId!==review.conversationId)throw new FormReviewError(403,'wrong_conversation','That form review belongs to another conversation.');
   if(at.revision!==review.revision)throw new FormReviewError(409,'stale_revision','That reply was for an older version of the draft. Check the latest one.');
   const live=await currentSchema(owner,review);
   if(live!==review.schemaHash){const stale=invalidateFormReview(review);await saveReview(owner,raw,stale.review);if(stale.invalidatedGrantId)await forms.invalidateGrant(owner,stale.invalidatedGrantId);throw new BrowserFormError(409,'The form changed since I read it. Ask me to look again.','schema_changed');}
   // Structured edits and answers come only from the signed-in web review. Free text is read by the form_revision role.
   const structuredEdits=protectedReview&&Array.isArray(input.edits)?(input.edits as {fieldId?:unknown;value?:unknown}[]).filter(edit=>typeof edit.fieldId==='string'&&typeof edit.value==='string').slice(0,30).map(edit=>({fieldId:String(edit.fieldId),value:String(edit.value)})):null;
   const reply:FormReply=structuredEdits?.length?{intent:'edit',edits:structuredEdits}:protectedReview&&(input.answer==='yes'||input.answer==='no')?{intent:input.answer==='yes'?'approve':'decline'}:typeof input.text==='string'?await (flow.interpret??interpretFormReply)(input.text,review):{intent:'unclear'};
   if(reply.intent==='unclear')return {...reviewView(review,exact),outcome:'unclear' as const};
   if(reply.intent==='edit'){
    let next=review;
    for(const edit of reply.edits)next=editFormReview({...next,revision:review.revision},{...at,fieldId:edit.fieldId,value:edit.value}).review;
    next={...next,revision:review.revision+1};
    // The stored revision moves first. From that statement on the old grant fails its claim and submit fence.
    await saveReview(owner,raw,next);if(review.grantId)await forms.invalidateGrant(owner,review.grantId);
    return {...reviewView(next,exact),outcome:'edited' as const};
   }
   const decided=decideFormReview(review,{...at,answer:reply.intent==='approve'?'yes':'no',schemaHash:live,exactView:exact});
   if(reply.intent==='decline'){await saveReview(owner,raw,decided.review);if(decided.invalidatedGrantId)await forms.invalidateGrant(owner,decided.invalidatedGrantId);return {...reviewView(decided.review,exact),outcome:'declined' as const};}
   if(review.status==='approved')throw new FormReviewError(409,'already_approved','That draft is already approved. Run it from the companion, or change something to start a new draft.');
   const fields:BrowserReviewedField[]=decided.fill.map(item=>{const field=review.fields.find(candidate=>candidate.id===item.id)!,ref=field.evidence;return {id:item.id,value:item.value,evidence:field.provenance==='private'&&ref?{kind:ref.kind,id:ref.id,revision:ref.revision,quote:ref.quote,...(ref.sourceId?{sourceId:ref.sourceId,sourceRevision:ref.sourceRevision}:{})}:{kind:'owner'}} as BrowserReviewedField;});
   if(!fields.length)throw new BrowserFormError(409,'There is nothing to fill yet. Tell me what to put in.');
   // One transaction: the review becomes approved only if it is still the record read above, and the grant exists only if it did.
   const grant=await forms.approve(owner,{inspectionId:review.inspectionId,operation:review.submission==='fixture_auto'?'browser.form.submit_owned':'browser.form.fill',fields,review:{id:review.id,revision:review.revision,previousData:raw,next:grantId=>({...decided.review,grantId})}});
   return {...reviewView({...decided.review,grantId:grant.id},exact),outcome:'approved' as const};
  });
 }
 async function ownerRequest(owner:string,request:Request,action:string){
  if(request.method==='GET'&&action==='state')return forms.state(owner);
  if(request.method==='GET'&&action==='form-reviews')return formReviews(owner,new URL(request.url).searchParams.get('id')||undefined);
  if(request.method==='GET'&&action==='observations')return {observations:await forms.observations(owner)};
  if(request.method==='GET'&&action==='availability')return {readings:await forms.availabilityReadings(owner)};
  if(request.method!=='POST')throw new BrowserFormError(405,'Use the supported browser operation.');
  const input=await body(request);
  if(action==='pairing')return forms.pairing(owner,input);
  if(action==='revoke')return forms.revoke(owner,input.deviceId);
  if(action==='form-draft')return formDraft(owner,{...input,conversationId:typeof input.conversationId==='string'&&!input.conversationId.startsWith('tg:')?input.conversationId:'web:review'},{protectedReview:true});
  if(action==='form-reply')return formReply(owner,input,{protectedReview:true});
  if(action==='approve')return forms.approve(owner,input as {inspectionId:string;operation:BrowserGrant['operation'];fields:BrowserReviewedField[]});
  if(action==='suggest'){
   const request=input as {inspectionId?:unknown;proposalId?:unknown};
   if(typeof request.inspectionId!=='string')throw new BrowserFormError(400,'Inspect a form before requesting suggestions.');
   const state=await forms.state(owner),inspection=state.inspections.find(item=>item.id===request.inspectionId);
   if(!inspection)throw new BrowserFormError(404,'Form inspection not found.');
   const proposal=typeof request.proposalId==='string'?state.proposals.find((item:{id?:unknown;inspectionId?:unknown})=>item.id===request.proposalId&&item.inspectionId===inspection.id):undefined;
   if(request.proposalId!==undefined&&!proposal)throw new BrowserFormError(409,'This proposal belongs to another form inspection.');
   // draftForm is deliberately lazy: browser endpoints do not load model code
   // until the owner explicitly requests personal-source suggestions.
   const draft=!proposal||proposal.selectedSourceIds===null?async(targetOwner:string,url:string,labels:string[])=>{
    const {draftForm}=await import('./agent');return draftForm(targetOwner,url,labels);
   }:undefined;
   return suggestBrowserFields(database,owner,{url:inspection.snapshot.url,fields:inspection.snapshot.fields,draft,proposalFields:proposal?proposal.fields:undefined});
  }
  throw new BrowserFormError(404,'Browser operation not found.');
 }
 async function deviceRequest(owner:string,request:Request,action:string){
  if(action==='connect'&&request.method==='POST')return forms.connect(owner,await body(request));
  const id=request.headers.get('x-oron-device')||'',authorization=request.headers.get('authorization')||'';
  if(!authorization.startsWith('Bearer '))throw new BrowserFormError(401,'Pair the browser companion first.');
  await forms.authenticate(owner,id,authorization.slice(7));
  if(action==='status'&&request.method==='GET')return forms.status(owner,id,new URL(request.url).searchParams.get('grantId')||undefined);
  if(request.method!=='POST')throw new BrowserFormError(405,'Use the supported browser operation.');
  const input=await body(request);
  if(action.startsWith('shop-'))return (await import('./shopping-api')).shoppingApi(database,siteOrigin,flow.shopping??{}).deviceRequest(owner,id,action,input);
  if(action==='inspect')return forms.inspect(owner,id,input.snapshot);
  if(action==='observe')return forms.observe(owner,id,input.page);
  if(action==='availability'){const reading=await forms.readAvailability(owner,id,input.page);return {id:reading.id,url:reading.url,venue:reading.venue,branch:reading.branch,date:reading.date,partySize:reading.partySize,slots:reading.slots,soldOut:reading.soldOut,blocker:reading.blocker,readAt:reading.readAt};}
  if(action==='claim')return forms.claim(owner,id,input);
  if(action==='receipt')return forms.receipt(owner,id,input);
  throw new BrowserFormError(404,'Browser operation not found.');
 }
 async function fixtureSubmit(owner:string,request:Request){
  if(request.method!=='POST')throw new BrowserFormError(405,'Use the owned form.');
  const text=await request.text();if(text.length>30000)throw new BrowserFormError(413,'This form is too large.');
  const params=new URLSearchParams(text),values:Record<string,string>={};
  const grantId=params.get('grantId')||params.get('__oron_grant')||'',receiptNonce=params.get('receiptNonce')||params.get('__oron_receipt_nonce')||'';
  for(const [key,value] of params){if(['grantId','receiptNonce','__oron_grant','__oron_receipt_nonce'].includes(key))continue;if(key in values)throw new BrowserFormError(400,'Repeated form fields are unsupported.');values[key]=value;}
  const receipt=await forms.fixtureSubmit(owner,{grantId,receiptNonce,values});
  return new Response(`<!doctype html><title>Fixture received</title><h1>Test submission received</h1><output id="receipt">${receipt.receiptId}</output>`,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}});
 }
 return {forms,ownerRequest,deviceRequest,fixtureSubmit,formDraft,formReply,formReviews};
}
