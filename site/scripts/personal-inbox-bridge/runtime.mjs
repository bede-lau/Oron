import { MAX_TEXT_CHARS, boundedTimestamp, eventKind, extractMessageText, normalizeIncoming, normalizeJid, shouldAcceptUpsert, settlePendingReceipts, validateDelivery } from './core.mjs';

const SERVICE_RETRY_BASE_MS = 5_000;
const SERVICE_RETRY_MAX_MS = 60_000;

export class BridgeRuntime {
  constructor({ spool, request, sendMessage, sessionId, imageFor = async () => undefined, log = () => {}, now = Date.now, receiveOnly = false }) {
    this.spool = spool;
    this.request = request;
    this.now = now;
    this.serviceBackoff = new Map();
    this.sendMessage = sendMessage;
    this.imageFor = imageFor;
    this.log = log;
    this.sessionId = sessionId;
    this.receiveOnly = receiveOnly === true;
    this.accountId = null;
    this.generation = null;
    this.selfJids = [];
    this.serial = Promise.resolve();
  }

  setIdentity(identity, aliases = []) {
    this.accountId = normalizeJid(identity);
    if (!this.accountId) throw new Error('WhatsApp account has an unsupported identity');
    this.selfJids = [...new Set([identity, ...aliases].map(normalizeJid).filter(Boolean))];
    if (!this.selfJids.includes(this.accountId)) this.selfJids.push(this.accountId);
  }

  connected() {
    return this.enqueue(async () => {
      this.generation = null;
      const result = await this.callService('connect', { provider: 'whatsapp', accountId: this.accountId, sessionId: this.sessionId });
      const generation = result?.account?.generation;
      if (!(typeof result?.account?.id === 'string' && result.account.id) || !(Number.isSafeInteger(generation) || (typeof generation === 'string' && generation))) throw new Error('Service returned an invalid account identity');
      this.generation = generation;
      await this.flushEvents();
      await this.sendNext();
    });
  }

  enqueue(work) {
    const current = this.serial.then(work);
    this.serial = current.catch(() => {});
    return current;
  }

  async callService(endpoint, body) {
    const state = endpoint === 'ack' ? null : this.serviceBackoff.get(endpoint);
    const remaining = (state?.retryAt || 0) - this.now();
    if (remaining > 0) {
      const error = new Error('Oron inbox service is cooling down after a transient failure');
      error.status = 503;
      error.retryAfterMs = remaining;
      throw error;
    }
    try {
      const result = await this.request(endpoint, body);
      if (endpoint !== 'ack') this.serviceBackoff.delete(endpoint);
      return result;
    } catch (error) {
      // HTTP 4xx except authorization are permanent and are handled by the caller.
      // Auth failures receive the maximum quiet period; 5xx/network failures use capped exponential backoff.
      if (!Number.isInteger(error?.status) || error.status >= 500 || error.status === 401 || error.status === 403) {
        const count = state?.retryCount || 0;
        const delay = error?.status === 401 || error?.status === 403
          ? SERVICE_RETRY_MAX_MS
          : Math.min(SERVICE_RETRY_BASE_MS * (2 ** count), SERVICE_RETRY_MAX_MS);
        if (endpoint !== 'ack') this.serviceBackoff.set(endpoint, { retryAt: this.now() + delay, retryCount: count + 1 });
        if (Number.isInteger(error?.status)) error.retryAfterMs = delay;
      }
      throw error;
    }
  }

  invalidate(chatId, messageId) {
    const jid = normalizeJid(chatId);
    if (!this.accountId || !jid) return Promise.resolve();
    return this.spool.putInvalidation({ provider: 'whatsapp', accountId: this.accountId, generation: this.generation, chatId: jid, ...(messageId ? { messageId } : {}) });
  }

  onUpsert(type, messages) {
    return this.enqueue(async () => {
      // Baileys also emits append/history batches. Never inspect or invalidate from them.
      if (type !== 'notify' || !this.accountId) return;
      for (const message of messages ?? []) {
        try {
          if (eventKind(message) === 'invalidate') { await this.invalidate(message?.key?.remoteJid, message?.key?.id); continue; }
          if (message?.key?.fromMe) { await this.invalidate(message.key.remoteJid); continue; }
          if (!shouldAcceptUpsert(type, message)) continue;
          if (this.selfJids.includes(normalizeJid(message?.key?.remoteJid))) continue;
          const text = extractMessageText(message.message);
          if (typeof text === 'string' && text.length > MAX_TEXT_CHARS) {
            await this.spool.quarantine({ reason: 'text_too_large', provider: 'whatsapp', accountId: this.accountId, chatId: normalizeJid(message.key.remoteJid), messageId: String(message.key.id || ''), observedChars: text.length, receivedAt: boundedTimestamp(message.messageTimestamp) });
            this.log('Oversized message quarantined.');
            continue;
          }
          const image = await this.imageFor(message);
          const event = normalizeIncoming(message, { accountId: this.accountId, selfJids: this.selfJids, receivedAt: boundedTimestamp(message.messageTimestamp), image, generation: this.generation });
          if (event) await this.spool.putEvent(event);
        } catch {
          this.log('Message could not be safely queued.');
          throw new Error('Message could not be durably queued');
        }
      }
      await this.flushEvents();
      await this.sendNext();
    });
  }

