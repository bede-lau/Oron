import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {registerHooks} from 'node:module';
import test, {after, before, beforeEach} from 'node:test';
import {Miniflare} from 'miniflare';

const owner = {userId:'fixture-owner', email:'owner@fixture.invalid', fullName:'Fixture Owner'};
const relay = 'https://fixture-relay.chatgpt.site/api/telegram/webhook';
const origin = 'https://fixture-oron.chatgpt.site';
const tokens = {A:'12345:'+ 'a'.repeat(25), B:'54321:'+ 'b'.repeat(25)};
const runtime: Record<string, unknown> = {
  SITE_OWNER_PRIVATE:'true', SITE_ORIGIN:origin, TELEGRAM_WEBHOOK_URL:relay,
  TELEGRAM_WEBHOOK_SECRET:'synthetic-webhook-secret',
  TOKEN_ENCRYPTION_KEY:Buffer.alloc(32, 11).toString('base64'),
};
const background: Promise<unknown>[] = [];
Object.assign(globalThis, {__oronWebhookRegistrationRace:{runtime,owner,waitUntil:(work:Promise<unknown>)=>background.push(work)}});
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return {
      url:'data:text/javascript,export const env=globalThis.__oronWebhookRegistrationRace.runtime;export const waitUntil=globalThis.__oronWebhookRegistrationRace.waitUntil;',
      shortCircuit:true,
    };
    if (specifier === '@/app/chatgpt-auth') return {
      url:'data:text/javascript,export const getChatGPTUser=async()=>globalThis.__oronWebhookRegistrationRace.owner;',
      shortCircuit:true,
    };
    return next(specifier, context);
  },
});
const {GET,POST} = await import('../app/api/[...path]/route.ts');
const {settings,unseal} = await import('../lib/oron/store.ts');
const originalFetch = globalThis.fetch;
let worker: Miniflare;
let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
const ready = {configured:true,active:true,registered:true,pendingUpdates:0};
const inactive = {configured:true,active:false,registered:false,pendingUpdates:0};

before(async()=>{
  worker = new Miniflare({modules:true,script:'export default {fetch() { return new Response("local fixture only") }};',d1Databases:['DB']});
  db = await worker.getD1Database('DB');
  const directory = new URL('../drizzle/',import.meta.url);
  for(const filename of readdirSync(directory).filter(name=>name.endsWith('.sql')).sort()){
    const statements = readFileSync(new URL(filename,directory),'utf8').split('--> statement-breakpoint').map(sql=>sql.trim()).filter(Boolean);
    await db.batch(statements.map(sql=>db.prepare(sql)));
  }
});
beforeEach(async()=>{
  runtime.DB = db;
  delete runtime.TELEGRAM_BOT_TOKEN;
  await db.batch(['keys','records','telegram_updates'].map(table=>db.prepare('DELETE FROM '+table)));
});
after(async()=>{
  globalThis.fetch = originalFetch;
  await worker?.dispose();
});

function telegramFixture(hold?: 'setWebhook'|'getWebhookInfo'|'deleteWebhook'|'getMe', confirmation?:string, applySetAfterBarrier=false, holdBot:keyof typeof tokens='A') {
  const remote = {A:'',B:''};
  const requests: string[] = [];
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let waiting = false;
  globalThis.fetch = async(input,init)=>{
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin,'https://api.telegram.org','the fixture accepts only simulated Telegram requests');
    const [,credential,method] = url.pathname.split('/');
    const bot = (Object.keys(tokens) as (keyof typeof tokens)[]).find(key=>credential==='bot'+tokens[key]);
    assert.ok(bot);
    requests.push(`${bot}:${method}`);
    let result:unknown;
    switch(method){
      case 'getMe': result={username:'fixture_bot_'+bot}; break;
      case 'setWebhook':
        assert.equal(JSON.parse(String(init?.body)).url,relay);
        if(!applySetAfterBarrier)remote[bot]=relay;
        result=true;
        break;
      case 'getWebhookInfo': result={url:confirmation??remote[bot],pending_update_count:0}; break;
      case 'deleteWebhook': remote[bot]=''; result=true; break;
      case 'sendMessage': result={message_id:1}; break;
      default: return assert.fail('unexpected simulated Telegram operation');
    }
    if(!waiting&&bot===holdBot&&hold===method){
      waiting=true;
      entered.resolve();
      await resume.promise;
    }
    if(applySetAfterBarrier&&method==='setWebhook')remote[bot]=relay;
    return Response.json({ok:true,result});
  };
  return {remote,requests,entered,resume};
}

