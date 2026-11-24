import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserFixtureServer} from './browser-fixture-server.mjs';
import {browserForms,BrowserFormError,type BrowserReviewedField} from '../lib/oron/browser-forms';
import {schemaHash,fieldHash} from '../browser-companion/protocol.mjs';
import {suggestBrowserFields} from '../lib/oron/browser-suggestions';
const EXT='a'.repeat(32),OWNER='owner';
async function fixture(t: {after:(fn:()=>Promise<void>)=>void}){
 const f=await createBrowserFixtureServer();t.after(f.close);const store=browserForms(f.database as D1Database,{siteOrigin:f.origin});
 const deviceId=crypto.randomUUID(),pair=await store.pairing(OWNER,{deviceId,extensionId:EXT}),connection=await store.connect(OWNER,{code:pair.code,deviceId,extensionId:EXT});
 const snapshot={url:f.origin+'/browser-fixture',tabId:7,navigationId:crypto.randomUUID(),form:{id:'fixture',action:f.origin+'/api/browser/fixture-submit',method:'post'},fields:[{id:'name',name:'name',label:'Name',type:'text',autocomplete:'name',visible:true,disabled:false,readOnly:false},{id:'email',name:'email',label:'Email',type:'email',autocomplete:'email',visible:true,disabled:false,readOnly:false}]};
 const inspection=await store.inspect(OWNER,deviceId,snapshot),fields:BrowserReviewedField[]=[{id:'name',value:'Alex Example',evidence:{kind:'owner'}},{id:'email',value:'alex@example.test',evidence:{kind:'owner'}}];
 return {...f,store,deviceId,pair,connection,snapshot,inspection,fields,binding:{url:snapshot.url,tabId:7,navigationId:snapshot.navigationId,schemaHash:inspection.schemaHash}};
}
const rejects=(promise:Promise<unknown>,status:number)=>assert.rejects(promise,e=>e instanceof BrowserFormError&&e.status===status);
async function grantStatus(f:Awaited<ReturnType<typeof fixture>>,id:string){const value=await f.store.status(OWNER,f.deviceId,id);assert.ok('status' in value);return value;}
test('shared schema and field map hashes are deterministic; pairing is owner/device/extension-bound and one-use',async t=>{
 const f=await fixture(t);assert.equal(f.inspection.schemaHash,await schemaHash(f.snapshot));assert.equal(await fieldHash(f.fields),await fieldHash([...f.fields].reverse()));
 await f.store.authenticate(OWNER,f.deviceId,f.connection.token);
 await rejects(f.store.authenticate(OWNER,f.deviceId,'wrong-token'),403);
 await rejects(f.store.connect(OWNER,{code:f.pair.code,deviceId:f.deviceId,extensionId:EXT}),403);
 await rejects(f.store.connect('other',{code:f.pair.code,deviceId:f.deviceId,extensionId:EXT}),403);
});
test('one-use fill claim and read-back receipt; concurrent/replayed claims never repeat a write',async t=>{
 const f=await fixture(t),g=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.fill',fields:f.fields});
 const attempts=await Promise.allSettled([f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding}),f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding})]);
 assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);
 const receipt=await f.store.receipt(OWNER,f.deviceId,{grantId:g.id,status:'filled',fieldHash:g.fieldHash});assert.equal(receipt.status,'filled');assert.ok(receipt.receiptId);
 await rejects(f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding}),409);
 assert.equal((await grantStatus(f,g.id)).receiptId,receipt.receiptId);
});
for(const change of ['navigationId','schemaHash','tabId','url'] as const)test(`changed ${change} is refused before claim`,async t=>{
 const f=await fixture(t),g=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.fill',fields:f.fields});
 await rejects(f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:{...f.binding,[change]:change==='tabId'?8:'changed'}}),409);
 assert.equal((await grantStatus(f,g.id)).status,'approved');
});
test('private revision or revoked device invalidates pending approval',async t=>{
 const f=await fixture(t),g=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.fill',fields:f.fields});
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('privacy','owner','privacy-revision',JSON.stringify({revision:9}),1,1);
 await rejects(f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding}),409);
 await f.store.revoke(OWNER,f.deviceId);await rejects(f.store.authenticate(OWNER,f.deviceId,f.connection.token),403);
});
test('field provenance is checked again before values leave the server',async t=>{
 const f=await fixture(t);f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('memory-name','owner','memory',JSON.stringify({content:'Alex Example is the owner'}),1,1);
 const fields:BrowserReviewedField[]=[{id:'name',value:'Alex Example',evidence:{kind:'memory',id:'memory-name',revision:1,quote:'Alex Example is the owner'}}];
 const g=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.fill',fields});
 f.sqlite.prepare('UPDATE records SET updated_at=2 WHERE id=?').run('memory-name');
 await rejects(f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding}),409);
 await rejects(f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.fill',fields:[{...fields[0],value:'Invented Person'}]}),409);
});
for(const kind of ['source-document','document','wiki-page'] as const)test(`suggested ${kind} proof survives approval and claim, and changed revisions invalidate it`,async t=>{
 const f=await fixture(t);
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('profile-source',OWNER,'source',JSON.stringify({content:'',status:'ready',revision:9}),1,1);
 const data=kind==='wiki-page'?{content:'Name: Alex Example',version:3}:{content:'Name: Alex Example',sourceId:'profile-source',parentRevision:9};
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('profile-fact',OWNER,kind,JSON.stringify(data),15,15);
 const suggested=await suggestBrowserFields(f.database as D1Database,OWNER,{url:f.snapshot.url,fields:[{id:'name',label:'Name',name:'name'}],draft:async()=>({fields:[{label:'Name',value:'Alex Example'}]})});
 assert.equal(suggested.fields[0].evidence?.kind,kind);
 const proof=suggested.fields[0].evidence;assert.ok(proof);
 const values:BrowserReviewedField[]=[{id:'name',value:'Alex Example',evidence:proof}];
 const first=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.fill',fields:values});
 const claimed=await f.store.claim(OWNER,f.deviceId,{grantId:first.id,binding:f.binding});assert.deepEqual(claimed.fields,[{id:'name',value:'Alex Example'}]);
 const next=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.fill',fields:values});
 const changed={...data,...(kind==='wiki-page'?{version:4}:{parentRevision:10})};
 f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(changed),'profile-fact');
 await rejects(f.store.claim(OWNER,f.deviceId,{grantId:next.id,binding:f.binding}),409);
});
test('unknown fill outcome remains consumed and only read-only reconciliation is available',async t=>{
 const f=await fixture(t),g=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.fill',fields:f.fields});
 await f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding});await f.store.receipt(OWNER,f.deviceId,{grantId:g.id,status:'unknown',fieldHash:g.fieldHash});
 await rejects(f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding}),409);assert.equal((await grantStatus(f,g.id)).status,'unknown');
});
test('owned submit is distinct: exact body/nonce makes one durable receipt; external destinations cannot submit',async t=>{
 const f=await fixture(t),g=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.submit_owned',fields:f.fields});
 const claim=await f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding});assert.ok(claim.receiptNonce);
 await rejects(f.store.fixtureSubmit(OWNER,{grantId:g.id,receiptNonce:'wrong',values:{name:'Alex Example',email:'alex@example.test'}}),403);
 await rejects(f.store.fixtureSubmit(OWNER,{grantId:g.id,receiptNonce:claim.receiptNonce!,values:{name:'Changed',email:'alex@example.test'}}),409);
 const receipt=await f.store.fixtureSubmit(OWNER,{grantId:g.id,receiptNonce:claim.receiptNonce!,values:{name:'Alex Example',email:'alex@example.test'}});assert.equal(receipt.status,'submitted');assert.ok(receipt.receiptId);
 await rejects(f.store.fixtureSubmit(OWNER,{grantId:g.id,receiptNonce:claim.receiptNonce!,values:{name:'Alex Example',email:'alex@example.test'}}),403);
 const external=await f.store.inspect(OWNER,f.deviceId,{...f.snapshot,url:'https://forms.example.test/apply',form:{...f.snapshot.form,action:'https://forms.example.test/send'}});
 await rejects(f.store.approve(OWNER,{inspectionId:external.id,operation:'browser.form.submit_owned',fields:f.fields}),403);
 assert.equal((await f.store.approve(OWNER,{inspectionId:external.id,operation:'browser.form.fill',fields:f.fields})).operation,'browser.form.fill');
});
for(const unsafe of [{type:'password'},{visible:false},{disabled:true},{readOnly:true},{type:'file'},{autocomplete:'one-time-code'},{name:'credit_card'}])test(`unsafe DOM property refused ${JSON.stringify(unsafe)}`,async t=>{
 const f=await fixture(t);await rejects(f.store.inspect(OWNER,f.deviceId,{...f.snapshot,fields:[{...f.snapshot.fields[0],...unsafe}]}),400);
});

