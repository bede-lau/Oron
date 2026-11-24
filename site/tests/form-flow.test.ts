import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserFixtureServer} from './browser-fixture-server.mjs';
import {browserApi} from '../lib/oron/browser-api';
import {BrowserFormError} from '../lib/oron/browser-forms';
import type {FormDraft,FormReply} from '../lib/oron/form-terra';
const EXT='a'.repeat(32),OWNER='owner',CHAT='tg:100';
const rejects=(promise:Promise<unknown>,status:number,message?:RegExp)=>assert.rejects(promise,e=>e instanceof BrowserFormError&&e.status===status&&(!message||message.test(e.message)));
async function fixture(t:{after:(fn:()=>Promise<void>)=>void},options:{external?:boolean}={}){
 const f=await createBrowserFixtureServer();t.after(f.close);
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('memory-name',OWNER,'memory',JSON.stringify({content:'Alex Example is the owner'}),1,1);
 let reply:FormReply={intent:'unclear'};const interpreted:string[]=[];
 const draft:FormDraft={fields:[
  {id:'name',label:'Name',required:true,class:'fillable',value:'Alex Example',status:'drafted',provenance:'private',evidence:{id:'memory-name',kind:'memory',revision:1,quote:'Alex Example'},private:true},
  {id:'email',label:'Email',required:true,class:'fillable',value:'',status:'unknown',provenance:'none',private:false}
 ],unknown:['email'],exchange:{questions:0,rounds:0},models:{private:'form_private_evidence',public:'form_public_drafter'}};
 const api=browserApi(f.database as D1Database,f.origin,{evidence:async()=>[],draft:async()=>structuredClone(draft),interpret:async text=>{interpreted.push(text);return reply;}});
 const deviceId=crypto.randomUUID(),pair=await api.forms.pairing(OWNER,{deviceId,extensionId:EXT});await api.forms.connect(OWNER,{code:pair.code,deviceId,extensionId:EXT});
 const base=options.external?'https://lu.ma/event-abc':f.origin+'/browser-fixture';
 const snapshot={url:base,tabId:7,navigationId:crypto.randomUUID(),form:{id:'fixture',action:options.external?'https://lu.ma/api/register':f.origin+'/api/browser/fixture-submit',method:'post'},fields:[{id:'name',name:'name',label:'Name',type:'text',autocomplete:'name',visible:true,disabled:false,readOnly:false},{id:'email',name:'email',label:'Email',type:'email',autocomplete:'email',visible:true,disabled:false,readOnly:false}]};
 const inspection=await api.forms.inspect(OWNER,deviceId,snapshot);
 const grant=async(id:string)=>JSON.parse((f.sqlite.prepare("SELECT data FROM records WHERE kind='browser-grant' AND id=?").get(id) as {data:string}).data);
 return {...f,api,deviceId,snapshot,inspection,interpreted,grant,say:(next:FormReply)=>{reply=next;},binding:{url:snapshot.url,tabId:7,navigationId:snapshot.navigationId,schemaHash:inspection.schemaHash}};
}

