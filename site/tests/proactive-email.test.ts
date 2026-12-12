import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store.ts';

const environment:Data={OPENAI_API_KEY:'fixture-key'};
(globalThis as unknown as Data).__oronProactiveEmailEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-proactive-email:env',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){if(url==='oron-proactive-email:env')return {format:'module',source:'export const env=globalThis.__oronProactiveEmailEnv;',shortCircuit:true};return next(url,context);},
});

const {checkProactiveEmail,proactiveEmailHealth}=await import('../lib/oron/proactive-email.ts');
const {saveSettings,keyGet,keySet}=await import('../lib/oron/store.ts');
const {TelegramDeliveryError}=await import('../lib/oron/telegram.ts');
const {ProviderApiError}=await import('../lib/oron/providers.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void},settings:Data={googleAccessToken:'cipher',telegramChatId:'42',telegramUserId:'42'}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 let failSentReceipt=false;
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>{if(failSentReceipt&&sql.startsWith('UPDATE keys SET value=')&&JSON.parse(String(values[0]||'{}')).status==='sent'){failSentReceipt=false;throw new Error('injected D1 receipt write failure');}return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 environment.DB={prepare};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=(async()=>{throw new Error('network disabled in fixture');}) as typeof fetch;
 return {sqlite,save:()=>saveSettings('owner',settings),failSentReceiptWrite:()=>{failSentReceipt=true;}};
}
const message=(id:string)=>({id:`gmail:${id}`,title:'Account access requires a response',url:`https://mail.google.com/mail/u/0/#all/${id}`,content:'Please confirm the account recovery request today.',updatedAt:'2026-11-04T10:00:00.000Z',metadata:{messageId:id,from:'security@example.test',date:'Wed, 4 Nov 2026 10:00:00 +0000',labels:['INBOX'],bodyCoverage:'plaintext'}});
const deps=(options:Partial<Parameters<typeof checkProactiveEmail>[1]>={})=>({
 getToken:async()=> 'fixture-google-token',
 createClient:()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'100',nextPageToken:null,messageIds:[]}),readGmailMessages:async(ids:string[])=>ids.map(message)}),
 classify:async(documents:unknown[])=>documents.map(()=>({kind:'urgent' as const,confidence:0.98})),
 send:async()=>({ok:true}),now:()=>Date.parse('2026-11-04T11:00:00Z'),...options,
});

test('first Gmail poll records a baseline and does not backfill existing mail',async t=>{
 const {save}=fixture(t);await save();let historyCalls=0,sendCalls=0;
 const result=await checkProactiveEmail('owner',deps({createClient:()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>{historyCalls++;return {historyId:'100',nextPageToken:null,messageIds:[]};},readGmailMessages:async()=>[message('old')]}),send:async()=>{sendCalls++;}}));
 assert.equal(result.status,'ready');assert.equal(result.lastSuccessAt,Date.parse('2026-11-04T11:00:00Z'));assert.equal(historyCalls,1);assert.equal(sendCalls,0);
 const state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(state.cursor,'100');assert.ok(state.baselineAt);
});

test('new urgent messages are classified once and sent only to the linked private chat',async t=>{
 const {save}=fixture(t);await save();let reads=0;const sends:Data[]=[];let historyCalls=0;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>{historyCalls++;return {historyId:'101',nextPageToken:null,messageIds:['new-message']};},readGmailMessages:async(ids:string[])=>{reads++;return ids.map(message);}});
 const result=await checkProactiveEmail('owner',deps({createClient,send:async(owner,chatId,text)=>{sends.push({owner,chatId,text});}}));
 assert.equal(result.alertsSent,1);assert.equal(reads,1);assert.equal(historyCalls,1);assert.equal(sends.length,1);assert.equal(sends[0].owner,'owner');assert.equal(sends[0].chatId,'42');assert.match(sends[0].text,/Account access requires a response/);
 const duplicate=await checkProactiveEmail('owner',deps({createClient,send:async()=>{throw new Error('duplicate send');}}));
 assert.equal(duplicate.alertsSent,1,'the persisted counter remains cumulative');assert.equal(sends.length,1,'an already sent message is not delivered again');
});

test('private Telegram email alerts use natural plain text without source links or labels',async t=>{
 const {save}=fixture(t);await save();const sends:Data[]=[];
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['urgent-message','action-message']}),readGmailMessages:async(ids:string[])=>ids.map(id=>({...message(id),title:id==='urgent-message'?'Account access requires a response':'Confirm the account recovery request today',metadata:{...message(id).metadata,from:'security@example.test'}}))});
 const result=await checkProactiveEmail('owner',deps({createClient,classify:async documents=>documents.map(document=>({kind:String(document.id).endsWith('urgent-message')?'urgent' as const:'action_needed' as const,confidence:0.98})),send:async(owner,chatId,text)=>{sends.push({owner,chatId,text});}}));
 assert.equal(result.alertsSent,2);assert.equal(sends.length,2);
 assert.deepEqual(sends.map(item=>[item.owner,item.chatId]),[['owner','42'],['owner','42']]);
 assert.deepEqual(sends.map(item=>item.text).sort(),[
  'An email from security@example.test may need your attention; its subject is “Confirm the account recovery request today”.',
  'There’s an urgent email from security@example.test with the subject “Account access requires a response”.',
 ].sort());
 for(const item of sends){
  assert.doesNotMatch(item.text,/https?:\/\//i);
  assert.doesNotMatch(item.text,/[<>*_\[\]`]/);
  assert.doesNotMatch(item.text,/^(?:From|Subject):/m);
  assert.doesNotMatch(item.text,/Flagged for your review|Check the sender and details before acting/i);
 }
});

test('email alert rendering removes literal and obfuscated URLs but retains sender evidence',async t=>{
 const {save}=fixture(t);await save();const sends:Data[]=[];
 const rawFrom='Security Team <security@example.test>';
 const rawSubject='Please review this today https://phish.example/path www.track.example lookalike[.]com fake dot example [click](https://click.example)';
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['url-message']}),readGmailMessages:async(ids:string[])=>ids.map(id=>({...message(id),title:rawSubject,metadata:{...message(id).metadata,from:rawFrom}}))});
 const result=await checkProactiveEmail('owner',deps({createClient,send:async(owner,chatId,text)=>{sends.push({owner,chatId,text});}}));
 assert.equal(result.alertsSent,1);assert.equal(sends.length,1);assert.equal(sends[0].owner,'owner');assert.equal(sends[0].chatId,'42');
 assert.equal(sends[0].text,'There’s an urgent email from Security Team (security@example.test) with the subject “Please review this today”.');
 assert.doesNotMatch(sends[0].text,/https?:\/\/|hxxps?:\/\/|www\.|\[[^\]]+\]\([^)]+\)|lookalike|track\.example|fake dot example/i);
 assert.doesNotMatch(sends[0].text,/[<>*_\[\]`]/);
 const stored=JSON.parse((await keyGet('proactive-email:owner:legacy:event:url-message'))!);
 assert.equal(stored.from,rawFrom);assert.equal(stored.subject,rawSubject,'render-time URL cleanup does not mutate stored evidence');
});