test('the owned endpoint resolves a pre-navigation unknown receipt exactly once with the original nonce and reviewed values',async t=>{
 const f=await fixture(t),g=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.submit_owned',fields:f.fields});
 const claim=await f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding});
 await f.store.receipt(OWNER,f.deviceId,{grantId:g.id,status:'unknown',fieldHash:g.fieldHash,detail:'Owned fixture submission released; navigation outcome is unknown.'});
 await rejects(f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding}),409);
 const values={name:'Alex Example',email:'alex@example.test'};
 await rejects(f.store.fixtureSubmit(OWNER,{grantId:g.id,receiptNonce:'wrong',values}),403);
 await rejects(f.store.fixtureSubmit(OWNER,{grantId:g.id,receiptNonce:claim.receiptNonce!,values:{...values,name:'Unreviewed'}}),409);
 const submit=()=>fetch(f.origin+'/api/browser/fixture-submit',{method:'POST',body:new URLSearchParams({grantId:g.id,receiptNonce:claim.receiptNonce!,...values})});
 const response=await submit();assert.equal(response.status,200);assert.match(await response.text(),/Test submission received/);
 const receipt=await grantStatus(f,g.id);assert.equal(receipt.status,'submitted');assert.ok(receipt.receiptId);assert.equal(f.stats.submissions,1);
 assert.equal((await submit()).status,403);assert.equal(f.stats.submissions,1);
 assert.equal((await grantStatus(f,g.id)).receiptId,receipt.receiptId);
});
test('device HTTP endpoints require paired token; owner pairing endpoint has no unauthenticated test bypass',async t=>{
 const f=await fixture(t);
 const denied=await fetch(f.origin+'/api/browser/state');assert.equal(denied.status,401);
 const device=await fetch(f.origin+'/api/browser/device/status');assert.equal(device.status,401);
 const ok=await fetch(f.origin+'/api/browser/device/status',{headers:{Authorization:'Bearer '+f.connection.token,'X-Oron-Device':f.deviceId}});assert.equal(ok.status,200);assert.deepEqual((await ok.json() as {grants:unknown[]}).grants,[]);
});
test('composed profile proposals read protected facts, bind one parent/child and cannot reuse another task receipt',async t=>{
 const f=await fixture(t),at=Date.now();
 const seed=(id:string,kind:string,data:unknown)=>f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,OWNER,kind,JSON.stringify(data),at,at);
 seed('parent-compose','composition-parent',{privacyRevision:0,cancelled:false,status:'awaiting_approval',selectedSourceIds:null});
 seed('private-fact-child','composition-child',{parentId:'parent-compose',status:'succeeded',lane:'vault',documents:[{id:'vault-profile',content:'Name: Alex Example\nEmail: alex@example.test',provider:'vault'}],sourceRevisions:[]});
 const proposal=await f.store.propose(OWNER,{compositionParentId:'parent-compose',childId:'browser-child',scope:f.snapshot.url,idempotencyKey:'one',scopedEvidence:[{childId:'private-fact-child'}]});
 assert.equal(proposal.fields.length,2);assert.ok(proposal.fields.every(v=>v.evidence.kind==='composition-child'));assert.equal(proposal.selectedSourceIds,null);
 const g=await f.store.approve(OWNER,{inspectionId:proposal.inspectionId,proposalId:proposal.id,operation:'browser.form.fill',fields:proposal.fields});
 await f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding});await f.store.receipt(OWNER,f.deviceId,{grantId:g.id,status:'filled',fieldHash:g.fieldHash});
 assert.equal((await f.store.compositionReceipt(OWNER,{parentId:'parent-compose',childId:'browser-child',grantId:g.id})).status,'filled');
 await rejects(f.store.compositionReceipt(OWNER,{parentId:'other-parent',childId:'browser-child',grantId:g.id}),403);
});
test('partial private composition proposes only successful selected substep documents and fences only their source',async t=>{
 const f=await fixture(t),at=Date.now(),seed=(id:string,kind:string,data:unknown)=>f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,OWNER,kind,JSON.stringify(data),at,at);
 seed('partial-parent','composition-parent',{privacyRevision:0,cancelled:false,status:'awaiting_approval',selectedSourceIds:null});
 seed('drive-source','source',{status:'ready',accessStatus:'available',revision:1});seed('unrelated-source','source',{status:'ready',accessStatus:'available',revision:1});
 seed('partial-private','composition-child',{parentId:'partial-parent',status:'partial',lane:'private_reads',substeps:[{lane:'gmail',status:'failed'},{lane:'drive',status:'succeeded'},{lane:'notion',status:'succeeded'}],documents:[{id:'failed-gmail',sourceId:null,provider:'gmail',content:'Name: Mallory\nEmail: mallory@example.test'},{id:'drive-profile',sourceId:'drive-source',provider:'drive',content:'Name: Alex Example\nEmail: alex@example.test'},{id:'unrelated-notion',sourceId:'unrelated-source',provider:'notion',content:'Notes unrelated to the form'}],sourceRevisions:[{id:'drive-source',revision:1},{id:'unrelated-source',revision:1}]});
 const proposal=await f.store.propose(OWNER,{compositionParentId:'partial-parent',childId:'browser-partial',scope:f.snapshot.url,idempotencyKey:'drive-only',scopedEvidence:[{childId:'partial-private',providers:['drive']}]});
 assert.equal(proposal.fields.length,2);assert.ok(proposal.fields.every(field=>field.evidence.kind==='composition-child'&&field.evidence.documentId==='drive-profile'&&field.evidence.sourceId==='drive-source'));
 const unbound=structuredClone(proposal.fields);for(const field of unbound)if(field.evidence.kind!=='owner'){delete field.evidence.sourceId;delete field.evidence.sourceRevision;}
 await rejects(f.store.approve(OWNER,{inspectionId:proposal.inspectionId,proposalId:proposal.id,operation:'browser.form.fill',fields:unbound}),409);
 const failed=await f.store.propose(OWNER,{compositionParentId:'partial-parent',childId:'browser-gmail',scope:f.snapshot.url,idempotencyKey:'gmail-only',scopedEvidence:[{childId:'partial-private',providers:['gmail']}]});assert.equal(failed.fields.length,0,'failed Gmail documents are never proposed');
 const first=await f.store.approve(OWNER,{inspectionId:proposal.inspectionId,proposalId:proposal.id,operation:'browser.form.fill',fields:proposal.fields});
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='unrelated-source'").run();
 await f.store.claim(OWNER,f.deviceId,{grantId:first.id,binding:f.binding});
 const second=await f.store.approve(OWNER,{inspectionId:proposal.inspectionId,proposalId:proposal.id,operation:'browser.form.fill',fields:proposal.fields});
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='drive-source'").run();
 await rejects(f.store.claim(OWNER,f.deviceId,{grantId:second.id,binding:f.binding}),409);
});
test('source-document field proof is invalidated by parent source revocation',async t=>{
 const f=await fixture(t);
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('profile-source',OWNER,'source',JSON.stringify({status:'ready',accessStatus:'available',revision:1}),1,1);
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('profile-document',OWNER,'source-document',JSON.stringify({sourceId:'profile-source',content:'Name: Alex Example'}),1,1);
 const fields:BrowserReviewedField[]=[{id:'name',value:'Alex Example',evidence:{kind:'source-document',id:'profile-document',revision:1,quote:'Name: Alex Example'}}];
 const g=await f.store.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.fill',fields});
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='profile-source'").run();
 await rejects(f.store.claim(OWNER,f.deviceId,{grantId:g.id,binding:f.binding}),409);
});