  onMessageUpdates(updates) {
    return this.enqueue(async () => {
      if (!this.accountId) return;
      for (const { key, update } of updates ?? []) {
        if (update?.message || update?.messageStubType || key?.fromMe) await this.invalidate(key?.remoteJid, key?.id);
      }
      await this.flushEvents();
    });
  }

  pump() {
    return this.enqueue(async () => {
      await this.flushEvents();
      await this.sendNext();
    });
  }

  async flushEvents() {
    if (!this.accountId) return;
    if (this.generation === null) throw new Error('Service account generation is not established');
    const names = await this.spool.list('queue-');
    for (const name of names) {
      const entry = await this.spool.read(name);
      const endpoint = entry.kind === 'invalidate' ? 'invalidate' : 'events';
      if (entry.payload.accountId !== this.accountId) {
        if (endpoint === 'invalidate') throw new Error('Queued invalidation belongs to another account');
        await this.spool.quarantine({ reason: 'account_changed', provider: 'whatsapp', accountId: entry.payload.accountId, messageId: entry.payload.messageId });
        await this.spool.remove(name);
        continue;
      }
      if (entry.payload.generation === undefined || entry.payload.generation === null) {
        entry.payload.generation = this.generation;
        await this.spool.write(name, entry);
      }
      try { await this.callService(endpoint, entry.payload); }
      catch (error) {
        if (endpoint === 'events' && error?.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 403) {
          await this.spool.quarantine({ reason: `service_http_${error.status}`, provider: 'whatsapp', accountId: entry.payload.accountId, chatId: entry.payload.chatId, messageId: entry.payload.messageId });
          await this.spool.remove(name);
          continue;
        }
        throw error;
      }
      await this.spool.remove(name);
    }
    // Drain entries from an earlier bridge build once its current queue has been persisted.
    for (const name of await this.spool.list('event-')) {
      const event = await this.spool.read(name);
      if (event.accountId !== this.accountId) {
        await this.spool.quarantine({ reason: 'account_changed', provider: 'whatsapp', accountId: event.accountId, messageId: event.messageId });
        await this.spool.remove(name);
        continue;
      }
      if (event.generation === undefined || event.generation === null) { event.generation = this.generation; await this.spool.write(name, event); }
      try { await this.callService('events', event); }
      catch (error) {
        if (error?.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 403) {
          await this.spool.quarantine({ reason: `service_http_${error.status}`, provider: 'whatsapp', accountId: event.accountId, chatId: event.chatId, messageId: event.messageId });
          await this.spool.remove(name);
          continue;
        }
        throw error;
      }
      await this.spool.remove(name);
    }
  }

  async acknowledge(receipt) {
    if (!receipt.accountId || receipt.generation === undefined || receipt.generation === null) throw new Error('Delivery receipt has no original session generation');
    await this.spool.write(`receipt-${receipt.id}.json`, receipt);
    await this.callService('ack', {
      id: receipt.id, token: receipt.token, status: receipt.status, provider: 'whatsapp', accountId: receipt.accountId, generation: receipt.generation,
      ...(receipt.providerMessageId ? { providerMessageId: receipt.providerMessageId } : {}),
    });
    await this.spool.remove(`receipt-${receipt.id}.json`);
  }

  async sendNext() {
    if (!this.accountId) return;
    const hadReceipt = await settlePendingReceipts(this.spool, async (receipt) => {
      if (!receipt.accountId || receipt.generation === undefined || receipt.generation === null) throw new Error('Delivery receipt has no original session generation');
      await this.callService('ack', {
        id: receipt.id, token: receipt.token, status: receipt.status, provider: 'whatsapp', accountId: receipt.accountId, generation: receipt.generation,
        ...(receipt.providerMessageId ? { providerMessageId: receipt.providerMessageId } : {}),
      });
    });
    if (hadReceipt) return;
    if (this.receiveOnly) return;
    if (this.generation === null) throw new Error('Service account generation is not established');
    const result = await this.callService('outbox', { provider: 'whatsapp', accountId: this.accountId, generation: this.generation });
    if (!result?.delivery) return;
    const delivery = validateDelivery(result.delivery, this.accountId, this.selfJids);
    const receipt = { id: delivery.id, token: delivery.token, status: 'inflight', chatId: delivery.chatId, accountId: this.accountId, generation: this.generation };
    await this.spool.write(`receipt-${receipt.id}.json`, receipt);
    try {
      const sent = await this.sendMessage(delivery.chatId, { text: delivery.text });
      receipt.status = 'sent';
      if (sent?.key?.id) receipt.providerMessageId = sent.key.id;
    } catch {
      receipt.status = 'unknown';
    }
    // Keep the known provider result if the acknowledgement request fails. A later pump retries
    // the same ack, and the WAL prevents another provider send.
    await this.acknowledge(receipt);
  }
}
