import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';
import {createOperatorClient,OperatorError} from '../lib/host/cutover/operator-client.ts';
import {createMemoryArchive,exportSnapshot,manifestDigest,restoreSnapshot,verifyRestore} from '../lib/host/persistence/rehearsal.ts';
import {createFixtureD1} from '../lib/host/vercel/fixture-d1.ts';
import {createFixtureR2} from '../lib/host/vercel/fixture-r2.ts';
import {FIXTURE_SCHEMA} from '../lib/host/vercel/fixture-schema.ts';

// Run from site/ after build, with the loader:
//   node --experimental-loader ./tests/node-loader.mjs --test tests/cutover-operator-workerd.e2e.mjs
// The operator surface inside the compiled Sites Worker, on its paired D1 and R2 bindings. The operator client
// and the export run here, outside the Worker. Every identity, secret, row and object is synthetic.
const origin='https://operator-fixture.chatgpt.site',OWNER='fixture-owner',STUDENT='fixture-student';
const SECRET='synthetic-operator-grant-secret-0123456789abcdefghij';
const sha=value=>createHash('sha256').update(value).digest('hex');
const grant=(secret=SECRET,from=Math.floor(Date.now()/1000)-60,to=Math.floor(Date.now()/1000)+900)=>`v1.${from}.${to}.${sha(secret)}`;
const BIG=new Uint8Array(2*1024*1024+4321).map((_,index)=>(index*31+7)%251);
const SCHEMA=FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint','').split(';').map(part=>part.replace(/\s+/g,' ').trim()).filter(Boolean);

async function setup(t,bindings){
 const compiled=join(process.cwd(),'dist','server');
 const config=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[config.main,...(await readdir(compiled,{recursive:true})).filter(n=>n!==config.main&&/\.m?js$/.test(n))]
  .map(n=>({type:'ESModule',path:join(compiled,n)}));
 const outbound=[];
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:config.compatibility_flags,compatibilityDate:config.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,57).toString('base64'),...bindings},
  async outboundService(request){outbound.push(new URL(request.url).host);throw new Error('Unexpected external request');},
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB'),bucket=await worker.getR2Bucket('BUCKET');
 for(const statement of SCHEMA)await db.exec(statement+';');
 await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner',OWNER,1).run();
 const capture=`captures/${OWNER}/synthetic-capture`,large=`captures/${OWNER}/large-synthetic-capture`;
 for(let index=0;index<230;index+=1)await db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(`synthetic-note-${String(index).padStart(4,'0')}`,index%5?OWNER:STUDENT,'note',JSON.stringify({text:`Synthetic note ${index}`,...(index===1?{captureKey:capture}:{})}),1,1).run();
 await db.prepare('INSERT INTO telegram_updates (id,status,attempts,payload,updated_at) VALUES (?,?,?,?,?)').bind(7001,'done',1,'{"synthetic":true}',1).run();
 await bucket.put(capture,'Synthetic capture text for the operator fixture.',{httpMetadata:{contentType:'text/plain'}});
 await bucket.put(large,BIG,{httpMetadata:{contentType:'application/octet-stream'}});
 const wire=[];
 const post=async(headers,body,path='/api/operator-cutover')=>worker.dispatchFetch(origin+path,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body});
 const identity=actor=>({'oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.invalid'});
 // The transport an owner would use: their signed session on every request, plus the operator grant.
 const send=actor=>async request=>{const response=await post({...identity(actor),authorization:request.authorization},request.body);wire.push(new Uint8Array(await response.clone().arrayBuffer()));return response;};
 const client=createOperatorClient({send:send(OWNER),secret:SECRET,now:Date.now});
 return {worker,db,bucket,post,identity,send,client,wire,outbound,capture,large};
}
const refused=status=>error=>{assert.ok(error instanceof OperatorError,String(error));assert.equal(error.status,status,error.message);return true;};
const question=()=>JSON.stringify({op:'status',nonce:crypto.randomUUID(),issuedAt:Date.now()});