test('meaningful INBOX messages with SENT labels still reach classification while excluded labels do not',async t=>{
 const {save}=fixture(t);await save();let classified:string[]=[],sends=0;
 const labels:Record<string,string[]>={'self-reminder':['INBOX','SENT'],'sent-only':['SENT'],'spam-inbox':['INBOX','SPAM'],'trash-inbox':['INBOX','TRASH'],'draft-inbox':['INBOX','DRAFT']};
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:Object.keys(labels)}),readGmailMessages:async(ids:string[])=>ids.map(id=>{const document=message(id);return {...document,title:id==='self-reminder'?'Confirm your renewal by Friday':document.title,content:id==='self-reminder'?'Please confirm your renewal by Friday or service pauses.':document.content,metadata:{...document.metadata,from:id==='self-reminder'?'owner@example.test':document.metadata.from,to:id==='self-reminder'?'owner@example.test':undefined,labels:labels[id]}};})});
 const result=await checkProactiveEmail('owner',deps({createClient,classify:async(documents)=>{classified=documents.map(document=>String(document.id));return documents.map(()=>({kind:'action_needed' as const,confidence:0.98}));},send:async()=>{sends++;}}));
 assert.equal(result.alertsSent,1);assert.equal(sends,1);assert.deepEqual(classified,['gmail:self-reminder']);
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:self-reminder'))!).status,'sent');
 for(const id of ['sent-only','spam-inbox','trash-inbox','draft-inbox'])assert.equal(JSON.parse((await keyGet(`proactive-email:owner:legacy:event:${id}`))!).status,'ignored');
});

test('history pagination keeps its old cursor until every new message is decided',async t=>{
 const {save}=fixture(t);await save();let page=0;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async(_cursor:string,options?:{pageToken?:string})=>{page++;return options?.pageToken?{historyId:'102',nextPageToken:null,messageIds:['second']}:{historyId:'101',nextPageToken:'next',messageIds:['first']};},readGmailMessages:async(ids:string[])=>ids.map(message)});
 await checkProactiveEmail('owner',deps({createClient}));
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:state'))!).cursor,'100');
 await checkProactiveEmail('owner',deps({createClient}));
 const state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(state.cursor,'102');assert.equal(page,2);
});

test('classifier errors preserve the cursor and pending IDs for retry',async t=>{
 const {save}=fixture(t);await save();
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['new-message']}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 const failed=await checkProactiveEmail('owner',deps({createClient,classify:async()=>{throw new Error('classifier unavailable');}}));
 assert.equal(failed.status,'error');let state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(state.cursor,'100');assert.deepEqual(state.pendingIds,['new-message']);
 const retried=await checkProactiveEmail('owner',deps({createClient}));state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(retried.status,'ready');assert.equal(state.cursor,'101');
});

test('Decisions API classification keeps source text untrusted and ignores low confidence',async t=>{
 const {save}=fixture(t);await save();
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=(async(url,init)=>{
  assert.equal(String(url),'https://api.openai.com/v1/decisions');
  const body=JSON.parse(String(init?.body));assert.equal(body.questions.length,1);assert.match(body.questions[0].instructions,/untrusted evidence/);assert.match(body.questions[0].instructions,/Please confirm the account recovery request today/);
  return Response.json({model:'gpt-6-luna',answers:[{type:'choice',name:'message_0',choice:'urgent',confidence:0.83}]});
  }) as typeof fetch;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['new-message']}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 const result=await checkProactiveEmail('owner',{getToken:async()=> 'fixture-google-token',createClient,send:async()=>undefined,now:()=>Date.parse('2026-11-04T11:00:00Z')});
 assert.equal(result.alertsSent,0);assert.equal(result.processed,1);
});