test('draft is reviewed in Telegram with masked private values; nothing is approved before yes',async t=>{
 const f=await fixture(t),view=await f.api.formDraft(OWNER,{inspectionId:f.inspection.id,conversationId:CHAT});
 assert.equal(view.revision,1);assert.equal(view.status,'awaiting_owner');assert.equal(view.grantId,null);
 assert.equal(view.text.includes('Alex Example'),false);assert.match(view.text,/Email \(required\): I don’t know this/);
 assert.equal((f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='browser-grant'").get() as {n:number}).n,0);
 const web=await f.api.formDraft(OWNER,{inspectionId:f.inspection.id,conversationId:'web:conv-1'});assert.equal(web.text.includes('Alex Example'),true);
 await rejects(f.api.formDraft(OWNER,{inspectionId:'missing-inspection',conversationId:CHAT}),404);
});

test('yes with a required unknown is refused; an edit makes revision 2; yes then grants exactly the reviewed fields',async t=>{
 const f=await fixture(t),view=await f.api.formDraft(OWNER,{inspectionId:f.inspection.id,conversationId:CHAT});
 f.say({intent:'approve'});
 await rejects(f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:1,text:'yes'}),409,/Still missing: Email/);
 f.say({intent:'edit',edits:[{fieldId:'email',value:'alex@example.test'}]});
 const edited=await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:1,text:'email is alex@example.test'});
 assert.deepEqual([edited.outcome,edited.revision,edited.grantId],['edited',2,null]);assert.match(edited.text,/Email \(required\): alex@example\.test \(you said\)/);
 f.say({intent:'approve'});
 // A yes aimed at the old revision, or from another chat, is refused before any model reads it.
 const before=f.interpreted.length;
 await rejects(f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:1,text:'yes'}),409,/older version/);
 await rejects(f.api.formReply(OWNER,{reviewId:view.id,conversationId:'tg:999',revision:2,text:'yes'}),403);
 await rejects(f.api.formReply('someone-else',{reviewId:view.id,conversationId:CHAT,revision:2,text:'yes'}),404);
 assert.equal(f.interpreted.length,before);
 const approved=await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:2,text:'yes'});
 assert.equal(approved.outcome,'approved');assert.ok(approved.grantId);
 const grant=await f.grant(approved.grantId!);
 assert.equal(grant.operation,'browser.form.submit_owned');assert.equal(grant.status,'approved');
 assert.deepEqual(grant.fields,[{id:'email',value:'alex@example.test',evidence:{kind:'owner'}},{id:'name',value:'Alex Example',evidence:{kind:'memory',id:'memory-name',revision:1,quote:'Alex Example'}}]);
 // Guarded fill and the controlled submission receipt run through the existing one-use grant path.
 const claim=await f.api.forms.claim(OWNER,f.deviceId,{grantId:grant.id,binding:f.binding});
 const receipt=await f.api.forms.fixtureSubmit(OWNER,{grantId:grant.id,receiptNonce:(claim as {receiptNonce:string}).receiptNonce,values:{name:'Alex Example',email:'alex@example.test'}});
 assert.equal(receipt.status,'submitted');assert.ok(receipt.receiptId);
 await rejects(f.api.forms.fixtureSubmit(OWNER,{grantId:grant.id,receiptNonce:(claim as {receiptNonce:string}).receiptNonce,values:{name:'Alex Example',email:'alex@example.test'}}),403);
});

test('an edit after approval withdraws the grant so the old values can never be filled',async t=>{
 const f=await fixture(t),view=await f.api.formDraft(OWNER,{inspectionId:f.inspection.id,conversationId:CHAT});
 f.say({intent:'edit',edits:[{fieldId:'email',value:'alex@example.test'}]});await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:1,text:'x'});
 f.say({intent:'approve'});const approved=await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:2,text:'yes'});
 f.say({intent:'edit',edits:[{fieldId:'email',value:'other@example.test'}]});
 const edited=await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:2,text:'actually use other@example.test'});
 assert.deepEqual([edited.revision,edited.grantId,edited.status],[3,null,'awaiting_owner']);
 assert.equal((await f.grant(approved.grantId!)).status,'failed');
 await rejects(f.api.forms.claim(OWNER,f.deviceId,{grantId:approved.grantId!,binding:f.binding}),409);
});

test('an arbitrary external form gets a fill grant only: the final click stays with the owner',async t=>{
 const f=await fixture(t,{external:true}),view=await f.api.formDraft(OWNER,{inspectionId:f.inspection.id,conversationId:CHAT});
 assert.equal(view.submission,'manual_final_click');assert.match(view.text,/You press the final button yourself/);
 f.say({intent:'edit',edits:[{fieldId:'email',value:'alex@example.test'}]});await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:1,text:'x'});
 f.say({intent:'approve'});const approved=await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:2,text:'yes'});
 assert.equal((await f.grant(approved.grantId!)).operation,'browser.form.fill');
 await rejects(f.api.forms.approve(OWNER,{inspectionId:f.inspection.id,operation:'browser.form.submit_owned',fields:[{id:'name',value:'x',evidence:{kind:'owner'}}]}),403);
});

test('no closes the review; removed evidence blocks approval; an unclear reply changes nothing',async t=>{
 const f=await fixture(t),view=await f.api.formDraft(OWNER,{inspectionId:f.inspection.id,conversationId:CHAT});
 f.say({intent:'unclear'});const unclear=await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:1,text:'hmm'});
 assert.deepEqual([unclear.outcome,unclear.revision],['unclear',1]);
 f.say({intent:'edit',edits:[{fieldId:'email',value:'alex@example.test'}]});await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:1,text:'x'});
 f.sqlite.prepare("DELETE FROM records WHERE id='memory-name'").run();
 f.say({intent:'approve'});
 await rejects(f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:2,text:'yes'}),409,/profile fact was removed/);
 assert.equal((f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='browser-grant'").get() as {n:number}).n,0);
 f.say({intent:'decline'});const declined=await f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:2,text:'no'});
 assert.deepEqual([declined.outcome,declined.status],['declined','declined']);
 f.say({intent:'approve'});await rejects(f.api.formReply(OWNER,{reviewId:view.id,conversationId:CHAT,revision:2,text:'yes'}),409,/closed/);
});
