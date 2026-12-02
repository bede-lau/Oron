import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';
import {tickHeaders} from './fixtures/scheduler-service/index.mjs';

// Run from site/ after build. The cutover write fence inside the compiled Worker, on its own D1 binding.
// The freeze row is written through the test's private database handle: the Worker has no route that does it.
// Every identity, secret and record is synthetic, and every outbound request is intercepted.
const origin='https://cutover-fence-fixture.chatgpt.site';
const SCHEDULER_SECRET='synthetic-scheduler-secret-0123456789abcdef',TELEGRAM_SECRET='synthetic-telegram-webhook-secret';
const FREEZE='migration:freeze';

async function setup(t,fence){
 const compiled=join(process.cwd(),'dist','server');
 const config=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[config.main,...(await readdir(compiled,{recursive:true})).filter(n=>n!==config.main&&/\.m?js$/.test(n))]
  .map(n=>({type:'ESModule',path:join(compiled,n)}));
 const outbound=[];
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:config.compatibility_flags,compatibilityDate:config.compatibility_date,
  d1Databases:['DB'],log:new Log(LogLevel.WARN),bindings:{SITE_OWNER_PRIVATE:'true',SERVICE_TICKS_ENABLED:'true',SITE_ORIGIN:origin,SCHEDULER_SECRET,
   TELEGRAM_WEBHOOK_SECRET:TELEGRAM_SECRET,TELEGRAM_WEBHOOK_URL:origin+'/api/telegram/webhook',TELEGRAM_BOT_TOKEN:'synthetic-telegram-token',
   TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,57).toString('base64'),...(fence?{ORON_CUTOVER_FENCE:'synthetic'}:{})},
  async outboundService(request){outbound.push({method:request.method,host:new URL(request.url).host,path:new URL(request.url).pathname.replace(/bot[^/]+/,'bot')});return Response.json({ok:true,result:{url:origin+'/api/telegram/webhook',pending_update_count:0}});},
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 await db.exec('CREATE TABLE keys(key TEXT PRIMARY KEY NOT NULL,value TEXT NOT NULL,updated_at INTEGER NOT NULL);');
 await db.exec('CREATE TABLE records(id TEXT PRIMARY KEY NOT NULL,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);');
 await db.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY NOT NULL,status TEXT NOT NULL,attempts INTEGER DEFAULT 0 NOT NULL,payload TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);');
 await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner','fixture-owner',Date.now()).run();
 const post=(path,headers={},body='{}')=>worker.dispatchFetch(origin+path,{method:'POST',headers:{'content-type':'application/json',...headers},body});
 const count=async(sql,...values)=>Number((await db.prepare(sql).bind(...values).first()).total);
 const appKeys=()=>count("SELECT COUNT(*) AS total FROM keys WHERE key NOT LIKE 'migration:%'");
 const admissions=()=>count("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'migration:admission:%'");
 const freeze=()=>db.prepare('INSERT INTO keys VALUES(?,?,?)').bind(FREEZE,JSON.stringify({epoch:1,token:'synthetic-freeze-token',status:'draining',startedAt:Date.now(),deadline:Date.now()+60_000}),Date.now()).run();
 const thaw=()=>db.prepare('DELETE FROM keys WHERE key=?').bind(FREEZE).run();
 const update=id=>JSON.stringify({update_id:id,message:{message_id:id,date:1,text:'synthetic',chat:{id:4242,type:'private'},from:{id:4242,is_bot:false}}});
 return {post,count,appKeys,admissions,freeze,thaw,update,outbound};
}

test('compiled Worker, fence on: running requests are admitted and released; a freeze answers authenticated writers 503 with Retry-After, dispatches nothing outbound and writes nothing; a thaw resumes',{timeout:60_000},async t=>{
 const f=await setup(t,true);
 // Running: a signed tick is accepted, and a route that calls its provider first dispatches.
 assert.equal((await f.post('/api/scheduler/tick',tickHeaders(SCHEDULER_SECRET))).status,200);
 await f.post('/api/service/telegram-setup');
 assert.ok(f.outbound.some(request=>request.method==='POST'&&request.path.endsWith('/setWebhook')),'the route dispatches to its provider when running');
 assert.equal(await f.admissions(),0,'every admission was released');

 await f.freeze();
 const keys=await f.appKeys();f.outbound.length=0;
 assert.equal((await f.post('/api/scheduler/tick',{authorization:'Oron-HMAC '+'0'.repeat(64)})).status,401,'unauthenticated stays 401');
 const signed=tickHeaders(SCHEDULER_SECRET);
 const tick=await f.post('/api/scheduler/tick',signed);
 assert.equal(tick.status,503,JSON.stringify([...tick.headers])+tick.statusText+(await tick.clone().text()));assert.equal(tick.headers.get('retry-after'),'30');
 assert.equal((await f.post('/api/telegram/webhook',{'x-telegram-bot-api-secret-token':'wrong'},f.update(9001))).status,401);
 const hook=await f.post('/api/telegram/webhook',{'x-telegram-bot-api-secret-token':TELEGRAM_SECRET},f.update(9001));
 assert.equal(hook.status,503);assert.equal(hook.headers.get('retry-after'),'30');
 const setup503=await f.post('/api/service/telegram-setup');
 assert.equal(setup503.status,503);assert.equal(setup503.headers.get('retry-after'),'30');
 const rpc=await f.post('/mcp',{},JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'oron_run_updates',arguments:{}}}));
 assert.equal(rpc.status,503);
 assert.equal((await f.post('/mcp',{},JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'}))).status,200,'a protocol read stays open');
 assert.deepEqual(f.outbound.filter(request=>request.method!=='GET'),[],'zero mutating outbound dispatch during the freeze');
 assert.equal(await f.appKeys(),keys,'no nonce, lock or receipt was written');
 assert.equal(await f.count('SELECT COUNT(*) AS total FROM telegram_updates'),0,'the update was not consumed');
 assert.equal(await f.admissions(),0,'a refused writer holds nothing');

 await f.thaw();
 assert.equal((await f.post('/api/scheduler/tick',signed)).status,200,'the refused tick did not spend its nonce');
 assert.equal((await f.post('/api/scheduler/tick',signed)).status,401,'the existing replay refusal is unchanged');
 assert.equal(await f.admissions(),0);
});

test('compiled Worker, fence off: a freeze row changes nothing and no admission is ever written',{timeout:60_000},async t=>{
 const f=await setup(t,false);
 await f.freeze();
 assert.equal((await f.post('/api/scheduler/tick',tickHeaders(SCHEDULER_SECRET))).status,200);
 await f.post('/api/service/telegram-setup');
 assert.ok(f.outbound.some(request=>request.method==='POST'&&request.path.endsWith('/setWebhook')));
 assert.equal(await f.count("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'migration:%'"),1);
});
