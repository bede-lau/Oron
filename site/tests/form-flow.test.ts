import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserFixtureServer} from './browser-fixture-server.mjs';
import {browserApi,type FormFlowDeps} from '../lib/oron/browser-api';
import {BrowserFormError} from '../lib/oron/browser-forms';
import type {FormDraft,FormDraftInput,FormReply} from '../lib/oron/form-terra';
const EXT='a'.repeat(32),OWNER='owner',CHAT='tg:100',LUMA='https://lu.ma/event-abc';
const rejects=(promise:Promise<unknown>,status:number,match?:RegExp|string)=>assert.rejects(promise,e=>e instanceof BrowserFormError&&e.status===status&&(!match||(typeof match==='string'?e.code===match:match.test(e.message))));
type T={after:(fn:()=>Promise<void>)=>void};
async function fixture(t:T,options:{external?:boolean;pair?:boolean;inspect?:boolean;flow?:FormFlowDeps;privateName?:boolean}={}){
 const f=await createBrowserFixtureServer();t.after(f.close);
 const seed=(id:string,kind:string,data:unknown)=>f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,OWNER,kind,JSON.stringify(data),1,1);
 seed('memory-name','memory',{content:'Alex Example is the owner'});
 let reply:FormReply={intent:'unclear'};const interpreted:string[]=[],drafted:FormDraftInput[]=[];
 const draft:FormDraft={fields:[
  {id:'name',label:'Name',required:true,class:'fillable',value:'Alex Example',status:'drafted',...(options.privateName===false?{provenance:'owner' as const,private:false}:{provenance:'private' as const,evidence:{id:'memory-name',kind:'memory' as const,revision:1,quote:'Alex Example'},private:true})},
  {id:'email',label:'Email',required:true,class:'fillable',value:'',status:'unknown',provenance:'none',private:false}
 ],unknown:['email'],exchange:{questions:0,rounds:0},models:{private:'form_private_evidence',public:'form_public_drafter'},research:null};
 const api=browserApi(f.database as D1Database,f.origin,{draft:async input=>{drafted.push(input);return structuredClone(draft);},interpret:async text=>{interpreted.push(text);return reply;},research:null,...options.flow});
 const deviceId=crypto.randomUUID();
 if(options.pair!==false){const pair=await api.forms.pairing(OWNER,{deviceId,extensionId:EXT});await api.forms.connect(OWNER,{code:pair.code,deviceId,extensionId:EXT});}
 const url=options.external?LUMA:f.origin+'/browser-fixture';
 const snapshot=(at:string,tabId=7)=>({url:at,tabId,navigationId:crypto.randomUUID(),form:{id:'fixture',action:at.startsWith(f.origin)?f.origin+'/api/browser/fixture-submit':'https://lu.ma/api/register',method:'post'},fields:[{id:'name',name:'name',label:'Name',type:'text',autocomplete:'name',visible:true,disabled:false,readOnly:false},{id:'email',name:'email',label:'Email',type:'email',autocomplete:'email',visible:true,disabled:false,readOnly:false}]});
 const first=snapshot(url),inspection=options.pair===false||options.inspect===false?null:await api.forms.inspect(OWNER,deviceId,first);
 const grant=async(id:string)=>JSON.parse((f.sqlite.prepare("SELECT data FROM records WHERE kind='browser-grant' AND id=?").get(id) as {data:string}).data);
 const grants=()=>(f.sqlite.prepare("SELECT data FROM records WHERE kind='browser-grant'").all() as {data:string}[]).map(row=>JSON.parse(row.data));
 const binding=inspection?{url:first.url,tabId:7,navigationId:first.navigationId,schemaHash:inspection.schemaHash}:null;
 const say=(next:FormReply)=>{reply=next;};
 // Telegram: an edit, then the reply addressed to the current revision.
 const tg=(reviewId:string,revision:number,text:string)=>api.formReply(OWNER,{reviewId,conversationId:CHAT,revision,text});
 const web=(reviewId:string,revision:number,input:{answer?:'yes'|'no';edits?:{fieldId:string;value:string}[]})=>api.formReply(OWNER,{reviewId,revision,...input},{protectedReview:true});
 return {...f,api,deviceId,url,snapshot,inspection,interpreted,drafted,grant,grants,say,seed,binding:binding!,tg,web};
}
const EMAIL=[{fieldId:'email',value:'alex@example.test'}];

