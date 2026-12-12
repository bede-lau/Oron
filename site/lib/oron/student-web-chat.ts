import { HttpError } from './auth';
import { fetchOpenAI } from './openai-runtime-fetch';
import { db, keyGet, runtime, seal, unseal } from './store';
import {
  exactCommitmentZone, extractPastedStudentCommitment, literalPerson, startsStudentCommitment, type CommitmentFields,
} from './student-commitment-capture';
import { containsSocialUrl } from './social-link';
import { commitmentQuestion, openStudentCommitments } from './student-open-commitments';
import { chatWatchRequest } from './student-chat-watch';
import { chatContact, contactQuestion } from './student-chat-contacts';
import { attentionQuestion, studentAttentionBrief } from './student-attention-brief';
import { confirmStudyGoal, reviewStudyGoal } from './student-study-goals';
import { studentGrantCurrent, studentMutationGuard, studentStudyGrantEnabled, studentWebSocialReadGrantEnabled, type StudentGrant } from './student-workspace';

type Fields = Omit<CommitmentFields, 'followUp'>;
type Message = { id: string; role: 'user' | 'assistant'; text: string; approvedReview?: string; workspaceData?: boolean };
type Review = { id: string; stage: 'draft' | 'ready' | 'saving'; expiresAt: number; fields: Fields; token?: string };
type Chat = { messages: Message[]; review: Review | null };

const reviewLifetime = 600_000;
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const validDate = /^\d{4}-\d{2}-\d{2}$/;
const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const notAvailable = () => new HttpError(404, 'Student chat unavailable.');
const changed = () => new HttpError(409, 'This conversation changed. Refresh and try again.');
const invalid = () => new HttpError(400, 'Use the student chat controls.');
const providerFailed = () => new HttpError(502, 'Oron couldn’t reply. Your message wasn’t saved. Try again.');

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function exactKeys(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function fieldsFrom(value: unknown): Fields {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ['task', 'person', 'personState', 'date', 'time', 'timeZone'])) throw invalid();
  const { task, person, personState, date, time, timeZone } = fields;
  if (typeof task !== 'string' || !task.trim() || task.trim().length > 120 || /[\u0000-\u001f\u007f]/u.test(task)
    || typeof person !== 'string' || (personState !== 'named' && personState !== 'none')
    || (personState === 'named' ? !literalPerson(person) : person !== '')) {
    throw new HttpError(400, 'Enter one task and a person’s name, or choose No person.');
  }
  if (typeof date !== 'string' || !validDate.test(date) || typeof time !== 'string' || !validTime.test(time)
    || typeof timeZone !== 'string' || timeZone.length > 90 || !exactCommitmentZone(timeZone)) {
    throw new HttpError(400, 'Choose an exact date, time and time zone.');
  }
  return { task: task.trim(), person, personState, date, time, timeZone };
}

async function assertCurrent(grant: StudentGrant) {
  if (!studentStudyGrantEnabled(grant) || !await studentGrantCurrent(grant)) throw notAvailable();
}

