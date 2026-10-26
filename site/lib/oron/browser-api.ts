import {browserForms,BrowserFormError,type BrowserReviewedField,type BrowserGrant} from './browser-forms';
import {suggestBrowserFields} from './browser-suggestions';
async function body(request:Request){const text=await request.text();if(text.length>60000)throw new BrowserFormError(413,'This form is too large.');try{return JSON.parse(text);}catch{throw new BrowserFormError(400,'Use a JSON request.');}}
export const BROWSER_FIXTURE_HTML='<!doctype html><html><head><meta charset="utf-8"><title>Oron owned form fixture</title></head><body><h1>Owned form fixture</h1><p>Synthetic test data only</p><form id="fixture" method="post" action="/api/browser/fixture-submit"><label>Name<input name="name" autocomplete="name" required></label><label>Email<input type="email" name="email" autocomplete="email" required></label><label>Message<textarea name="message"></textarea></label><button type="submit">Submit test form</button></form><output id="attempts"></output><script>window.fixtureSubmitAttempts=0;document.querySelector("form").addEventListener("submit",()=>{window.fixtureSubmitAttempts++;});</script></body></html>';
export function browserApi(database:D1Database,siteOrigin:string){
 const forms=browserForms(database,{siteOrigin});
 async function ownerRequest(owner:string,request:Request,action:string){
  if(request.method==='GET'&&action==='state')return forms.state(owner);
  if(request.method==='GET'&&action==='observations')return {observations:await forms.observations(owner)};
  if(request.method!=='POST')throw new BrowserFormError(405,'Use the supported browser operation.');
  const input=await body(request);
  if(action==='pairing')return forms.pairing(owner,input);
  if(action==='revoke')return forms.revoke(owner,input.deviceId);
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
 return {forms,ownerRequest,deviceRequest,fixtureSubmit};
}