test('the pasted address must be the exact form the paired browser last inspected',async t=>{
 const none=await fixture(t,{pair:false});await rejects(none.api.formDraft(OWNER,{url:LUMA,conversationId:CHAT}),409,'needs_pairing');
 const paired=await fixture(t,{external:true,inspect:false});
 await rejects(paired.api.formDraft(OWNER,{url:LUMA,conversationId:CHAT}),409,'needs_inspection');
 await rejects(paired.api.formDraft(OWNER,{url:LUMA,conversationId:CHAT}),409,/sign in there yourself first/);
 const f=await fixture(t,{external:true});
 for(const wrong of ['https://lu.ma/event-abd','https://lu.ma/event-abc/','https://lu.ma/event-abc?ref=x','https://evil.example/event-abc'])await rejects(f.api.formDraft(OWNER,{url:wrong,conversationId:CHAT}),409,'url_mismatch');
 for(const bad of ['http://lu.ma/event-abc','javascript:alert(1)','https://user:pw@lu.ma/event-abc','lu.ma/event-abc'])await rejects(f.api.formDraft(OWNER,{url:bad,conversationId:CHAT}),400,'invalid_url');
 await rejects(f.api.formDraft(OWNER,{inspectionId:f.inspection!.id,url:'https://lu.ma/other',conversationId:CHAT}),409,'url_mismatch');
 assert.equal(f.drafted.length,0);
 const view=await f.api.formDraft(OWNER,{url:LUMA+'#rsvp',conversationId:CHAT});
 assert.equal(view.url,LUMA);assert.equal(view.inspectionId,f.inspection!.id);assert.equal(f.drafted[0].url,LUMA);
 // The browser moves to another page: the earlier form is no longer current, so its address is refused.
 await f.api.forms.inspect(OWNER,f.deviceId,f.snapshot('https://lu.ma/other-event',8));
 await rejects(f.api.formDraft(OWNER,{url:LUMA,conversationId:CHAT}),409,/moved to a different page/);
 await rejects(f.api.formDraft('someone-else',{url:LUMA,conversationId:CHAT}),409,'needs_pairing');
});

test('a stale inspection is refused',async t=>{
 let now=Date.now();const f=await fixture(t,{external:true,flow:{now:()=>now}});
 now+=10*60_000;await rejects(f.api.formDraft(OWNER,{url:LUMA,conversationId:CHAT}),409,'stale_inspection');
});

test('evidence comes from current memories and connected GitHub and Drive documents, with their revisions; revoked sources are left out',async t=>{
 const f=await fixture(t,{external:true});
 f.seed('src-github','source',{provider:'github',title:'GitHub profile',content:'GitHub user alex-example',status:'ready',revision:4});
 f.seed('doc-drive','source-document',{sourceId:'src-drive',title:'CV.docx',content:'Alex Example works at Analytical Engines Ltd',revision:7});
 f.seed('src-drive','source',{provider:'google-drive',title:'Drive',content:'Drive folder',status:'ready',revision:2});
 f.seed('src-revoked','source',{provider:'notion',title:'Old',content:'Secret revoked fact',status:'ready',revision:1,accessStatus:'revoked'});
 f.seed('doc-revoked','source-document',{sourceId:'src-revoked',content:'Orphan of a revoked source',revision:1});
 await f.api.formDraft(OWNER,{url:LUMA,conversationId:CHAT});
 const evidence=f.drafted[0].evidence,by=Object.fromEntries(evidence.map(item=>[item.id,item]));
 assert.deepEqual(Object.keys(by).sort(),['doc-drive','memory-name','src-drive','src-github']);
 assert.deepEqual([by['doc-drive'].kind,by['doc-drive'].revision,by['doc-drive'].sourceId,by['doc-drive'].sourceRevision],['source-document',7,'src-drive',2]);
 assert.deepEqual([by['src-github'].kind,by['src-github'].revision],['source',4]);
 assert.equal(JSON.stringify(evidence).includes('revoked'),false);
});

