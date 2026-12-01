import { exactReminderTime } from './commitment-conversation';
import type { CommitmentReplyPair as Pair } from './commitment-outcome-store';
import {
  decisionGmailGuard, decisionGmailUrl, decisionMailbox, inspectDecisionAnchor, observeGmailDecision,
  type DecisionAnchor, type DecisionConnection, type DecisionProof,
} from './decision-watch-gmail';
import { isOverloadError } from './d1-errors';
import type { AssistantReply } from './format';
import type { GoogleConnectionGuard } from './conversations';
import { forgottenContextGuard } from './private-context-guard';
import { validClockTime, validTimeZone } from './schedule-time';
import { db, settings, type Data } from './store';
import { contextMessagesGuard, currentPrivacyRevisionSql, turnFenceGuard, TURN_KIND, type TurnFence } from './turn-guard';
import { stripQuotedData } from './workflow-contracts';
import { googleConnection } from './workflow-lineage';
import { currentPrivacyRevision } from './workflow-store';

const KIND = 'gmail-decision-watch';
const POLL_INTERVAL = 5 * 60_000;
const LOCK_MS = 30_000;
const REVIEW_WINDOW = 15 * 60_000;
const WATCH_WINDOW = 90 * 24 * 60 * 60_000;
type Guard = ReturnType<typeof turnFenceGuard>;
type Proposal = { id: string; sender: string; anchor: DecisionAnchor; deadline: number; deadlineLabel: string;
  connection: DecisionConnection; pair: Pair; reviewExpiry: number; includeSources: boolean };
type Watch = Proposal & {
  conversationId: string; reviewId: string; consentTurn: string; privacyRevision: number;
  state: 'watching' | 'resolved' | 'expired' | 'unavailable' | 'stopped'; nextCheckAt: number;
  proof?: DecisionProof; notice?: 'pending' | 'sending' | 'sent' | 'unconfirmed' | 'suppressed';
};
type Row = { id: string; data: string };