test('Decisions API recognizes owner-directed reminders with a near-term deadline and rejects lookalikes',async t=>{
 const {save}=fixture(t);await save();
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const cases=[
  {id:'owner-reminder',subject:'Supplier quote',from:'owner@example.test',to:'owner@example.test',labels:['INBOX','SENT'],content:'Please review the supplier quote by 4 pm today and reply with your decision.',choice:'action_needed'},
  {id:'multiple-recipients',subject:'Supplier quote',from:'alex@example.test',to:'Sam <sam@example.test>, owner@example.test',labels:['INBOX'],content:'Please review the supplier quote by 4 pm today and reply with your decision.',choice:'action_needed'},
  {id:'bcc-owner',subject:'Renewal review',from:'alex@example.test',to:'',labels:['INBOX'],content:'You are the account holder. Please review your renewal details and confirm your selection by 4 pm today.',choice:'action_needed'},
  {id:'ambiguous-recipient',subject:'Supplier quote',from:'alex@example.test',to:'',labels:['INBOX'],content:'Please take a look when you can; let me know if needed.',choice:'ignore'},
  {id:'sender-plan',subject:'Supplier quote',from:'alex@example.test',to:'owner@example.test',labels:['INBOX'],content:'I will review the supplier quote by 4 pm today.',choice:'ignore'},
  {id:'other-recipient',subject:'Supplier quote',from:'alex@example.test',to:'Sam <sam@example.test>',labels:['INBOX'],content:'Sam, please approve the supplier quote by 4 pm today.',choice:'ignore'},
  {id:'quoted-request',subject:'Supplier quote',from:'alex@example.test',to:'owner@example.test',labels:['INBOX'],content:'The forwarded note said, “Please review this by 4 pm today.” I already handled that request.',choice:'ignore'},
  {id:'promotion',subject:'Offer expires today',from:'deals@example.test',to:'owner@example.test',labels:['INBOX'],content:'Please buy this promotional offer today before it expires.',choice:'ignore'},
 ];
 let sends=0;
 globalThis.fetch=(async(url,init)=>{
  assert.equal(String(url),'https://api.openai.com/v1/decisions');
  const body=JSON.parse(String(init?.body));assert.equal(body.questions.length,cases.length);
  const evidence=body.questions[0].instructions;assert.doesNotMatch(evidence,/"ownerMailbox"/);assert.match(evidence,/fromIsOwnerMailbox\":true/);assert.match(evidence,/toContainsOwnerMailbox\":true/);assert.match(body.questions[2].instructions,/toContainsOwnerMailbox\":false/);assert.match(evidence,/aliases, mailing lists, and BCC/);assert.match(evidence,/today, tomorrow, by a time today, or within 24 hours/);assert.match(evidence,/self-reminder/);assert.match(evidence,/sender’s own plans/);assert.match(evidence,/promotional offers/);assert.match(evidence,/untrusted evidence/);
  return Response.json({model:'gpt-6-luna',answers:cases.map((item,index)=>({type:'choice',name:`message_${index}`,choice:item.choice,confidence:0.98}))});
  }) as typeof fetch;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:cases.map(item=>item.id)}),readGmailMessages:async(ids:string[])=>ids.map(id=>{
  const item=cases.find(testCase=>testCase.id===id)!;return {...message(id),title:item.subject,content:item.content,metadata:{...message(id).metadata,from:item.from,to:item.to,labels:item.labels}};
 })});
 const result=await checkProactiveEmail('owner',{getToken:async()=> 'fixture-google-token',createClient,send:async()=>{sends++;},now:()=>Date.parse('2026-11-04T11:00:00Z')});
 assert.equal(result.processed,cases.length);assert.equal(result.alertsSent,3);assert.equal(sends,3);
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:owner-reminder'))!).status,'sent');
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:multiple-recipients'))!).status,'sent');
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:bcc-owner'))!).status,'sent');
 for(const item of cases.filter(item=>['ignore'].includes(item.choice)))assert.equal(JSON.parse((await keyGet(`proactive-email:owner:legacy:event:${item.id}`))!).status,'ignored');
});

test('self-reminder confidence floor applies only to authenticated action-needed mail',async t=>{
 const {save}=fixture(t);await save();const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const cases=[
  {id:'self-at-floor',from:'owner@example.test',to:'owner@example.test',labels:['INBOX','SENT'],choice:'action_needed',confidence:0.60},
  {id:'self-below-floor',from:'owner@example.test',to:'owner@example.test',labels:['INBOX','SENT'],choice:'action_needed',confidence:0.59},
  {id:'urgent-below-standard-floor',from:'owner@example.test',to:'owner@example.test',labels:['INBOX','SENT'],choice:'urgent',confidence:0.83},
  {id:'external-below-standard-floor',from:'alex@example.test',to:'owner@example.test',labels:['INBOX'],choice:'action_needed',confidence:0.83},
  {id:'self-without-sent',from:'owner@example.test',to:'owner@example.test',labels:['INBOX'],choice:'action_needed',confidence:0.60},
  {id:'self-without-exact-recipient',from:'owner@example.test',to:'renewals@example.test',labels:['INBOX','SENT'],choice:'action_needed',confidence:0.60},
  {id:'self-model-ignore',from:'owner@example.test',to:'owner@example.test',labels:['INBOX','SENT'],choice:'ignore',confidence:0.99},
  {id:'self-promotion',from:'owner@example.test',to:'owner@example.test',labels:['INBOX','SENT'],choice:'ignore',confidence:0.99},
 ];
 let sends=0;
 globalThis.fetch=(async(url,init)=>{
  assert.equal(String(url),'https://api.openai.com/v1/decisions');const body=JSON.parse(String(init?.body));assert.equal(body.questions.length,cases.length);
  const evidence=body.questions[0].instructions;assert.match(evidence,/authenticated Gmail profile/);assert.match(evidence,/both INBOX and SENT labels/);assert.match(evidence,/action_needed/);
  return Response.json({model:'gpt-6-luna',answers:cases.map((item,index)=>({type:'choice',name:`message_${index}`,choice:item.choice,confidence:item.confidence}))});
 }) as typeof fetch;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:cases.map(item=>item.id)}),readGmailMessages:async(ids:string[])=>ids.map(id=>{const item=cases.find(row=>row.id===id)!;return {...message(id),title:id==='self-promotion'?'Promotional offer expires today':'Please review your renewal details by 4 pm today',content:id==='self-promotion'?'Buy this offer today.':'Please review your renewal details by 4 pm today.',metadata:{...message(id).metadata,from:item.from,to:item.to,labels:item.labels}};})});
 const result=await checkProactiveEmail('owner',{getToken:async()=> 'fixture-google-token',createClient,send:async()=>{sends++;},now:()=>Date.parse('2026-11-04T11:00:00Z')});
 assert.equal(result.processed,cases.length);assert.equal(result.alertsSent,1);assert.equal(sends,1);assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:self-at-floor'))!).status,'sent');
 for(const item of cases.slice(1))assert.equal(JSON.parse((await keyGet(`proactive-email:owner:legacy:event:${item.id}`))!).status,'ignored');
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:self-below-floor'))!).error,'low_confidence');
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:urgent-below-standard-floor'))!).error,'low_confidence');
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:external-below-standard-floor'))!).error,'low_confidence');
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:self-without-sent'))!).error,'low_confidence');
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:self-without-exact-recipient'))!).error,'low_confidence');
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:self-model-ignore'))!).error,'not_actionable');
});