test('a Drive-sourced value is granted with its citation and refused once the document changes',async t=>{
 const f=await fixture(t,{flow:{draft:async()=>({fields:[{id:'name',label:'Name',required:true,class:'fillable',value:'Alex Example',status:'drafted',provenance:'private',evidence:{id:'doc-drive',kind:'source-document',revision:7,quote:'Alex Example works at Analytical Engines Ltd',sourceId:'src-drive',sourceRevision:2},private:true}],unknown:[],exchange:{questions:0,rounds:0},models:{private:'p',public:'q'},research:null})}});
 f.seed('doc-drive','source-document',{sourceId:'src-drive',title:'CV.docx',content:'Alex Example works at Analytical Engines Ltd',revision:7});
 f.seed('src-drive','source',{provider:'google-drive',title:'Drive',content:'Drive folder',status:'ready',revision:2});
 const view=await f.api.formDraft(OWNER,{url:f.url,conversationId:'web:review'},{protectedReview:true});
 const approved=await f.web(view.id,1,{answer:'yes'});
 assert.deepEqual((await f.grant(approved.grantId!)).fields[0].evidence,{kind:'source-document',id:'doc-drive',revision:7,quote:'Alex Example works at Analytical Engines Ltd',sourceId:'src-drive',sourceRevision:2});
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',8) WHERE id='doc-drive'").run();
 await rejects(f.api.forms.claim(OWNER,f.deviceId,{grantId:approved.grantId!,binding:f.binding}),409);
});

test('Telegram sees masked values and cannot approve them; the signed-in web review shows exact values and can',async t=>{
 const f=await fixture(t),view=await f.api.formDraft(OWNER,{url:f.url,conversationId:CHAT});
 assert.equal(view.text.includes('Alex Example'),false);assert.equal('fields' in view,false);assert.equal(view.grantId,null);
 f.say({intent:'approve'});await rejects(f.tg(view.id,1,'yes'),409,'needs_exact_review');
 f.say({intent:'edit',edits:EMAIL});const edited=await f.tg(view.id,1,'email is alex@example.test');
 assert.deepEqual([edited.outcome,edited.revision],['edited',2]);assert.equal(edited.text.includes('Alex Example'),false);assert.match(edited.text,/alex@example\.test \(you said\)/);
 f.say({intent:'approve'});await rejects(f.tg(view.id,2,'yes'),409,'needs_exact_review');
 assert.equal(f.grants().length,0);
 const exact=(await f.api.formReviews(OWNER,view.id)).reviews[0];
 assert.equal(exact.text.includes('Alex Example'),true);assert.equal(exact.fields!.find(field=>field.id==='name')!.evidence!.quote,'Alex Example');
 await rejects(f.api.formReviews('someone-else',view.id),404);
 await rejects(f.web(view.id,1,{answer:'yes'}),409,'stale_revision');
 const approved=await f.web(view.id,2,{answer:'yes'});
 assert.equal(approved.outcome,'approved');
 const grant=await f.grant(approved.grantId!);
 assert.deepEqual([grant.operation,grant.status,grant.formReviewId,grant.formReviewRevision],['browser.form.submit_owned','approved',view.id,2]);
 assert.deepEqual(grant.fields,[{id:'email',value:'alex@example.test',evidence:{kind:'owner'}},{id:'name',value:'Alex Example',evidence:{kind:'memory',id:'memory-name',revision:1,quote:'Alex Example'}}]);
 // Companion path: the device lists the grant, claims it once, and the owned fixture returns a receipt.
 const listed=await f.api.forms.status(OWNER,f.deviceId) as {grants:{id:string}[]};assert.deepEqual(listed.grants.map(item=>item.id),[grant.id]);
 const claim=await f.api.forms.claim(OWNER,f.deviceId,{grantId:grant.id,binding:f.binding}) as {receiptNonce:string;fields:unknown[]};
 assert.deepEqual(claim.fields,[{id:'email',value:'alex@example.test'},{id:'name',value:'Alex Example'}]);
 const values={name:'Alex Example',email:'alex@example.test'};
 const receipt=await f.api.forms.fixtureSubmit(OWNER,{grantId:grant.id,receiptNonce:claim.receiptNonce,values});
 assert.equal(receipt.status,'submitted');assert.ok(receipt.receiptId);
 await rejects(f.api.forms.fixtureSubmit(OWNER,{grantId:grant.id,receiptNonce:claim.receiptNonce,values}),403);
 await rejects(f.api.forms.claim(OWNER,f.deviceId,{grantId:grant.id,binding:f.binding}),409);
});

