import { handOff } from '../host/cutover/runtime';
import { HttpError, jsonBody } from './auth';
import { ownerInbox, INBOX_IMAGE_LIMIT } from './inbox';
import { runtime, settings } from './store';
import { deliverTelegramInbox } from './inbox-telegram';
import type { InboxProvider } from './inbox-types';
import { telegramApi } from './telegram';

/** Streaming bound includes the base64 expansion of one 4 MB image. */
async function eventBody(request: Request) {
  const limit = Math.ceil(INBOX_IMAGE_LIMIT / 3) * 4 + 20_000;
  if (!request.headers.get('content-type')?.includes('application/json')) throw new HttpError(415, 'Use a JSON message event.');
  if (Number(request.headers.get('content-length')) > limit || !request.body) throw new HttpError(413, 'The incoming message is too large.');
  const reader = request.body.getReader(), decoder = new TextDecoder(); let size = 0, body = '';
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > limit) throw new HttpError(413, 'The incoming message is too large.'); body += decoder.decode(value, { stream: true }); } body += decoder.decode(); }
  catch (error) { await reader.cancel().catch(() => undefined); throw error; }
  try { return JSON.parse(body); } catch { throw new HttpError(400, 'The incoming message could not be read.'); }
}
function provider(value: unknown): InboxProvider { if (value !== 'telegram' && value !== 'whatsapp') throw new HttpError(400, 'Choose WhatsApp or Telegram.'); return value; }
async function serviceMetadata(owner: string, inbox: ReturnType<typeof ownerInbox>) {
  const [config, prefs] = await Promise.all([inbox.config(owner), settings(owner)]);
  const ownerTelegramLinked = !!prefs.telegramChatId && !!prefs.telegramUserId;
  const telegramAccount = config.accounts.telegram;
  const telegramStatus: { botUsername: string | null; canConnectToBusiness: boolean; businessConnection: { enabled: boolean; canReply: boolean } | null } = {
    botUsername: null, canConnectToBusiness: false, businessConnection: null,
  };
  // Provider failures are deliberately reduced to unavailable metadata. Telegram errors
  // can contain credential-bearing request details, so none cross this boundary.
  const [botResult, businessResult] = await Promise.all([
    telegramApi(owner, 'getMe').catch(() => null),
    telegramAccount ? telegramApi(owner, 'getBusinessConnection', { business_connection_id: telegramAccount.id }).catch(() => null) : Promise.resolve(null),
  ]);
  if (botResult && typeof botResult === 'object') {
    const bot = botResult as Record<string, unknown>;
    telegramStatus.botUsername = typeof bot.username === 'string' ? bot.username.slice(0, 64) : null;
    telegramStatus.canConnectToBusiness = bot.can_connect_to_business === true;
  }
  if (businessResult && typeof businessResult === 'object') {
    const connection = businessResult as Record<string, unknown>;
    const user = connection.user && typeof connection.user === 'object' ? connection.user as Record<string, unknown> : {};
    const rights = connection.rights && typeof connection.rights === 'object' ? connection.rights as Record<string, unknown> : {};
    const ownerMatch = ownerTelegramLinked && String(user.id) === String(prefs.telegramUserId) && String(connection.user_chat_id) === String(prefs.telegramChatId);
    telegramStatus.businessConnection = {
      enabled: ownerMatch && connection.is_enabled === true,
      canReply: ownerMatch && connection.is_enabled === true && rights.can_reply === true,
    };
  }
  return {
    enabled: config.enabled === true,
    ownerTelegramLinked,
    accounts: { telegramConnected: !!config.accounts.telegram, whatsappConnected: !!config.accounts.whatsapp },
    telegram: telegramStatus,
  };
}
/** Private Sites service-access boundary is checked by the caller before dispatch. */
type InboxServiceOptions = { waitUntil?: (work: Promise<unknown>) => void };