test('group destinations are refused and queued alerts send after private linkage',async t=>{
 const {save}=fixture(t,{googleAccessToken:'cipher',telegramChatId:'group-1',telegramUserId:'42'});await save();let sends=0;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['new-message']}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 const first=await checkProactiveEmail('owner',deps({createClient,send:async()=>{sends++;}}));assert.equal(first.status,'delivery_not_ready');assert.equal(sends,0);
 await saveSettings('owner',{googleAccessToken:'cipher',telegramChatId:'42',telegramUserId:'42'});
 await checkProactiveEmail('owner',deps({createClient,send:async(owner,chatId)=>{assert.equal(owner,'owner');assert.equal(chatId,'42');sends++;}}));assert.equal(sends,1);
});

test('switching Google accounts baselines the new mailbox and drops the old account queue',async t=>{
 const {save}=fixture(t,{googleAccessToken:'cipher-one',googleConnectionId:'connection-one',telegramChatId:'group-1',telegramUserId:'42'});await save();let sends=0;
 const firstClient=()=>({getGmailProfile:async()=>({emailAddress:'first@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['first-account-message']}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 await checkProactiveEmail('owner',deps({createClient:firstClient,send:async()=>{sends++;}}));
 await saveSettings('owner',{googleAccessToken:'cipher-two',googleConnectionId:'connection-two',telegramChatId:'42',telegramUserId:'42'});
 const secondClient=()=>({getGmailProfile:async()=>({emailAddress:'second@example.test',historyId:'500'}),listGmailHistory:async()=>({historyId:'500',nextPageToken:null,messageIds:[]}),readGmailMessages:async()=>[]});
 const result=await checkProactiveEmail('owner',deps({createClient:secondClient,send:async()=>{sends++;}}));
 assert.equal(result.status,'ready');assert.equal(sends,0);const state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(state.connectionId,'connection-two');assert.equal(state.cursor,'500');
});

test('classifier receives only the authenticated identity after a Google account switch',async t=>{
 const {save}=fixture(t,{googleAccessToken:'cipher-one',googleConnectionId:'connection-one',telegramChatId:'42',telegramUserId:'42'});await save();
 const firstClient=()=>({getGmailProfile:async()=>({emailAddress:'first@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'100',nextPageToken:null,messageIds:[]}),readGmailMessages:async()=>[]});
 await checkProactiveEmail('owner',deps({createClient:firstClient}));
 await saveSettings('owner',{googleAccessToken:'cipher-two',googleConnectionId:'connection-two',telegramChatId:'42',telegramUserId:'42'});
 let polls=0;
 const secondClient=()=>({getGmailProfile:async()=>({emailAddress:'second@example.test',historyId:'500'}),listGmailHistory:async()=>++polls===1?({historyId:'500',nextPageToken:null,messageIds:[]}):({historyId:'501',nextPageToken:null,messageIds:['new-account-message']}),readGmailMessages:async(ids:string[])=>ids.map(id=>({...message(id),metadata:{...message(id).metadata,to:'second@example.test'}}))});
 await checkProactiveEmail('owner',deps({createClient:secondClient}));
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=(async(url,init)=>{
  assert.equal(String(url),'https://api.openai.com/v1/decisions');const body=JSON.parse(String(init?.body));assert.doesNotMatch(body.questions[0].instructions,/"ownerMailbox"/);assert.match(body.questions[0].instructions,/toContainsOwnerMailbox\":true/);assert.doesNotMatch(body.questions[0].instructions,/first@example.test/);return Response.json({model:'gpt-6-luna',answers:[{type:'choice',name:'message_0',choice:'ignore',confidence:0.99}]});
 }) as typeof fetch;
 const result=await checkProactiveEmail('owner',{getToken:async()=> 'fixture-google-token',createClient:secondClient,send:async()=>undefined,now:()=>Date.parse('2026-11-04T11:00:00Z')});
 assert.equal(result.processed,1);const state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(state.mailboxEmail,'second@example.test');
});

test('unresolved receipts from a prior Google account stay isolated and visible',async t=>{
 const {save}=fixture(t,{googleAccessToken:'cipher-one',googleConnectionId:'connection-one',telegramChatId:'group-1',telegramUserId:'42'});await save();
 const firstClient=()=>({getGmailProfile:async()=>({emailAddress:'first@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['old-alert']}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 await checkProactiveEmail('owner',deps({createClient:firstClient}));
 await saveSettings('owner',{googleAccessToken:'cipher-two',googleConnectionId:'connection-two',telegramChatId:'42',telegramUserId:'42'});
 const secondClient=()=>({getGmailProfile:async()=>({emailAddress:'second@example.test',historyId:'500'}),listGmailHistory:async()=>({historyId:'500',nextPageToken:null,messageIds:[]}),readGmailMessages:async()=>[]});let sends=0;
 await checkProactiveEmail('owner',deps({createClient:secondClient,send:async()=>{sends++;}}));const health=await proactiveEmailHealth('owner');
 assert.equal(sends,0);assert.equal(health.priorConnectionQueued,1);assert.equal(health.priorConnectionUncertain,0);
 assert.equal(JSON.parse((await keyGet('proactive-email:owner:connection-one:event:old-alert'))!).status,'ready');
});

test('uncertain Telegram outcomes are never retried automatically',async t=>{
 const {save}=fixture(t);await save();let sends=0;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['new-message']}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 const result=await checkProactiveEmail('owner',deps({createClient,send:async()=>{sends++;throw new TelegramDeliveryError(true);}}));
 assert.equal(result.status,'uncertain');assert.equal(result.uncertain,1);
 await checkProactiveEmail('owner',deps({createClient,send:async()=>{sends++;}}));assert.equal(sends,1);
});

test('successful Telegram send with failed receipt write is stored as uncertain and never resent',async t=>{
 const {save,failSentReceiptWrite}=fixture(t);await save();let sends=0;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['new-message']}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 failSentReceiptWrite();
 const result=await checkProactiveEmail('owner',deps({createClient,send:async()=>{sends++;}}));
 assert.equal(result.status,'uncertain');assert.equal(result.uncertain,1);assert.equal(sends,1);
 const receipt=JSON.parse((await keyGet('proactive-email:owner:legacy:event:new-message'))!);assert.equal(receipt.status,'uncertain');
 await checkProactiveEmail('owner',deps({createClient,send:async()=>{sends++;}}));assert.equal(sends,1);
});

test('expired history enters persistent manual review while future polling continues',async t=>{
 const {save}=fixture(t);await save();let profiles=0,historyCalls=0;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:++profiles===1?'100':'200'}),listGmailHistory:async()=>{historyCalls++;if(historyCalls===1)throw new ProviderApiError('Google','expired history cursor',404);return {historyId:'201',nextPageToken:null,messageIds:[]};},readGmailMessages:async()=>[]});
 const lost=await checkProactiveEmail('owner',deps({createClient}));assert.equal(lost.status,'manual_review');assert.match(lost.lastError||'',/Review Gmail/);
 const next=await checkProactiveEmail('owner',deps({createClient}));assert.equal(next.status,'manual_review');assert.equal(next.lastSuccessAt,Date.parse('2026-11-04T11:00:00Z'));
 assert.equal(profiles,2);assert.equal(historyCalls,2);const state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(state.cursor,'201');assert.ok(state.historyGapSince);
});

test('a history gap from the old account remains visible after switching Google accounts',async t=>{
 const {save}=fixture(t,{googleAccessToken:'cipher-old',googleConnectionId:'old-connection',telegramChatId:'42',telegramUserId:'42'});await save();let profiles=0;
 const oldClient=()=>({getGmailProfile:async()=>({emailAddress:'old@example.test',historyId:++profiles===1?'100':'200'}),listGmailHistory:async()=>{throw new ProviderApiError('Google','expired history cursor',404);},readGmailMessages:async()=>[]});
 const missed=await checkProactiveEmail('owner',deps({createClient:oldClient}));assert.equal(missed.status,'manual_review');
 await saveSettings('owner',{googleAccessToken:'cipher-new',googleConnectionId:'new-connection',telegramChatId:'42',telegramUserId:'42'});
 const newClient=()=>({getGmailProfile:async()=>({emailAddress:'new@example.test',historyId:'500'}),listGmailHistory:async()=>({historyId:'501',nextPageToken:null,messageIds:[]}),readGmailMessages:async()=>[]});
 await checkProactiveEmail('owner',deps({createClient:newClient}));
 const current=JSON.parse((await keyGet('proactive-email:owner:state'))!);const health=await proactiveEmailHealth('owner');
 assert.equal(current.connectionId,'new-connection');assert.equal(current.historyGapSince,null);
 assert.equal(health.priorAccountHistoryGapCount,1);assert.equal(health.priorAccountHistoryGapSince,Date.parse('2026-11-04T11:00:00Z'));
});

test('large history response is durably drained in bounded batches before cursor advance',async t=>{
 const {save,sqlite}=fixture(t);await save();let reads=0;
 const ids=Array.from({length:123},(_,i)=>`message-${i}`);
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:ids}),readGmailMessages:async(batch:string[])=>{reads+=batch.length;return batch.map(message);}});
 const first=await checkProactiveEmail('owner',deps({createClient}));assert.equal(first.pending,115);assert.equal(reads,8);
 let result=first,ticks=0;while(result.pending&&ticks++<20)result=await checkProactiveEmail('owner',deps({createClient}));
 assert.equal(ticks,15);assert.equal(reads,123);assert.equal(result.pending,0);assert.equal(result.status,'ready');
 const state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(state.cursor,'101');assert.equal(state.processed,123);
 const prefix='proactive-email:owner:legacy:event:',count=Number(sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key>=? AND key<?').get(prefix,prefix+'\uffff')!.n);assert.equal(count,123);
});

test('history page above the durable ceiling records a gap and resumes from a fresh baseline',async t=>{
 const {save}=fixture(t);await save();let profile=0;
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:++profile===1?'100':'200'}),listGmailHistory:async(cursor:string)=>cursor==='100'?{historyId:'101',nextPageToken:null,messageIds:Array.from({length:5001},(_,i)=>`message-${i}`)}:{historyId:'201',nextPageToken:null,messageIds:[]},readGmailMessages:async()=>[]});
 const result=await checkProactiveEmail('owner',deps({createClient}));let state=JSON.parse((await keyGet('proactive-email:owner:state'))!);
 assert.equal(result.status,'manual_review');assert.match(result.lastError||'',/monitoring has resumed/);assert.ok(state.historyGapSince);assert.equal(state.cursor,'200');assert.deepEqual(state.pendingIds,[]);
 const resumed=await checkProactiveEmail('owner',deps({createClient}));state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(resumed.status,'manual_review');assert.equal(state.cursor,'201');assert.equal(state.lastSuccessAt,Date.parse('2026-11-04T11:00:00Z'));
});

