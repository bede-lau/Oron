import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronInboxTelegramTestEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-inbox-telegram-test:env', shortCircuit: true };
    if (specifier === './agent' && context.parentURL?.endsWith('/lib/oron/telegram.ts')) return { url: 'oron-inbox-telegram-test:agent', shortCircuit: true };
    if (specifier === './inbox-generation' && context.parentURL?.endsWith('/lib/oron/inbox.ts')) return { url: 'oron-inbox-telegram-test:generation', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-inbox-telegram-test:env') return { format: 'module', source: 'export const env=globalThis.__oronInboxTelegramTestEnv;', shortCircuit: true };
    if (url === 'oron-inbox-telegram-test:agent') return { format: 'module', source: 'export const ask=(...args)=>globalThis.__oronInboxTelegramAsk(...args);', shortCircuit: true };
    if (url === 'oron-inbox-telegram-test:generation') return { format: 'module', source: 'export const generateInboxDraft=(...args)=>globalThis.__oronGenerateInboxDraft(...args);', shortCircuit: true };
    return next(url, context);
  },
});

type SqlValue = SQLInputValue;
type Statement = {
  bind: (...values: SqlValue[]) => Statement;
  first: <T>() => Promise<T | null>;
  all: <T>() => Promise<{ results: T[] }>;
  run: () => Promise<{ success: boolean; meta: { changes: number } }>;
};
const sqlite = new DatabaseSync(':memory:');
sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)');
const prepare = (sql: string, values: SqlValue[] = []): Statement => ({
  bind: (...bound) => prepare(sql, bound),
  first: async <T>() => (sqlite.prepare(sql).get(...values) ?? null) as T | null,
  all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
  run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
});
const database = {
  prepare,
  batch: async (statements: Statement[]) => {
    sqlite.exec('BEGIN');
    try {
      const result = [];
      for (const statement of statements) result.push(await statement.run());
      sqlite.exec('COMMIT');
      return result;
    } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  },
} as unknown as D1Database;

const OWNER = 'inbox-owner';
const OTHER = 'different-owner';
const TOKEN = '55555:inbox-test-secret-token';
const OWNER_CHAT = '777001';
const OWNER_USER = '777001';
const CONTACT_CHAT = '888002';
const BUSINESS_ID = 'business-connection-1';
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
type Payload = Record<string, unknown>;
let apiCalls: { method: string; payload: Payload }[] = [];
let mediaRequests: string[] = [];
let routingCalls: Payload[] = [];
let decisions: Array<{ name: string; args?: Payload; before?: () => Promise<void> }> = [];
let generalQuestions: string[] = [];
let apiMessageId = 100;
let generated: { owner: string; event: Payload; history: unknown[] }[] = [];
let bucket = new Map<string, Uint8Array>();
let businessEnabled = true;
let reviewSendGate: { started: () => void; wait: Promise<void> } | null = null;
let mediaBytes = JPEG;
let mediaPath = 'photos/contact.jpg';
let reportedMediaSize = JPEG.byteLength;
let generatedReply: { text: string; needsInput: string | null } = { text: 'Thanks, I will follow up.', needsInput: null };

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === 'api.openai.com') {
    const body=JSON.parse(String(init?.body ?? '{}')) as Payload;
    routingCalls.push(body);
    const decision=decisions.shift();
    assert.ok(decision,'the scoped router must have a fixture decision');
    await decision.before?.();
    return Response.json({output:[{type:'function_call',name:decision.name,arguments:JSON.stringify(decision.args??{})}]});
  }
  if (url.hostname !== 'api.telegram.org') throw new Error(`Unexpected external request to ${url.origin}`);
  if (url.pathname.startsWith('/file/bot')) {
    mediaRequests.push(url.pathname);
    if (!url.pathname.endsWith('/' + mediaPath)) throw new Error(`Unexpected media path ${url.pathname}`);
    return new Response(mediaBytes, { headers: { 'content-type': 'image/jpeg', 'content-length': String(mediaBytes.byteLength) } });
  }
  const [bot, method] = url.pathname.split('/').slice(1);
  assert.equal(bot, `bot${TOKEN}`, 'only the encrypted owner bot token reaches Telegram');
  const payload = JSON.parse(String(init?.body ?? '{}')) as Payload;
  apiCalls.push({ method, payload });
  if (method === 'getFile') return Response.json({ ok: true, result: { file_id: payload.file_id, file_path: mediaPath, file_size: reportedMediaSize } });
  if (method === 'getBusinessConnection') return Response.json({ ok: true, result: {
    id: BUSINESS_ID, user: { id: Number(OWNER_USER) }, user_chat_id: Number(OWNER_CHAT), is_enabled: businessEnabled, rights: { can_reply: true },
  } });
  if (method === 'sendMessage') {
    if (!payload.business_connection_id && reviewSendGate) {
      const gate = reviewSendGate; reviewSendGate = null; gate.started(); await gate.wait;
    }
    return Response.json({ ok: true, result: { message_id: ++apiMessageId, chat: { id: payload.chat_id } } });
  }
  if (method === 'answerCallbackQuery' || method === 'editMessageReplyMarkup') return Response.json({ ok: true, result: true });
  throw new Error(`Unexpected Telegram API method ${method}`);
}) as typeof fetch;

