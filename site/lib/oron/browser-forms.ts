import {assertOperation} from './integration-operations';
import {sourceContextGuard} from './source-context-guard';
import {forgottenContextGuard} from './private-context-guard';
import {canonicalJson,sha256,normalizeSnapshot,normalizeFieldMap,fieldHash,CONSENT_CONTROL,type FormSnapshot} from '../../browser-companion/protocol.mjs';

export class BrowserFormError extends Error {readonly status:number;readonly code?:string;constructor(status:number,message:string,code?:string){super(message);this.status=status;this.code=code;this.name='BrowserFormError';}}
type Row={id:string;data:string;created_at:number;updated_at:number};
export type BrowserEvidence={kind:'owner'}|{kind:'source'|'document'|'source-document'|'memory'|'wiki-page'|'composition-child';id:string;revision:number;quote:string;sourceId?:string;sourceRevision?:number;/** Required for composition proof: one verified document, never an aggregate child body. */documentId?:string};
export type BrowserReviewedField={id:string;value:string;evidence:BrowserEvidence};
export type BrowserProposal={id:string;reviewId:string;inspectionId:string;compositionParentId:string;childId:string;idempotencyKey:string;scope:string;selectedSourceIds?:string[]|null;fields:BrowserReviewedField[];status:string};
export type BrowserBinding={url:string;tabId:number;navigationId:string;schemaHash:string};
type Device={id:string;label:string;extensionId:string;tokenHash:string;generation:string;revoked:boolean};
type Inspection={id:string;deviceId:string;generation:string;snapshot:FormSnapshot;schemaHash:string;privacyRevision:number;createdAt:number};
export type BrowserGrant={/** Set when a Forms review authorized this grant. The grant is usable only while that review is approved at this revision and names this grant. */formReviewId?:string;formReviewRevision?:number;id:string;deviceId:string;generation:string;inspectionId:string;proposalId?:string;compositionParentId?:string;compositionChildId?:string;operation:'browser.form.fill'|'browser.form.submit_owned';binding:BrowserBinding;schemaHash:string;fieldHash:string;fields:BrowserReviewedField[];privacyRevision:number;expiresAt:number;status:'approved'|'claimed'|'filled'|'submitted'|'failed'|'unknown';receiptNonceHash?:string;receiptId?:string;detail?:string;createdAt:number};
const validId=(id:unknown):id is string=>typeof id==='string'&&/^[a-zA-Z0-9_-]{8,120}$/.test(id);
function fail(status:number,message:string):never{throw new BrowserFormError(status,message);}
function equal(a:string,b:string){if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
const secret=()=>Array.from(crypto.getRandomValues(new Uint8Array(24)),x=>x.toString(16).padStart(2,'0')).join('');
export function browserForms(database:D1Database,options:{siteOrigin:string;now?:()=>number}){
 const site=new URL(options.siteOrigin).origin,now=options.now??Date.now;
 async function row(owner:string,kind:string,id:string){return database.prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,kind,id).first<Row>();}
 async function load<T>(owner:string,kind:string,id:string):Promise<T|null>{const r=await row(owner,kind,id);return r?JSON.parse(r.data) as T:null;}
 async function insert(owner:string,kind:string,id:string,data:unknown){const at=now();await database.prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),at,at).run();}
 async function privacy(owner:string){const r=await database.prepare("SELECT json_extract(data,'$.revision') AS revision FROM records WHERE owner=? AND kind='privacy-revision' LIMIT 1").bind(owner).first<{revision:number}>();return Number(r?.revision)||0;}
 async function device(owner:string,id:string){const d=await load<Device>(owner,'browser-device',id);if(!d||d.revoked)fail(403,'This browser is not paired.');return d;}
 async function pairing(owner:string,input:{deviceId:string;extensionId:string;label?:string}){
  if(!validId(input.deviceId)||!/^[a-p]{32}$/.test(input.extensionId))fail(400,'Copy the device and extension IDs from the companion.');
  const code=secret(),id='pair-'+await sha256(code),expiresAt=now()+5*60_000;
  await insert(owner,'browser-pairing',id,{deviceId:input.deviceId,extensionId:input.extensionId,label:String(input.label||'Browser companion').slice(0,80),expiresAt,used:false});
  return {code,expiresAt};
 }
 async function connect(owner:string,input:{code:string;deviceId:string;extensionId:string}){
  if(typeof input.code!=='string'||input.code.length>100)fail(403,'Pairing code is invalid or expired.');
  const id='pair-'+await sha256(input.code),old=await row(owner,'browser-pairing',id);
  const p=old?JSON.parse(old.data):null;
  if(!p||p.used||p.expiresAt<=now()||p.deviceId!==input.deviceId||p.extensionId!==input.extensionId)fail(403,'Pairing code is invalid or expired.');
  const existing=await load<Device>(owner,'browser-device',input.deviceId);if(existing&&!existing.revoked)fail(409,'Revoke this browser before pairing it again.');
  const token=secret(),d:Device={id:input.deviceId,label:p.label,extensionId:p.extensionId,tokenHash:await sha256(token),generation:crypto.randomUUID(),revoked:false};
  // A one-use pairing capability is consumed atomically before any token is returned.
  const claimed=await database.prepare("UPDATE records SET data=json_set(data,'$.used',1),updated_at=? WHERE owner=? AND kind='browser-pairing' AND id=? AND data=? AND json_extract(data,'$.expiresAt')>?").bind(now(),owner,id,old!.data,now()).run();
  if(!claimed.meta.changes)fail(409,'Pairing code was already used.');
  await database.prepare("INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,'browser-device',?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind='browser-device'").bind(d.id,owner,JSON.stringify(d),now(),now()).run();
  return {token,deviceId:d.id,generation:d.generation};
 }
 async function authenticate(owner:string,deviceId:string,token:string){if(!validId(deviceId)||typeof token!=='string'||token.length>200)fail(403,'Pair this browser first.');const d=await device(owner,deviceId);if(!equal(d.tokenHash,await sha256(token)))fail(403,'Pair this browser first.');return d;}
 async function revoke(owner:string,id:string){await database.prepare("UPDATE records SET data=json_set(data,'$.revoked',json('true')),updated_at=? WHERE owner=? AND kind='browser-device' AND id=?").bind(now(),owner,id).run();return {revoked:true};}
 async function inspect(owner:string,deviceId:string,raw:unknown){
  const d=await device(owner,deviceId);let snapshot:FormSnapshot;try{snapshot=normalizeSnapshot(raw);}catch(e){return fail(400,e instanceof Error?e.message:'Unsupported form.');}
  const url=new URL(snapshot.url);if(url.protocol!=='https:'&&!(url.origin===site&&url.pathname==='/browser-fixture'))fail(400,'HTTP is supported only for the owned local fixture.');
  const id=crypto.randomUUID(),hash=await sha256(snapshot),inspection:Inspection={id,deviceId,generation:d.generation,snapshot,schemaHash:hash,privacyRevision:await privacy(owner),createdAt:now()};
  await insert(owner,'browser-inspection',id,inspection);return inspection;
 }
 /** Read-only page observation (B8): what the companion saw, never what it may fill. Bounded, https-only, no proposal or grant derives from it. */
 async function observe(owner:string,deviceId:string,raw:unknown){
  const d=await device(owner,deviceId);
  const input=raw&&typeof raw==='object'?raw as Record<string,unknown>:null;
  if(!input||typeof input.url!=='string'||input.url.length>2048)fail(400,'Send the page URL to observe.');
  let url:URL;try{url=new URL(input.url as string);}catch{return fail(400,'The page URL is invalid.');}
  if(url.protocol!=='https:'&&!(url.origin===site&&url.pathname==='/browser-fixture'))fail(400,'HTTP is supported only for the owned local fixture.');
  url.hash='';url.username='';url.password='';url.search='';
  const title=typeof input.title==='string'?input.title.replace(/\s+/g,' ').trim().slice(0,200):'';
  const headings=Array.isArray(input.headings)?(input.headings as unknown[]).filter((h):h is string=>typeof h==='string').map(h=>h.replace(/\s+/g,' ').trim().slice(0,160)).filter(Boolean).slice(0,12):[];
  const fieldCount=Number.isInteger(input.fieldCount)&&(input.fieldCount as number)>=0?Math.min(input.fieldCount as number,500):0;
  const formCount=Number.isInteger(input.formCount)&&(input.formCount as number)>=0?Math.min(input.formCount as number,50):0;
  const id=crypto.randomUUID(),observation={id,deviceId,generation:d.generation,url:url.toString(),origin:url.origin,title,headings,fieldCount,formCount,readOnly:true as const,observedAt:now()};
  await insert(owner,'browser-observation',id,observation);
  // Keep the last 50 observations per owner; older ones are not evidence for anything.
  await database.prepare("DELETE FROM records WHERE owner=? AND kind='browser-observation' AND id NOT IN (SELECT id FROM records WHERE owner=? AND kind='browser-observation' ORDER BY created_at DESC,rowid DESC LIMIT 50)").bind(owner,owner).run();
  try{const {emitEvent}=await import('./events');await emitEvent(owner,{type:'browser.observation.recorded',key:id});}catch{/* telemetry never blocks */}
  return observation;
 }
 /**
  * Read-only table times from a venue page in the paired browser. Stores only the bounded reading: the page address
  * without query or fragment, the branch, day and party size the page had selected, and the times it listed.
  */
 async function readAvailability(owner:string,deviceId:string,raw:unknown){
  const d=await device(owner,deviceId);
  const {normalizeAvailabilityPage}=await import('./dining'),page=normalizeAvailabilityPage(raw);
  if(!page)fail(400,'Table times can only be read from a secure venue page.');
  const id=crypto.randomUUID(),reading={id,deviceId,generation:d.generation,...page!,readOnly:true as const,readAt:now()};
  await insert(owner,'dining-availability',id,reading);
  await database.prepare("DELETE FROM records WHERE owner=? AND kind='dining-availability' AND id NOT IN (SELECT id FROM records WHERE owner=? AND kind='dining-availability' ORDER BY created_at DESC,rowid DESC LIMIT 20)").bind(owner,owner).run();
  return reading;
 }
 /** Newest readings from browsers that are still paired at the generation that took them. */
 async function availabilityReadings(owner:string,origin?:string){
  const rows=(await database.prepare("SELECT data FROM records WHERE owner=? AND kind='dining-availability' ORDER BY created_at DESC,rowid DESC LIMIT 20").bind(owner).all<{data:string}>()).results||[];
  const out:(import('./dining').AvailabilityEvidence&{generation:string})[]=[];
  for(const row of rows){
   const reading=JSON.parse(row.data) as import('./dining').AvailabilityEvidence&{generation:string};
   if(origin&&reading.origin!==origin)continue;
   const d=await load<Device>(owner,'browser-device',reading.deviceId);
   if(d&&!d.revoked&&d.generation===reading.generation)out.push(reading);
  }
  return out;
 }
 async function hasPairedDevice(owner:string){
  const rows=(await database.prepare("SELECT data FROM records WHERE owner=? AND kind='browser-device' ORDER BY created_at DESC LIMIT 20").bind(owner).all<{data:string}>()).results||[];
  return rows.some(row=>{return !(JSON.parse(row.data) as Device).revoked;});
 }
 async function observations(owner:string,limit=20){
  const rows=(await database.prepare("SELECT data FROM records WHERE owner=? AND kind='browser-observation' ORDER BY created_at DESC,rowid DESC LIMIT ?").bind(owner,Math.min(limit,50)).all<{data:string}>()).results||[];
  return rows.map(row=>JSON.parse(row.data) as {id:string;deviceId:string;url:string;origin:string;title:string;headings:string[];fieldCount:number;formCount:number;readOnly:true;observedAt:number});
 }
 async function evidence(owner:string,fields:BrowserReviewedField[]){
  for(const field of fields){
   const ref=field.evidence;if(!ref||typeof ref!=='object')fail(400,'Each field needs owner-confirmed or sourced provenance.');
   if(ref.kind==='owner')continue;
   if(!['source','source-document','document','memory','wiki-page','composition-child'].includes(ref.kind)||!validId(ref.id)||!Number.isFinite(ref.revision)||typeof ref.quote!=='string')fail(400,'Field evidence is invalid.');
   const r=await row(owner,ref.kind,ref.id);if(!r)fail(409,'A profile fact was removed. Review again.');
   const data=JSON.parse(r!.data),revision=Number(data.revision??data.parentRevision??data.version??data.syncedAt??r!.updated_at);
   if(revision!==ref.revision||['revoked','denied','disconnected','forgotten'].includes(data.accessStatus)||data.expiresAt&&data.expiresAt<=now())fail(409,'A profile fact changed. Review again.');
   if(ref.kind==='composition-child'){
    const parent=await load<{cancelled:boolean;status:string;privacyRevision:number}>(owner,'composition-parent',data.parentId);
    if(!parent||parent.cancelled||['cancelled','stale','failed'].includes(parent.status)||parent.privacyRevision!==await privacy(owner)||!['succeeded','partial'].includes(data.status)||typeof ref.documentId!=='string')fail(409,'The joined fact is no longer current.');
    const document=Array.isArray(data.documents)?data.documents.find((item:{id?:unknown})=>item?.id===ref.documentId):null;
    if(!document||typeof document.content!=='string'||(data.status==='partial'&&(!Array.isArray(data.substeps)||!data.substeps.some((step:{lane?:unknown;status?:unknown})=>step.lane===document.provider&&step.status==='succeeded'))))fail(409,'The joined fact is no longer current.');
    if(typeof document.sourceId==='string'&&(ref.sourceId!==document.sourceId||!Number.isFinite(ref.sourceRevision)))fail(409,'The exact joined source proof is required.');
    if(ref.sourceId!==undefined){if(document.sourceId!==ref.sourceId)fail(409,'The joined source changed.');const sourceRef=Array.isArray(data.sourceRevisions)?data.sourceRevisions.find((item:{id?:unknown})=>item.id===ref.sourceId):null;if(!sourceRef||String(sourceRef.revision)!==String(ref.sourceRevision))fail(409,'The joined source changed.');const sr=await row(owner,'source',ref.sourceId);if(!sr)fail(409,'A joined source was removed.');const source=JSON.parse(sr.data);if(!['ready','stale'].includes(source.status)||['revoked','denied','disconnected','forgotten'].includes(source.accessStatus)||String(source.revision??source.syncedAt??sr.updated_at)!==String(ref.sourceRevision)||source.expiresAt&&source.expiresAt<=now())fail(409,'A joined source changed.');}
   }
   const compositionDocument=ref.kind==='composition-child'&&Array.isArray(data.documents)?data.documents.find((item:{id?:unknown})=>item?.id===ref.documentId):null;
   const text=[data.content,data.text,data.value,data.title,data.summary,...(compositionDocument?[compositionDocument.content]:[])].filter(v=>typeof v==='string').join('\n').replace(/\s+/g,' ');
   const quote=ref.quote.replace(/\s+/g,' ').trim();
   if(!quote||!text.includes(quote)||!quote.includes(field.value))fail(409,'The field value is not supported by its cited fact.');
   if(ref.kind==='source-document'||ref.kind==='document'){
    if(typeof data.sourceId!=='string')fail(409,'The field document has no connected source.');
    const source=await row(owner,'source',data.sourceId);if(!source)fail(409,'The field source was removed.');
    const parent=JSON.parse(source.data),parentRevision=Number(parent.revision??parent.syncedAt??source.updated_at);
    if(!['ready','stale'].includes(parent.status)||['revoked','denied','disconnected','forgotten'].includes(parent.accessStatus)||parent.expiresAt&&parent.expiresAt<=now()||ref.sourceId&&ref.sourceId!==data.sourceId||ref.sourceRevision!==undefined&&ref.sourceRevision!==parentRevision)fail(409,'The field source changed or was disconnected.');
    ref.sourceId=data.sourceId;ref.sourceRevision=parentRevision;
   }
  }
 }
 const refs=(g:BrowserGrant)=>g.fields.flatMap(f=>f.evidence.kind==='owner'?[]:[{kind:f.evidence.kind,id:f.evidence.id},...(f.evidence.sourceId?[{kind:'source',id:f.evidence.sourceId}]:[])]);
 function guards(owner:string,g:BrowserGrant){const source=sourceContextGuard(owner,refs(g).filter(ref=>ref.kind!=='composition-child'),now()),forgotten=forgottenContextGuard(owner,refs(g));return {sql:`AND COALESCE((SELECT json_extract(pr.data,'$.revision') FROM records pr WHERE pr.owner=? AND pr.kind='privacy-revision' LIMIT 1),0)=? AND (?='' OR EXISTS (SELECT 1 FROM records cp WHERE cp.owner=? AND cp.kind='composition-parent' AND cp.id=? AND NOT json_extract(cp.data,'$.cancelled') AND json_extract(cp.data,'$.status') NOT IN ('cancelled','stale','failed') AND json_extract(cp.data,'$.privacyRevision')=?)) AND NOT EXISTS (SELECT 1 FROM json_each(?) f LEFT JOIN records e ON e.owner=? AND e.kind=json_extract(f.value,'$.evidence.kind') AND e.id=json_extract(f.value,'$.evidence.id') LEFT JOIN records p ON p.owner=e.owner AND p.kind='source' AND p.id=json_extract(f.value,'$.evidence.sourceId') WHERE json_extract(f.value,'$.evidence.kind')<>'owner' AND (e.id IS NULL OR COALESCE(json_extract(e.data,'$.revision'),json_extract(e.data,'$.parentRevision'),json_extract(e.data,'$.version'),json_extract(e.data,'$.syncedAt'),e.updated_at)<>json_extract(f.value,'$.evidence.revision') OR (json_extract(f.value,'$.evidence.sourceId') IS NOT NULL AND (p.id IS NULL OR COALESCE(json_extract(p.data,'$.revision'),json_extract(p.data,'$.syncedAt'),p.updated_at)<>json_extract(f.value,'$.evidence.sourceRevision'))))) ${source.sql} ${forgotten.sql}`,bindings:[owner,g.privacyRevision,g.compositionParentId||'',owner,g.compositionParentId||'',g.privacyRevision,JSON.stringify(g.fields),owner,...source.bindings,...forgotten.bindings]};}
 function owned(snapshot:FormSnapshot){const u=new URL(snapshot.url);return u.origin===site&&u.pathname==='/browser-fixture'&&!u.search&&snapshot.form.action===new URL('/api/browser/fixture-submit',site).href&&snapshot.form.method==='post';}
 /**
  * A grant made from a Forms review is fenced by that review in the same SQL statement that claims or submits it:
  * an edit, a decline, a newer revision or a lost approval race leaves it unusable.
  */
 function reviewGuard(owner:string,g:BrowserGrant){
  if(!g.formReviewId)return {sql:'',bindings:[] as unknown[]};
  return {sql:"AND EXISTS (SELECT 1 FROM records fr WHERE fr.owner=? AND fr.kind='browser-form-review' AND fr.id=? AND json_extract(fr.data,'$.status')='approved' AND json_extract(fr.data,'$.revision')=? AND json_extract(fr.data,'$.grantId')=?)",bindings:[owner,g.formReviewId,g.formReviewRevision??-1,g.id] as unknown[]};
 }
 async function approve(owner:string,input:{inspectionId:string;operation:BrowserGrant['operation'];fields:BrowserReviewedField[];proposalId?:string;
  /** Forms review approval: `next(grantId)` is the approved review to store. The review compare-and-swap and the grant insert run in one transaction. */
  review?:{id:string;revision:number;previousData:string;next:(grantId:string)=>unknown}}){
  if(!['browser.form.fill','browser.form.submit_owned'].includes(input.operation))fail(400,'Choose fill or owned-fixture submit.');
  const inspection=await load<Inspection>(owner,'browser-inspection',input.inspectionId);if(!inspection||inspection.createdAt+10*60_000<=now())fail(409,'Inspect this form again.');
  const d=await device(owner,inspection!.deviceId);if(d.generation!==inspection!.generation||inspection!.privacyRevision!==await privacy(owner))fail(409,'The browser or private context changed. Inspect again.');
  // Fail closed: a page that showed a sign-in, captcha, payment, one-time code or a required control Oron cannot review gets no grant at all.
  if(inspection!.snapshot.blockers?.length)fail(409,`This page can’t be filled by Oron (${[...new Set(inspection!.snapshot.blockers.map(blocker=>blocker.kind==='required_unsupported'?'a required field Oron can’t fill':blocker.kind==='otp'?'a one-time code':blocker.kind))].join(', ')}). Finish it on the page yourself.`);
  if(input.operation==='browser.form.submit_owned'&&!owned(inspection!.snapshot))fail(403,'Automatic submission is limited to the owned fixture.');
  let values:{id:string;value:string}[];try{values=normalizeFieldMap(input.fields);}catch(e){return fail(400,e instanceof Error?e.message:'Invalid fields.');}
  const fields=values.map(value=>{const control=inspection!.snapshot.fields.find(f=>f.id===value.id),original=input.fields.find(f=>f.id===value.id);if(!control||!original)fail(400,'The field map differs from the inspected form.');if(control.manual)fail(403,'Oron never sets a menu choice. Choose it on the page yourself.');if(control.type==='select'&&!control.options.some(o=>o.value===value.value))fail(400,'Choose an inspected select option.');if(control.type==='checkbox'&&CONSENT_CONTROL.test(`${control.name} ${control.label}`))fail(403,'Oron never ticks terms, consent or marketing boxes. Tick it on the page yourself.');if(control.type==='checkbox'&&!['true','false'].includes(value.value))fail(400,'Checkbox values must be true or false.');return {...value,evidence:original.evidence};});
  await evidence(owner,fields);
  const proposal=input.proposalId?await load<{inspectionId:string;compositionParentId:string;childId:string}>(owner,'browser-proposal',input.proposalId):null;
  if(input.proposalId&&(!proposal||proposal.inspectionId!==inspection.id))fail(409,'This review belongs to another form inspection.');
  if(proposal){const parent=await load<{cancelled:boolean;status:string;privacyRevision:number}>(owner,'composition-parent',proposal.compositionParentId);if(!parent||parent.cancelled||['cancelled','stale','failed'].includes(parent.status)||parent.privacyRevision!==inspection.privacyRevision)fail(409,'The parent task changed. Prepare a fresh review.');}
  const g:BrowserGrant={...(input.review?{formReviewId:input.review.id,formReviewRevision:input.review.revision}:{}),id:crypto.randomUUID(),deviceId:d.id,generation:d.generation,inspectionId:inspection!.id,...(proposal?{proposalId:input.proposalId,compositionParentId:proposal.compositionParentId,compositionChildId:proposal.childId}:{}),operation:input.operation,binding:{url:inspection!.snapshot.url,tabId:inspection!.snapshot.tabId,navigationId:inspection!.snapshot.navigationId,schemaHash:inspection!.schemaHash},schemaHash:inspection!.schemaHash,fieldHash:await fieldHash(fields),fields,privacyRevision:inspection!.privacyRevision,expiresAt:now()+5*60_000,status:'approved',createdAt:now()};
  assertOperation(g.operation,{kind:'write',approval:g.operation==='browser.form.fill'?'owner_review':'owner_review_owned_fixture',executor:'browser.companion'});
  if(!input.review){await insert(owner,'browser-grant',g.id,g);return g;}
  // Atomic: the review moves to approved only if nothing changed it, and the grant row is written only if that happened.
  const at=now(),guard=reviewGuard(owner,g);
  const results=await database.batch([
   database.prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='browser-form-review' AND id=? AND data=?").bind(JSON.stringify(input.review.next(g.id)),at,owner,input.review.id,input.review.previousData),
   database.prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE 1=1 ${guard.sql}`).bind(g.id,owner,'browser-grant',JSON.stringify(g),at,at,...guard.bindings)
  ]);
  if(!results[0]?.meta.changes||!results[1]?.meta.changes)fail(409,'That draft just changed. Check the latest one.');
  return g;
 }
 async function live(owner:string,g:BrowserGrant){const d=await device(owner,g.deviceId);if(d.generation!==g.generation||g.expiresAt<=now()||g.privacyRevision!==await privacy(owner))fail(409,'Approval expired or its private context changed. Review again.');if(g.compositionParentId){const p=await load<{cancelled:boolean;status:string;privacyRevision:number}>(owner,'composition-parent',g.compositionParentId);if(!p||p.cancelled||['cancelled','stale','failed'].includes(p.status)||p.privacyRevision!==g.privacyRevision)fail(409,'The parent task was cancelled or changed.');}await evidence(owner,g.fields);return d;}
 async function claim(owner:string,deviceId:string,input:{grantId:string;binding:BrowserBinding}){
  const old=await row(owner,'browser-grant',input.grantId);if(!old)fail(404,'Approval not found.');const g=JSON.parse(old!.data) as BrowserGrant;
  if(g.deviceId!==deviceId||g.status!=='approved')fail(409,'This one-use approval cannot run again. Check its receipt.');
  if(canonicalJson(g.binding)!==canonicalJson(input.binding))fail(409,'The tab, navigation or form changed. Inspect and review again.');
  await live(owner,g);assertOperation(g.operation,{kind:'write',executor:'browser.companion',approval:g.operation==='browser.form.fill'?'owner_review':'owner_review_owned_fixture'});
  const receiptNonce=g.operation==='browser.form.submit_owned'?secret():undefined;
  const next={...g,status:'claimed' as const,...(receiptNonce?{receiptNonceHash:await sha256(receiptNonce)}:{})},guard=guards(owner,g),fence=reviewGuard(owner,g);
  const changed=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='browser-grant' AND id=? AND data=? AND COALESCE((SELECT json_extract(data,'$.revision') FROM records WHERE owner=? AND kind='privacy-revision' LIMIT 1),0)=? AND EXISTS (SELECT 1 FROM records d WHERE d.owner=? AND d.kind='browser-device' AND d.id=? AND json_extract(d.data,'$.generation')=? AND NOT json_extract(d.data,'$.revoked')) ${guard.sql} ${fence.sql}`).bind(JSON.stringify(next),now(),owner,g.id,old!.data,owner,g.privacyRevision,owner,g.deviceId,g.generation,...guard.bindings,...fence.bindings).run();
  if(!changed.meta.changes)fail(409,'Approval was consumed, revoked, edited, or its evidence changed.');
  return {...metadata(next),fields:g.fields.map(({id,value})=>({id,value})),...(receiptNonce?{receiptNonce}:{})};
 }
 function metadata(g:BrowserGrant){return {id:g.id,operation:g.operation,binding:g.binding,schemaHash:g.schemaHash,fieldHash:g.fieldHash,expiresAt:g.expiresAt,status:g.status,receiptId:g.receiptId,detail:g.detail,proposalId:g.proposalId,compositionParentId:g.compositionParentId,compositionChildId:g.compositionChildId};}
 async function receipt(owner:string,deviceId:string,input:{grantId:string;status:'filled'|'failed'|'unknown';fieldHash:string;detail?:string}){
  if(!['filled','failed','unknown'].includes(input.status))fail(400,'Invalid receipt status.');
  const old=await row(owner,'browser-grant',input.grantId);if(!old)fail(404,'Approval not found.');const g=JSON.parse(old!.data) as BrowserGrant;
  if(g.deviceId!==deviceId)fail(403,'This approval belongs to another browser.');await device(owner,deviceId);
  if(['filled','submitted','failed'].includes(g.status))return metadata(g);
  if(g.status!=='claimed'&&g.status!=='unknown')fail(409,'Approval was not claimed.');
  if(input.fieldHash!==g.fieldHash)fail(409,'Read-back differs from the reviewed values.');
  if(input.status==='filled'&&g.operation!=='browser.form.fill')fail(409,'Submission needs a fixture-verified receipt.');
  const next={...g,status:input.status,receiptId:input.status==='filled'?crypto.randomUUID():undefined,detail:String(input.detail||'').slice(0,200)};
  const changed=await database.prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='browser-grant' AND id=? AND data=?").bind(JSON.stringify(next),now(),owner,g.id,old!.data).run();
  if(!changed.meta.changes)fail(409,'Receipt changed concurrently. Reconcile without rerunning.');return metadata(next);
 }
 async function status(owner:string,deviceId:string,grantId?:string){await device(owner,deviceId);if(grantId){const g=await load<BrowserGrant>(owner,'browser-grant',grantId);if(!g||g.deviceId!==deviceId)fail(404,'Approval not found.');return metadata(g!);}const result=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='browser-grant' AND json_extract(data,'$.deviceId')=? ORDER BY created_at DESC LIMIT 10").bind(owner,deviceId).all<Row>();return {grants:result.results.map(r=>JSON.parse(r.data) as BrowserGrant).filter(g=>g.status!=='approved'||g.expiresAt>now()).map(metadata)};}
 async function state(owner:string){const ds=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='browser-device' ORDER BY created_at DESC LIMIT 20").bind(owner).all<Row>();const ins=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='browser-inspection' ORDER BY created_at DESC LIMIT 10").bind(owner).all<Row>();const gs=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='browser-grant' ORDER BY created_at DESC LIMIT 20").bind(owner).all<Row>();const ps=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='browser-proposal' ORDER BY created_at DESC LIMIT 10").bind(owner).all<Row>();const proposals=await Promise.all(ps.results.map(async r=>{const proposal=JSON.parse(r.data) as BrowserProposal;try{await evidence(owner,proposal.fields||[]);return proposal;}catch{return {...proposal,fields:[],status:'invalidated'};}}));return {proposals,devices:ds.results.map(r=>{const d=JSON.parse(r.data) as Device;return{id:d.id,label:d.label,revoked:d.revoked,extensionId:d.extensionId};}),inspections:ins.results.map(r=>JSON.parse(r.data) as Inspection),grants:gs.results.map(r=>metadata(JSON.parse(r.data)))};}
 async function propose(owner:string,input:{compositionParentId:string;childId:string;scope:string;idempotencyKey:string;fields?:BrowserReviewedField[];selectedSourceIds?:string[]|null;scopedEvidence?:Array<{childId:string;providers?:string[]}>;publicEvidence?:Array<{childId:string}>}){
  const id='browser-proposal-'+await sha256({owner,parent:input.compositionParentId,child:input.childId,key:input.idempotencyKey});
  const existing=await load<BrowserProposal>(owner,'browser-proposal',id);if(existing)return {...existing,fields:existing.fields||[]};
  const available=(await state(owner)).inspections.filter(i=>i.createdAt+10*60_000>now());
  const target=/https?:\/\/[^\s<>"']+/.exec(input.scope)?.[0];const matching=target?available.filter(i=>i.snapshot.url===target):available;
  if(matching.length!==1)fail(409,'Inspect the requested form in the companion before preparing its fields.');
  const inspection=matching[0];await device(owner,inspection.deviceId);
  const parent=await load<{selectedSourceIds?:string[]|null;cancelled:boolean;privacyRevision:number}>(owner,'composition-parent',input.compositionParentId);
  if(!parent||parent.cancelled||parent.privacyRevision!==await privacy(owner))fail(409,'The parent task changed before preparing the form.');
  const fields:BrowserReviewedField[]=[...(input.fields||[])];
  if(!fields.length&&input.scopedEvidence?.length){
   const facts:Array<{id:string;revision:number;documentId:string;sourceId?:string;sourceRevision?:number;content:string}>=[];
   for(const ref of input.scopedEvidence.slice(0,8)){
    const r=await row(owner,'composition-child',ref.childId);if(!r)continue;const child=JSON.parse(r.data);
    if(child.parentId!==input.compositionParentId||!['succeeded','partial'].includes(child.status)||child.lane==='public_research'||!Array.isArray(child.documents))continue;
    const selected=parent.selectedSourceIds??input.selectedSourceIds;
    const documents=child.documents.filter((d:{id?:unknown;sourceId?:string;provider?:string;content?:unknown})=>typeof d.id==='string'&&typeof d.content==='string'&&(!Array.isArray(selected)||typeof d.sourceId==='string'&&selected.includes(d.sourceId))&&(!ref.providers||typeof d.provider==='string'&&ref.providers.includes(d.provider))&&(child.status!=='partial'||Array.isArray(child.substeps)&&child.substeps.some((step:{lane?:unknown;status?:unknown})=>step.lane===d.provider&&step.status==='succeeded')));
    for(const document of documents){const sourceRef=typeof document.sourceId==='string'&&Array.isArray(child.sourceRevisions)?child.sourceRevisions.find((item:{id?:unknown})=>item.id===document.sourceId):undefined;facts.push({id:r.id,revision:r.updated_at,documentId:document.id,sourceId:document.sourceId,sourceRevision:sourceRef?.revision,content:document.content.slice(0,30000)});}
   }
   for(const control of inspection.snapshot.fields){
    const key=(control.label||control.name).replace(/[^a-z]/gi,'').toLowerCase(),aliases:Record<string,string[]>={name:['name','full name'],fullname:['full name','name'],email:['email','email address'],emailaddress:['email address','email'],phone:['phone','phone number'],company:['company','organization'],city:['city'],address:['address'],message:['message'],firstname:['first name'],lastname:['last name']};
    const names=aliases[key];if(!names)continue;
    const found:Array<{value:string;quote:string;fact:typeof facts[number]}>=[];
    for(const fact of facts)for(const line of fact.content.split(/\r?\n/)){const m=new RegExp(`^\\s*(?:[-*]\\s*)?(?:\\*\\*)?(?:${names.join('|')})(?:\\*\\*)?\\s*:\\s*(?:\\*\\*)?(.{1,1000})$`,'i').exec(line);if(m&&m[1].trim())found.push({value:m[1].trim(),quote:line.trim(),fact});}
    if(new Set(found.map(f=>f.value)).size!==1)continue;const f=found[0];
    if(f)fields.push({id:control.id,value:f.value,evidence:{kind:'composition-child',id:f.fact.id,revision:f.fact.revision,documentId:f.fact.documentId,quote:f.quote,...(f.fact.sourceId?{sourceId:f.fact.sourceId,sourceRevision:f.fact.sourceRevision}: {})}});
   }
  }
  // Public facts have a separate, explicit join and cannot supply identity fields.
  // They may suggest a message/description for owner review, retaining its child citation lineage.
  if(input.publicEvidence?.length){
   const target=inspection.snapshot.fields.find(f=>/^(?:message|description|research summary)$/i.test((f.label||f.name).trim())&&!fields.some(v=>v.id===f.id));
   if(target){
    const candidates:Array<{id:string;revision:number;text:string;documentId:string}>=[];
    for(const ref of input.publicEvidence.slice(0,2)){const r=await row(owner,'composition-child',ref.childId);if(!r)continue;const child=JSON.parse(r.data);if(child.parentId!==input.compositionParentId||child.status!=='succeeded'||child.lane!=='public_research'||!Array.isArray(child.documents))continue;const docs=child.documents.filter((d:{id?:unknown;content?:unknown})=>typeof d.id==='string'&&typeof d.content==='string'&&d.content.length>0);if(docs.length===1)candidates.push({id:r.id,revision:r.updated_at,documentId:docs[0].id,text:docs[0].content.slice(0,600)});}
    if(candidates.length===1){const c=candidates[0];fields.push({id:target.id,value:c.text,evidence:{kind:'composition-child',id:c.id,revision:c.revision,documentId:c.documentId,quote:c.text}});}
   }
  }
  if(fields.length)await evidence(owner,fields);
  const proposal={id,reviewId:id,inspectionId:inspection.id,compositionParentId:input.compositionParentId,childId:input.childId,idempotencyKey:input.idempotencyKey,scope:input.scope.slice(0,600),selectedSourceIds:parent.selectedSourceIds!==undefined?parent.selectedSourceIds:input.selectedSourceIds,fields,status:'pending_review'};
  try{await insert(owner,'browser-proposal',id,proposal);}catch{const raced=await load<typeof proposal>(owner,'browser-proposal',id);if(raced)return raced;throw new BrowserFormError(409,'The form proposal changed.');}return proposal;
 }
 async function compositionReceipt(owner:string,input:{parentId:string;childId:string;grantId:string}){
  const g=await load<BrowserGrant>(owner,'browser-grant',input.grantId);if(!g)fail(404,'Approval not found.');
  if(g.compositionParentId!==input.parentId||g.compositionChildId!==input.childId||!g.proposalId)fail(403,'This approval is not bound to this parent step.');
  const proposals=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='browser-proposal' AND json_extract(data,'$.compositionParentId')=? AND json_extract(data,'$.childId')=? AND json_extract(data,'$.inspectionId')=?").bind(owner,input.parentId,input.childId,g.inspectionId).all<Row>();
  if(!proposals.results.length)fail(403,'This form approval belongs to another parent step.');
  const parent=await load<{cancelled:boolean;status:string;privacyRevision:number}>(owner,'composition-parent',input.parentId);
  if(!parent||parent.cancelled||['cancelled','stale','failed'].includes(parent.status)||parent.privacyRevision!==await privacy(owner))fail(409,'The parent task changed before its browser receipt could join.');
  await evidence(owner,g.fields);
  const revisions:Array<{id:string;revision:number|string}>=[];
  for(const field of g.fields){const proof=field.evidence;if(proof.kind==='owner')continue;if(proof.kind==='source')revisions.push({id:proof.id,revision:proof.revision});if(proof.sourceId&&proof.sourceRevision!==undefined)revisions.push({id:proof.sourceId,revision:proof.sourceRevision});}
  return {...metadata(g),sourceRevisions:[...new Map(revisions.map(ref=>[ref.id,ref])).values()]};
 }
 async function fixtureSubmit(owner:string,input:{grantId:string;receiptNonce:string;values:Record<string,string>}){
  const old=await row(owner,'browser-grant',input.grantId);if(!old)fail(404,'Approval not found.');const g=JSON.parse(old!.data) as BrowserGrant;
  const inspection=await load<Inspection>(owner,'browser-inspection',g.inspectionId);
  // The companion records uncertainty immediately before navigation. Only
  // the owned endpoint's exact nonce + field readback may resolve it; this
  // never permits another device claim or an automatic submission retry.
  if(g.operation!=='browser.form.submit_owned'||!inspection||!owned(inspection.snapshot)||!['claimed','unknown'].includes(g.status)||!g.receiptNonceHash||!equal(g.receiptNonceHash,await sha256(String(input.receiptNonce))))fail(403,'No current owned-fixture submission approval.');
  await live(owner,g);
  const values=g.fields.map(f=>{const control=inspection.snapshot.fields.find(c=>c.id===f.id);if(!control?.name||input.values[control.name]!==f.value)fail(409,'Submitted fields differ from the reviewed values.');return{id:f.id,value:input.values[control.name]};});
  const allowed=new Set(g.fields.map(f=>inspection.snapshot.fields.find(c=>c.id===f.id)!.name));if(Object.entries(input.values).some(([k,v])=>v&&!allowed.has(k)))fail(409,'The form contains unreviewed values.');
  if(await fieldHash(values)!==g.fieldHash)fail(409,'Submitted values changed.');
  const next={...g,status:'submitted' as const,receiptId:crypto.randomUUID()},guard=guards(owner,g),fence=reviewGuard(owner,g);
  const changed=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='browser-grant' AND id=? AND data=? ${guard.sql} ${fence.sql}`).bind(JSON.stringify(next),now(),owner,g.id,old!.data,...guard.bindings,...fence.bindings).run();
  if(!changed.meta.changes)fail(409,'Submission already received, or the review or its evidence changed.');return metadata(next);
 }
 /** Drops an approval the owner has since edited or declined. Only a not-yet-claimed grant can be withdrawn. */
 async function invalidateGrant(owner:string,grantId:string){
  const changed=await database.prepare("UPDATE records SET data=json_set(data,'$.status','failed','$.detail','Review changed before fill.'),updated_at=? WHERE owner=? AND kind='browser-grant' AND id=? AND json_extract(data,'$.status')='approved'").bind(now(),owner,grantId).run();
  return {invalidated:!!changed.meta.changes};
 }
 return {pairing,connect,authenticate,revoke,inspect,observe,observations,readAvailability,availabilityReadings,hasPairedDevice,approve,claim,receipt,status,state,fixtureSubmit,propose,compositionReceipt,invalidateGrant};
}