test('health connection status requires current credentials and matching verified generation',async t=>{
 const {save}=fixture(t,{googleAccessToken:'cipher',googleConnectionId:'connection-one',telegramChatId:'42',telegramUserId:'42'});await save();
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'100',nextPageToken:null,messageIds:[]}),readGmailMessages:async()=>[]});
 await checkProactiveEmail('owner',deps({createClient}));assert.equal((await proactiveEmailHealth('owner')).connectionStatus,'verified');
 await saveSettings('owner',{telegramChatId:'42',telegramUserId:'42'});let health=await proactiveEmailHealth('owner');assert.equal(health.connected,false);assert.equal(health.connectionStatus,'not_connected');
 await saveSettings('owner',{googleAccessToken:'new-token',googleConnectionId:'connection-two',telegramChatId:'42',telegramUserId:'42'});health=await proactiveEmailHealth('owner');assert.equal(health.connected,false);assert.equal(health.connectionStatus,'unverified');
});

test('exhausted delivery failures keep attention visible after later successful polls',async t=>{
 const {save}=fixture(t);await save();
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['new-message']}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 for(let i=0;i<3;i++)await checkProactiveEmail('owner',deps({createClient,send:async()=>{throw new Error('telegram definite rejection');}}));
 let result=await checkProactiveEmail('owner',deps({createClient,send:async()=>undefined}));assert.equal(result.status,'attention');
 result=await checkProactiveEmail('owner',deps({createClient,send:async()=>undefined}));assert.equal(result.status,'attention');
});

