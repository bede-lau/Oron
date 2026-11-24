import {createHash} from 'node:crypto';
import {extractMessageText,eventKind} from './core.mjs';

export const CLASS_GROUP_NAMES = ['Not ven.io','Franceska'];
const groupId = value => typeof value === 'string' && /^\d+(?:-\d+)?@g\.us$/.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');

export function resolveClassGroups(groups) {
  return CLASS_GROUP_NAMES.map(name => {
    const matches = Object.values(groups).filter(group => group.subject === name && groupId(group.id));
    if (matches.length !== 1) throw new Error('A selected class group is missing or ambiguous');
    return matches[0].id;
  });
}

export function attendanceCode(text) {
  if (typeof text !== 'string' || text.length > 500) return null;
  const clean = text.trim();
  if (/^\d{4}$/.test(clean)) return clean;
  const match = /^(?:venio|attendance|video)(?:\s+code)?\s*(?:is\s+|[:=-]\s*)?(\d{4})[.!]?$/.exec(clean.toLowerCase());
  return match?.[1] ?? null;
}

/** Group observer with injected Calendar and browser adapters. Codes never leave this process. */
export function createClassMonitor({spool,fill,now=Date.now,report=()=>{}}) {
  let groups = new Set(), window = null, stopped = false, busy = false, pending = null, controller = null;
  const seen = new Set();
  return {
    setGroups(ids) {
      if (!Array.isArray(ids) || ids.length !== 2 || new Set(ids).size !== 2 || ids.some(id => !groupId(id))) throw new Error('Select exactly two WhatsApp group IDs');
      groups = new Set(ids);
    },
    setWindow(value) {
      const at = now();
      const valid = value?.status === 'complete' && Number.isSafeInteger(value.checkedAt) && value.checkedAt <= at
        && Number.isSafeInteger(value.validUntil) && value.validUntil > at && value.validUntil <= value.checkedAt+60_000
        && Array.isArray(value.classes) && value.classes.length <= 2000 && value.classes.every(item =>
          typeof item.id === 'string' && item.id.length <= 1500 && Number.isSafeInteger(item.start) && Number.isSafeInteger(item.end) && item.start < item.end);
      window = valid ? value : null;
      if (!valid) controller?.abort();
    },
    stop() { stopped = true; window = null; pending = null; controller?.abort(); },
    async onUpsert(type,messages) {
      if (stopped || type !== 'notify') return;
      if (busy) { pending = (messages ?? []).slice(-20); return; }
      for (const message of messages ?? []) {
        const at = now(), key = message?.key;
        if (!key || key.fromMe || !groups.has(key.remoteJid) || !key.id || eventKind(message)) continue;
        const sentAt = Number(message.messageTimestamp)*1000;
        if (!Number.isSafeInteger(sentAt) || sentAt > at || at-sentAt >= 30_000) continue;
        if (!window || at >= window.validUntil) continue;
        const active = window.classes.filter(item => item.start <= at && at < item.end);
        if (!active.length) continue;
        const code = attendanceCode(extractMessageText(message.message));
        if (!code) continue;
        // Both groups can relay the same rotating code. Claim its active window once.
        const claim = digest(JSON.stringify([active.map(item=>item.id).sort(),code]));
        if (seen.has(claim)) continue;
        busy = true;
        controller = new AbortController();
        const deadlineAt = Math.min(sentAt+30_000,...active.map(item=>item.end),window.validUntil);
        const started = performance.now();
        try {
          const file = `class-claim-${claim}.json`;
          try { await spool.read(file); seen.add(claim); continue; }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          // Claim before touching the browser. Ambiguous completion is retained across restarts.
          await spool.write(file,{status:'claimed',at,expiresAt:deadlineAt});
          seen.add(claim);
          if (stopped || now() >= deadlineAt) continue;
          const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(Math.max(1,deadlineAt-now()))]);
          const result = await fill({code,deadlineAt,signal});
          const status = result?.status === 'filled' ? 'filled' : 'unavailable';
          await spool.write(file,{status,at,elapsedMs:Math.round(performance.now()-started)});
          report({status,elapsedMs:Math.round(performance.now()-started)});
        } catch {
          report({status:'unknown',elapsedMs:Math.round(performance.now()-started)});
        } finally { busy = false; controller = null; }
      }
      if (pending && !stopped) { const next = pending; pending = null; await this.onUpsert('notify',next); }
    }
  };
}