test('compiled Sites Worker: the operator surface is absent by default and with any one setting missing',{timeout:120_000},async t=>{
 for(const bindings of [{},{ORON_CUTOVER_FENCE:'synthetic',ORON_OPERATOR_GRANT:grant()},{ORON_OPERATOR_EXPORT:'synthetic',ORON_OPERATOR_GRANT:grant()},{ORON_CUTOVER_FENCE:'synthetic',ORON_OPERATOR_EXPORT:'yes',ORON_OPERATOR_GRANT:grant()}]){
  const f=await setup(t,bindings);
  const unknown=await f.post({...f.identity(OWNER)},question(),'/api/no-such-route');
  const closed=await f.post({...f.identity(OWNER),authorization:'Oron-Operator '+SECRET},question());
  assert.equal(closed.status,unknown.status,'indistinguishable from a route that does not exist');
  assert.deepEqual(await closed.json(),await unknown.json());
  assert.equal(Number((await f.db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'migration:%'").first()).total),0);
 }
});

test('compiled Sites Worker: the surface needs the signed-in current owner and the operator grant, each on its own',{timeout:120_000},async t=>{
 const f=await setup(t,{ORON_CUTOVER_FENCE:'synthetic',ORON_OPERATOR_EXPORT:'synthetic',ORON_OPERATOR_GRANT:grant()});
 const auth={authorization:'Oron-Operator '+SECRET};
 assert.equal((await f.post(auth,question())).status,401,'the grant alone, with no signed session');
 assert.equal((await f.post({...f.identity(STUDENT),...auth},question())).status,403,'the grant with another signed-in account');
 assert.equal((await f.post({...f.identity(OWNER)},question())).status,403,'the owner alone, with no grant');
 assert.equal((await f.post({...f.identity(OWNER),authorization:'Oron-Operator '+'x'.repeat(50)},question())).status,403,'the owner with a wrong grant');
 assert.equal((await f.post({...f.identity(OWNER),...auth,origin:'https://elsewhere.example.test'},question())).status,403,'a cross-site request');
 const once=question();
 assert.equal((await f.post({...f.identity(OWNER),...auth},once)).status,200);
 assert.equal((await f.post({...f.identity(OWNER),...auth},once)).status,409,'a replayed request');
 await assert.rejects(f.client.ask('rows',{epoch:1,table:'records',after:null,limit:10}),refused(409));
 await assert.rejects(createOperatorClient({send:f.send(STUDENT),secret:SECRET,now:Date.now}).status(),refused(403));
 // An expired grant in the Worker's settings closes the surface for everyone.
 const expired=await setup(t,{ORON_CUTOVER_FENCE:'synthetic',ORON_OPERATOR_EXPORT:'synthetic',ORON_OPERATOR_GRANT:grant(SECRET,Math.floor(Date.now()/1000)-1000,Math.floor(Date.now()/1000)-10)});
 await assert.rejects(expired.client.status(),refused(403));
});

test('compiled Sites Worker: freeze, drain and a complete sealed export of the paired D1 and R2 bindings; recreated identically; restored and verified; retried harmlessly; thawed',{timeout:180_000},async t=>{
 const f=await setup(t,{ORON_CUTOVER_FENCE:'synthetic',ORON_OPERATOR_EXPORT:'synthetic',ORON_OPERATOR_GRANT:grant()});
 const freeze=await f.client.freeze(60);
 assert.equal((await f.client.drain(freeze.epoch)).status,'drained');
 const sealed=await f.client.seal(freeze.epoch);
 // The app itself is frozen for writers while the operator reads.
 const write=await f.post({...f.identity(OWNER)},JSON.stringify({enabled:false}),'/api/memory/learning');
 assert.equal(write.status,503);assert.equal(write.headers.get('retry-after'),'30');

 f.wire.length=0;
 const archive=createMemoryArchive();
 const manifest=await exportSnapshot({source:f.client.source(freeze.epoch),archive,now:()=>1,epoch:'synthetic-export-epoch'});
 const first=f.wire.slice();
 assert.deepEqual(await f.client.seal(freeze.epoch),sealed);
 assert.deepEqual(manifest.tables.map(table=>[table.name,table.rows]),[['keys',1],['records',230],['telegram_updates',1]]);
 assert.equal(manifest.tables[1].chunks.length,2);
 assert.deepEqual(manifest.objects.items.map(item=>[item.key,item.size,item.contentType]),[[f.large,BIG.byteLength,'application/octet-stream'],[f.capture,48,'text/plain']]);
 assert.equal(manifest.objects.items[0].sha256,sha(BIG));
 // Bounded and private on the wire.
 assert.ok(Math.max(...first.map(bytes=>bytes.byteLength))<=1024*1024+1024);
 const haystack=Buffer.concat(first.map(bytes=>Buffer.from(bytes))).toString('latin1');
 for(const marker of [OWNER,STUDENT,'Synthetic note','Synthetic capture text','captures/','synthetic-note-0001'])assert.equal(haystack.includes(marker),false,marker);
 // Deterministic recreation, including a lost answer in the middle of the second run.
 f.wire.length=0;
 let lose=7;
 const flaky=createOperatorClient({send:async request=>{const response=await f.send(OWNER)(request);if(--lose===0)throw new Error('synthetic lost response');return response;},secret:SECRET,now:Date.now});
 await assert.rejects(exportSnapshot({source:flaky.source(freeze.epoch),archive:createMemoryArchive(),now:()=>1,epoch:'synthetic-export-epoch'}),/lost response/);
 f.wire.length=0;
 const again=await exportSnapshot({source:f.client.source(freeze.epoch),archive:createMemoryArchive(),now:()=>1,epoch:'synthetic-export-epoch'});
 assert.equal(await manifestDigest(again),await manifestDigest(manifest));
 assert.equal(f.wire.length,first.length);
 for(let index=0;index<first.length;index+=1)assert.deepEqual(f.wire[index],first[index],`answer ${index}`);
 assert.deepEqual(await f.client.seal(freeze.epoch),sealed,'the interrupted run and the retries changed nothing');

 // The archive is a complete, restorable snapshot.
 const target={db:createFixtureD1(FIXTURE_SCHEMA,()=>{}),bucket:createFixtureR2()},expectedDigest=await manifestDigest(manifest);
 const restored=await restoreSnapshot({...target,archive,manifest,expectedDigest,now:()=>1});
 assert.equal((await verifyRestore({...target,manifest,expectedDigest,token:restored.token,now:()=>1})).ok,true);
 assert.deepEqual(new Uint8Array(await (await target.bucket.get(f.large)).arrayBuffer()),BIG);
 assert.equal(Number(await target.db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'migration:%' AND key<>'migration:restore'").first('total')),0);

 // A change that bypasses the fence fails the seal; the old epoch reads nothing after a thaw.
 await f.db.prepare("UPDATE records SET data='{}' WHERE id='synthetic-note-0002'").run();
 await assert.rejects(f.client.seal(freeze.epoch),refused(409));
 const torn=await f.client.teardown();
 assert.equal(torn.removed,0,'fresh replay markers are kept');assert.ok(torn.remaining>20);
 await f.client.thaw(freeze.epoch);
 await assert.rejects(f.client.ask('pulse',{epoch:freeze.epoch}),refused(409));
 assert.equal((await f.post({...f.identity(OWNER)},JSON.stringify({enabled:false}),'/api/memory/learning')).status,200,'writers resume after the thaw');
 assert.deepEqual(f.outbound,[],'no outbound request was made');
});
