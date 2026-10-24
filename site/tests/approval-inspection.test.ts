import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

/**

 * Provider-free regression for the live Telegram approval failure: passive web

 * inspection (card mount/focus) must not change a pending draft, so the original

 * exact-revision callback still executes once; a stale card is recovered with
 * /review, which re-presents the same draft without any write or model call.
 */
const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('b'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'false'};
(globalThis as unknown as Data).__oronInspectionEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-inspection:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-inspection:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-inspection:env')return {format:'module',source:'export const env=globalThis.__oronInspectionEnv;',shortCircuit:true};
  if(url==='oron-inspection:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {ask}=await import('../lib/oron/agent.ts');
const {seal,get}=await import('../lib/oron/store.ts');
const {ownerActions}=await import('../lib/oron/actions.ts');
const {renderTelegramReply}=await import('../lib/oron/format.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(options:{apis:('Date')[];now:number})=>void}}};
// Tuesday 20 Oct 2026 12:27 Europe/London (BST), the moment of the live report.
const NOW=Date.UTC(2026,9,20,11,27);
const THU_7PM='2026-10-22T18:00:00.000Z',FRI_7PM='2026-10-23T18:00:00.000Z';
function fixture(t:Context){
 t.mock.timers.enable({apis:['Date'],now:NOW});
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 const original=globalThis.fetch;
 const requests:{url:URL;method:string;body:unknown}[]=[];
 t.after(()=>{globalThis.fetch=original;});
 const busy:{start:string;end:string}[]=[];
 const inserted:unknown[]=[];
 const handle={profileEmail:'owner@example.com'};
 const telegram={sent:[] as {message_id:number;text:string}[],buttons:[] as {message_id:number;callback_data:string;label:string}[],answers:[] as string[]};
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));const method=init?.method||'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body):null;
  requests.push({url,method,body});
  if(url.hostname==='api.telegram.org'){
   const method=url.pathname.split('/').pop();
   if(method==='sendMessage'){const message_id=telegram.sent.length+1;telegram.sent.push({message_id,text:String(body.text)});return Response.json({ok:true,result:{message_id}});}
   if(method==='editMessageReplyMarkup'){const button=body.reply_markup.inline_keyboard[0][0];telegram.buttons.push({message_id:Number(body.message_id),callback_data:String(button.callback_data),label:String(button.text)});return Response.json({ok:true,result:true});}
   if(method==='answerCallbackQuery'){telegram.answers.push(String(body.text));return Response.json({ok:true,result:true});}
   throw new Error('Unexpected Telegram method '+method);
  }
  if(url.hostname==='api.openai.com')throw new Error('The model must not be called for a checked booking handoff');
  if(url.hostname==='gmail.googleapis.com'&&url.pathname==='/gmail/v1/users/me/profile')return Response.json({emailAddress:handle.profileEmail});
  if(url.hostname==='www.googleapis.com'&&/^\/calendar\/v3\/calendars\/primary\/events$/.test(url.pathname)&&method==='GET'){
   const min=Date.parse(url.searchParams.get('timeMin')!),max=Date.parse(url.searchParams.get('timeMax')!);
   return Response.json({items:busy.filter(item=>Date.parse(item.end)>min&&Date.parse(item.start)<max).map(item=>({id:'e-'+item.start,status:'confirmed',start:{dateTime:item.start},end:{dateTime:item.end}}))});
  }
  if(url.hostname==='www.googleapis.com'&&/^\/calendar\/v3\/calendars\/primary\/events$/.test(url.pathname)&&method==='POST'){
   inserted.push(body);
   return Response.json({id:body.id,htmlLink:'https://calendar.google.com/event?eid='+body.id,status:'confirmed',summary:body.summary,start:body.start,end:body.end,location:body.location??'',description:body.description??''});
  }
  if(url.hostname==='www.googleapis.com'&&/^\/calendar\/v3\/calendars\/primary\/events\/[a-v0-9]+$/.test(url.pathname)&&method==='GET'){
   const id=url.pathname.split('/').pop();const body=inserted.find(item=>(item as Data).id===id) as Data|undefined;
   if(!body)return new Response('{}',{status:404});
   return Response.json({id,htmlLink:'https://calendar.google.com/event?eid='+id,status:'confirmed',summary:body.summary,start:body.start,end:body.end,location:body.location??'',description:body.description??''});
  }
  throw new Error('Unexpected request '+method+' '+url.href);
 };
 const insert=(id:string,kind:string,data:unknown,at=NOW-60_000)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify({...(data as Data),createdAt:at,updatedAt:at}),at,at);
 const connect=async(options:{telegram?:boolean}={})=>{sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:NOW+3_600_000,googleScopes:['https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events'],googleConnectionId:'calendar-connection',...(options.telegram?{telegramChatId:'7001',telegramUserId:'9001'}:{})}));if(options.telegram){sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('owner','owner');environment.TELEGRAM_BOT_TOKEN='12345:abcdefghijklmnopqrstuvwx';}};
 const modelCalls=()=>requests.filter(item=>item.url.hostname==='api.openai.com').length;
 const actionCount=()=>(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get() as {n:number}).n;
 return {sqlite,requests,busy,inserted,insert,connect,modelCalls,actionCount,telegram,get profileEmail(){return handle.profileEmail;},set profileEmail(value:string){handle.profileEmail=value;}};
}
const BOOK_IT='Can you book that slot as "Bede <> Kassandra", no location yet, no notes';
const {handleUpdate,renderTelegramCalendarReview}=await import('../lib/oron/telegram.ts');
type Update={update_id:number;message?:unknown;callback_query?:unknown};
const message=(update_id:number,text:string):Update=>({update_id,message:{message_id:update_id,text,date:Math.floor(Date.now()/1000),chat:{id:7001,type:'private'},from:{id:9001,is_bot:false}}});
const tap=(update_id:number,button:{message_id:number;callback_data:string}):Update=>({update_id,callback_query:{id:'cb-'+update_id,data:button.callback_data,from:{id:9001,is_bot:false},message:{message_id:button.message_id,chat:{id:7001,type:'private'}}}});
type MockTimers={tick:(ms:number)=>void};
const timers=(t:Context)=>(t as unknown as {mock:{timers:MockTimers}}).mock.timers;
const draftRecord=async(id:string)=>(await get('owner','action',id))!;

