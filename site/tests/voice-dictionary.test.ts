import assert from 'node:assert/strict';
import test from 'node:test';
import { actionStatusReply, liveCapabilityReply } from '../lib/oron/action-replies.ts';
import type { ActionPayload, ActionRecord } from '../lib/oron/action-types.ts';
import { ORON_PERSONA } from '../lib/oron/persona.ts';
import { ORON_SHORTFORM_GUIDE, ORON_VOICE_DICTIONARY } from '../lib/oron/voice-dictionary.ts';

const payloads: ActionPayload[] = [
  {kind:'contact',name:'Maya Chen',email:'maya@example.test'},
  {kind:'gmail-label',name:'Course notices'},
  { kind: 'email', to: 'bede@example.test', subject: 'Dinner', body: 'See you soon.' },
  { kind: 'calendar', calendarId: 'primary', title: 'Dinner', start: '2026-10-23T19:00:00+01:00', end: '2026-10-23T20:30:00+01:00', timeZone: 'Europe/London', description: '', location: '' },
  { kind: 'calendar-update', calendarId: 'primary', eventId: 'event-1', title: 'Dinner', timeZone: 'Europe/London', start: '2026-10-23T17:30:00+01:00', end: '2026-10-23T19:00:00+01:00', location: 'Yakiniku', previous: { start: '2026-10-23T19:00:00+01:00', end: '2026-10-23T20:30:00+01:00', location: '', etag: '"one"', updated: '2026-10-20T10:00:00Z' } },
  { kind: 'calendar-cancel', eventId: 'event-1', title: 'Dinner', timeZone: 'Europe/London', start: '2026-10-23T19:00:00+01:00', end: '2026-10-23T20:30:00+01:00', allDay: false, etag: '"one"' },
  { kind: 'task', taskListId: 'default', title: 'Book dinner', notes: '', due: null },
  { kind: 'notion', pageId: 'page-1', text: 'Dinner notes' },
];

function action(payload: ActionPayload, status: ActionRecord['status'], verified = false): ActionRecord {
  return {
    id: 'fixture-action', revision: 1, payload, status, createdAt: 1, updatedAt: 1,
    ...(status === 'succeeded' ? { receipt: { provider: payload.kind === 'email' ? 'gmail' : payload.kind === 'calendar' || payload.kind === 'calendar-update' || payload.kind === 'calendar-cancel' ? 'calendar' : payload.kind === 'task' ? 'tasks' : 'notion', externalId: 'fixture', url: 'https://example.test', verified, detail: 'fixture' } } : {}),
  } as ActionRecord;
}

test('the shortform dictionary covers the owner’s requested words and safeguards precise facts', () => {
  const words = new Set(ORON_VOICE_DICTIONARY.map(entry => entry.word));
  for (const word of ['ok', 'lol', 'mayb', 'tmr', 'rn'] as const) assert.ok(words.has(word), `missing ${word}`);
  for (const entry of ORON_VOICE_DICTIONARY) {
    assert.ok(ORON_SHORTFORM_GUIDE.includes(`“${entry.word}”`), `${entry.word} is in the runtime guide`);
    assert.ok(ORON_SHORTFORM_GUIDE.includes(entry.use), `${entry.word} guidance comes from the dictionary`);
  }
  assert.match(ORON_PERSONA, /Write like a real text to this owner/);
  assert.match(ORON_PERSONA, /answer with the useful content first/i);
  assert.match(ORON_PERSONA, /do not add “ok”, “okay”, “yep” or another acknowledgement automatically/i);
  assert.ok(ORON_PERSONA.includes('“lol”: Use only when the user is joking'));
  assert.ok(ORON_PERSONA.includes('“mayb”: Use sparingly in low-stakes casual chat'));
  assert.ok(ORON_PERSONA.includes('“tmr”: Use in casual conversation when the date is obvious'));
  assert.match(ORON_PERSONA, /spell out the date and time/);
  assert.match(ORON_PERSONA, /Never change quoted source text or identifiers/);
  assert.match(ORON_PERSONA, /Don’t stack slang/);
  assert.match(ORON_PERSONA, /do not use the em dash character/);
  assert.match(ORON_PERSONA, /Preserve punctuation exactly in source titles, exact quotes, URLs, calendar facts, IDs, evidence and reviewed action payloads/);
});