const { seal, saveSettings, keySet } = await import('../lib/oron/store.ts');
const { ownerInbox, inboxHash, INBOX_IMAGE_LIMIT } = await import('../lib/oron/inbox.ts');
const { handleInboxTelegramUpdate } = await import('../lib/oron/inbox-telegram.ts');
const { webhookRequest, handleUpdate } = await import('../lib/oron/telegram.ts');
const { conversationStore } = await import('../lib/oron/conversations.ts');
runtimeEnv.DB = database;
const store = ownerInbox();
const fakeAgentAsk = async (owner: string, message: string, _web: boolean, _scope: unknown, conversationId: string,
  {turn}: {turn: import('../lib/oron/turn-guard').TurnFence}) => {
  generalQuestions.push(message);
  const reply = { summary:'Normal chat got the question', sections:[], sources:[], followUp:null };
  const saved = await conversationStore(database).append(owner,conversationId,message,reply,{},[],undefined,turn);
  assert.ok(saved);
  return {reply,...saved};
};
(globalThis as Record<string, unknown>).__oronInboxTelegramAsk = fakeAgentAsk;
(globalThis as Record<string, unknown>).__oronGenerateInboxDraft = async (owner: string, message: Payload, history: unknown[]) => {
  generated.push({ owner, event: message, history });
  const sourceRaw = JSON.stringify({ content: 'A private source', status: 'ready', accessStatus: 'available', revision: 1 });
  const source = await database.prepare("SELECT updated_at FROM records WHERE owner=? AND kind='source' AND id='source-1'").bind(owner).first<{ updated_at: number }>();
  const evidence = source ? [{ kind: 'source', id: 'source-1', updatedAt: source.updated_at, hash: await inboxHash(sourceRaw) }] : [];
  return { ...generatedReply, citations: [], evidence, connectionGuards: [], expiresAt: Date.now() + 60_000 };
};

beforeEach(async () => {
  sqlite.exec('DELETE FROM records; DELETE FROM keys; DELETE FROM telegram_updates;');
  runtimeEnv.DB = database;
  runtimeEnv.TOKEN_ENCRYPTION_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(11)));
  runtimeEnv.TELEGRAM_BOT_TOKEN = undefined;
  runtimeEnv.TELEGRAM_WEBHOOK_SECRET = 'fixture-signed-inbox-hook';
  runtimeEnv.MODEL_FIRST_ROUTER = 'false';
  runtimeEnv.OPENAI_API_KEY = 'synthetic-inbox-model';
  routingCalls=[]; decisions=[]; generalQuestions=[];
  runtimeEnv.BUCKET = {
    put: async (key: string, value: Uint8Array) => { bucket.set(key, new Uint8Array(value)); },
    get: async (key: string) => { const value = bucket.get(key); return value ? { arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) } : null; },
  };
  apiCalls = []; mediaRequests = []; apiMessageId = 100; generated = []; bucket = new Map(); businessEnabled = true; reviewSendGate = null;
  generatedReply = { text: 'Thanks, I will follow up.', needsInput: null };
  mediaBytes = JPEG; mediaPath = 'photos/contact.jpg'; reportedMediaSize = JPEG.byteLength;
  await keySet('owner', OWNER);
  await saveSettings(OWNER, { telegramToken: await seal(TOKEN, OWNER), telegramChatId: OWNER_CHAT, telegramUserId: OWNER_USER });
  await store.configure(OWNER, true);
});
after(() => { globalThis.fetch = originalFetch; sqlite.close(); });