async function cardFromTelegram(f:ReturnType<typeof fixture>){
 await handleUpdate(message(1,'Am I free for dinner Friday at 7pm?'));
 await handleUpdate(message(2,BOOK_IT));
 assert.equal(f.actionCount(),1);assert.equal(f.inserted.length,0);
 const [action]=await ownerActions().list('owner');
 const button=f.telegram.buttons.at(-1)!;assert.equal(button.label,'Approve & run');
 return {action,button};
}

test('passive re-inspection (web mount/focus) leaves the pending draft unchanged, so the original Telegram callback executes exactly once',async t=>{
 const f=fixture(t);await f.connect({telegram:true});
 const {action,button}=await cardFromTelegram(f);
 assert.equal(action.revision,2,'the review card inspection is the one real revision bump');
 const before=await get('owner','action',action.id);
 const actions=ownerActions();
 for(let i=0;i<3;i++){const again=await actions.inspect('owner',action.id,action.revision);assert.equal(again.revision,2);assert.equal(again.status,'draft');}
 const after=await get('owner','action',action.id);
 assert.equal(after!.targetInspectedAt,before!.targetInspectedAt,'passive viewing does not extend the inspection window');
 assert.equal(after!.targetPayloadHash,before!.targetPayloadHash);assert.deepEqual(after!.target,before!.target);
 await handleUpdate(tap(3,button));
 assert.equal(f.inserted.length,1,'the original exact-revision callback still runs once');
 assert.equal(f.telegram.sent.at(-1)!.text,'Ok booked');
 assert.equal((await actions.get('owner',action.id)).status,'succeeded');
 await handleUpdate(tap(4,button));
 assert.equal(f.inserted.length,1);assert.equal(f.modelCalls(),0);
});