async function scheduleWork(work: () => Promise<unknown>, options?: InboxServiceOptions) {
  let start!: () => void;
  const gate = new Promise<void>(resolve => { start = resolve; });
  const pending = gate.then(work).catch(() => undefined);
  if (options?.waitUntil) {
    options.waitUntil(pending);
    start();
    return;
  }
  try {
    const workers = await import('cloudflare:workers');
    // The work starts only once its hand-off is admitted (immediately when the cutover fence is off).
    if (typeof workers.waitUntil === 'function') { workers.waitUntil(handOff(() => { start(); return pending; }).catch(() => undefined)); return; }
  } catch { /* Local tests and non-Worker runtimes rely on durable tick recovery. */ }
  start();
}

/** Private Sites service-access boundary is checked by the caller before dispatch. */
export async function inboxServiceRequest(owner: string, request: Request, operation: string, options?: InboxServiceOptions) {
  const inbox = ownerInbox(), body = operation === 'events' ? await eventBody(request) : await jsonBody(request);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Provide a valid inbox request.');
  // These operations are authenticated by the private Site service-access boundary in
  // the caller and intentionally run before the WhatsApp bridge generation guard.
  if (operation === 'status') return serviceMetadata(owner, inbox);
  if (operation === 'setup') {
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'Choose whether personal reply drafts are enabled.');
    const prefs = await settings(owner);
    if (body.enabled && (!prefs.telegramChatId || !prefs.telegramUserId)) throw new HttpError(409, 'Link your owner Telegram account before enabling reply drafts.');
    await inbox.configure(owner, body.enabled);
    return serviceMetadata(owner, inbox);
  }
  // Telegram Business messages use the single bot consumer. A bridge cannot inject them.
  if (['connect', 'events', 'outbox', 'invalidate'].includes(operation) && body.provider !== 'whatsapp') throw new HttpError(400, 'The bridge supports the paired WhatsApp account.');
  if (operation === 'connect') {
    if (typeof body.sessionId !== 'string') throw new HttpError(400, 'Provide the saved bridge session ID.');
    return { account: await inbox.connect(owner, 'whatsapp', body.accountId, body.sessionId) };
  }
  const account = (await inbox.config(owner)).accounts.whatsapp;
  if (!account || typeof body.generation !== 'string' || account.generation !== body.generation || (operation !== 'ack' && account.id !== body.accountId)) throw new HttpError(403, 'This WhatsApp bridge is no longer connected. Reconnect it in Oron.');
  if (operation === 'class-window') {
    const {readCalendarAgenda} = await import('./calendar-agenda');
    const {isTeachingEvent} = await import('./calendar-class');
    const {localDateTime,validTimeZone,addLocalDays} = await import('./schedule-time');
    const {list} = await import('./store');
    const {isSourceEligible} = await import('./knowledge');
    const prefs = await settings(owner);
    const timeZone = validTimeZone(prefs.timeZone) ? String(prefs.timeZone) : 'Europe/London';
    const now = Date.now(), date = localDateTime(now,timeZone).date;
    const calendars = (await list(owner,'source',200)).filter(source => source.provider === 'calendar' && isSourceEligible(source))
      .map(source => typeof source.selection?.calendarId === 'string' ? source.selection.calendarId : 'primary');
    const read = await readCalendarAgenda(owner,['primary',...calendars],date,timeZone,{endDate:addLocalDays(date,1)});
    // Retain the bridge fence across provider I/O. A disconnected listener loses access.
    const current = (await inbox.config(owner)).accounts.whatsapp;
    if (!current || current.generation !== account.generation) throw new HttpError(403,'The WhatsApp bridge was disconnected.');
    if (read.status !== 'complete') return {status:'unavailable',reason:read.reason,checkedAt:now,classes:[]};
    return {status:'complete',checkedAt:now,validUntil:now+60_000,timeZone,calendars:read.calendars,
      classes:read.events.filter(event => !event.allDay && event.start !== null && event.end !== null && isTeachingEvent(event.title))
        .map(event => ({id:event.calendarId+'/'+event.id,start:event.start,end:event.end}))};
  }
  if (operation === 'events') {
    const advisoryApi = await import('./inbox-advisory');
    // Persist the relevant live event before acknowledging the bridge. This path is
    // independent of personal reply-draft settings and never backfills old messages.
    const advisory = await advisoryApi.admitWhatsAppAdvisory(owner, body, account.generation);
    const config = await inbox.config(owner);
    const draft = config.enabled ? await inbox.ingest(owner, body) : null;
    if (advisory?.shouldProcess) await scheduleWork(() => advisoryApi.processWhatsAppAdvisory(owner, advisory.id), options);
    if (draft?.status === 'queued') await scheduleWork(() => inbox.process(owner, draft.id), options);
    const accepted = !!advisory || !!draft;
    return { accepted, id: draft?.id ?? advisory?.id ?? null, status: accepted ? 'queued' : 'ignored' };
  }
  if (operation === 'outbox') { await inbox.maintain(owner); return { delivery: await inbox.claimDelivery(owner, 'whatsapp', body.accountId) }; }
  if (operation === 'ack') {
    const draft = await inbox.get(owner, body.id);
    if (draft.event.provider !== 'whatsapp' || draft.accountGeneration !== account.generation || draft.event.accountId !== account.id) throw new HttpError(403, 'This delivery belongs to another connection.');
    const result = await inbox.acknowledge(owner, body); return { id: result.id, status: result.status };
  }
  if (operation === 'invalidate') {
    const result = await inbox.invalidate(owner, body);
    const advisoryApi = await import('./inbox-advisory');
    await advisoryApi.invalidateWhatsAppAdvisories(owner, {
      accountId: account.id,
      generation: account.generation,
      ...(typeof body.chatId === 'string' ? { chatId: body.chatId } : {}),
      ...(typeof body.messageId === 'string' ? { messageId: body.messageId } : {}),
    });
    return result;
  }
  throw new HttpError(404, 'Inbox operation not found.');
}
/** Owner-authenticated UI controls. Exact revision is required for every decision. */
export async function inboxOwnerRequest(owner: string, request: Request, path: string[]) {
  const inbox = ownerInbox();
  if (request.method === 'GET' && !path[1]) return { config: await inbox.config(owner), drafts: await inbox.list(owner) };
  if (request.method === 'GET' && path[2] === 'image') {
    const draft = await inbox.get(owner, path[1]);
    if (!draft.imageKey || !draft.event.image || !['queued','generating','draft','approved'].includes(draft.status) || draft.createdAt < Date.now() - 24 * 60 * 60 * 1000 || !/^[a-f0-9/-]+$/.test(draft.imageKey.replace(/^inbox-/, ''))) throw new HttpError(404, 'Incoming image not found.');
    const object = await runtime().BUCKET?.get(`inbox-images/${encodeURIComponent(owner)}/${draft.imageKey}`);
    if (!object) throw new HttpError(404, 'Incoming image not found.');
    return new Response(object.body, { headers: { 'Content-Type': draft.event.image.mimeType, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' } });
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use a reviewed inbox operation.');
  const body = await jsonBody(request);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Provide a valid review.');
  if (path[1] === 'config') {
    const s = await settings(owner);
    if (body.enabled === true && (!s.telegramChatId || !s.telegramUserId)) throw new HttpError(409, 'Link your owner Telegram account before enabling reply drafts.');
    return { config: await inbox.configure(owner, body.enabled) };
  }
  if (path[1] === 'disconnect') {
    const selectedProvider = provider(body.provider);
    const previous = selectedProvider === 'whatsapp' ? (await inbox.config(owner)).accounts.whatsapp : null;
    await inbox.disconnect(owner, selectedProvider);
    if (previous) {
      const advisoryApi = await import('./inbox-advisory');
      await advisoryApi.invalidateWhatsAppAdvisories(owner, { accountId: previous.id, generation: previous.generation });
    }
    return { ok: true };
  }
  if (path[1] === 'process') { const result = await inbox.drain(owner); await deliverTelegramInbox(owner); return result; }
  const id = path[1];
  if (path[2] === 'edit') return inbox.edit(owner, id, body.revision, body.text);
  if (path[2] === 'reject') return inbox.reject(owner, id, body.revision);
  if (path[2] === 'refresh') return inbox.regenerate(owner, id, body.revision);
  if (path[2] === 'approve') { const result = await inbox.approve(owner, id, body.revision); await deliverTelegramInbox(owner); return result; }
  throw new HttpError(404, 'Inbox operation not found.');
}