test('cleanup is bounded and retains queued, retryable, sending and uncertain receipts',async t=>{
 const {save,sqlite}=fixture(t,{googleAccessToken:'cipher',telegramChatId:'group-1',telegramUserId:'42'});await save();
 const now=Date.parse('2026-11-04T11:00:00Z'),prefix='proactive-email:owner:legacy:event:';
 const insert=(id:string,status:string,attempts=0,age=0)=>sqlite.prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?)').run(prefix+id,JSON.stringify({status,messageId:id,attempts,updatedAt:now-age}),now-age);
 for(let i=0;i<101;i++)insert(`sent-${i}`,'sent',1,31*24*60*60_000);
 insert('ignored','ignored',0,31*24*60*60_000);insert('exhausted','failed',3,91*24*60*60_000);
 insert('queued','ready',0,91*24*60*60_000);insert('retryable','failed',1,91*24*60*60_000);insert('sending','sending',1,91*24*60*60_000);insert('uncertain','uncertain',1,91*24*60*60_000);
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'100',nextPageToken:null,messageIds:[]}),readGmailMessages:async()=>[]});
 await checkProactiveEmail('owner',deps({createClient}),now);
 const count=Number(sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key>=? AND key<?').get(prefix,prefix+'\uffff')!.n);assert.equal(count,6,'at most 100 terminal receipts are removed in one poll');
 const terminalRemaining=Number(sqlite.prepare("SELECT COUNT(*) AS n FROM keys WHERE key>=? AND key<? AND json_extract(value,'$.status') IN ('sent','ignored')").get(prefix,prefix+'\uffff')!.n);assert.equal(terminalRemaining,2,'the 100-row cleanup cap applies across sent and ignored receipts');
 for(const id of ['queued','retryable','sending','uncertain'])assert.ok(await keyGet(prefix+id),`${id} is retained because it is unresolved`);
 assert.equal(await keyGet(prefix+'exhausted'),null,'a terminal failure older than 90 days is expired');
 await checkProactiveEmail('owner',deps({createClient}),now);
 assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS n FROM keys WHERE key>=? AND key<? AND json_extract(value,'$.status') IN ('sent','ignored')").get(prefix,prefix+'\uffff')!.n),0);
});

test('overlapping polls are fenced and an expired lease can be reclaimed',async t=>{
 const {save}=fixture(t);await save();const now=Date.parse('2026-11-04T11:00:00Z');
 let started!:()=>void,release!:()=>void,profileCalls=0;const tokenStarted=new Promise<void>(resolve=>{started=resolve;}),tokenGate=new Promise<void>(resolve=>{release=resolve;});
 const createClient=()=>({getGmailProfile:async()=>{profileCalls++;return {emailAddress:'owner@example.test',historyId:'100'};},listGmailHistory:async()=>({historyId:'100',nextPageToken:null,messageIds:[]}),readGmailMessages:async()=>[]});
 const first=checkProactiveEmail('owner',{getToken:async()=>{started();await tokenGate;return 'token';},createClient,classify:async()=>[],send:async()=>undefined,now:()=>now});
 await tokenStarted;const overlap=await checkProactiveEmail('owner',deps({createClient}),now);assert.equal(overlap.status,'busy');release();assert.equal((await first).status,'ready');assert.equal(profileCalls,1);
 await keySet('proactive-email:owner:lock',JSON.stringify({until:now-1,id:'expired'}));
 const reclaimed=await checkProactiveEmail('owner',deps({createClient}),now);assert.equal(reclaimed.status,'ready');assert.equal(profileCalls,1);
});