test('a still-current exact approval survives re-inspection; expired, edited, changed-account and stale inspections still invalidate',async t=>{
 const f=fixture(t);await f.connect({telegram:true});
 const actions=ownerActions();
 const {action}=await cardFromTelegram(f);
 const approved=await actions.approve('owner',action.id,action.revision);
 assert.equal(approved.status,'approved');
 const again=await actions.inspect('owner',action.id,approved.revision);
 assert.equal(again.status,'approved');assert.equal(again.revision,approved.revision);assert.deepEqual(again.approval,approved.approval,'valid approval, id and expiry preserved');
 const done=await actions.execute('owner',action.id,again.revision);
 assert.equal(done.status,'succeeded');assert.equal(f.inserted.length,1);

 // Edited payload: re-verification clears approval and bumps the revision.
 const second=await ask('owner','Book Saturday at 7pm as "Bede <> Kassandra", no location, no notes',false,undefined,(await ownerActions().list('owner')).at(-1)!.conversationId!);
 const draft=await actions.get('owner',second.actionIds[0]);
 const inspected=await actions.inspect('owner',draft.id,draft.revision);
 const approvedTwo=await actions.approve('owner',draft.id,inspected.revision);
 const edited=await actions.edit('owner',draft.id,approvedTwo.revision,{...draft.payload,title:'Bede <> Kassandra (moved)'});
 assert.equal(edited.status,'draft');assert.equal(edited.approval,undefined);
 const reinspected=await actions.inspect('owner',draft.id,edited.revision);
 assert.equal(reinspected.revision,edited.revision+1,'a changed payload is a real re-inspection');

 // Expired approval: inspection drops it and returns a fresh draft revision.
 const approvedThree=await actions.approve('owner',draft.id,reinspected.revision);
 timers(t).tick(11*60_000);
 const afterExpiry=await actions.inspect('owner',draft.id,approvedThree.revision);
 assert.equal(afterExpiry.status,'draft');assert.equal(afterExpiry.approval,undefined);assert.equal(afterExpiry.revision,approvedThree.revision+1);
 await assert.rejects(actions.execute('owner',draft.id,afterExpiry.revision),/current approval/);

 // Stale inspection (older than the window) re-verifies with a new timestamp and revision.
 timers(t).tick(11*60_000);
 const stale=await actions.inspect('owner',draft.id,afterExpiry.revision);
 assert.equal(stale.revision,afterExpiry.revision+1);
 assert.equal((await draftRecord(draft.id)).targetInspectedAt,Date.now());

 // Changed connected account: target differs, so the approval is invalidated.
 const approvedFour=await actions.approve('owner',draft.id,stale.revision);
 f.profileEmail='someone-else@example.com';
 const switched=await actions.inspect('owner',draft.id,approvedFour.revision);
 assert.equal(switched.status,'draft');assert.equal(switched.approval,undefined);assert.equal(switched.target?.id,'someone-else@example.com');
 await assert.rejects(actions.execute('owner',draft.id,switched.revision));
 assert.equal(f.inserted.length,1,'only the first, validly approved action ever wrote');

 // Stale revision from a concurrent change is still a 409 (CAS), and a forgotten lineage message blocks even the no-op.
 await assert.rejects(actions.inspect('owner',draft.id,approvedFour.revision),/changed/);
 const lineage=(await draftRecord(draft.id)).contextMessageRefs as {id:string}[];
 f.sqlite.prepare("DELETE FROM records WHERE kind='message' AND id=?").run(lineage[0].id);
 await assert.rejects(actions.inspect('owner',draft.id,switched.revision),/changed/);
});

