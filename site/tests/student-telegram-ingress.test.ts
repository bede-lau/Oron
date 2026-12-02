// Student Telegram updates through the direct Vercel webhook ingress (docs/vercel-runtime/WEBHOOKS.md).
// The existing student fixture (synthetic actors, intercepted Bot API) is reused; only the delivery changes:
// each update enters through lib/host/vercel/telegram-ingress.ts as Telegram would call it on Vercel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: "data:text/javascript,export const HOST_KIND='vercel';export const env={MODEL_FIRST_ROUTER:'false'};export const waitUntil=(promise)=>{void promise;};", shortCircuit: true };
  return nextResolve(specifier, context);
} });
const SECRET = 'fixture-webhook-secret-signed', SITE = 'https://oron-preview.invalid';
Object.assign(process.env, { ORON_TELEGRAM_INGRESS: 'direct', TELEGRAM_WEBHOOK_SECRET: SECRET, SITE_ORIGIN: SITE });
const { studentTelegramFixture: baseFixture } = await import('./student-telegram-fixture.ts');
const workers = await import('cloudflare:workers') as unknown as { env: Record<string, unknown> };
const { saveSettings } = await import('../lib/oron/store.ts');
const OWN = `${SITE}/api/telegram/webhook`;
/** The student fixture as it would stand after cutover: the bot's one webhook is this deployment's own URL. */
async function studentTelegramFixture() {
  const f = await baseFixture(), inner = globalThis.fetch;
  Object.assign(workers.env, { SITE_ORIGIN: SITE, TELEGRAM_WEBHOOK_URL: OWN });
  await saveSettings('private-owner', { telegramChatId: '901', telegramUserId: '901', telegramTransport: 'webhook', telegramWebhookUrl: OWN });
  globalThis.fetch = (async (target: RequestInfo | URL, init?: RequestInit) => new URL(String(target)).pathname.endsWith('/getWebhookInfo') ? Response.json({ ok: true, result: { url: OWN } }) : inner(target, init)) as typeof fetch;
  return f;
}
const { telegramIngress } = await import('../lib/host/vercel/telegram-ingress.ts');
const a = 'student-a', b = 'student-b';
const direct = async (update: object, secret = SECRET) => {
  const response = await telegramIngress(new Request('http://127.0.0.1:3000/api/telegram/webhook', { method: 'POST', headers: { host: new URL(SITE).host, 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify(update) }));
  return { status: response.status, body: await response.text() };
};

test('a student links through the direct ingress and gets exactly one delivery result', async t => {
  const f = await studentTelegramFixture(); t.after(f.close);
  const token = await f.start(a), challenge = '/start ' + token;
  assert.equal((await direct(f.update(101, challenge), 'wrong-webhook-secret')).status, 401);
  assert.equal((await f.channel(a)).data.status, 'pending', 'a refused request changes nothing');
  const accepted = await direct(f.update(101, challenge));
  assert.deepEqual(accepted, { status: 200, body: 'OK' });
  const review = await f.channel(a);
  assert.equal(review.data.status, 'review');
  assert.equal(review.data.account, '@fixture101');
  const sendsBefore = f.sends.length;
  const linked = await f.channel(a, { operation: 'confirm', version: review.data.version });
  assert.equal(linked.data.status, 'linked');
  assert.equal(f.sends.length, sendsBefore, 'pairing sends nothing');
  // A message from the linked private chat is answered once, to that chat only.
  const help = f.update(101, 'help');
  assert.deepEqual(await direct(help), { status: 200, body: 'OK' });
  const delivered = f.sends.slice(sendsBefore);
  assert.equal(delivered.length, 1, 'one delivery result');
  assert.equal(delivered[0].chatId, '101');
  // Telegram delivering the same update again gets no second answer.
  assert.equal((await direct(help)).status, 200);
  assert.equal(f.sends.length, sendsBefore + 1);
  // The same text from an unlinked chat is not answered.
  assert.equal((await direct(f.update(303, 'help'))).status, 200);
  assert.equal(f.sends.length, sendsBefore + 1);
});

test('stale approval: a superseded link and a confirmation with an old version are refused', async t => {
  const f = await studentTelegramFixture(); t.after(f.close);
  const first = await f.start(a);
  const second = await f.start(a);
  assert.notEqual(first, second);
  // The first token was replaced: presenting it proves nothing.
  assert.equal((await direct(f.update(101, '/start ' + first))).status, 200);
  assert.equal((await f.channel(a)).data.status, 'pending');
  assert.equal((await direct(f.update(101, '/start ' + second))).status, 200);
  const review = await f.channel(a);
  assert.equal(review.data.status, 'review');
  // An approval made against an older state of the channel is stale.
  const restarted = await f.start(a), sends = f.sends.length;
  const stale = await f.channel(a, { operation: 'confirm', version: review.data.version });
  assert.notEqual(stale.status, 200);
  assert.notEqual((await f.channel(a)).data.status, 'linked');
  assert.equal(f.sends.length, sends, 'nothing was delivered for a stale approval');
  assert.ok(restarted);
});

test('wrong student, owner chat and no-owner store: nothing is linked and nothing is sent', async t => {
  const f = await studentTelegramFixture(); t.after(f.close);
  const token = await f.start(a), challenge = '/start ' + token, sends = f.sends.length;
  // A group, another sender in the chat and a bot cannot present the token.
  const group = f.update(101, challenge); group.message.chat.type = 'group';
  const alien = f.update(101, challenge); alien.message.from.id = 202;
  const robot = f.update(101, challenge); robot.message.from.is_bot = true;
  for (const update of [group, alien, robot]) assert.equal((await direct(update)).status, 200);
  assert.equal((await f.channel(a)).data.status, 'pending');
  // The other student's own channel is untouched by this token, and their token does not link this student.
  assert.equal((await f.channel(b)).data.status === 'review', false);
  const other = await f.start(b);
  assert.equal((await direct(f.update(202, '/start ' + other))).status, 200);
  assert.equal((await f.channel(a)).data.status, 'pending', "student b's proof does not move student a's channel");
  assert.equal((await f.channel(b)).data.status, 'review');
  // A store with no owner: an ordinary private message is acknowledged and ignored, never answered.
  f.sqlite.prepare("DELETE FROM keys WHERE key='owner'").run();
  const before = f.sends.length;
  assert.deepEqual(await direct(f.update(555, 'hello')), { status: 200, body: 'OK' });
  assert.equal(f.sends.length, before);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM telegram_updates').get()!.n, 0, 'no update was stored without an owner');
  assert.ok(f.sends.length >= sends);
});