test('replies are bound to conversation, revision and owner before any model reads them',async t=>{
 const f=await fixture(t,{privateName:false}),view=await f.api.formDraft(OWNER,{url:f.url,conversationId:CHAT});
 f.say({intent:'approve'});
 await rejects(f.tg(view.id,1,'yes'),409,/Still missing: Email/);
 f.say({intent:'edit',edits:EMAIL});await f.tg(view.id,1,'x');f.say({intent:'approve'});
 const before=f.interpreted.length;
 await rejects(f.tg(view.id,1,'yes'),409,'stale_revision');
 await rejects(f.api.formReply(OWNER,{reviewId:view.id,conversationId:'tg:999',revision:2,text:'yes'}),403,'wrong_conversation');
 await rejects(f.api.formReply('someone-else',{reviewId:view.id,conversationId:CHAT,revision:2,text:'yes'}),404);
 // Structured answers are accepted only from the signed-in web review.
 assert.equal((await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:2,answer:'yes'})).outcome,'unclear');
 assert.equal(f.interpreted.length,before);assert.equal(f.grants().length,0);
 // No private values are masked here, so a Telegram yes approves the exact text it showed.
 const approved=await f.tg(view.id,2,'yes');assert.equal(approved.outcome,'approved');
 await rejects(f.tg(view.id,2,'yes'),409,'already_approved');assert.equal(f.grants().length,1);
});

test('race: concurrent yes and yes create one grant; concurrent yes and edit never leave a usable grant for old values',async t=>{
 for(let round=0;round<8;round++){
  const f=await fixture(t),view=await f.api.formDraft(OWNER,{url:f.url,conversationId:'web:review'},{protectedReview:true});
  await f.web(view.id,1,{edits:EMAIL});
  const both=await Promise.allSettled([f.web(view.id,2,{answer:'yes'}),f.web(view.id,2,{answer:'yes'})]);
  assert.equal(both.filter(item=>item.status==='fulfilled').length,1);assert.equal(f.grants().length,1);
 }
 for(let round=0;round<8;round++){
  const f=await fixture(t),view=await f.api.formDraft(OWNER,{url:f.url,conversationId:'web:review'},{protectedReview:true});
  await f.web(view.id,1,{edits:EMAIL});
  const order=round%2?[f.web(view.id,2,{answer:'yes'}),f.web(view.id,2,{edits:[{fieldId:'email',value:'other@example.test'}]})]:[f.web(view.id,2,{edits:[{fieldId:'email',value:'other@example.test'}]}),f.web(view.id,2,{answer:'yes'})];
  const settled=await Promise.allSettled(order);
  assert.equal(settled.filter(item=>item.status==='fulfilled').length,1,'exactly one of yes and edit wins');
  const review=(await f.api.formReviews(OWNER,view.id)).reviews[0];
  for(const grant of f.grants()){
   const usable=await f.api.forms.claim(OWNER,f.deviceId,{grantId:grant.id,binding:f.binding}).then(()=>true,()=>false);
   // A grant is usable only if the stored review is approved at exactly the revision and values it was made from.
   assert.equal(usable,review.status==='approved'&&review.grantId===grant.id&&review.revision===grant.formReviewRevision);
   if(usable)assert.equal(grant.fields.find((field:{id:string})=>field.id==='email').value,'alex@example.test');
  }
  if(review.status!=='approved')assert.equal(review.revision,3);
 }
});