async function request<T=unknown>(path:string, body?:object) {
  const response = body===undefined
    ? await GET(new Request(origin+path))
    : await POST(new Request(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)}));
  return {status:response.status,body:await response.json() as T};
}
const install = () => request('/api/telegram/webhook-register',{});
const verify = () => request('/api/telegram/webhook-status',{});
const disconnect = () => request('/api/integrations/disconnect',{provider:'telegram'});
async function rotate(bot:keyof typeof tokens) {
  assert.deepEqual(await request('/api/settings',{telegramToken:tokens[bot]}),{status:200,body:{ok:true}});
}
async function assertReplacementIsUnverified() {
  const stored = await settings(owner.userId);
  assert.equal(await unseal(stored.telegramToken,owner.userId),tokens.B);
  assert.equal(stored.telegramTransport,undefined);
  assert.equal(stored.telegramWebhookUrl,undefined);
  const viewed = await request<{settings:{telegramMode:string}}>('/api/state');
  assert.equal(viewed.status,200);
  assert.equal(viewed.body.settings.telegramMode,'private-polling');
  await Promise.all(background.splice(0));
  assert.deepEqual(await verify(),{status:200,body:inactive});
}
function assertChanged(outcome:Awaited<ReturnType<typeof install>>) {
  assert.equal(outcome.status,409,'a stale registration cannot return active readiness');
  assert.deepEqual(outcome.body,{error:'The linked Telegram connection changed. Check the current connection before enabling instant replies.'});
}
function replaceAtSettingsStatement(point:'read'|'stamp'|'preference',replace:()=>Promise<void>=()=>rotate('B')) {
  runtime.DB = {
    prepare(sql:string){
      const statement = db.prepare(sql);
      return {
        bind(...args:unknown[]){
          const bound = statement.bind(...args);
          if((point==='read'||point==='preference') && sql.startsWith('SELECT value FROM keys WHERE key=') && args[0]==='settings:'+owner.userId){
            return {first:async()=>{
              const captured = await bound.first();
              runtime.DB = db;
              await replace();
              return captured;
            }};
          }
          if((point==='stamp'||point==='preference'&&sql.includes('json_set(COALESCE')) && /^\s*(?:UPDATE|INSERT INTO) keys\b/.test(sql) && args[0]==='settings:'+owner.userId){
            return {run:async()=>{
              runtime.DB = db;
              await replace();
              return bound.run();
            }};
          }
          return bound;
        },
      };
    },
  };
}

test('rotation before dispatch rejects before setWebhook can mutate the old bot',async()=>{
  const {requests} = telegramFixture();
  await rotate('A');
  replaceAtSettingsStatement('read');
  assertChanged(await install());
  assert.equal(requests.includes('A:setWebhook'),false);
  await assertReplacementIsUnverified();
});

for(const method of ['setWebhook','getWebhookInfo'] as const){
  test(`rotation during ${method} leaves the replacement without webhook readiness`,async()=>{
    const provider = telegramFixture(method);
    await rotate('A');
    const registration = install();
    try{
      await Promise.race([provider.entered.promise,registration.then(()=>assert.fail('registration returned before the provider barrier'))]);
      await rotate('B');
      assert.deepEqual(provider.remote,{A:'',B:''});
    }finally{provider.resume.resolve();}
    assertChanged(await registration);
    assert.equal(provider.requests.filter(entry=>entry==='A:getWebhookInfo').length,method==='setWebhook'?1:2);
    assert.equal(provider.requests.includes('B:setWebhook'),false);
    await assertReplacementIsUnverified();
  });
}

test('a late remote write can affect only the pinned old bot and cannot stamp readiness for its replacement',async()=>{
  const provider = telegramFixture('setWebhook',undefined,true);
  await rotate('A');
  const registration = install();
  try{
    await Promise.race([provider.entered.promise,registration.then(()=>assert.fail('registration returned before setWebhook'))]);
    await rotate('B');
    assert.deepEqual(provider.remote,{A:'',B:''});
  }finally{provider.resume.resolve();}
  assertChanged(await registration);
  assert.deepEqual(provider.remote,{A:relay,B:''});
  assert.equal(provider.requests.includes('B:setWebhook'),false);
  await assertReplacementIsUnverified();
});

test('the conditional write prevents rotation in the final database window from being overwritten',async()=>{
  telegramFixture();
  await rotate('A');
  replaceAtSettingsStatement('stamp');
  assertChanged(await install());
  await assertReplacementIsUnverified();
});

test('simultaneous same-bot confirmation and unrelated settings edits remain valid',async()=>{
  const provider = telegramFixture('getWebhookInfo');
  await rotate('A');
  const registration = install();
  try{
    await Promise.race([provider.entered.promise,registration.then(()=>assert.fail('registration returned before readback'))]);
    assert.equal((await request('/api/settings',{skillImprovementEnabled:false})).status,200);
    assert.deepEqual(await install(),{status:200,body:ready});
  }finally{provider.resume.resolve();}
  assert.deepEqual(await registration,{status:200,body:ready});
  assert.equal((await settings(owner.userId)).skillImprovementEnabled,false);
  assert.deepEqual(await verify(),{status:200,body:ready});
});

