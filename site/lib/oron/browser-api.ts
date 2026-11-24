import {browserForms,BrowserFormError,type BrowserReviewedField,type BrowserGrant} from './browser-forms';
import {suggestBrowserFields} from './browser-suggestions';
import {FormReviewError,createFormReview,decideFormReview,draftFormWithTwoRoles,editFormReview,formReviewText,interpretFormReply,invalidateFormReview,submissionPolicy,type FormDraftInput,type FormEvidence,type FormReply,type FormReview} from './form-terra';
import {schemaHash} from '../../browser-companion/protocol.mjs';
/** Test seams for the Forms review flow; production uses the owner's saved memories and the Terra roles. */
export type FormFlowDeps={evidence?:(owner:string)=>Promise<FormEvidence[]>;draft?:(input:FormDraftInput)=>ReturnType<typeof draftFormWithTwoRoles>;interpret?:(text:string,review:FormReview)=>Promise<FormReply>;now?:()=>number};
async function body(request:Request){const text=await request.text();if(text.length>60000)throw new BrowserFormError(413,'This form is too large.');try{return JSON.parse(text);}catch{throw new BrowserFormError(400,'Use a JSON request.');}}
export const BROWSER_FIXTURE_HTML='<!doctype html><html><head><meta charset="utf-8"><title>Oron owned form fixture</title></head><body><h1>Owned form fixture</h1><p>Synthetic test data only</p><form id="fixture" method="post" action="/api/browser/fixture-submit"><label>Name<input name="name" autocomplete="name" required></label><label>Email<input type="email" name="email" autocomplete="email" required></label><label>Message<textarea name="message"></textarea></label><button type="submit">Submit test form</button></form><output id="attempts"></output><script>window.fixtureSubmitAttempts=0;document.querySelector("form").addEventListener("submit",()=>{window.fixtureSubmitAttempts++;});</script></body></html>';
export function browserApi(database:D1Database,siteOrigin:string,flow:FormFlowDeps={}){
 const forms=browserForms(database,{siteOrigin,...(flow.now?{now:flow.now}:{})});
 const clock=flow.now??Date.now;
 const reviewRow=async(owner:string,id:string)=>{const row=typeof id==='string'&&/^[a-zA-Z0-9_-]{8,120}$/.test(id)?await database.prepare("SELECT data FROM records WHERE owner=? AND kind='browser-form-review' AND id=?").bind(owner,id).first<{data:string}>():null;if(!row)throw new BrowserFormError(404,'Form review not found.');return {raw:row.data,review:JSON.parse(row.data) as FormReview};};
 // Compare-and-swap on the stored revision: two replies to the same draft cannot both apply.
 const saveReview=async(owner:string,previous:string,next:FormReview)=>{const changed=await database.prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='browser-form-review' AND id=? AND data=?").bind(JSON.stringify(next),clock(),owner,next.id,previous).run();if(!changed.meta.changes)throw new BrowserFormError(409,'That draft just changed. Check the latest one.');};
 const reviewView=(review:FormReview,mask:boolean)=>({id:review.id,revision:review.revision,status:review.status,submission:review.submission,grantId:review.grantId,text:formReviewText(review,{maskPrivate:mask})});
 const reviewed=async<T>(run:()=>Promise<T>)=>{try{return await run();}catch(error){if(error instanceof FormReviewError)throw new BrowserFormError(error.status,error.message);throw error;}};
 const currentSchema=async(owner:string,review:FormReview)=>{const inspection=(await forms.state(owner)).inspections.find(item=>item.id===review.inspectionId);return inspection?schemaHash(inspection.snapshot):'';};
 /** Draft with the two Terra roles for one inspected form, bound to the conversation that asked. */
 async function formDraft(owner:string,input:{inspectionId?:unknown;conversationId?:unknown;publicNotes?:unknown}){
  if(typeof input.inspectionId!=='string'||typeof input.conversationId!=='string'||!input.conversationId||input.conversationId.length>200)throw new BrowserFormError(400,'Inspect a form in your browser first.');
  const inspection=(await forms.state(owner)).inspections.find(item=>item.id===input.inspectionId);
  if(!inspection)throw new BrowserFormError(404,'Form inspection not found.');
  const evidence=flow.evidence?await flow.evidence(owner):await (await import('./agent')).formEvidence(owner);
  const draft=await (flow.draft??draftFormWithTwoRoles)({url:inspection.snapshot.url,controls:inspection.snapshot.fields,evidence,publicNotes:typeof input.publicNotes==='string'?input.publicNotes:undefined,revision:1});
  const review=createFormReview({id:crypto.randomUUID(),inspectionId:inspection.id,schemaHash:await schemaHash(inspection.snapshot),url:inspection.snapshot.url,conversationId:input.conversationId,draft,submission:submissionPolicy(inspection.snapshot,siteOrigin),now:clock()});
  await database.prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(review.id,owner,'browser-form-review',JSON.stringify(review),clock(),clock()).run();
  return reviewView(review,input.conversationId.startsWith('tg:'));
 }
 /** One owner reply (web or Telegram) to a review: an edit, yes or no, bound to conversation and revision. */
 async function formReply(owner:string,input:{reviewId?:unknown;conversationId?:unknown;revision?:unknown;text?:unknown}){
  if(typeof input.conversationId!=='string'||typeof input.text!=='string'||!Number.isSafeInteger(input.revision))throw new BrowserFormError(400,'Reply to the current form draft.');
  const {raw,review}=await reviewRow(owner,String(input.reviewId)),at={conversationId:input.conversationId,revision:input.revision as number,now:clock()},mask=input.conversationId.startsWith('tg:');
  return reviewed(async()=>{
   const live=await currentSchema(owner,review);
   if(live!==review.schemaHash){const stale=invalidateFormReview(review);await saveReview(owner,raw,stale.review);if(stale.invalidatedGrantId)await forms.invalidateGrant(owner,stale.invalidatedGrantId);throw new BrowserFormError(409,'The form changed since I read it. Ask me to look again.');}
   // Conversation and revision are checked before any model reads the reply.
   if(at.conversationId!==review.conversationId)throw new FormReviewError(403,'wrong_conversation','That form review belongs to another conversation.');
   if(at.revision!==review.revision)throw new FormReviewError(409,'stale_revision','That reply was for an older version of the draft. Check the latest one.');
   const reply=await (flow.interpret??interpretFormReply)(input.text as string,review);
   if(reply.intent==='unclear')return {...reviewView(review,mask),outcome:'unclear' as const};
   if(reply.intent==='edit'){
    const invalidated=review.grantId;let next=review;
    for(const edit of reply.edits)next=editFormReview({...next,revision:review.revision},{...at,fieldId:edit.fieldId,value:edit.value}).review;
    next={...next,revision:review.revision+1};
    await saveReview(owner,raw,next);if(invalidated)await forms.invalidateGrant(owner,invalidated);
    return {...reviewView(next,mask),outcome:'edited' as const};
   }
   const decided=decideFormReview(review,{...at,answer:reply.intent==='approve'?'yes':'no',schemaHash:live});
   if(reply.intent==='decline'){await saveReview(owner,raw,decided.review);if(decided.invalidatedGrantId)await forms.invalidateGrant(owner,decided.invalidatedGrantId);return {...reviewView(decided.review,mask),outcome:'declined' as const};}
   const fields:BrowserReviewedField[]=decided.fill.map(item=>{const field=review.fields.find(candidate=>candidate.id===item.id)!;return {id:item.id,value:item.value,evidence:field.provenance==='private'&&field.evidence?{kind:field.evidence.kind,id:field.evidence.id,revision:field.evidence.revision,quote:field.evidence.quote}:{kind:'owner'}};});
   if(!fields.length)throw new BrowserFormError(409,'There is nothing to fill yet. Tell me what to put in.');
   // The existing grant check re-verifies device, schema, evidence revisions and expiry; submit is fixture-only there too.
   const grant=await forms.approve(owner,{inspectionId:review.inspectionId,operation:review.submission==='fixture_auto'?'browser.form.submit_owned':'browser.form.fill',fields});
   const approved={...decided.review,grantId:grant.id};
   await saveReview(owner,raw,approved);
   return {...reviewView(approved,mask),outcome:'approved' as const};
  });
 }
 async function ownerRequest(owner:string,request:Request,action:string){
  if(request.method==='GET'&&action==='state')return forms.state(owner);
  if(request.method==='GET'&&action==='observations')return {observations:await forms.observations(owner)};
  if(request.method!=='POST')throw new BrowserFormError(405,'Use the supported browser operation.');
  const input=await body(request);
  if(action==='pairing')return forms.pairing(owner,input);
  if(action==='revoke')return forms.revoke(owner,input.deviceId);
  if(action==='form-draft')return formDraft(owner,input);
  if(action==='form-reply')return formReply(owner,input);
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
  if(action==='inspect')return forms.inspect(owner,id,input.snapshot);
  if(action==='observe')return forms.observe(owner,id,input.page);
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
 return {forms,ownerRequest,deviceRequest,fixtureSubmit,formDraft,formReply};
}