async function connectBusiness(owner = OWNER) {
  return handleInboxTelegramUpdate(owner, { business_connection: {
    id: BUSINESS_ID, user: { id: Number(OWNER_USER) }, user_chat_id: Number(OWNER_CHAT), is_enabled: true, rights: { can_reply: true },
  } });
}
function incoming(overrides: Payload = {}) {
  return {
    business_message: {
      business_connection_id: BUSINESS_ID,
      message_id: 501,
      date: Math.floor(Date.now() / 1000),
      chat: { id: Number(CONTACT_CHAT), type: 'private' },
      from: { id: Number(CONTACT_CHAT), is_bot: false, first_name: 'Ada' },
      text: 'Can you send the updated notes?',
      ...overrides,
    },
  };
}
async function latestDraft(owner = OWNER, messageId?: string) {
  const items = await store.list(owner);
  assert.ok(items.length);
  const selected = messageId ? items.find(item => item.event.messageId === messageId) : items[0];
  assert.ok(selected);
  return selected;
}
function callback(draft: Awaited<ReturnType<typeof latestDraft>>, action: 'a' | 'e' | 'r', overrides: Payload = {}) {
  const review = draft.review!;
  return { callback_query: {
    id: `callback-${action}-${apiMessageId}`,
    from: { id: Number(OWNER_USER), is_bot: false },
    message: { message_id: review.messageId, chat: { id: Number(OWNER_CHAT), type: 'private' } },
    data: `oi:${review.nonce}:${action}`,
    ...overrides,
  } };
}
async function seedSource() {
  const data = { content: 'A private source', status: 'ready', accessStatus: 'available', revision: 1 };
  const now = Date.now();
  await database.prepare("INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,'source',?,?,?)").bind('source-1', OWNER, JSON.stringify(data), now, now).run();
}

test('Business Bot inbound text and image generate a sourced draft, Telegram review gates exact one-shot send, and callback retry cannot resend', async () => {
  await seedSource();
  await connectBusiness();
  const update = incoming({
    from: { id: Number(CONTACT_CHAT), is_bot: false, first_name: 'Ada\nLovelace' },
    text: 'Can you send the updated\nnotes?',
    photo: [
    { file_id: 'small-photo', file_size: 10 },
    { file_id: 'large-photo', file_size: JPEG.byteLength },
    { file_id: 'oversized-photo', file_size: 4 * 1024 * 1024 + 1 },
  ] });
  assert.equal(await handleInboxTelegramUpdate(OWNER, update), true);
  const draft = await latestDraft(OWNER, '501');
  assert.equal(draft.status, 'draft');
  assert.equal(draft.event.text, 'Can you send the updated\nnotes?');
  assert.equal(draft.event.image?.data, '', 'image bytes stay in the private bucket, not the draft record');
  assert.deepEqual(draft.evidence.map(item => [item.kind, item.id]), [['source', 'source-1']]);
  assert.equal(generated.length, 1);
  assert.equal(generated[0].owner, OWNER);
  assert.equal((generated[0].event.image as Payload).data, btoa(String.fromCharCode(...JPEG)));
  assert.equal(apiCalls.some(call => call.method === 'getFile' && call.payload.file_id === 'large-photo'), true);
  assert.equal(apiCalls.some(call => call.method === 'getFile' && call.payload.file_id === 'oversized-photo'), false);
  const beforeApproval = apiCalls.filter(call => call.method === 'sendMessage');
  assert.equal(beforeApproval.length, 1, 'the owner receives a review card before any contact send');
  assert.equal('business_connection_id' in beforeApproval[0].payload, false);
  assert.equal(apiCalls.some(call => call.method === 'sendMessage' && call.payload.chat_id === CONTACT_CHAT), false);
  const card = String(beforeApproval[0].payload.text);
  assert.match(card, /^Ada Lovelace · Telegram Business\n“Can you send the updated notes\?”\nImage attached\n\nThanks, I will follow up\.$/);
  assert.equal(card.includes(CONTACT_CHAT), false);
  assert.doesNotMatch(card, /Chat ID:|Incoming:|Draft:|Revision|expires|Approval sends/);
  assert.deepEqual(
    (apiCalls.find(call => call.method === 'editMessageReplyMarkup')!.payload.reply_markup as Payload).inline_keyboard,
    [[
      { text: 'Approve & send', callback_data: `oi:${draft.review!.nonce}:a` },
      { text: 'Edit reply', callback_data: `oi:${draft.review!.nonce}:e` },
      { text: 'Reject', callback_data: `oi:${draft.review!.nonce}:r` },
    ]],
  );
  assert.equal(apiCalls.some(call => call.method === 'editMessageReplyMarkup'), true);

  const approval = callback(draft, 'a');
  await handleInboxTelegramUpdate(OWNER, approval);
  assert.equal((await store.get(OWNER, draft.id)).status, 'sent');
  const businessSends = apiCalls.filter(call => call.method === 'sendMessage' && call.payload.business_connection_id === BUSINESS_ID);
  assert.equal(businessSends.length, 1);
  assert.equal(businessSends[0].payload.chat_id, CONTACT_CHAT);
  assert.equal(businessSends[0].payload.text, 'Thanks, I will follow up.');
  assert.equal((await store.get(OWNER, draft.id)).delivery?.providerMessageId, '102');
  await handleInboxTelegramUpdate(OWNER, approval);
  assert.equal(apiCalls.filter(call => call.method === 'sendMessage' && call.payload.business_connection_id === BUSINESS_ID).length, 1);
  await handleInboxTelegramUpdate(OWNER, incoming({ message_id: 509, text: undefined, photo: [{ file_id: 'image-only', file_size: JPEG.byteLength }] }));
  const imageOnlyCard = apiCalls.filter(call => call.method === 'sendMessage' && !call.payload.business_connection_id).at(-1)!;
  assert.equal(imageOnlyCard.payload.text, 'Ada · Telegram Business\nImage attached\n\nThanks, I will follow up.');
});

