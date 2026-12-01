import { HttpError } from './auth';
import { db, keyGet, keySet, settings, type Data } from './store';
import { ownerInbox, INBOX_IMAGE_LIMIT, type InboxTelegramPair, type InboxTelegramEditBinding } from './inbox';
import type { InboxDraft, InboxEvent } from './inbox-types';
import { sendPlainText, telegramApi, TelegramDeliveryError } from './telegram';

const CALLBACK = /^oi:([a-f0-9]{32}):([are])$/;
const TELEGRAM_TEXT_LIMIT = 4096;
function oneLine(value: unknown) {
  return (typeof value === 'string' ? value : '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
}
function wordSafe(value: string, limit: number) {
  if (limit <= 0) return '';
  if (value.length <= limit) return value;
  if (limit === 1) return '…';
  const end = limit - 1;
  const candidate = value.slice(0, end + 1);
  const boundary = candidate.lastIndexOf(' ');
  const wholeWords = boundary >= 0 ? candidate.slice(0, boundary).trimEnd() : '';
  return wholeWords ? `${wholeWords}…` : '…';
}
function fallbackContact(provider: InboxEvent['provider'], chatId: string) {
  if (provider !== 'whatsapp') return 'Telegram contact';
  const phone = chatId.match(/^(\d{3,30})(?::\d{1,5})?@s\.whatsapp\.net$/);
  if (phone) return `+${phone[1]}`;
  const lid = chatId.match(/^(\d{3,30})@lid$/);
  if (lid) return `WhatsApp contact (${lid[1].slice(-4)})`;
  return 'WhatsApp contact';
}
function reviewCard(draft: InboxDraft) {
  const exactDraft = typeof draft.text === 'string' ? draft.text : '';
  const questionSource = oneLine(draft.needsInput);
  const senderCandidate = oneLine(draft.event.senderName);
  const sender = senderCandidate && senderCandidate !== draft.event.chatId && !/@(?:lid|s\.whatsapp\.net)\b/i.test(senderCandidate)
    ? senderCandidate : fallbackContact(draft.event.provider, draft.event.chatId);
  const channel = draft.event.provider === 'whatsapp' ? 'WhatsApp' : 'Telegram Business';
  const inbound = oneLine(draft.event.text);
  const quoteSource = [inbound ? `“${wordSafe(inbound, 98)}”` : '', draft.event.image ? 'Image attached' : ''].filter(Boolean).join('\n');
  if (!exactDraft) {
    const heading = `${wordSafe(sender, 100)} · ${channel}`;
    const question = wordSafe(questionSource || 'What would you like me to reply?', 180);
    return `${heading}${quoteSource ? `\n${quoteSource}` : ''}\n\nFor you: ${question}`;
  }
  if (exactDraft.length >= TELEGRAM_TEXT_LIMIT) return exactDraft;

  const build = (name: string, quote: string, question: string) => {
    const heading = name ? `${name} · ${channel}` : channel;
    const help = question ? `\n\nFor you: ${question}` : '';
    return `${heading}${quote ? `\n${quote}` : ''}\n\n${exactDraft}${help}`;
  };

  let name = wordSafe(sender, 100), quote = quoteSource, question = wordSafe(questionSource, 180);
  let body = build(name, quote, question);
  while (body.length > TELEGRAM_TEXT_LIMIT) {
    const overflow = body.length - TELEGRAM_TEXT_LIMIT + 1;
    if (question) question = wordSafe(question, Math.max(0, question.length - overflow));
    else if (quote) { const clipped = wordSafe(inbound, Math.max(0, quote.length - overflow - 2)); quote = clipped ? `“${clipped}”` : ''; }
    else if (name) name = wordSafe(name, Math.max(0, name.length - overflow));
    else return exactDraft;
    body = build(name, quote, question);
  }
  return body;
}
async function linked(owner: string) {
  const s = await settings(owner);
  if (!s.telegramChatId || !s.telegramUserId) throw new HttpError(409, 'Link your Telegram account to review personal replies.');
  return { chatId: String(s.telegramChatId), userId: String(s.telegramUserId) };
}
export async function sendInboxReview(owner: string, draft: InboxDraft, pair?: InboxTelegramPair): Promise<NonNullable<InboxDraft['review']>> {
  const target = await linked(owner);
  if (pair && (target.chatId !== pair.chatId || target.userId !== pair.userId)) throw new HttpError(409, 'The Telegram pairing changed.');
  const nonce = crypto.randomUUID().replaceAll('-', ''), expiresAt = Math.min(draft.expiresAt, Date.now() + 10 * 60_000);
  const body = reviewCard(draft);
  // Keep the complete outgoing draft together; source evidence is available in the web review.
  const result = await telegramApi(owner, 'sendMessage', { chat_id: target.chatId, text: body, link_preview_options: { is_disabled: true } }) as Data;
  if (!Number.isSafeInteger(result.message_id)) throw new TelegramDeliveryError(true);
  const review = { ...target, messageId: Number(result.message_id), nonce, expiresAt };
  // Save the binding before exposing any approval button. CAS in notify will recheck it.
  const current = await ownerInbox().get(owner, draft.id);
  if (current.status !== 'draft' || current.revision !== draft.revision) return review;
  await keySet(`inbox-review:${owner}:${nonce}`, JSON.stringify({ id: draft.id, revision: draft.revision, ...review }));
  await telegramApi(owner, 'editMessageReplyMarkup', { chat_id: target.chatId, message_id: review.messageId, reply_markup: { inline_keyboard: [[...(!draft.needsInput && draft.text ? [{ text: 'Approve & send', callback_data: `oi:${nonce}:a` }] : []), { text: 'Edit reply', callback_data: `oi:${nonce}:e` }, { text: 'Reject', callback_data: `oi:${nonce}:r` }]] } });
  return review;
}
async function tell(owner: string, text: string) { const target = await linked(owner); await telegramApi(owner, 'sendMessage', { chat_id: target.chatId, text, link_preview_options: { is_disabled: true } }); }
async function answer(owner: string, id: string, text: string) { try { await telegramApi(owner, 'answerCallbackQuery', { callback_query_id: id, text, show_alert: false }); } catch { /* Acknowledgement grants no authority. */ } }

async function reviewCallback(owner: string, query: Data) {
  const match = String(query.data).match(CALLBACK); if (!match) return false;
  const target = await linked(owner);
  if (query.from?.is_bot || String(query.from?.id) !== target.userId || query.message?.chat?.type !== 'private' || String(query.message.chat.id) !== target.chatId) return true;
  const key = `inbox-review:${owner}:${match[1]}`, raw = await keyGet(key);
  if (!raw) { await answer(owner, query.id, 'This review expired. Open Reply drafts in Oron.'); return true; }
  const review = JSON.parse(raw) as { id: string; revision: number; chatId: string; userId: string; messageId: number; nonce: string; expiresAt: number };
  if (review.expiresAt <= Date.now() || review.messageId !== query.message.message_id || review.chatId !== target.chatId || review.userId !== target.userId) { await answer(owner, query.id, 'This review is no longer current.'); return true; }
  try {
    const draft = await ownerInbox().get(owner, review.id);
    if (draft.status !== 'draft' || draft.revision !== review.revision || draft.review?.nonce !== review.nonce) throw new HttpError(409, 'This review is no longer current.');
    if (match[2] === 'e') {
      const prompt = await telegramApi(owner, 'sendMessage', { chat_id: target.chatId, text: 'Reply to this message with the complete replacement reply. I’ll show it for approval before sending.', reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Write the complete reply' } }) as Data;
      if (Number.isSafeInteger(prompt.message_id)) await keySet(`inbox-edit:${owner}:${prompt.message_id}`, JSON.stringify({ id: draft.id, revision: draft.revision, expiresAt: review.expiresAt, ...target }));
      await answer(owner, query.id, 'Reply with your replacement text.'); return true;
    }
    if (match[2] === 'r') { await ownerInbox().reject(owner, draft.id, draft.revision); await answer(owner, query.id, 'Reply rejected.'); }
    else { await ownerInbox().approve(owner, draft.id, draft.revision, review); await answer(owner, query.id, 'Approved. Queued for the connected account.'); await deliverTelegramInbox(owner); }
    await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind(key, raw).run();
    try { await telegramApi(owner, 'editMessageReplyMarkup', { chat_id: target.chatId, message_id: review.messageId, reply_markup: { inline_keyboard: [] } }); } catch { /* Stored approval is authoritative. */ }
  } catch (error) { await answer(owner, query.id, error instanceof HttpError ? error.message.slice(0, 180) : 'The reply could not be reviewed. Open Oron.'); }
  return true;
}
type InboxEditPrompt = InboxTelegramEditBinding & { id: string; revision: number };

/** Read authority from the exact private edit prompt, without exposing it to the model. */
export async function inboxEditPrompt(owner: string, pair: InboxTelegramPair, promptId: number): Promise<InboxEditPrompt | null> {
  if (!Number.isSafeInteger(promptId) || promptId <= 0) return null;
  const key = `inbox-edit:${owner}:${promptId}`;
  const raw = await keyGet(key);
  if (!raw) return null;
  try {
    const edit = JSON.parse(raw) as InboxEditPrompt;
    if (edit?.chatId !== pair.chatId || edit.userId !== pair.userId || typeof edit.id !== 'string'
      || !Number.isSafeInteger(edit.revision) || !Number.isFinite(edit.expiresAt) || edit.expiresAt <= Date.now()) return null;
    return { ...edit, key, raw };
  } catch { return null; }
}

export async function applyTelegramInboxEdit(owner: string, edit: InboxEditPrompt, text: string) {
  try {
    await ownerInbox().edit(owner, edit.id, edit.revision, text, edit);
    await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind(edit.key, edit.raw).run();
  } catch (error) {
    const message = error instanceof HttpError ? error.message : 'I couldn’t update that reply. Open the draft in Oron';
    await sendPlainText(owner, message, edit);
  }
}
async function imageFromTelegram(owner: string, message: Data): Promise<InboxEvent['image'] | undefined> {
  const candidates = Array.isArray(message.photo) ? [...message.photo].reverse() : [];
  const photo = candidates.find(item => typeof item.file_id === 'string' && Number.isSafeInteger(item.file_size) && item.file_size > 0 && item.file_size <= INBOX_IMAGE_LIMIT);
  if (!photo) return undefined;
  const file = await telegramApi(owner, 'getFile', { file_id: photo.file_id }) as Data;
  if (typeof file.file_path !== 'string' || !/^[a-zA-Z0-9_/.-]+$/.test(file.file_path) || file.file_path.includes('..') || !Number.isSafeInteger(file.file_size) || file.file_size > INBOX_IMAGE_LIMIT) return undefined;
  // The credential-bearing media URL is formed only inside the existing transport module.
  const bytes = await (await import('./telegram')).telegramFile(owner, file.file_path, INBOX_IMAGE_LIMIT);
  let binary = ''; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { mimeType: 'image/jpeg', name: 'telegram-image.jpg', data: btoa(binary) };
}
async function businessUpdate(owner: string, update: Data) {
  if (!update.business_connection && !update.business_message && !update.edited_business_message && !update.deleted_business_messages) return false;
  const connection = update.business_connection, cfg = await ownerInbox().config(owner), prefs = await settings(owner);
  if (connection) {
    // Receiving a connection from another account must never pair it to this owner.
    if (String(connection.user?.id) !== String(prefs.telegramUserId) || String(connection.user_chat_id) !== String(prefs.telegramChatId) || typeof connection.id !== 'string') return true;
    if (connection.is_enabled === true && connection.rights?.can_reply === true) await ownerInbox().connect(owner, 'telegram', connection.id);
    else if (cfg.accounts.telegram?.id === connection.id) await ownerInbox().disconnect(owner, 'telegram');
    return true;
  }
  const message = update.business_message || update.edited_business_message || update.deleted_business_messages;
  if (!message) return false;
  const account = cfg.accounts.telegram;
  if (!cfg.enabled || !account || message.business_connection_id !== account.id || message.chat?.type !== 'private') return true;
  const chatId = String(message.chat.id);
  if (update.edited_business_message || update.deleted_business_messages || String(message.from?.id) === String(prefs.telegramUserId) || message.from?.is_bot) {
    await ownerInbox().invalidate(owner, { provider: 'telegram', accountId: account.id, chatId }); return true;
  }
  if (!Number.isSafeInteger(message.message_id) || !Number.isSafeInteger(message.from?.id) || String(message.from.id) !== chatId || !Number.isSafeInteger(message.date)) return true;
  const event: InboxEvent = { provider: 'telegram', accountId: account.id, chatId, senderId: chatId, messageId: String(message.message_id), receivedAt: message.date * 1000, chatType: 'private', incoming: true, isBot: false, text: typeof message.text === 'string' ? message.text : typeof message.caption === 'string' ? message.caption : '', senderName: [message.from.first_name, message.from.last_name].filter(x => typeof x === 'string').join(' ').slice(0, 160) };
  if (message.photo) { try { event.image = await imageFromTelegram(owner, message); } catch { /* A failed image must not be interpreted by the model. */ } if (!event.image) { if (!event.text) event.text = '[Image unavailable. Ask the owner to inspect the original before replying.]'; else event.text += '\n[Image unavailable; its contents have not been read.]'; } }
  const draft = await ownerInbox().ingest(owner, event);
  if (draft) await ownerInbox().process(owner, draft.id);
  return true;
}
/** New inbox updates remain separate from ordinary owner assistant commands. */
export async function handleInboxTelegramUpdate(owner: string, value: unknown) {
  if (!value || typeof value !== 'object') return false;
  const update = value as Data;
  if (update.callback_query && CALLBACK.test(String(update.callback_query.data))) return reviewCallback(owner, update.callback_query);
  return businessUpdate(owner, update);
}
export async function deliverTelegramInbox(owner: string) {
  const cfg = await ownerInbox().config(owner), account = cfg.accounts.telegram; if (!cfg.enabled || !account) return;
  const delivery = await ownerInbox().claimDelivery(owner, 'telegram', account.id); if (!delivery) return;
  let receipt: { status: 'sent' | 'failed' | 'unknown'; providerMessageId?: string };
  try {
    const connection = await telegramApi(owner, 'getBusinessConnection', { business_connection_id: account.id }) as Data;
    const target = await linked(owner);
    if (!connection.is_enabled || connection.rights?.can_reply !== true || String(connection.user?.id) !== target.userId || String(connection.user_chat_id) !== target.chatId) {
      receipt = { status: 'failed' };
    } else {
      const sent = await telegramApi(owner, 'sendMessage', { business_connection_id: account.id, chat_id: delivery.chatId, text: delivery.text, reply_parameters: { message_id: Number(delivery.messageId) }, link_preview_options: { is_disabled: true } }) as Data;
      receipt = Number.isSafeInteger(sent.message_id) ? { status: 'sent', providerMessageId: String(sent.message_id) } : { status: 'unknown' };
    }
  } catch (error) { receipt = { status: error instanceof TelegramDeliveryError && !error.uncertain ? 'failed' : 'unknown' }; }
  // A failed receipt write cannot cause another provider send: the claim stays sending.
  await ownerInbox().acknowledge(owner, { ...delivery, ...receipt });
  try { await tell(owner, receipt.status === 'sent' ? `Sent your approved reply to ${delivery.chatId}.` : receipt.status === 'unknown' ? 'Reply delivery is uncertain. Check the original chat; I will not retry it.' : 'The provider rejected the reply. Nothing will be retried automatically.'); } catch { /* Outcome remains in the owner review UI. */ }
}