export type DecisionDirective = { operation: 'review' | 'confirm' | 'status' | 'stop'; text: string };
export function decisionWatchDirective(message: string): DecisionDirective | null {
  const text = stripQuotedData(message).trim().replace(/^(?:please\s+|(?:can|could|would) you\s+(?:please\s+)?)/i, '');
  if (/^confirm (?:the |this )?decision watch[.!]?$/i.test(text)) return { operation:'confirm', text };
  if (/^stop (?:my |the |this )?decision watch(?:\s+(?:for|on)\s+https:\/\/\S+)?(?:\s+from\s+<?[^\s<>]+@[^\s<>]+>?)?[.!]?$/i.test(text)) return { operation:'stop', text };
  if (/^(?:decision watch status|(?:what[’']s|what is|show me|check) (?:the )?status of (?:my |the |this )?decision watch)(?:\s+(?:for|on)\s+https:\/\/\S+)?(?:\s+from\s+<?[^\s<>]+@[^\s<>]+>?)?(?:\s+(?:and |with )?(?:include |show )?(?:the )?(?:exact )?(?:source|sources|link))?[.!?]?$/i.test(text)) {
    return { operation:'status', text };
  }
  if (/^(?:track|monitor|watch)\s+(?:(?:this |that |the )?gmail\s+(?:thread\s+)?for\s+a\s+|(?:for\s+)?(?:a |the )?)decision\b/i.test(text)
    && !/\b(?:don[’']t|do not|never|if|hypothetical|example)\b/i.test(text.replace(/https?:\/\/\S+|[^\s<>]+@[^\s<>]+/gi, ''))) {
    return { operation:'review', text };
  }
  return null;
}

function messageTarget(text: string) {
  const links = text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [];
  if (links.length !== 1) return null;
  try {
    const url = new URL(links[0].replace(/[.,!?]+$/, ''));
    if (url.origin !== 'https://mail.google.com' || url.username || url.password || url.search
      || !/^\/mail\/u\/(?:0|me)\/$/.test(url.pathname)) return null;
    return /^#(?:all|inbox|sent)\/([A-Za-z0-9_-]{1,200})$/.exec(url.hash)?.[1] ?? null;
  } catch { return null; }
}
function specifiedSender(text: string) {
  return decisionMailbox(/\bfrom\s+<?([^\s<>,;>]+@[^\s<>,;>]+)>?/i.exec(text.replace(/https?:\/\/\S+/gi,' '))?.[1].replace(/[.!?]+$/,'') ?? '');
}
function reviewInputs(text: string, timeZone: string, now: number) {
  const id = messageTarget(text);
  const instruction = text.replace(/https?:\/\/\S+/gi,' ');
  const sender = specifiedSender(text);
  const date = /\b(?:by|until)\s+(\d{4}-\d{2}-\d{2})(?:\s+(?:at\s+)?(\d{2}:\d{2}))?(?:\s+(UTC|(?:[A-Za-z_+-]+\/)+[A-Za-z0-9_+-]+))?(?:\s+(?:and |with )?(?:(?:include|show|send|without|no)\s+)?(?:the\s+)?(?:exact\s+)?(?:sources?|links?))?\s*[.!?]?$/i.exec(instruction);
  if (!id || !sender || !date) return null;
  const clock = date[2] ?? '23:59';
  const zone = date[3] ?? timeZone;
  if (!validClockTime(clock) || !validTimeZone(zone)) return null;
  const at = exactReminderTime(date[1], clock, zone, now);
  if (typeof at !== 'number' || at - now > WATCH_WINDOW) return null;
  // A date without a clock includes the full final local minute.
  const deadline = at + (date[2] ? 0 : 60_000);
  const deadlineLabel = date[2]
    ? new Intl.DateTimeFormat('en-GB',{timeZone:zone,dateStyle:'medium',timeStyle:'short'}).format(at) + ' (' + zone + ')'
    : 'end of ' + new Intl.DateTimeFormat('en-GB',{timeZone:zone,dateStyle:'medium'}).format(at) + ' (' + zone + ')';
  const includeSources = !/\b(?:no|without|skip|don[’']t include)\s+(?:the\s+)?(?:sources?|links?)\b/i.test(instruction)
    && /\b(?:with|include|show|send)\s+(?:the\s+)?(?:exact\s+)?(?:sources?|links?)\b/i.test(instruction);
  return { id, sender, deadline, deadlineLabel, includeSources };
}

const pairGuard = (owner: string, pair: Pair): Guard => ({
  sql: " AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.telegramChatId')=? AND json_extract(value,'$.telegramUserId')=?)",
  bindings: ['settings:' + owner, pair.chatId, pair.userId],
});
function watchRefs(watch: Pick<Watch, 'reviewId'|'conversationId'>) {
  return [{ id: watch.reviewId, conversationId: watch.conversationId }];
}
function watchGuard(owner: string, watch: Watch): Guard[] {
  const references = watchRefs(watch);
  return [
    pairGuard(owner, watch.pair), contextMessagesGuard(owner, references),
    forgottenContextGuard(owner, references.map(ref => ({kind:'message',id:ref.id}))),
    { sql: ` AND ?=${currentPrivacyRevisionSql('?')} AND EXISTS (
        SELECT 1 FROM records r JOIN records a ON a.owner=r.owner AND a.kind='message' AND a.id=json_extract(r.data,'$.messageId')
        WHERE r.owner=? AND r.kind='${TURN_KIND}' AND r.id=? AND json_extract(r.data,'$.status')='succeeded'
          AND json_extract(r.data,'$.conversationId')=? AND json_extract(a.data,'$.decisionWatchId')=?)`,
      bindings:[watch.privacyRevision, owner, owner, watch.consentTurn, watch.conversationId, watch.id] },
  ];
}
const clause = (guards: Guard[]) => guards.map(guard => guard.sql).join(' ');
const args = (guards: Guard[]) => guards.flatMap(guard => guard.bindings);
async function allowed(guards: Guard[]) {
  return Boolean(await db().prepare('SELECT 1 WHERE 1=1' + clause(guards)).bind(...args(guards)).first());
}
async function update(owner: string, row: Row, watch: Watch, guards: Guard[], now: number) {
  const result = await db().prepare('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=?' + clause(guards))
    .bind(JSON.stringify(watch), now, owner, KIND, row.id, row.data, ...args(guards)).run();
  return Boolean(result.meta.changes);
}
const reply = (summary: string, sources: AssistantReply['sources'] = []): AssistantReply => ({ summary, sections:[], sources, followUp:null });
function stateText(watch: Watch) {
  switch (watch.state) {
    case 'watching': return `Still waiting for a decision on “${watch.anchor.title}”. I’ll check until ${watch.deadlineLabel}`;
    case 'stopped': return 'I stopped checking that decision';
    case 'expired': return `The deadline passed. I didn’t verify a decision on “${watch.anchor.title}”`;
    case 'unavailable': return 'The deadline passed and I couldn’t finish checking Gmail';
    case 'resolved': {
      const state = watch.proof?.outcome === 'approved' ? 'an approval' : watch.proof?.outcome === 'declined' ? 'a rejection' : 'a decision';
      return `I found ${state} on “${watch.anchor.title}” in Gmail`;
    }
  }
}

type TurnInput = { owner: string; turn: TurnFence; directive: DecisionDirective; timeZone: string; previousAssistant: Data | null; expectedPair?:Pair };
type TurnAnswer = { reply: AssistantReply; details?: Data; refs?: ReturnType<typeof watchRefs>; guard?:GoogleConnectionGuard };
export async function decisionWatchForTurn({ owner, turn, directive, timeZone, previousAssistant, expectedPair }: TurnInput): Promise<TurnAnswer> {
  const preferences = await settings(owner);
  const pair = { chatId: preferences.telegramChatId, userId: preferences.telegramUserId };
  if (expectedPair && (pair.chatId!==expectedPair.chatId || pair.userId!==expectedPair.userId)) {
    return { reply:reply('The Telegram link changed. Try this again from the linked chat') };
  }
  const connection = await googleConnection(owner);
  const gmailGuard = connection && await decisionGmailGuard(owner, connection.ref);
  if (!pair.chatId || !pair.userId) return { reply:reply('Link Telegram first so I can send the update') };
  const now = Date.now();
  if (directive.operation === 'review') {
    if (!connection || !gmailGuard) return { reply:reply('Connect Gmail with read access in Settings') };
    const input = reviewInputs(directive.text, timeZone, now);
    if (!input) return { reply:reply('Send one Gmail message link, the sender’s exact email, and a deadline within 90 days. Use YYYY-MM-DD and add a 24-hour time if you need one') };
    let anchor: DecisionAnchor | null;
    try { anchor = await inspectDecisionAnchor(owner, connection.ref, input.id); }
    catch (error) {
      if (isOverloadError(error)) throw error;
      return { reply:reply('I couldn’t open that Gmail message. Try copying its link again') };
    }
    if (!anchor || !await allowed([gmailGuard, pairGuard(owner, pair)])) return { reply:reply('I couldn’t verify that Gmail message for this watch') };
    const proposal: Proposal = {
      id:'decision-watch:' + crypto.randomUUID(), sender:input.sender, anchor, deadline:input.deadline,
      deadlineLabel:input.deadlineLabel, connection:connection.ref, pair, reviewExpiry:now+REVIEW_WINDOW, includeSources:input.includeSources,
    };
    return { reply:reply(`I’ll check “${anchor.title}” for a decision from ${input.sender} until ${input.deadlineLabel} and update you here. Say “confirm decision watch” to start`,
      [{ title:anchor.title, url:decisionGmailUrl(anchor.id) }]), details:{ decisionWatchProposal:proposal }, guard:connection.guard };
  }
  if (directive.operation === 'confirm') {
    const proposal = previousAssistant?.decisionWatchProposal as Proposal | undefined;
    if (!proposal || typeof previousAssistant?.id !== 'string' || now >= proposal.reviewExpiry || now >= proposal.deadline) {
      return { reply:reply('I don’t have a current decision watch to confirm. Send the Gmail link and deadline to review it again') };
    }
    const guard = await decisionGmailGuard(owner, proposal.connection);
    if (!connection || !guard || proposal.pair.chatId !== pair.chatId || proposal.pair.userId !== pair.userId) return { reply:reply('The Gmail or Telegram connection changed. Review the watch again') };
    const watch: Watch = { ...proposal, reviewId:previousAssistant.id, consentTurn:turn.id,
      conversationId:turn.conversationId, privacyRevision:await currentPrivacyRevision(owner), state:'watching', nextCheckAt:now };
    const references = watchRefs(watch);
    const guards = [turnFenceGuard(owner, turn), contextMessagesGuard(owner, references), guard, pairGuard(owner,pair)];
    const result = await db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,?,?,?,? WHERE 1=1${clause(guards)}
      AND NOT EXISTS (SELECT 1 FROM records d WHERE d.owner=? AND d.kind=? AND d.id<>? AND CASE WHEN json_valid(d.data) THEN
        json_extract(d.data,'$.conversationId')=? AND json_extract(d.data,'$.anchor.threadId')=? AND json_extract(d.data,'$.sender')=?
        AND json_extract(d.data,'$.state')='watching' AND json_extract(d.data,'$.privacyRevision')=?
        AND json_extract(d.data,'$.connection.fingerprint')=? AND json_extract(d.data,'$.pair.chatId')=? AND json_extract(d.data,'$.pair.userId')=? ELSE 0 END
        AND EXISTS (SELECT 1 FROM records r WHERE r.owner=d.owner AND r.id=json_extract(d.data,'$.consentTurn') AND r.kind='${TURN_KIND}' AND json_extract(r.data,'$.status')='succeeded'))
      ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at
        WHERE records.owner=excluded.owner AND records.kind=excluded.kind AND NOT EXISTS (
          SELECT 1 FROM records r WHERE r.owner=records.owner AND r.id=json_extract(records.data,'$.consentTurn')
            AND r.kind='${TURN_KIND}' AND json_extract(r.data,'$.status')='succeeded')`)
      .bind(watch.id,owner,KIND,JSON.stringify(watch),now,now,...args(guards),owner,KIND,watch.id,watch.conversationId,watch.anchor.threadId,
        watch.sender,watch.privacyRevision,watch.connection.fingerprint,pair.chatId,pair.userId).run();
    if (!result.meta.changes) {
      const saved = await db().prepare('SELECT data FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,KIND,watch.id).first<Row>();
      if (!saved || (JSON.parse(saved.data) as Watch).consentTurn !== turn.id) return { reply:reply('That decision watch is already active or the review changed') };
    }
    return { reply:reply(`ok, I’ll watch for a decision until ${watch.deadlineLabel}`), details:{ decisionWatchId:watch.id }, refs:references, guard:connection.guard };
  }

  const id = messageTarget(directive.text);
  const sender = specifiedSender(directive.text);
  if (/https?:\/\//i.test(directive.text) && !id) return { reply:reply('Send the original Gmail message link for that decision watch') };
  const rows = await db().prepare(`SELECT id,data FROM records WHERE owner=? AND kind=? AND CASE WHEN json_valid(data) THEN
    json_extract(data,'$.conversationId')=? AND json_extract(data,'$.privacyRevision')=${currentPrivacyRevisionSql('records.owner')}
    AND (? IS NULL OR json_extract(data,'$.anchor.id')=?) AND (? IS NULL OR json_extract(data,'$.sender')=?) ELSE 0 END
    ORDER BY updated_at DESC,id LIMIT 10`).bind(owner,KIND,turn.conversationId,id,id,sender,sender).all<Row>();
  const watches: { row:Row; watch:Watch; guards:Guard[] }[] = [];
  for (const row of rows.results ?? []) {
    const watch = JSON.parse(row.data) as Watch;
    const credential = await decisionGmailGuard(owner, watch.connection);
    if (!credential && directive.operation !== 'stop') continue;
    const guards = [...watchGuard(owner,watch), ...(credential?[credential]:[])];
    if (await allowed(guards)) watches.push({row,watch,guards});
  }
  const active = watches.filter(item => item.watch.state === 'watching' || item.watch.notice === 'pending');
  const choices = active.length ? active : watches;
  if (!choices.length) return { reply:reply('I don’t see a decision watch in this chat') };
  if (choices.length > 1 && (!id || active.length > 1)) return { reply:reply(id?'Which decision watch? Add the sender’s exact email after the link':'Which decision watch? Send the Gmail message link') };
  const {row,watch,guards} = choices[0];
  if (directive.operation === 'status') {
    const sources = [{ title:'Gmail thread', url:decisionGmailUrl(watch.anchor.id) }];
    if (watch.proof) sources.unshift({ title:'Gmail decision', url:decisionGmailUrl(watch.proof.messageId) });
    return { reply:reply(stateText(watch),sources), refs:watchRefs(watch), guard:connection?.guard };
  }
  if (watch.notice==='sending') return { reply:reply('That update is already being sent'), refs:watchRefs(watch) };
  const cancelled: Watch = { ...watch, state:watch.state==='watching'?'stopped':watch.state, notice:'suppressed' };
  const saved = await update(owner,row,cancelled,[...guards,turnFenceGuard(owner,turn)],now);
  return { reply:reply(saved ? 'ok, I stopped that decision watch' : 'The watch changed while I was stopping it. Check its status and try again'), refs:watchRefs(watch) };
}

export async function checkDecisionWatches(owner: string, now: number, quiet: boolean, send: (text:string,pair:Pair)=>Promise<void>) {
  const due = "CASE WHEN json_valid(d.data) THEN (json_extract(d.data,'$.state')='watching' AND json_extract(d.data,'$.nextCheckAt')<=?) OR (?=0 AND json_extract(d.data,'$.notice')='pending') ELSE 0 END";
  if (!await db().prepare(`SELECT 1 FROM records d WHERE d.owner=? AND d.kind=? AND ${due} LIMIT 1`).bind(owner,KIND,now,Number(quiet)).first()) return;
  const connection = await googleConnection(owner);
  if (!connection) return;
  const credential = await decisionGmailGuard(owner,connection.ref);
  if (!credential) return;
  const prefs = await settings(owner);
  if (!prefs.telegramChatId || !prefs.telegramUserId) return;
  const rows = await db().prepare(`SELECT d.id,d.data FROM records d WHERE d.owner=? AND d.kind=? AND CASE WHEN json_valid(d.data) THEN
    json_extract(d.data,'$.privacyRevision')=${currentPrivacyRevisionSql('d.owner')}
    AND json_extract(d.data,'$.connection.fingerprint')=? AND json_extract(d.data,'$.pair.chatId')=? AND json_extract(d.data,'$.pair.userId')=?
    AND ((json_extract(d.data,'$.state')='watching' AND json_extract(d.data,'$.nextCheckAt')<=?)
      OR (?=0 AND json_extract(d.data,'$.notice')='pending')) ELSE 0 END
    AND EXISTS (SELECT 1 FROM records r JOIN records a ON a.owner=r.owner AND a.kind='message' AND a.id=json_extract(r.data,'$.messageId')
      WHERE r.owner=d.owner AND r.kind='${TURN_KIND}' AND r.id=json_extract(d.data,'$.consentTurn') AND json_extract(r.data,'$.status')='succeeded'
      AND json_extract(a.data,'$.decisionWatchId')=d.id)
    AND EXISTS (SELECT 1 FROM records m WHERE m.owner=d.owner AND m.kind='message' AND m.id=json_extract(d.data,'$.reviewId'))
    ORDER BY d.updated_at,d.id LIMIT 3`).bind(owner,KIND,connection.ref.fingerprint,prefs.telegramChatId,prefs.telegramUserId,now,Number(quiet)).all<Row>();
  await Promise.all((rows.results ?? []).map(async original => {
    let row = original;
    let watch = JSON.parse(row.data) as Watch;
    const guards = [...watchGuard(owner,watch),credential];
    if (watch.state === 'watching') {
      const claimed: Watch = {...watch,nextCheckAt:now+LOCK_MS};
      if (!await update(owner,row,claimed,guards,now)) return;
      row={id:row.id,data:JSON.stringify(claimed)};
      let proof: DecisionProof | null = null;
      let unavailable = false;
      try { proof = await observeGmailDecision(owner,watch.connection,watch.anchor,watch.sender,watch.deadline,now); }
      catch (error) { if (isOverloadError(error)) throw error; unavailable = true; }
      const state = proof ? 'resolved' : now >= watch.deadline ? (unavailable ? 'unavailable' : 'expired') : 'watching';
      watch = { ...watch,state,nextCheckAt:Math.min(watch.deadline,now+POLL_INTERVAL),
        ...(proof ? {proof} : {}), ...(state==='watching' ? {} : {notice:'pending'}) };
      if (!await update(owner,row,watch,guards,Date.now())) return;
      row={id:row.id,data:JSON.stringify(watch)};
    }
    if (quiet || watch.notice !== 'pending') return;
    const sending: Watch = {...watch,notice:'sending'};
    if (!await update(owner,row,sending,guards,Date.now())) return;
    let notice: Watch['notice'] = 'sent';
    try {
      const source = watch.includeSources ? '\n\n' + decisionGmailUrl(watch.proof?.messageId ?? watch.anchor.id) : '';
      await send(stateText(watch)+source,watch.pair);
    } catch { notice = 'unconfirmed'; }
    await update(owner,{id:row.id,data:JSON.stringify(sending)},{...watch,notice},guards,Date.now());
  }));
}

/** Owner brief projection. Uses retained status only and never wakes the provider. */
export async function pendingDecisionWatches(owner: string) {
  const connection = await googleConnection(owner);
  if (!connection) return [];
  const credential = await decisionGmailGuard(owner, connection.ref);
  if (!credential) return [];
  const prefs = await settings(owner);
  if (!prefs.telegramChatId || !prefs.telegramUserId) return [];
  const {results = []} = await db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=?
    AND CASE WHEN json_valid(data) THEN json_extract(data,'$.privacyRevision')=${currentPrivacyRevisionSql('records.owner')}
      AND json_extract(data,'$.connection.fingerprint')=? AND json_extract(data,'$.pair.chatId')=? AND json_extract(data,'$.pair.userId')=?
      AND json_extract(data,'$.state') IN ('watching','expired','unavailable') AND COALESCE(json_extract(data,'$.notice'),'')<>'suppressed' ELSE 0 END
    ORDER BY json_extract(data,'$.deadline'),id LIMIT 8`)
    .bind(owner,KIND,connection.ref.fingerprint,prefs.telegramChatId,prefs.telegramUserId)
    .all<Row & {created_at:number;updated_at:number}>();
  const items = await Promise.all(results.map(async row => {
    const watch = JSON.parse(row.data) as Watch;
    if (!await allowed([...watchGuard(owner,watch),credential])) return null;
    return {id:row.id,createdAt:row.created_at,updatedAt:row.updated_at,kind:'decision',
      decisionWatch:true,status:'active',dueAt:watch.deadline,title:watch.anchor.title,
      detail:watch.state==='watching'?`Waiting until ${watch.deadlineLabel}`:watch.state==='expired'?'Deadline passed. Decision unverified.':'Deadline passed. Gmail check incomplete.'};
  }));
  return items.filter(item => item !== null);
}