test('read-only table times: only a paired device can post a reading; it is bounded, owner-scoped and dropped when the device is revoked',async t=>{
 const f=await fixture(t),headers={Authorization:'Bearer '+f.connection.token,'X-Oron-Device':f.deviceId,'Content-Type':'application/json'};
 const page={url:'https://blueheron.example/book?invite=PRIVATE-CODE#frag',venue:'Blue Heron',branch:'Sheffield',date:'2026-12-04',partySize:'4',slots:['7:30 pm','20:15','x'.repeat(5000)],blocker:null,extra:'ignored'};
 const denied=await fetch(f.origin+'/api/browser/device/availability',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({page})});assert.equal(denied.status,401);
 const insecure=await fetch(f.origin+'/api/browser/device/availability',{method:'POST',headers,body:JSON.stringify({page:{...page,url:'http://blueheron.example/book'}})});assert.equal(insecure.status,400);
 const ok=await fetch(f.origin+'/api/browser/device/availability',{method:'POST',headers,body:JSON.stringify({page})});assert.equal(ok.status,200);
 const reading=await ok.json() as {url:string;date:string;partySize:number;slots:string[]};
 assert.equal(reading.url,'https://blueheron.example/book');assert.equal(reading.date,'2026-12-04');assert.equal(reading.partySize,4);assert.deepEqual(reading.slots,['19:30','20:15']);
 const stored=await f.store.availabilityReadings(OWNER,'https://blueheron.example');
 assert.equal(stored.length,1);assert.equal(JSON.stringify(stored).includes('PRIVATE-CODE'),false);assert.equal(JSON.stringify(stored).includes('ignored'),false);
 assert.deepEqual(await f.store.availabilityReadings(OWNER,'https://other.example'),[]);
 assert.deepEqual(await f.store.availabilityReadings('someone-else'),[]);
 assert.equal(await f.store.hasPairedDevice(OWNER),true);
 await f.store.revoke(OWNER,f.deviceId);
 assert.deepEqual(await f.store.availabilityReadings(OWNER),[],'a reading from a revoked browser is not evidence');assert.equal(await f.store.hasPairedDevice(OWNER),false);
});