test('runtime-only token creates readiness with no settings row and without storing the credential',async()=>{
  telegramFixture();
  runtime.TELEGRAM_BOT_TOKEN = tokens.A;
  assert.deepEqual(await settings(owner.userId),{});
  assert.deepEqual(await install(),{status:200,body:ready});
  const stored = await settings(owner.userId);
  assert.equal(stored.telegramToken,undefined);
  assert.equal(stored.telegramWebhookUrl,relay);
  assert.deepEqual(await verify(),{status:200,body:ready});
});

test('runtime-only disconnect settles a fresh revision even before settings exist',async()=>{
  const provider = telegramFixture('getWebhookInfo');
  runtime.TELEGRAM_BOT_TOKEN = tokens.A;
  assert.deepEqual(await settings(owner.userId),{});
  const registration = install();
  let disconnected;
  try{
    await Promise.race([provider.entered.promise,registration.then(()=>assert.fail('registration returned before readback'))]);
    assert.deepEqual(await disconnect(),{status:200,body:{ok:true}});
    disconnected = await settings(owner.userId);
    assert.deepEqual(provider.remote,{A:'',B:''});
  }finally{provider.resume.resolve();}
  assertChanged(await registration);
  assert.ok(typeof disconnected?.telegramLinkRevision==='string' && disconnected.telegramLinkRevision);
  assert.deepEqual(await settings(owner.userId),disconnected);
  assert.equal(disconnected.telegramToken,undefined);
  assert.equal(disconnected.telegramTransport,undefined);
  assert.deepEqual(await verify(),{status:200,body:inactive});
  assert.deepEqual(await install(),{status:200,body:ready});
  assert.equal((await settings(owner.userId)).telegramLinkRevision,disconnected.telegramLinkRevision);
});

test('disconnect settlement preserves the replacement even after the old remote acknowledgement',async()=>{
  const provider = telegramFixture('deleteWebhook');
  await rotate('A');
  assert.deepEqual(await install(),{status:200,body:ready});
  const removing = disconnect();
  try{
    await Promise.race([provider.entered.promise,removing.then(()=>assert.fail('disconnect returned before remote acknowledgement'))]);
    await rotate('B');
    assert.equal((await request('/api/settings',{skillImprovementEnabled:false})).status,200);
  }finally{provider.resume.resolve();}
  assert.deepEqual(await removing,{status:409,body:{error:'The linked Telegram connection changed. Review the current connection before disconnecting.'}});
  assert.equal((await settings(owner.userId)).skillImprovementEnabled,false);
  await assertReplacementIsUnverified();
});

test('the exact settings and lifecycle revision survive an uncertain remote disconnect',async()=>{
  telegramFixture();
  await rotate('A');
  assert.deepEqual(await install(),{status:200,body:ready});
  const original = await settings(owner.userId);
  const provider = globalThis.fetch;
  globalThis.fetch = async(input,init)=>{
    const response = await provider(input,init);
    const url = new URL(input instanceof Request?input.url:input);
    if(url.pathname.endsWith('/deleteWebhook'))throw new TypeError('fixture lost the acknowledgement');
    return response;
  };
  assert.equal((await disconnect()).status,502);
  assert.deepEqual(await settings(owner.userId),original);
  assert.deepEqual(await verify(),{status:200,body:inactive});
});

test('mismatched Telegram readback remains a provider error and does not stamp readiness',async()=>{
  telegramFixture(undefined,'https://different-relay.chatgpt.site/api/telegram/webhook');
  await rotate('A');
  const outcome = await install();
  assert.equal(outcome.status,502);
  assert.deepEqual(outcome.body,{error:'Telegram did not confirm the instant-reply relay.'});
  assert.equal((await settings(owner.userId)).telegramTransport,undefined);
});


test('a Telegram token save held in identity verification respects a newer disconnect',async()=>{
  const {entered,resume}=telegramFixture('getMe',undefined,false,'B');
  await rotate('A');
  const pending=request('/api/settings',{telegramToken:tokens.B});
  await entered.promise;
  try {
    assert.deepEqual(await disconnect(),{status:200,body:{ok:true}});
  } finally { resume.resolve(); }
  assert.equal((await pending).status,409);
  assert.equal((await settings(owner.userId)).telegramToken,undefined);
});