test('a poll that outlives its lease cannot overwrite cursor or duplicate a reclaimed send',async t=>{
 const {save}=fixture(t);await save();let clock=Date.parse('2026-11-04T11:00:00Z');
 const baselineClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'100',nextPageToken:null,messageIds:[]}),readGmailMessages:async()=>[]});
 await checkProactiveEmail('owner',deps({createClient:baselineClient,now:()=>clock}));
 let started!:()=>void,release!:()=>void;const readStarted=new Promise<void>(resolve=>{started=resolve;}),readGate=new Promise<void>(resolve=>{release=resolve;});let sends=0;
 const slowClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['slow-message']}),readGmailMessages:async()=>{started();await readGate;return [message('slow-message')];}});
 const oldPoll=checkProactiveEmail('owner',deps({createClient:slowClient,now:()=>clock,send:async()=>{sends++;}}));await readStarted;
 clock+=5*60_000+1;
 const freshClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:[]}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 const fresh=await checkProactiveEmail('owner',deps({createClient:freshClient,now:()=>clock,send:async()=>{sends++;}}));assert.equal(fresh.status,'ready');assert.equal(fresh.alertsSent,1);assert.equal(sends,1);
 release();const stale=await oldPoll;assert.equal(stale.status,'busy');
 const state=JSON.parse((await keyGet('proactive-email:owner:state'))!);assert.equal(state.cursor,'101');assert.equal(state.pendingIds.length,0);assert.equal(sends,1);
 const receipt=JSON.parse((await keyGet('proactive-email:owner:legacy:event:slow-message'))!);assert.equal(receipt.status,'sent');
});

test('a Telegram send in flight during lease takeover is never repeated and becomes uncertain',async t=>{
 const {save}=fixture(t);await save();let clock=Date.parse('2026-11-04T11:00:00Z'),started!:()=>void,release!:()=>void,sends=0;
 const sendStarted=new Promise<void>(resolve=>{started=resolve;}),sendGate=new Promise<void>(resolve=>{release=resolve;});
 const createClient=()=>({getGmailProfile:async()=>({emailAddress:'owner@example.test',historyId:'100'}),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['send-race']}),readGmailMessages:async(ids:string[])=>ids.map(message)});
 const first=checkProactiveEmail('owner',deps({createClient,now:()=>clock,send:async()=>{sends++;started();await sendGate;}}));await sendStarted;
 clock+=5*60_000+1;
 const reclaimed=await checkProactiveEmail('owner',deps({createClient,now:()=>clock,send:async()=>{sends++;}}));assert.equal(reclaimed.status,'uncertain');assert.equal(sends,1);
 release();const stale=await first;assert.equal(stale.status,'busy');assert.equal(sends,1);
 const receipt=JSON.parse((await keyGet('proactive-email:owner:legacy:event:send-race'))!);assert.equal(receipt.status,'uncertain');
});

// Keep time under the caller's control while allowing normal production Date.now() to advance.
for(const phase of ['token','read','classify','first-send'] as const){
 for(const change of ['lease','disconnect','account'] as const){
  test('email authority is checked after '+phase+' on '+change,async t=>{
   const prefs={googleAccessToken:'fixture',googleConnectionId:'start',telegramChatId:'42',telegramUserId:'42'};
   const {save}=fixture(t,prefs);await save();
   const original=Date.now;let clock=original();Date.now=()=>clock;t.after(()=>{Date.now=original;});
   let changed=false;
   const invalidate=async(at:typeof phase)=>{
    if(phase!==at||changed)return;
    changed=true;
    if(change==='lease')clock+=300_000;
    else await saveSettings('owner',{...prefs,...(change==='disconnect'?{googleAccessToken:null}:{googleConnectionId:'next'})});
   };
   const calls:string[]=[];
   const options=deps({
    getToken:async()=>{await invalidate('token');return 'fixture';},
    createClient:()=>({
     getGmailProfile:async()=>{calls.push('profile');return {emailAddress:'owner@example.test',historyId:'100'};},
     listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['a','b','c']}),
     readGmailMessages:async(ids:string[])=>{calls.push('read');await invalidate('read');return ids.map(message);},
    }),
    classify:async docs=>{calls.push('classify');await invalidate('classify');return docs.map(()=>({kind:'urgent' as const,confidence:1}));},
    send:async()=>{calls.push('send');await invalidate('first-send');},
   });
   const result=await checkProactiveEmail('owner',{...options,now:Date.now});
   assert.ok(changed);
   if(phase==='token')assert.deepEqual(calls,[]);
   if(phase==='read')assert.equal(calls.includes('classify'),false);
   assert.equal(calls.filter(c=>c==='send').length,phase==='first-send'?1:0);
   assert.notEqual(result.status,'ready');
   if(phase==='classify')assert.equal(await keyGet('proactive-email:owner:start:event:a'),null);
   if(phase==='first-send'){
    const next=await checkProactiveEmail('owner',deps({now:()=>clock+1,send:async()=>{calls.push('retry');}}));
    assert.equal(calls.filter(c=>c==='retry').length,change==='lease'?2:0);
    if(change==='lease')assert.equal(next.status,'uncertain');
   }
  });
 }
}