test('shortforms stay conversational and never weaken a safety-critical error or source statement', () => {
  assert.match(ORON_SHORTFORM_GUIDE, /relaxed contractions and direct, friendly sentences/);
  assert.match(ORON_SHORTFORM_GUIDE, /do not add “ok”, “okay”, “yep” or another acknowledgement automatically/);
  assert.doesNotMatch(ORON_SHORTFORM_GUIDE, /Most routine replies should use/);
  assert.match(ORON_SHORTFORM_GUIDE, /Use clear wording for important uncertainty, errors/);
  assert.match(ORON_SHORTFORM_GUIDE, /not in sourced facts, instructions, or action details/);
  assert.match(ORON_PERSONA, /Ask one precise question only when a missing detail blocks the result/);
  assert.match(ORON_PERSONA, /Be candid about uncertainty and errors, with one useful next step/);
});

test('texting guidance supports relaxed chat while retaining precise and formal content', () => {
  const words = new Set(ORON_VOICE_DICTIONARY.map(entry => entry.word));
  assert.ok(words.has('haha'));
  assert.ok(words.has('lmao'));
  assert.match(ORON_PERSONA, /lowercase when it feels natural/i);
  assert.match(ORON_PERSONA, /casual question may omit its final question mark when it is unmistakably a question/i);
  assert.match(ORON_PERSONA, /use one when needed for clarity or to ask for an exact detail/i);
  assert.match(ORON_PERSONA, /standard wording for those cases and for formal writing/i);
  assert.match(ORON_PERSONA, /Never change quoted source text or identifiers/);
  assert.match(ORON_PERSONA, /only when the moment warrants laughter/i);
  assert.match(ORON_PERSONA, /avoid emojis unless the user explicitly asks/i);
});

test('action acknowledgements, drafts, errors, cancellations and receipts stay short across every action type', () => {
  for (const payload of payloads) {
    const verified = actionStatusReply(action(payload, 'succeeded', true));
    const unverified = actionStatusReply(action(payload, 'succeeded', false));
    assert.equal(verified.summary, ({ contact:'Contact created','gmail-label':'Label created', email: 'Sent', calendar: 'Booked', 'calendar-update': 'Updated', 'calendar-cancel': 'Cancelled', task: 'Added', notion: 'Saved' } as const)[payload.kind]);
    assert.doesNotMatch(verified.summary, /^(?:ok|okay|yep)[, ]/i, 'verified completion starts with the action result');
    assert.match(unverified.summary, /can’t confirm it yet/i);
    assert.equal(actionStatusReply(action(payload, 'draft')).summary, 'Draft’s ready. Have a look when you’re free.');
    assert.equal(actionStatusReply(action(payload, 'approved')).summary, 'Draft’s ready. Have a look when you’re free.');
    assert.match(actionStatusReply(action(payload, 'executing')).summary, /check the action status before trying again/i);
    assert.match(actionStatusReply(action(payload, 'unknown')).summary, /check the action status before trying again/i);
    assert.match(actionStatusReply(action(payload, 'failed')).summary, payload.kind === 'calendar-cancel' ? /couldn’t cancel it/i : /That didn’t go through/i);
    assert.match(actionStatusReply(action(payload, 'cancelled')).summary, payload.kind === 'calendar-cancel' ? /Draft discarded/i : /it’s cancelled/i);
    for (const status of ['draft', 'approved', 'executing', 'succeeded', 'failed', 'unknown', 'cancelled'] as const) {
      const reply = actionStatusReply(action(payload, status, status === 'succeeded'));
      assert.ok(reply.summary.length <= 120, `${payload.kind}/${status} exceeded the concise reply limit`);
      assert.deepEqual(reply.sources, []);
      assert.equal(reply.followUp, null);
    }
  }
});

test('capability and connector errors use the same relaxed, direct voice', () => {
  const available = Object.fromEntries(['email', 'calendar', 'task', 'notion'].map(kind => [kind, { available: true }])) as Parameters<typeof liveCapabilityReply>[0];
  const ready = liveCapabilityReply(available);
  assert.equal(ready.summary, 'I can draft emails, calendar events, tasks, Notion updates for you to check first.');
  assert.ok(ready.summary.length < 100);
  const unavailable = Object.fromEntries(['email', 'calendar', 'task', 'notion'].map(kind => [kind, { available: false, reason: 'Not connected.' }])) as Parameters<typeof liveCapabilityReply>[0];
  const blocked = liveCapabilityReply(unavailable);
  assert.equal(blocked.summary, 'I can’t draft that just yet; no service is connected.');
  assert.equal(blocked.sections.length, 1);
  assert.equal(blocked.sections[0].items.length, 4);
});