test('fail closed: an orphaned or outdated grant cannot be claimed or submitted, even if its row says approved',async t=>{
 const f=await fixture(t),view=await f.api.formDraft(OWNER,{url:f.url,conversationId:'web:review'},{protectedReview:true});
 await f.web(view.id,1,{edits:EMAIL});
 const approved=await f.web(view.id,2,{answer:'yes'}),grant=await f.grant(approved.grantId!);
 // An orphan: a grant row naming this review that the review never recorded.
 const orphan={...grant,id:crypto.randomUUID()};f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(orphan.id,OWNER,'browser-grant',JSON.stringify(orphan),Date.now(),Date.now());
 await rejects(f.api.forms.claim(OWNER,f.deviceId,{grantId:orphan.id,binding:f.binding}),409);
 // Edit after claim: the fill already ran with reviewed values, but the fixture submit is refused.
 const claim=await f.api.forms.claim(OWNER,f.deviceId,{grantId:grant.id,binding:f.binding}) as {receiptNonce:string};
 const edited=await f.web(view.id,2,{edits:[{fieldId:'email',value:'other@example.test'}]});
 assert.deepEqual([edited.revision,edited.grantId,edited.status],[3,null,'awaiting_owner']);
 await rejects(f.api.forms.fixtureSubmit(OWNER,{grantId:grant.id,receiptNonce:claim.receiptNonce,values:{name:'Alex Example',email:'alex@example.test'}}),409);
 assert.equal((await f.grant(grant.id)).status,'claimed');
});

test('edit or decline after approval withdraws the grant; replaying the old yes is refused',async t=>{
 const f=await fixture(t),view=await f.api.formDraft(OWNER,{url:f.url,conversationId:'web:review'},{protectedReview:true});
 await f.web(view.id,1,{edits:EMAIL});const approved=await f.web(view.id,2,{answer:'yes'});
 const edited=await f.web(view.id,2,{edits:[{fieldId:'email',value:'other@example.test'}]});
 assert.equal((await f.grant(approved.grantId!)).status,'failed');
 await rejects(f.api.forms.claim(OWNER,f.deviceId,{grantId:approved.grantId!,binding:f.binding}),409);
 await rejects(f.web(view.id,2,{answer:'yes'}),409,'stale_revision');
 const again=await f.web(view.id,edited.revision,{answer:'yes'});
 const declined=await f.web(view.id,edited.revision,{answer:'no'});
 assert.equal(declined.status,'declined');assert.equal((await f.grant(again.grantId!)).status,'failed');
 await rejects(f.web(view.id,edited.revision,{answer:'yes'}),409,/closed/);
});

