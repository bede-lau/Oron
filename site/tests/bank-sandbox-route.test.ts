import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { env } from 'cloudflare:workers';

type BankStatus = Awaited<ReturnType<typeof import('../lib/oron/bank-sandbox.ts').bankSandboxStatus>>;
type BankOverview = Awaited<ReturnType<typeof import('../lib/oron/bank-sandbox.ts').sandboxBankOverview>>;
const statusBody = async (response: Response) => await response.json() as BankStatus;
const actor = new Headers();
Object.assign(globalThis, { __bankActor: actor });
registerHooks({resolve(name, ctx, next) {
  return name === 'next/headers'
    ? {url:'data:text/javascript,export const headers=async()=>globalThis.__bankActor',shortCircuit:true}
    : next(name,ctx);
}});
const { GET, POST } = await import('../app/api/[...path]/route.ts');

test('bank connection is owner-bound, read only, labelled sandbox, and revocation fences an in-flight read', async t => {
  const store = new DatabaseSync(':memory:');
  store.exec("CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER); CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); INSERT INTO keys VALUES('owner','fixture-owner',0)");
  const database = { batch:async(statements:Array<{run:()=>Promise<unknown>}>)=>{
    store.exec('BEGIN');
    try{const results=[];for(const st of statements)results.push(await st.run());store.exec('COMMIT');return results;}
    catch(reason){store.exec('ROLLBACK');throw reason;}
  },prepare: (sql: string) => ({bind: (...values: SQLInputValue[]) => ({
    first: async () => store.prepare(sql).get(...values) ?? null,
    run: async () => ({meta:{changes:store.prepare(sql).run(...values).changes}}),
  })})};
  Object.assign(env, { DB:database, TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,9).toString('base64') });
  t.after(() => { store.close(); actor.delete('oai-authenticated-user-id'); actor.delete('oai-authenticated-user-email'); });
  const calls: string[] = [];
  let finish = false;
  let exchangeFailure: 'none' | 'rejected' | 'unknown' | 'redirect' = 'none';
  let readError: string | null = null;
  let statusAt:string|null=new Date().toISOString();
  let failRevoke = true, redirectRevoke = false;
  let hold = false;
  const readStarted = Promise.withResolvers<void>();
  const continueRead = Promise.withResolvers<void>();
  t.mock.method(globalThis, 'fetch', async (address: string, options: RequestInit) => {
    const url = new URL(address);
    assert.equal(url.origin,'https://sandbox.plaid.com');
    assert.equal(options.redirect,'manual');
    calls.push(url.pathname);
    const body = JSON.parse(String(options.body));
    switch (url.pathname) {
      case '/link/token/create':
        assert.deepEqual(body.products,['transactions']); assert.deepEqual(body.country_codes,['GB']);
        assert.notEqual(body.user.client_user_id,'fixture-owner');
        return Response.json({hosted_link_url:'https://secure.plaid.com/hl/test',link_token:'link-sandbox-fiction',expiration:new Date(Date.now()+600000).toISOString()});
      case '/link/token/get':
        assert.equal(body.link_token,'link-sandbox-fiction');
        return Response.json({link_sessions:finish?[{link_session_id:'sandbox-session-fixture',results:{item_add_results:[{public_token:'public-sandbox-fiction'}]}}]:[]});
      case '/item/public_token/exchange':
        assert.equal(body.public_token,'public-sandbox-fiction');
        if(exchangeFailure==='rejected') return Response.json({error_code:'INVALID_PUBLIC_TOKEN'},{status:400});
        if(exchangeFailure==='redirect')return Response.json({error_code:'INVALID_PUBLIC_TOKEN'},{status:302,headers:{location:'https://other.example/'}});
        if(exchangeFailure==='unknown') throw Error('Ambiguous loss of response');
        return Response.json({access_token:'access-sandbox-fiction'});
      case '/item/get':
        assert.equal(body.access_token,'access-sandbox-fiction');
        return Response.json({status:{transactions:{last_successful_update:statusAt}}});
      case '/transactions/get':
        if(readError?.startsWith('redirect:'))return Response.json({error_code:readError.slice(9)},{status:302,headers:{location:'https://other.example/'}});
        if(readError) return Response.json({error_code:readError},{status:400});
        if (hold) { readStarted.resolve(); await continueRead.promise; }
        assert.equal(body.access_token,'access-sandbox-fiction');
        if(Date.parse(body.end_date)-Date.parse(body.start_date)>80*86_400_000){
          const accounts=[{name:'Test everyday',account_id:'private-id',balances:{current:100,iso_currency_code:'GBP'}}];
          const rows=Array.from({length:104},(_,i)=>({account_id:'private-id',transaction_id:'private-transaction-'+i,merchant_name:i<3?'Fixture gym':null,merchant_entity_id:i<3?'private-merchant':null,name:i<3?'Gym charge':'Misc',
            date:new Date(Date.parse(body.end_date)-[4,34,65][i%3]*86_400_000).toISOString().slice(0,10),amount:12,iso_currency_code:'GBP',pending:false,personal_finance_category:{primary:'PERSONAL_CARE'}}));
          return Response.json({accounts,transactions:rows.slice(body.options.offset,body.options.offset+body.options.count),total_transactions:rows.length});
        }
        return Response.json({accounts:[{name:'Test everyday',account_id:'private-id',balances:{current:0,iso_currency_code:'GBP'}}],transactions:[{name:'Test fare',date:body.end_date,amount:3.5,iso_currency_code:'GBP',pending:false}],total_transactions:1});
      case '/item/remove':
        if(redirectRevoke)return Response.json({error_code:'ITEM_NOT_FOUND'},{status:302,headers:{location:'https://other.example/'}});
        if (failRevoke) return Response.json({}, {status:503});
        return Response.json({request_id:'fixture-remove'});
      default: throw Error('unexpected endpoint ' + url.pathname);
    }
  });
  const get = () => GET(new Request('http://localhost/api/bank-sandbox'));
  const post = (op:string, origin='http://localhost', payload: unknown = {}) => POST(new Request('http://localhost/api/bank-sandbox/'+op,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(payload)}));
  assert.equal((await get()).status,401);
  actor.set('oai-authenticated-user-email','fixture@example.test'); actor.set('oai-authenticated-user-id','other');
  assert.equal((await post('start')).status,403);
  actor.set('oai-authenticated-user-id','fixture-owner');
  assert.equal((await post('start','https://other.example')).status,403);
  assert.equal((await get().then(statusBody)).configured,false);
  assert.equal((await post('start')).status,503);
  assert.equal(calls.length,0);
  Object.assign(env,{PLAID_SANDBOX_CLIENT_ID:'fixture-client',PLAID_SANDBOX_SECRET:'fixture-secret'});
  const setup=await post('start').then(statusBody);
  assert.equal(setup.stage,'pending'); assert.equal(setup.link,'https://secure.plaid.com/hl/test');
  assert.equal((await post('start')).status,200);
  assert.equal(calls.filter(c=>c==='/link/token/create').length,1);
  assert.equal((await post('finish')).status,409);
  finish = true;
  assert.equal((await post('finish').then(statusBody)).stage,'connected');
  assert.equal((await post('finish')).status,200);
  assert.equal(calls.filter(c=>c==='/item/public_token/exchange').length,1);
  for(const code of ['ITEM_NOT_FOUND','ITEM_LOGIN_REQUIRED','ACCESS_NOT_GRANTED']){readError='redirect:'+code;assert.equal((await post('overview')).status,502);assert.equal((await get().then(statusBody)).stage,'connected');}readError=null;
  const res = await post('overview');
  assert.equal(res.headers.get('cache-control'),'no-store');
  const snapshot = await res.json() as BankOverview;
  assert.deepEqual(snapshot.accounts,[{name:'Test everyday',balanceKind:'Account balance',balance:0,currency:'GBP',asOf:null}]);
  assert.equal(snapshot.source,'Plaid Sandbox'); assert.equal(snapshot.transactions[0].amount,3.5);
  assert.doesNotMatch(JSON.stringify(store.prepare('SELECT value FROM keys').all()),/access-sandbox|Test everyday|Test fare|private-id|link-sandbox/);
  assert.ok(!calls.includes('/item/get'),'the normal 30-day overview does not start recurring review');
  assert.equal((await post('overview','http://localhost',{reviewRecurring:'yes'})).status,400);
  const review=async()=>await (await post('overview','http://localhost',{reviewRecurring:true})).json() as BankOverview;
  const extended=await review();
  assert.equal(extended.pages,2);assert.equal(extended.complete,true);
  assert.equal(extended.candidates.length,1);assert.equal(extended.candidates[0].merchant,'Fixture gym');
  assert.equal(extended.candidates[0].evidence.length,3);
  assert.doesNotMatch(JSON.stringify(extended),/private-transaction|private-merchant|private-id|access-sandbox/);
  assert.equal(store.prepare('SELECT count(*) AS n FROM records').get()?.n,0);
  const reminder={confirmed:true,dueAt:Date.now()+86_400_000,reviewToken:extended.candidates[0].reviewToken};
  const confirm=(body:unknown)=>post('review-reminder','http://localhost',body);
  assert.equal((await confirm({...reminder,confirmed:false})).status,400);
  assert.equal((await confirm({...reminder,reviewToken:'wrong'})).status,409);
  actor.set('oai-authenticated-user-id','other');assert.equal((await confirm(reminder)).status,403);actor.set('oai-authenticated-user-id','fixture-owner');
  assert.deepEqual((await Promise.all([confirm(reminder),confirm(reminder)])).map(r=>r.status),[200,200]);
  assert.equal(store.prepare('SELECT count(*) AS n FROM records').get()?.n,1);
  const saved=store.prepare('SELECT data FROM records').get()?.data;
  assert.match(String(saved),/Review a possible recurring expense/);assert.doesNotMatch(String(saved),/Fixture gym|private-id|GBP|Gym charge|private-transaction/);
  assert.equal((await confirm({...reminder,dueAt:reminder.dueAt+1000})).status,409);
  store.prepare("UPDATE records SET data=json_set(data,'$.status','dismissed') WHERE kind='followup'").run();
  assert.equal((await confirm(reminder)).status,409);
  store.prepare("DELETE FROM records WHERE kind='followup'").run();
  assert.equal((await confirm(reminder)).status,409);
  assert.equal(store.prepare('SELECT count(*) AS n FROM records').get()?.n,0);
  statusAt=new Date(Date.now()-5*86_400_000).toISOString();assert.deepEqual((await review()).candidates,[]);
  statusAt=null;assert.equal((await review()).freshness.state,'unknown');
  hold = true;
  const inflight=post('overview');
  await readStarted.promise;
  redirectRevoke=true;assert.equal((await post('disconnect')).status,502);
  assert.equal((await get().then(statusBody)).stage,'disconnecting');assert.equal((await post('overview')).status,409);
  redirectRevoke=false;failRevoke=false;
  assert.equal((await post('disconnect').then(statusBody)).stage,'disconnected');
  continueRead.resolve(); assert.equal((await inflight).status,409);
  assert.equal((await post('overview')).status,409);
  hold=false;
  assert.equal((await confirm(reminder)).status,409);
  await post('start');
  exchangeFailure='rejected';
  assert.equal((await post('finish')).status,409);
  assert.equal((await get().then(statusBody)).stage,'restart_required');
  await post('start');
  exchangeFailure='redirect';
  assert.equal((await post('finish')).status,502);
  const unknown=await get().then(statusBody);
  assert.equal(unknown.stage,'exchange_unknown');
  assert.equal(unknown.reference,'sandbox-session-fixture');
  assert.ok(unknown.abandonId);
  const exchanges=calls.filter(path=>path==='/item/public_token/exchange').length;
  assert.equal((await post('finish').then(statusBody)).stage,'exchange_unknown');
  assert.equal(calls.filter(path=>path==='/item/public_token/exchange').length,exchanges,'single-use public token was not replayed');
  assert.equal((await post('abandon','http://localhost',{abandonId:'stale'})).status,409);
  assert.equal((await post('start')).status,409);
  assert.equal((await post('abandon','http://localhost',{abandonId:unknown.abandonId}).then(statusBody)).stage,'disconnected');
  await post('start');exchangeFailure='unknown';assert.equal((await post('finish')).status,502);
  const lost=await get().then(statusBody);assert.equal(lost.stage,'exchange_unknown');assert.equal((await post('abandon','http://localhost',{abandonId:lost.abandonId}).then(statusBody)).stage,'disconnected');
  await post('start'); exchangeFailure='none'; await post('finish');
  assert.equal((await post('abandon','http://localhost',{abandonId:unknown.abandonId})).status,409);
  readError='PRODUCT_NOT_READY';
  assert.equal((await post('overview')).status,503);
  assert.equal((await get().then(statusBody)).stage,'connected');
  for (const code of ['ITEM_LOGIN_REQUIRED','ACCESS_NOT_GRANTED','USER_PERMISSION_REVOKED']) {
    readError=code;
    assert.equal((await post('overview')).status,409);
    assert.equal((await get().then(statusBody)).stage,'reauth_required');
    assert.equal((await post('overview')).status,409);
    assert.equal((await post('disconnect').then(statusBody)).stage,'disconnected');
    await post('start'); await post('finish');
  }
  readError='ITEM_NOT_FOUND';
  assert.equal((await post('overview')).status,409);
  assert.equal((await get().then(statusBody)).stage,'disconnected');
  assert.equal(store.prepare("SELECT count(*) AS count FROM keys WHERE key LIKE 'bank-sandbox:%'").get()?.count,0);
});