test('WhatsApp review cards use a friendly LID fallback and retain an exact maximum-length draft', async () => {
  const accountId = '447700900001@s.whatsapp.net', lid = '1234567890@lid';
  await connectBusiness();
  await store.connect(OWNER, 'whatsapp', accountId, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  const event = (messageId: string, chatId = lid) => ({
    provider: 'whatsapp', accountId, chatId, senderId: chatId, messageId,
    receivedAt: Date.now(), chatType: 'private', incoming: true, isBot: false,
    senderName: '', text: 'Please review this updated note before I send it. '.repeat(5),
  });
  const short = await store.ingest(OWNER, event('wa-lid-1')); assert.ok(short);
  await store.process(OWNER, short!.id);
  const firstCard = String(apiCalls.find(call => call.method === 'sendMessage' && !call.payload.business_connection_id)!.payload.text);
  assert.match(firstCard, /^WhatsApp contact \(7890\) · WhatsApp\n“.*”\n\nThanks, I will follow up\.$/);
  const preview = firstCard.split('\n')[1];
  assert.ok(preview.length <= 100);
  assert.ok(preview.endsWith('”'));
  assert.ok(preview.includes('…'));
  assert.equal(firstCard.includes(lid), false);
  assert.equal(firstCard.includes('@lid'), false);

  const exact = 'x'.repeat(3000);
  generatedReply = { text: exact, needsInput: null };
  const longDraft = await store.ingest(OWNER, event('wa-lid-2')); assert.ok(longDraft);
  await store.process(OWNER, longDraft!.id);
  const cards = apiCalls.filter(call => call.method === 'sendMessage' && !call.payload.business_connection_id);
  const maxDraftCard = String(cards[1].payload.text);
  assert.ok(maxDraftCard.endsWith(exact), 'the complete maximum-length outgoing draft remains exact');
  assert.ok(maxDraftCard.length <= 4096);

  generatedReply = { text: 'Thanks, I will follow up.', needsInput: null };
  const phoneChat = '15551234567@s.whatsapp.net';
  const phoneDraft = await store.ingest(OWNER, event('wa-phone-3', phoneChat)); assert.ok(phoneDraft);
  await store.process(OWNER, phoneDraft!.id);
  const phoneCard = String(apiCalls.filter(call => call.method === 'sendMessage' && !call.payload.business_connection_id)[2].payload.text);
  assert.match(phoneCard, /^\+15551234567 · WhatsApp\n/);
  assert.equal(phoneCard.includes(phoneChat), false);

  generatedReply = { text: '', needsInput: 'Which date should I use?\nPlease clarify.' };
  await handleInboxTelegramUpdate(OWNER, incoming({ message_id: 503, text: 'Need one detail?' }));
  const needsInputCard = String(apiCalls.filter(call => call.method === 'sendMessage' && !call.payload.business_connection_id)[3].payload.text);
  assert.equal(needsInputCard, 'Ada · Telegram Business\n“Need one detail?”\n\nFor you: Which date should I use? Please clarify.');
  assert.doesNotMatch(needsInputCard, /Draft:|Waiting for your input|Reply draft|Revision|expires/);
  const needsInputDraft = await latestDraft(OWNER, '503');
  const needsInputButtons = (apiCalls.findLast(call => call.method === 'editMessageReplyMarkup')!.payload.reply_markup as Payload).inline_keyboard as { callback_data: string }[][];
  assert.deepEqual(needsInputButtons.flat().map(button => button.callback_data), [
    `oi:${needsInputDraft.review!.nonce}:e`, `oi:${needsInputDraft.review!.nonce}:r`,
  ], 'a question-only draft has edit and reject controls without an approval button');
});

test('Telegram edit callback creates a force reply, owner text creates a new revision, and rejection never sends', async () => {
  await connectBusiness();
  await handleInboxTelegramUpdate(OWNER, incoming());
  const original = await latestDraft(OWNER, '501');
  await handleInboxTelegramUpdate(OWNER, callback(original, 'e'));
  const prompt = apiCalls.findLast(call => call.method === 'sendMessage' && (call.payload.reply_markup as Payload | undefined)?.force_reply === true);
  assert.ok(prompt, 'edit callback sends Telegram force-reply prompt');
  assert.equal(prompt.payload.chat_id, OWNER_CHAT);
  assert.equal(apiCalls.filter(call => call.method === 'sendMessage' && call.payload.business_connection_id === BUSINESS_ID).length, 0);

  await handleUpdate({ update_id: 77,message: {
    chat: { id: Number(OWNER_CHAT), type: 'private' }, from: { id: Number(OWNER_USER), is_bot: false },
    reply_to_message: { message_id: apiMessageId }, text: 'Please use this complete replacement reply.',
  } });
  const edited = await store.get(OWNER, original.id);
  assert.equal(edited.revision, original.revision + 1);
  assert.equal(edited.text, 'Please use this complete replacement reply.');
  assert.equal(edited.status, 'draft');
  assert.notEqual(edited.review?.nonce, original.review?.nonce);

  const sendsBeforeStaleClick = apiCalls.filter(call => call.method === 'sendMessage' && call.payload.business_connection_id === BUSINESS_ID).length;
  await handleInboxTelegramUpdate(OWNER, callback(original, 'a'));
  assert.equal(apiCalls.filter(call => call.method === 'sendMessage' && call.payload.business_connection_id === BUSINESS_ID).length, sendsBeforeStaleClick, 'old approval binding cannot send an edited revision');
  await handleInboxTelegramUpdate(OWNER, callback(edited, 'r'));
  assert.equal((await store.get(OWNER, edited.id)).status, 'rejected');
  assert.equal(apiCalls.filter(call => call.method === 'sendMessage' && call.payload.business_connection_id === BUSINESS_ID).length, 0);
});

test('Telegram routes an inbox replacement or an unrelated question before changing the exact draft', async () => {
  runtimeEnv.MODEL_FIRST_ROUTER='true';
  await connectBusiness();
  await handleInboxTelegramUpdate(OWNER, incoming({text:'PRIVATE_MESSAGE_EVIDENCE'}));
  const original = await latestDraft(OWNER,'501');
  await handleInboxTelegramUpdate(OWNER,callback(original,'e'));
  const promptId=apiMessageId;
  const send=async(id:number,text:string,extra:Payload={})=>{
    const body={update_id:id,message:{message_id:id,chat:{id:Number(OWNER_CHAT),type:'private'},from:{id:Number(OWNER_USER)},
      reply_to_message:{message_id:promptId},text,...extra}};
    const response=await webhookRequest(new Request('https://oron.example.test/api/telegram/webhook',{
      method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'fixture-signed-inbox-hook'},body:JSON.stringify(body),
    }),{waitUntil(){}});
    assert.equal(response.status,200,await response.text());
  };
  const current=()=>store.get(OWNER,original.id);
  const businessSends=()=>apiCalls.filter(call=>call.method==='sendMessage'&&call.payload.business_connection_id===BUSINESS_ID).length;
  decisions.push({name:'continue_owner_conversation'});
  await send(7001,'What’s on my calendar tomorrow?');
  assert.deepEqual(generalQuestions,['What’s on my calendar tomorrow?']);
  assert.equal((await current()).revision,original.revision);
  assert.equal(routingCalls.length,1);
  const routed=String(routingCalls[0].input);
  assert.match(routed,/What’s on my calendar tomorrow/);
  assert.doesNotMatch(routed,/PRIVATE_MESSAGE_EVIDENCE|Thanks, I will follow up|777001|inbox-/);

  decisions.push({name:'edit_inbox_reply',args:{replacement:'Invented text'}});
  await send(7002,'Thanks for the invite!');
  assert.equal((await current()).revision,original.revision,'model parameters can never replace the saved draft');
  await send(7003,'Forwarded replacement',{forward_date:10});
  assert.equal((await current()).revision,original.revision);
  assert.equal(routingCalls.length,2,'forwarded text never reaches the inbox edit selector');
  decisions.push({name:'edit_inbox_reply',before:async()=>assert.equal((await current()).revision,original.revision)});
  await send(7004,'Thanks for the invite!\nI’ll be there.');
  await send(7004,'Thanks for the invite!\nI’ll be there.');
  const edited=await current();
  assert.equal(edited.revision,original.revision+1);
  assert.equal(edited.text,'Thanks for the invite!\nI’ll be there.');
  assert.equal(edited.status,'draft');
  assert.equal(edited.review?.chatId,OWNER_CHAT);
  assert.notEqual(edited.review?.nonce,original.review?.nonce);
  assert.equal(routingCalls.length,3);
  assert.equal(businessSends(),0);
});