test('terms boxes are never ticked and external forms get a fill grant only',async t=>{
 const terms={id:'terms',name:'terms',label:'I agree to the terms',type:'checkbox',autocomplete:'',visible:true,disabled:false,readOnly:false};
 const f=await fixture(t,{external:true,inspect:false,flow:{draft:undefined}});
 const snapshot=f.snapshot(LUMA);snapshot.fields.push(terms);
 const inspection=await f.api.forms.inspect(OWNER,f.deviceId,snapshot);
 const sent:{role:string;input:string}[]=[];
 const api=browserApi(f.database as D1Database,f.origin,{research:null,evidence:async()=>[],draft:input=>import('../lib/oron/form-terra').then(m=>m.draftFormWithTwoRoles({...input,call:async(role,body)=>{sent.push({role,input:String(body.input)});return {output:[{type:'message',content:[{type:'output_text',text:'{"answers":[],"drafts":[],"questions":[]}'}]}]};}}))});
 const view=await api.formDraft(OWNER,{url:LUMA,conversationId:'web:review'},{protectedReview:true});
 assert.equal(sent.some(item=>item.input.includes('terms')),false);
 assert.equal(view.submission,'manual_final_click');assert.match(view.text,/I agree to the terms: tick this on the page yourself, I never do/);assert.match(view.text,/fill a locked preview in your browser to check\. It can’t be sent from there, so you enter and send it yourself in a fresh tab/);
 await rejects(api.formReply(OWNER,{reviewId:view.id,revision:1,edits:[{fieldId:'terms',value:'true'}]},{protectedReview:true}),403,'consent_field');
 await api.formReply(OWNER,{reviewId:view.id,revision:1,edits:[{fieldId:'name',value:'Alex Example'},{fieldId:'email',value:'alex@example.test'}]},{protectedReview:true});
 const approved=await api.formReply(OWNER,{reviewId:view.id,revision:2,answer:'yes'},{protectedReview:true});
 const grant=await f.grant(approved.grantId!);
 assert.equal(grant.operation,'browser.form.fill');assert.deepEqual(grant.fields.map((field:{id:string})=>field.id),['email','name']);
 await rejects(api.forms.approve(OWNER,{inspectionId:inspection.id,operation:'browser.form.submit_owned',fields:[{id:'name',value:'x',evidence:{kind:'owner'}}]}),403);
});

test('schema drift closes the review and its grant; removed evidence blocks approval',async t=>{
 const f=await fixture(t),view=await f.api.formDraft(OWNER,{url:f.url,conversationId:'web:review'},{protectedReview:true});
 await f.web(view.id,1,{edits:EMAIL});
 f.sqlite.prepare("DELETE FROM records WHERE id='memory-name'").run();
 await rejects(f.web(view.id,2,{answer:'yes'}),409,/profile fact was removed/);
 assert.equal(f.grants().length,0);assert.equal((await f.api.formReviews(OWNER,view.id)).reviews[0].status,'awaiting_owner');
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.snapshot.fields[0].label','Full legal name') WHERE kind='browser-inspection'").run();
 await rejects(f.web(view.id,2,{answer:'yes'}),409,'schema_changed');
 assert.equal((await f.api.formReviews(OWNER,view.id)).reviews[0].status,'stale');
});