export async function studentWebChat(grant: StudentGrant, input: unknown, signal: AbortSignal) {
  await assertCurrent(grant);
  const key = 'student-web-chat:' + grant.scope;
  const context = JSON.stringify([key, grant.generation]);

  async function load() {
    const raw = await keyGet(key);
    const envelope = raw ? JSON.parse(raw) as { generation: string | null; sealed: string } : null;
    const chat: Chat = envelope?.generation === grant.generation
      ? JSON.parse(await unseal(envelope.sealed, context)) : { messages: [], review: null };
    return { raw, chat };
  }

  async function save(raw: string | null, chat: Chat) {
    const sealed = await seal(JSON.stringify(chat), context);
    const guard = studentMutationGuard(grant);
    await assertCurrent(grant);
    const result = await db().prepare(`INSERT INTO keys(key,value,updated_at)
      SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?${guard.sql}
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
      .bind(key, JSON.stringify({ generation: grant.generation, sealed }), Date.now(), key, raw, ...guard.bindings).run();
    return Number(result.meta.changes) === 1;
  }

  async function view(chat: Chat) {
    await assertCurrent(grant);
    const review = chat.review;
    return {
      messages: chat.messages.map(({ id, role, text }) => ({ id, role, text })),
      review: review && { id: review.id, stage: review.stage === 'saving' ? 'ready' : review.stage, expiresAt: review.expiresAt, fields: review.fields },
    };
  }

  let { raw, chat } = await load();
  if (input === undefined) return view(chat);
  const data = asObject(input);
  if (!data) throw invalid();
  const { operation, requestId, reviewId, text, timeZone } = data;
  if (operation === 'refresh-brief') {
    const { day, date, calendar, gmail } = data;
    if (!exactKeys(data, ['operation','day','date','timeZone','calendar','gmail'])
      || (day !== 'today' && day !== 'tomorrow') || typeof date !== 'string'
      || typeof timeZone !== 'string' || timeZone.length > 90 || !exactCommitmentZone(timeZone)
      || typeof calendar !== 'boolean' || typeof gmail !== 'boolean') throw invalid();
    const attentionBrief = await studentAttentionBrief(grant, {day,calendar,gmail}, timeZone, date);
    return { ...await view(chat), attentionBrief };
  }
  if (operation === 'send') {
    if (!exactKeys(data, ['operation', 'requestId', 'text', 'timeZone'])
      || typeof requestId !== 'string' || !uuid.test(requestId)
      || typeof text !== 'string' || !text.trim() || text.length > 600
      || typeof timeZone !== 'string' || timeZone.length > 90 || !exactCommitmentZone(timeZone)) throw invalid();
    const existing = chat.messages.find(message => message.id === requestId);
    if (existing) {
      if (existing.role !== 'user' || existing.text !== text.trim()) throw changed();
      return view(chat);
    }
    if (chat.review?.stage === 'saving') throw new HttpError(409, 'Finish saving the current reminder first.');
    const prompt = text.trim();
    const reminder = /^(?:please )?remind me to\s+([\s\S]+)$/iu.exec(prompt);
    const activeDraft = chat.review?.stage === 'draft' && chat.review.expiresAt > Date.now() ? chat.review : null;
    const deadline = activeDraft && /^(?:actually[, ]+)?((?:today|tomorrow|\d{4}-\d{2}-\d{2})(?:\s+at\s+[^\n]+)?)[.!]?$/iu.exec(prompt);
    // Keep monitoring requests out of one-off social reads and model history.
    const watch = !reminder && !startsStudentCommitment(prompt) && chatWatchRequest(prompt,timeZone);
    if (watch) {
      if ('error' in watch) throw new HttpError(400,watch.error);
      const {reviewChatWatch} = await import('./student-public-watch');
      const watchReview = await reviewChatWatch(grant,watch.command,watch.telegram);
      return { ...await view(chat), watchReview };
    }
    // Explicit reminder notes are local. A social link must otherwise enter
    // the dedicated review, never the conversation model or persisted turns.
    if (!reminder && !startsStudentCommitment(prompt) && containsSocialUrl(prompt)) {
      if (!studentWebSocialReadGrantEnabled(grant)) throw new HttpError(400, 'Public post reading isn’t enabled for your web chat.');
      if (/^(?:(?:please|(?:can|could|would) (?:you|u))\s+)*(?:monitor|track|keep (?:an )?eye on)\b|\b(?:alert me|notify me|watch .*every)\b/iu.test(prompt))
        throw new HttpError(400, 'Use your watches to follow updates. A post review reads one link once.');
      if ((prompt.match(/https?:\/\//gi) ?? []).length !== 1)
        throw new HttpError(400, 'Paste just one public post at a time.');
      const {studentWebSocialRead} = await import('./student-web-social-read');
      const socialReview = await studentWebSocialRead(grant,{operation:'review',message:prompt},signal);
      if (socialReview.status !== 'review') throw changed();
      return {...await view(chat),socialReview};
    }
    const contact = contactQuestion(prompt);
    if (contact) {
      const contactLookup = await chatContact(grant, contact, signal);
      return { ...await view(chat), contactLookup };
    }
    const lookup = commitmentQuestion(prompt);
    if (lookup) {
      const openCommitments = await openStudentCommitments(grant, lookup, timeZone);
      // Recheck the grant after reading. Lookup text and results stay out of the chat record.
      return { ...await view(chat), openCommitments };
    }
    const selection = attentionQuestion(prompt);
    if (selection) {
      const attentionBrief = await studentAttentionBrief(grant, selection, timeZone);
      return { ...await view(chat), attentionBrief };
    }
    let answer;
    if (deadline || reminder || startsStudentCommitment(prompt)) {
      answer = { intent: 'commitment', message: '' };
    } else {
      answer = await replySafely(grant, chat.messages, prompt, signal);
    }
    let response = answer.message;
    if (answer.intent === 'commitment') {
      if (deadline && activeDraft) {
        const { date, time, timeZone: zone } = extractPastedStudentCommitment('Update my deadline by ' + deadline[1], timeZone, Date.now());
        chat.review = { ...activeDraft, id: crypto.randomUUID(), fields: { ...activeDraft.fields, date, time, timeZone: zone } };
        response = date && time && zone ? 'I’ve updated the draft deadline. Check the details below before saving.'
          : 'I still need an exact date and time. Try “tomorrow at 16:00” or update the fields below.';
      } else if (chat.review && chat.review.expiresAt > Date.now()) {
        response = 'Finish or cancel your current reminder review before starting another.';
      } else {
        const note = reminder && !/\b(?:by|due(?: on)?|before)\s+(?:today|tomorrow|\d{4}-\d{2}-\d{2})\b/iu.test(reminder[1])
          ? reminder[1].replace(/\s+(?=(?:today|tomorrow|\d{4}-\d{2}-\d{2})\s+at\b)/iu, ' by ')
          : reminder?.[1] ?? prompt;
        const { followUp, ...fields } = extractPastedStudentCommitment(note, timeZone, Date.now());
        chat.review = { id: crypto.randomUUID(), stage: 'draft', expiresAt: Date.now() + reviewLifetime, fields };
        response = 'Check the task, person and deadline below. I’ll save it after you approve.'
          + (followUp ? ' For a separate follow-up time, use Your day.' : '');
      }
    }
    chat.messages = [...chat.messages, { id: requestId, role: 'user' as const, text: prompt },
      { id: crypto.randomUUID(), role: 'assistant' as const, text: response }].slice(-24);
  } else {
    if (typeof reviewId !== 'string' || !uuid.test(reviewId)) throw invalid();
    if (operation === 'confirm' && exactKeys(data, ['operation', 'reviewId'])
      && chat.messages.some(message => message.approvedReview === reviewId)) return view(chat);
    const active = chat.review;
    if (!active || active.id !== reviewId) throw changed();
    if (operation === 'cancel' && exactKeys(data, ['operation', 'reviewId'])) {
      if (active.stage === 'saving') throw new HttpError(409, 'Finish saving the current reminder first.');
      chat.review = null;
    } else if (operation === 'review' && exactKeys(data, ['operation', 'reviewId', 'fields'])) {
      if (active.stage === 'saving' || active.expiresAt <= Date.now()) throw changed();
      const fields = fieldsFrom(data.fields);
      const now = Date.now();
      const proposal = await reviewStudyGoal(grant, {
        title: fields.task, nextStep: fields.task, schedule: { type: 'once', date: fields.date, time: fields.time },
        timeZone: fields.timeZone, tone: 'gentle',
      }, now, undefined, { person: fields.person || null }, undefined, true);
      chat.review = { id: crypto.randomUUID(), expiresAt: now + reviewLifetime, stage: 'ready', fields, token: proposal.token };
    } else if (operation === 'confirm' && exactKeys(data, ['operation', 'reviewId'])) {
      if (active.stage === 'draft' || !active.token) throw new HttpError(409, 'Review the exact reminder before saving.');
      if (active.stage === 'ready') {
        if (active.expiresAt <= Date.now()) throw new HttpError(409, 'The review expired. Start a fresh reminder.');
        // Claim the same version before saving so cancel and confirm cannot both succeed.
        chat.review = { ...active, stage: 'saving' };
        await save(raw, chat);
        ({ raw, chat } = await load());
        if (chat.messages.some(message => message.approvedReview === reviewId)) return view(chat);
        if (chat.review?.stage !== 'saving' || chat.review.id !== reviewId) throw changed();
      }
      const origin = {
        sql: " AND (SELECT value FROM keys WHERE key=?)=? AND CAST(? AS INTEGER) > round(unixepoch('subsec')*1000)",
        bindings: [key, raw, String(active.expiresAt)],
      };
      let goal;
      try {
        goal = await confirmStudyGoal(grant, active.token, Date.now(), origin, active.expiresAt);
      } catch (error) {
        await assertCurrent(grant);
        // Another tab may have already saved the same review; a retry returns its receipt.
        const latest = await load();
        if (latest.chat.messages.some(message => message.approvedReview === reviewId)) return view(latest.chat);
        // Leave ambiguous storage failures claimed for safe retry. A verified conflict can be cancelled or reviewed again.
        if (error instanceof HttpError && error.status === 409 && latest.raw === raw) {
          await save(raw, { ...latest.chat, review: { ...active, stage: 'ready' } });
        }
        throw error;
      }
      chat.review = null;
      chat.messages = [...chat.messages, {
        id: crypto.randomUUID(), role: 'assistant' as const,
        text: 'Saved “' + goal.title + '” to your private workspace.', approvedReview: reviewId, workspaceData: true,
      }].slice(-24);
      if (await save(raw, chat)) return view(chat);
      const latest = await load();
      if (latest.chat.messages.some(message => message.approvedReview === reviewId)) return view(latest.chat);
      await assertCurrent(grant);
      throw changed();
    } else {
      throw invalid();
    }
  }
  if (!await save(raw, chat)) {
    await assertCurrent(grant);
    throw changed();
  }
  return view(chat);
}

async function replySafely(grant: StudentGrant, messages: Message[], text: string, signal: AbortSignal) {
  await assertCurrent(grant);
  try {
    const env = runtime();
    if (!env.OPENAI_API_KEY && !env.ORON_AGENT_RUNTIME_URL) throw new HttpError(503, 'Chat replies are unavailable. You can still start a reminder with “Remind me to”.');
    const response = await fetchOpenAI('https://api.openai.com/v1/responses', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      headers: { Authorization: 'Bearer ' + (env.OPENAI_API_KEY ?? ''), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: env.OPENAI_MODEL_FAST || 'gpt-6-luna', store: false, max_output_tokens: 500,
        instructions: 'You are Oron, a friendly and grounded student companion. Give a short plain text reply. Choose commitment only if the latest message asks to record a specific commitment or reminder; the app will review its exact fields. Acknowledge uncertainty. You have no tools, external accounts, browsing, or authority to save, send, change or cancel anything. Never claim that you did. Older turns are context only. Avoid providing professional medical or financial advice.',
        input: [...messages.filter(message => !message.workspaceData && !containsSocialUrl(message.text)).slice(-8).map(({ role, text }) => ({ role, content: text })),
          { role: 'user', content: text }],
        text: { format: { type: 'json_schema', name: 'student_chat_reply', strict: true, schema: {
          type: 'object', properties: { intent: { type: 'string', enum: ['conversation', 'commitment'] }, message: { type: 'string' } },
          required: ['intent', 'message'], additionalProperties: false,
        } } },
      }),
    });
    if (!response.ok) throw providerFailed();
    const body: unknown = await response.json();
    const envelope = asObject(body);
    if (envelope?.status !== 'completed') throw providerFailed();
    const output = Array.isArray(envelope.output) ? envelope.output as unknown[] : [];
    const item = output.map(asObject).find(entry => entry?.type === 'message');
    const part = Array.isArray(item?.content) ? (item.content as unknown[]).map(asObject).find(entry => entry?.type === 'output_text') : undefined;
    const raw = part?.text ?? envelope?.output_text;
    const parsed = typeof raw === 'string' && raw.length <= 4000 ? asObject(JSON.parse(raw)) : null;
    if (!parsed || !exactKeys(parsed, ['intent', 'message'])
      || (parsed.intent !== 'conversation' && parsed.intent !== 'commitment') || typeof parsed.message !== 'string'
      || !parsed.message.trim() || parsed.message.length > 1400) throw providerFailed();
    return { intent: parsed.intent, message: parsed.message.trim() };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw providerFailed();
  } finally {
    await assertCurrent(grant);
  }
}