test('Telegram will not use an edit prompt that changed during routing or belonged to an old pairing', async () => {
  runtimeEnv.MODEL_FIRST_ROUTER='true';
  await connectBusiness();
  await handleInboxTelegramUpdate(OWNER,incoming());
  const original=await latestDraft(OWNER,'501');
  await handleInboxTelegramUpdate(OWNER,callback(original,'e'));
  const promptId=apiMessageId, key=`inbox-edit:${OWNER}:${promptId}`;
  const raw=String((sqlite.prepare("SELECT value FROM keys WHERE key=?").get(key) as Payload).value);
  const send=(id:number,chatId:string)=>handleUpdate({update_id:id,message:{message_id:id,
    chat:{id:Number(chatId),type:'private'},from:{id:Number(chatId)},reply_to_message:{message_id:promptId},text:'Private replacement'}});
  decisions.push({name:'edit_inbox_reply',before:async()=>await keySet(key,JSON.stringify({...JSON.parse(raw),id:'another-draft'}))});
  await send(7021,OWNER_CHAT);
  assert.equal((await store.get(OWNER,original.id)).revision,original.revision);
  assert.match(String(apiCalls.filter(call=>call.method==='sendMessage').at(-1)?.payload.text),/changed/i);

  await keySet(key,raw);
  const rotated='777009';
  const before=apiCalls.length;
  decisions.push({name:'edit_inbox_reply',before:async()=>await saveSettings(OWNER,{
    telegramToken:await seal(TOKEN,OWNER),telegramChatId:rotated,telegramUserId:rotated,
  })});
  await send(7022,OWNER_CHAT);
  assert.equal(apiCalls.length,before,'re-pairing during selection prevents old prompt delivery');
  await send(7023,rotated);
  assert.equal(routingCalls.length,2,'a message id reused by the new chat cannot open the old edit prompt');
  assert.equal((await store.get(OWNER,original.id)).revision,original.revision);
  assert.deepEqual(generalQuestions,['Private replacement']);
  assert.equal(apiCalls.some(call=>call.payload.business_connection_id===BUSINESS_ID&&call.method==='sendMessage'),false);
});