test('API: the signed-in owner routes draft, list, edit and approve; device routes cannot reach reviews',async t=>{
 const f=await fixture(t,{privateName:false});
 const post=(action:string,body:unknown)=>f.api.ownerRequest(OWNER,new Request(`${f.origin}/api/browser/${action}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),action) as Promise<Record<string,unknown>>;
 const get=(action:string,query='')=>f.api.ownerRequest(OWNER,new Request(`${f.origin}/api/browser/${action}${query}`),action) as Promise<{reviews:Record<string,unknown>[]}>;
 // A web caller cannot plant a draft into a Telegram conversation.
 const view=await post('form-draft',{url:f.url,conversationId:'tg:100'});
 assert.equal(Array.isArray(view.fields),true);
 await rejects(f.tg(String(view.id),1,'yes'),403,'wrong_conversation');
 assert.deepEqual((await get('form-reviews')).reviews.map(review=>review.id),[view.id]);
 const edited=await post('form-reply',{reviewId:view.id,revision:1,edits:EMAIL});assert.equal(edited.revision,2);
 const approved=await post('form-reply',{reviewId:view.id,revision:2,answer:'yes'});assert.equal(approved.outcome,'approved');
 assert.equal((await get('form-reviews','?id='+String(view.id))).reviews[0].grantId,approved.grantId);
 await rejects(post('form-draft',{url:'https://lu.ma/elsewhere'}),409,'url_mismatch');
 for(const action of ['form-draft','form-reply','form-reviews'])await assert.rejects(f.api.deviceRequest(OWNER,new Request(`${f.origin}/api/browser/device/${action}`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}),action));
 assert.equal(f.grants().length,1);
});

test('external handoff: the approved exact view carries copy-ready values; Telegram and the fixture never do',async t=>{
 const f=await fixture(t,{external:true,privateName:false}),view=await f.api.formDraft(OWNER,{url:LUMA,conversationId:'web:review'},{protectedReview:true}) as {id:string;handoff:unknown};
 assert.equal(view.handoff,null);
 await f.web(view.id,1,{edits:EMAIL});
 const approved=await f.web(view.id,2,{answer:'yes'}) as unknown as {handoff:{url:string;entries:{label:string;value:string}[];manual:string[]}};
 assert.deepEqual(approved.handoff,{url:LUMA,entries:[{fieldId:'name',label:'Name',value:'Alex Example'},{fieldId:'email',label:'Email',value:'alex@example.test'}],manual:[]});
 const owned=await fixture(t,{privateName:false}),own=await owned.api.formDraft(OWNER,{url:owned.url,conversationId:'web:review'},{protectedReview:true});
 await owned.web(own.id,1,{edits:EMAIL});assert.equal(((await owned.web(own.id,2,{answer:'yes'})) as unknown as {handoff:unknown}).handoff,null);
 const tg=await fixture(t,{external:true,privateName:false}),chat=await tg.api.formDraft(OWNER,{url:LUMA,conversationId:CHAT});
 tg.say({intent:'edit',edits:EMAIL});await tg.tg(chat.id,1,'x');tg.say({intent:'approve'});
 assert.equal('handoff' in await tg.tg(chat.id,2,'yes'),false);
});

test('public search runs only when the signed-in owner approved exactly the address shown',async t=>{
 const f=await fixture(t,{external:true});
 await f.api.formDraft(OWNER,{url:LUMA,conversationId:'web:review'},{protectedReview:true});
 await f.api.formDraft(OWNER,{url:LUMA,conversationId:'web:review',publicSearch:'https://lu.ma/'},{protectedReview:true});
 await f.api.formDraft(OWNER,{url:LUMA,conversationId:'web:review',publicSearch:true},{protectedReview:true});
 // Telegram has no consent step, so it never searches.
 await f.api.formDraft(OWNER,{url:LUMA,conversationId:CHAT,publicSearch:LUMA});
 assert.deepEqual(f.drafted.map(input=>input.publicSearchApproved),[undefined,undefined,undefined,undefined]);
 await f.api.formDraft(OWNER,{url:LUMA,conversationId:'web:review',publicSearch:LUMA},{protectedReview:true});
 assert.equal(f.drafted[4].publicSearchApproved,LUMA);
});

test('fail closed: sign-in, captcha, payment, one-time code and unreviewable required fields keep the exact review pending with no grant',async t=>{
 for(const kind of ['login','captcha','payment','otp','required_unsupported'] as const){
  const f=await fixture(t,{external:true,inspect:false,privateName:false});
  const snapshot={...f.snapshot(LUMA),blockers:[{kind,label:kind==='required_unsupported'?'Profession':''}]};
  const inspection=await f.api.forms.inspect(OWNER,f.deviceId,snapshot);
  const view=await f.api.formDraft(OWNER,{url:LUMA,conversationId:'web:review'},{protectedReview:true});
  assert.deepEqual(view.blockers,snapshot.blockers);
  assert.match(view.text,/^Form on lu\.ma, draft 1\n/);assert.match(view.text,/I can’t fill this page: .+\. Nothing was filled or sent\. Finish it on the page yourself/);assert.doesNotMatch(view.text,/Reply yes/);
  if(kind==='required_unsupported')assert.match(view.text,/requires things I can’t fill or check \(Profession\)/);
  // Edits are still kept on the pending review, but no answer can approve it, on the web or in Telegram.
  const edited=await f.web(view.id,1,{edits:EMAIL});assert.equal(edited.outcome,'edited');
  await rejects(f.web(view.id,2,{answer:'yes'}),409,'blocked');
  f.say({intent:'approve'});await rejects(f.api.formReply(OWNER,{reviewId:view.id,conversationId:'web:review',revision:2,text:'yes'}),409,'blocked');
  await rejects(f.api.forms.approve(OWNER,{inspectionId:inspection.id,operation:'browser.form.fill',fields:[{id:'name',value:'x',evidence:{kind:'owner'}}]}),409,/can’t be filled by Oron/);
  const kept=(await f.api.formReviews(OWNER,view.id)).reviews[0];
  assert.deepEqual([kept.status,kept.revision,kept.grantId,kept.handoff],['awaiting_owner',2,null,null]);
  assert.equal(kept.fields!.find(field=>field.id==='email')!.value,'alex@example.test');
  assert.equal(f.grants().length,0);
 }
});

test('a required field the page marks, such as a phone number, reaches the draft as required and blocks approval until the owner supplies it',async t=>{
 const f=await fixture(t,{external:true,inspect:false,flow:{draft:undefined,evidence:async()=>[]}});
 const snapshot=f.snapshot(LUMA);
 snapshot.fields.push({id:'phone',name:'phone',label:'Phone',type:'tel',autocomplete:'tel',visible:true,disabled:false,readOnly:false,required:true} as never,{id:'linkedin',name:'linkedin',label:'LinkedIn',type:'url',autocomplete:'',visible:true,disabled:false,readOnly:false} as never);
 await f.api.forms.inspect(OWNER,f.deviceId,snapshot);
 const api=browserApi(f.database as D1Database,f.origin,{research:null,evidence:async()=>[],draft:input=>import('../lib/oron/form-terra').then(m=>m.draftFormWithTwoRoles({...input,call:async()=>({output:[{type:'message',content:[{type:'output_text',text:'{"answers":[],"drafts":[],"questions":[]}'}]}]})}))});
 const view=await api.formDraft(OWNER,{url:LUMA,conversationId:'web:review'},{protectedReview:true});
 assert.match(view.text,/• Phone \(required\): I don’t know this/);assert.match(view.text,/• LinkedIn: I don’t know this/);
 const reply=(revision:number,input:object)=>api.formReply(OWNER,{reviewId:view.id,revision,...input},{protectedReview:true});
 await reply(1,{edits:[{fieldId:'name',value:'Alex Example'},{fieldId:'email',value:'alex@example.test'}]});
 await rejects(reply(2,{answer:'yes'}),409,'required_missing');
 assert.equal(f.grants().length,0);
 await reply(2,{edits:[{fieldId:'phone',value:'+44 20 7946 0000'}]});
 const approved=await reply(3,{answer:'yes'});
 const grant=await f.grant(approved.grantId!);
 assert.equal(grant.operation,'browser.form.fill');assert.deepEqual(grant.fields.map((field:{id:string})=>field.id),['email','name','phone']);
});

test('the required and blocker marks are part of the inspected schema, and a snapshot without them hashes as before',async()=>{
 const {schemaHash,normalizeSnapshot}=await import('../browser-companion/protocol.mjs');
 const base={url:LUMA,tabId:1,navigationId:'n',form:{id:'f',action:LUMA,method:'post'},fields:[{id:'a',name:'a',label:'A',type:'text',autocomplete:'',visible:true,disabled:false,readOnly:false}]};
 const plain=await schemaHash(base);
 assert.equal(plain,await schemaHash({...base,blockers:[],fields:[{...base.fields[0],required:false}]}));
 assert.deepEqual(Object.keys(normalizeSnapshot(base)),['url','tabId','navigationId','form','fields']);
 assert.notEqual(plain,await schemaHash({...base,fields:[{...base.fields[0],required:true}]}));
 assert.notEqual(plain,await schemaHash({...base,blockers:[{kind:'captcha',label:''}]}));
 assert.throws(()=>normalizeSnapshot({...base,blockers:[{kind:'other',label:''}]}));
 assert.throws(()=>normalizeSnapshot({...base,blockers:'login'}));
});