test('/review re-presents the same pending draft after the card expired: fresh exact challenge, no new draft, no write, no model; stale taps never execute',async t=>{
 const f=fixture(t);await f.connect({telegram:true});
 const {action,button}=await cardFromTelegram(f);
 timers(t).tick(11*60_000);
 await handleUpdate(tap(3,button));
 assert.match(f.telegram.answers.at(-1)!,/expired or changed/);assert.equal(f.inserted.length,0,'an expired callback never executes');
 const sentBefore=f.telegram.sent.length;
 await handleUpdate(message(4,'/review'));
 assert.equal(f.actionCount(),1,'no new draft');assert.equal(f.modelCalls(),0);assert.equal(f.inserted.length,0);
 // Current contract: the concise human review card renders the SAME saved payload (exact title and local time), with no internal identifiers or Sources.
 const review=f.telegram.sent.slice(sentBefore).find(item=>item.text.startsWith('Here’s the calendar draft:'));
 assert.ok(review);assert.match(review.text,/“Bede <> Kassandra”/);assert.match(review.text,/Fri 23 Oct 2026, 7 pm–8:30 pm BST/,'the fixture date and local time are in the transmitted card');assert.doesNotMatch(review.text,/\bSources\b|Calendar ID|Verified account/);
 const reopened=await ownerActions().get('owner',action.id);
 assert.equal(review.text,renderTelegramCalendarReview(reopened.payload as Parameters<typeof renderTelegramCalendarReview>[0]),'the card is rendered from the exact stored payload');
 assert.equal(reopened.payload.kind,'calendar');assert.equal(reopened.target?.type,'account');assert.equal(reopened.status,'draft');
 const fresh=f.telegram.buttons.at(-1)!;
 assert.notEqual(fresh.callback_data,button.callback_data);assert.equal(fresh.message_id,review.message_id);
 assert.equal((await ownerActions().get('owner',action.id)).revision,action.revision+1,'an inspection older than the window is re-verified once; the fresh card binds that revision');
 await handleUpdate(tap(5,button));
 assert.equal(f.inserted.length,0,'the old card stays dead');
 await handleUpdate(tap(6,fresh));
 assert.equal(f.inserted.length,1);assert.equal(f.telegram.sent.at(-1)!.text,'Ok booked');
 await handleUpdate(tap(7,fresh));
 assert.equal(f.inserted.length,1,'a repeated tap never inserts again');
 // Telegram retrying the same update is deduplicated by the update row.
 await handleUpdate(tap(6,fresh));
 assert.equal(f.inserted.length,1);
});

test('/review with nothing pending, with several pending drafts, with an exact id, and from a non-owner chat',async t=>{
 const f=fixture(t);await f.connect({telegram:true});
 await handleUpdate(message(1,'/review'));
 assert.equal(f.telegram.sent.at(-1)!.text,'Nothing’s waiting for review.');
 const friday=await ask('owner','Am I free for dinner Friday at 7pm?');
 const first=await ask('owner',BOOK_IT,false,undefined,friday.conversation.id);
 const second=await ask('owner','Book Saturday at 7pm as "Lunch with Sam", no location, no notes',false,undefined,friday.conversation.id);
 assert.equal(f.actionCount(),2);
 await handleUpdate(message(2,'/review'));
 const choices=f.telegram.sent.at(-1)!.text;
 assert.match(choices,/^Which draft should I reopen\?/);assert.match(choices,new RegExp(`/review ${first.actionIds[0]}`));assert.match(choices,new RegExp(`/review ${second.actionIds[0]}`));
 assert.equal(f.telegram.buttons.length,0,'no card while the choice is ambiguous');
 await handleUpdate(message(3,`/review ${second.actionIds[0]}`));
 const review=f.telegram.sent.at(-1)!.text;
 assert.match(review,/^Here’s the calendar draft:/);assert.match(review,/“Lunch with Sam”/);assert.match(review,/Sat 24 Oct 2026, 7 pm–8:30 pm BST/,'the fixture date and local time are in the transmitted card');assert.doesNotMatch(review,/\bAt\b|Note:/,'blank location and notes are not invented');assert.equal(f.telegram.buttons.length,1);
 const exact=await ownerActions().get('owner',second.actionIds[0]);
 assert.equal(review,renderTelegramCalendarReview(exact.payload as Parameters<typeof renderTelegramCalendarReview>[0]),'/review <id> reopens exactly that stored draft');
 assert.equal(exact.status,'draft');assert.equal(exact.target?.type,'account');
 await handleUpdate(message(4,'/review not-an-action'));
 assert.equal(f.telegram.sent.at(-1)!.text,"That draft’s no longer waiting. Send /review to see the current drafts.");
 assert.equal(f.inserted.length,0);assert.equal(f.modelCalls(),0);assert.equal(f.actionCount(),2);
 // Another chat/user is ignored entirely: no card, no challenge, nothing stored.
 const sent=f.telegram.sent.length;
 await handleUpdate({update_id:9,message:{message_id:9,text:'/review',date:Math.floor(Date.now()/1000),chat:{id:7002,type:'private'},from:{id:9002,is_bot:false}}});
 assert.equal(f.telegram.sent.length,sent);assert.equal(f.telegram.buttons.length,1);
});