test('wrong owner, business account, groups, bots, edits, deletions, and owner sends are isolated or invalidate the draft', async () => {
  await connectBusiness();
  await handleInboxTelegramUpdate(OTHER, incoming());
  assert.equal((await store.list(OTHER)).length, 0);
  await handleInboxTelegramUpdate(OWNER, incoming({ business_connection_id: 'wrong-business-account' }));
  await handleInboxTelegramUpdate(OWNER, incoming({ chat: { id: -100123, type: 'group' } }));
  await handleInboxTelegramUpdate(OWNER, incoming({ from: { id: Number(CONTACT_CHAT), is_bot: true } }));
  assert.equal((await store.list(OWNER)).length, 0);

  await handleInboxTelegramUpdate(OWNER, incoming());
  let draft = await latestDraft(OWNER, '501');
  await handleInboxTelegramUpdate(OWNER, { edited_business_message: {
    business_connection_id: BUSINESS_ID, chat: { id: Number(CONTACT_CHAT), type: 'private' }, message_id: 501,
  } });
  assert.equal((await store.get(OWNER, draft.id)).status, 'superseded');

  await handleInboxTelegramUpdate(OWNER, incoming({ message_id: 502 }));
  draft = await latestDraft(OWNER, '502');
  await handleInboxTelegramUpdate(OWNER, incoming({ message_id: 503, from: { id: Number(OWNER_USER), is_bot: false } }));
  assert.equal((await store.get(OWNER, draft.id)).status, 'superseded', 'an owner-authored Business message invalidates pending drafts in that chat');

  await handleInboxTelegramUpdate(OWNER, incoming({ message_id: 504 }));
  draft = await latestDraft(OWNER, '504');
  await handleInboxTelegramUpdate(OWNER, { deleted_business_messages: {
    business_connection_id: BUSINESS_ID, chat: { id: Number(CONTACT_CHAT), type: 'private' }, message_ids: [504],
  } });
  assert.equal((await store.get(OWNER, draft.id)).status, 'superseded');
  assert.equal(apiCalls.filter(call => call.method === 'sendMessage' && call.payload.business_connection_id === BUSINESS_ID).length, 0);
});