test('a terms, consent or marketing checkbox can never be approved for fill, whatever value the owner chose',async t=>{
 const f=await fixture(t);
 for(const [name,label] of [['terms','I agree to the terms'],['newsletter','Subscribe to our newsletter'],['waiver','Liability waiver']]){
  const snapshot={...f.snapshot,navigationId:crypto.randomUUID(),fields:[...f.snapshot.fields,{id:'box',name,label,type:'checkbox',autocomplete:'',visible:true,disabled:false,readOnly:false}]};
  const inspection=await f.store.inspect(OWNER,f.deviceId,snapshot);
  for(const value of ['true','false'])await rejects(f.store.approve(OWNER,{inspectionId:inspection.id,operation:'browser.form.fill',fields:[{id:'box',value,evidence:{kind:'owner'}}]}),403);
 }
 const plain={...f.snapshot,navigationId:crypto.randomUUID(),fields:[...f.snapshot.fields,{id:'box',name:'vegetarian',label:'Vegetarian meal',type:'checkbox',autocomplete:'',visible:true,disabled:false,readOnly:false}]};
 const inspection=await f.store.inspect(OWNER,f.deviceId,plain);
 const grant=await f.store.approve(OWNER,{inspectionId:inspection.id,operation:'browser.form.fill',fields:[{id:'box',value:'true',evidence:{kind:'owner'}}]});
 assert.equal(grant.status,'approved');
});