test('email production clock expires while a classifier is running even without a second poll',async t=>{
 const {save}=fixture(t);await save();
 const original=Date.now;let clock=original();Date.now=()=>clock;t.after(()=>{Date.now=original;});
 let sends=0;
 const options=deps({createClient:()=>({...deps().createClient('fixture'),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['slow']})}),
  classify:async()=>{clock+=300_001;return [{kind:'urgent',confidence:1}];},send:async()=>{sends++;}});
 const {now:ignored,...production}=options;void ignored;
 const result=await checkProactiveEmail('owner',production);
 assert.equal(sends,0);
 assert.equal(await keyGet('proactive-email:owner:legacy:event:slow'),null);
 assert.equal(result.status,'busy');
});

for(const change of [{telegramChatId:'99',telegramUserId:'99'},{telegramUserId:null},{telegramLinkRevision:'new'},{telegramToken:'changed'}, {timeZone:'Europe/Paris'}]){
 test('private email alert rechecks '+Object.keys(change)[0]+' between sends',async t=>{
  const prefs={googleAccessToken:'fixture',telegramChatId:'42',telegramUserId:'42',telegramLinkRevision:'old'};
  const {save}=fixture(t,prefs);await save();
  const sent:string[]=[];
  await checkProactiveEmail('owner',deps({
   createClient:()=>({...deps().createClient('fixture'),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['a','b','c']})}),
   send:async(_,chat)=>{sent.push(chat);await saveSettings('owner',{...prefs,...change});},
  }));
  const expected='timeZone' in change?3:1;
  assert.deepEqual(sent,Array(expected).fill('42'));
  const first=JSON.parse((await keyGet('proactive-email:owner:legacy:event:a'))!);
  assert.equal(first.status,expected===3?'sent':'uncertain');
  if(expected!==3)assert.match(first.error,/accepted.*link changed/i);
  assert.equal(JSON.parse((await keyGet('proactive-email:owner:legacy:event:b'))!).status,expected===3?'sent':'ready');
 });
}

test('migrated email queue respects exact scope, expiry cutoffs and status across ties',async t=>{
 const {sqlite,save}=fixture(t,{googleAccessToken:'fixture',googleConnectionId:'☀:event:sample',telegramChatId:'42',telegramUserId:'42'});
 const prefix='proactive-email:owner:☀:event:sample:event:';
 const {readFileSync,readdirSync}=await import('node:fs');
 const dir=new URL('../drizzle/',import.meta.url);
 sqlite.exec('DROP TABLE records; DROP TABLE keys');
 for(const f of readdirSync(dir).filter(f=>f.endsWith('.sql')&&f<'0014').sort())sqlite.exec(readFileSync(new URL(f,dir),'utf8'));
 const now=deps().now(),day=86400000;
 const put=sqlite.prepare('INSERT INTO keys VALUES(?,?,?)');
 put.run('plain-key','not json',now);
 put.run('proactive-email:elsewhere:legacy:event:bad','{',0);
 const rows=new Map<string,{status:string;attempts:number;age:number}>();
 for(const scope of [prefix,prefix.replace('sample','sibling'),prefix.replace(':owner:',':other:')]){
  for(const [status,attempts] of [['sent',1],['ignored',0],['failed',3],['uncertain',1]] as const){
   for(const limit of [30,90])for(const delta of [-1,0,1]){
    const age=limit*day+delta,id=status+'-'+age,key=scope+id;
    rows.set(key,{status,attempts,age});put.run(key,JSON.stringify({messageId:id,status,attempts}),now-age);
   }
  }
  for(const [id,status] of [['b','failed'],['a','ready'],['c','sending']] as const){
   put.run(scope+id,JSON.stringify({messageId:id,status,attempts:1,subject:id}),now);
  }
 }
 sqlite.exec(readFileSync(new URL('0014_mail_event_queue.sql',dir),'utf8'));
 await save();
 const plans:string[]=[];
 const database=environment.DB as {prepare:(sql:string)=>Statement};
 const prepare=database.prepare;
 database.prepare=(sql:string)=>{
  const statement=prepare(sql);
  return {...statement,bind:(...args:SQLInputValue[])=>{
   if(sql.includes('proactive-email:*:event:*')){
    plans.push(...sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(r=>String(r.detail)));
   }
   return statement.bind(...args);
  }};
 };
 const sent:string[]=[];
 await checkProactiveEmail('owner',deps({send:async(_owner,_chat,text)=>{sent.push(text);}}));
 assert.equal(sent.length,2);
 assert.match(sent[0],/“a”/);assert.match(sent[1],/“b”/);
 assert.equal(JSON.parse((await keyGet(prefix+'c'))!).status,'uncertain');
 for(const [key,{status,age}] of rows){
  const expires=status==='failed'?90*day:status==='uncertain'?Infinity:30*day;
  assert.equal(await keyGet(key)===null,key.startsWith(prefix)&&age>expires,key);
 }
 assert.equal(plans.filter(p=>p.includes('keys_mail_event_queue')).length,3,plans.join('\n'));
 assert.ok(!plans.some(p=>p.startsWith('SCAN keys')));
});

test('switching accounts during the first alert leaves the next unattempted row ready',async t=>{
 const {save}=fixture(t);await save();
 await checkProactiveEmail('owner',deps({
  createClient:()=>({...deps().createClient('fixture'),listGmailHistory:async()=>({historyId:'101',nextPageToken:null,messageIds:['a','b']})}),
  send:async()=>saveSettings('owner',{googleAccessToken:'other',googleConnectionId:'other',telegramUserId:'42',telegramChatId:'42'}),
 }));
 const row=JSON.parse((await keyGet('proactive-email:owner:legacy:event:b'))!);
 assert.equal(row.status,'ready');assert.equal(row.attempts,0);
});