test('a Telegram token save preserves preferences changed during remote cleanup',async()=>{
  const {entered,resume,remote}=telegramFixture('getWebhookInfo');
  await rotate('A');
  remote.A=relay;
  const pending=request('/api/settings',{telegramToken:tokens.B});
  await entered.promise;
  try {
    assert.deepEqual(await request('/api/settings',{briefTime:'08:42'}),{status:200,body:{ok:true}});
  } finally { resume.resolve(); }
  assert.deepEqual(await pending,{status:200,body:{ok:true}});
  const stored=await settings(owner.userId);
  assert.equal(stored.briefTime,'08:42');
  assert.equal(await unseal(stored.telegramToken,owner.userId),tokens.B);
});

test('a Telegram settings check held in identity verification does not overwrite a newly saved token',async()=>{
  runtime.TELEGRAM_BOT_TOKEN=tokens.A;
  const {entered,resume}=telegramFixture('getMe');
  const pending=request<{integrations:{provider:string;status:string}[]}>('/api/integrations/check',{});
  await entered.promise;
  try { await rotate('B'); }
  finally { resume.resolve(); }
  const outcome=await pending;
  assert.equal(outcome.status,200);
  assert.equal(outcome.body.integrations.find(integration=>integration.provider==='telegram')?.status,'needs_attention');
  const stored=await settings(owner.userId);
  assert.ok(stored.telegramToken,'the newly saved token must still exist');
  assert.equal(await unseal(stored.telegramToken,owner.userId),tokens.B);
  assert.equal(stored.telegramUsername,'fixture_bot_B');
});

test('a Telegram link request held in identity verification does not issue a code after disconnect',async()=>{
  runtime.TELEGRAM_BOT_TOKEN=tokens.A;
  const {entered,resume}=telegramFixture('getMe');
  const pending=request('/api/telegram/link',{});
  await entered.promise;
  try { assert.deepEqual(await disconnect(),{status:200,body:{ok:true}}); }
  finally { resume.resolve(); }
  assert.equal((await pending).status,409);
  assert.equal(await db.prepare("SELECT value FROM keys WHERE key='telegram-link'").first(),null);
});


async function confirmLink(code:string,updateId:number){
  await db.prepare("INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES ('owner',?,?)").bind(owner.userId,Date.now()).run();
  const response=await POST(new Request(origin+'/api/telegram/webhook',{
    method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':String(runtime.TELEGRAM_WEBHOOK_SECRET)},
    body:JSON.stringify({update_id:updateId,message:{message_id:updateId,from:{id:401,is_bot:false},chat:{id:402,type:'private'},text:'/start '+code}}),
  }));
  assert.equal(response.status,200);
  await Promise.all(background.splice(0));
}

test('a code for the old Telegram token is retired and the replacement can pair with a fresh code',async()=>{
  telegramFixture();
  await rotate('A');
  const old=await request<{code:string}>('/api/telegram/link',{});
  assert.equal(old.status,200);
  await rotate('B');
  const oldRow=await db.prepare("SELECT key FROM keys WHERE key='telegram-link'").first();
  await confirmLink(old.body.code,311);
  const unpaired=await settings(owner.userId);
  assert.equal(oldRow,null,'rotation must retire the previous code in the same durable operation');
  assert.equal(unpaired.telegramChatId,null);
  const fresh=await request<{code:string}>('/api/telegram/link',{});
  assert.equal(fresh.status,200);
  await confirmLink(fresh.body.code,312);
  const paired=await settings(owner.userId);
  assert.equal(paired.telegramChatId,'402');
  assert.equal(paired.telegramUserId,'401');
  assert.equal(await db.prepare("SELECT key FROM keys WHERE key='telegram-link'").first(),null);
});


test('a delayed Settings request cannot overwrite a replacement before token verification begins',async()=>{
  const {requests}=telegramFixture();
  await rotate('A');
  const previousRequests=requests.length;
  replaceAtSettingsStatement('read');
  const stale=await request('/api/settings',{telegramToken:tokens.A});
  assert.equal(stale.status,409);
  assert.equal(await unseal((await settings(owner.userId)).telegramToken,owner.userId),tokens.B);
  assert.equal(requests.slice(previousRequests).includes('A:getMe'),false);
});

test('independent Settings writes compose even when one reads an older row',async()=>{
  telegramFixture();
  await rotate('A');
  replaceAtSettingsStatement('preference', async()=>{
    assert.deepEqual(await request('/api/settings',{skillImprovementEnabled:true}),{status:200,body:{ok:true}});
  });
  assert.deepEqual(await request('/api/settings',{briefTime:'07:29'}),{status:200,body:{ok:true}});
  const stored=await settings(owner.userId);
  assert.equal(stored.briefTime,'07:29');
  assert.equal(stored.skillImprovementEnabled,true);
  assert.equal(await unseal(stored.telegramToken,owner.userId),tokens.A);
});