test('a message changed during Telegram review delivery is not left with an actionable approval binding', async () => {
  await connectBusiness();
  let started!: () => void; let release!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  reviewSendGate = { started: () => started(), wait };
  const processing = handleInboxTelegramUpdate(OWNER, incoming());
  await began;
  const draft = await latestDraft(OWNER, '501');
  await store.invalidate(OWNER, { provider: 'telegram', accountId: BUSINESS_ID, chatId: CONTACT_CHAT, messageId: 'outgoing-edit' });
  release(); await processing;
  const saved = await store.get(OWNER, draft.id);
  assert.equal(saved.status, 'superseded');
  assert.equal(saved.review, null);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM keys WHERE key LIKE 'inbox-review:%'").get()?.count, 0);
  assert.equal(apiCalls.some(call => call.method === 'editMessageReplyMarkup'), false, 'no approval button is exposed after invalidation wins');
  assert.equal(apiCalls.filter(call => call.method === 'sendMessage' && call.payload.business_connection_id === BUSINESS_ID).length, 0);
});

test('Telegram image paths and downloads are bounded; unsafe or oversized media becomes an explicit unavailable notice', async () => {
  await connectBusiness();
  mediaPath = '../private/token';
  await handleInboxTelegramUpdate(OWNER, incoming({ message_id: 601, photo: [{ file_id: 'unsafe-path-photo', file_size: 4 }] }));
  let draft = await latestDraft(OWNER, '601');
  assert.equal(draft.event.image, undefined);
  assert.match(draft.event.text, /Image unavailable/);
  assert.equal(apiCalls.some(call => call.method === 'getFile' && call.payload.file_id === 'unsafe-path-photo'), true);
  assert.deepEqual(mediaRequests, [], 'unsafe Telegram file paths never form an authenticated media URL');

  mediaPath = 'photos/contact.jpg';
  reportedMediaSize = JPEG.byteLength;
  mediaBytes = new Uint8Array(INBOX_IMAGE_LIMIT + 1);
  await handleInboxTelegramUpdate(OWNER, incoming({ message_id: 602, photo: [{ file_id: 'oversized-download', file_size: 4 }] }));
  draft = await latestDraft(OWNER, '602');
  assert.equal(draft.event.image, undefined);
  assert.match(draft.event.text, /Image unavailable/);
  assert.equal(mediaRequests.length, 1);
  assert.equal(apiCalls.filter(call => call.method === 'sendMessage' && call.payload.business_connection_id === BUSINESS_ID).length, 0);
});

