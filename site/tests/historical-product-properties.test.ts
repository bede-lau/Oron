import assert from 'node:assert/strict';
import test from 'node:test';
import type { AssistantReply } from '../lib/oron/format.ts';
import type { StudentStudyGoal, StudyGoalReview } from '../lib/oron/student-study-goals.ts';

const DAY_MS = 86_400_000;

// Register the workspace fixture's request header shim before other tests load the auth module.
test('Recurring check-in receipts expire at the next scheduled slot', async t => {
  const { studentTelegramFixture } = await import('./student-telegram-fixture.ts');
  const { tickStudentStudyGoals } = await import('../lib/oron/student-study-delivery.ts');
  const { GOAL_RUN_SOURCE_PATHS } = await import('../lib/oron/jobs.ts');
  const first = Date.parse('2026-11-25T18:00:00Z');
  let now = first - 15 * 60_000;
  t.mock.method(Date, 'now', () => now);
  const fixture = await studentTelegramFixture();
  t.after(fixture.close);
  const actor = 'student-a';
  const endpoint = '/api/student-workspace/study-goals';
  await fixture.link(actor, 101);
  async function action<T>(body: object): Promise<T> {
    const response = await fixture.request(actor, endpoint, 'POST', body);
    assert.equal(response.status, 200, JSON.stringify(body));
    return await response.json() as T;
  }
  async function goals() {
    const response = await fixture.request(actor, endpoint);
    assert.equal(response.status, 200);
    return (await response.json() as { goals: StudentStudyGoal[] }).goals;
  }
  const cases: { label: string; id: string; deadline: number; distance: number }[] = [];
  for (const schedule of [{ type: 'daily', time: '18:00' }, { type: 'weekly', weekday: 3, time: '18:00' }]) {
    for (const distance of [-1, 0, 1]) {
      const label = `${schedule.type} receipt at ${distance}ms from the deadline`;
      const review = await action<StudyGoalReview>({ operation: 'review', title: label, nextStep: 'Open the notebook', schedule, timeZone: 'Europe/London', tone: 'gentle' });
      assert.equal(review.nextDueAt, first, label);
      const saved = await action<StudentStudyGoal>({ operation: 'confirm', token: review.token });
      await action({ operation: 'enableTelegram', id: saved.id, version: saved.version });
      cases.push({ label, id: saved.id, deadline: first + (schedule.type === 'daily' ? 1 : 7) * DAY_MS, distance });
    }
  }
  now = first;
  for (let tick = 0; tick < 2; tick++) {
    await tickStudentStudyGoals('private-owner', now, GOAL_RUN_SOURCE_PATHS.schedulerIngress);
  }
  const before = await goals();
  let update = 99000;
  for (const { label, id, deadline, distance } of cases) {
    const goal = before.find(row => row.id === id);
    const receipt = goal?.telegram?.latest;
    assert.ok(receipt?.messageId, label);
    assert.equal(receipt.scheduledFor, first, label);
    now = deadline + distance;
    const reply = fixture.update(101, 'check in', ++update);
    const response = await fixture.hook({ ...reply, message: { ...reply.message, reply_to_message: {
      message_id: receipt.messageId, chat: { id: 101, type: 'private' }, from: { id: 123456, is_bot: true },
    } } });
    assert.equal(response.status, 200, label);
    const accepted = distance < 0;
    assert.equal(fixture.sends.at(-1)?.text, accepted ? 'Your check-in was recorded.' : 'This reply does not match a current check-in. Open your workspace to choose a goal.', label);
    const current = (await goals()).find(row => row.id === id);
    assert.equal(current?.lastCheckedAt, accepted ? now : null, label);
    if (!accepted) assert.equal(current?.version, goal?.version, label);
  }
});

test('Pricing and hours survive the removal of standalone photo caveats', async () => {
  const { withoutRedundantVenueMarkup } = await import('../lib/oron/format.ts');
  const name = 'Paper Wren';
  const standalone = 'A generic image stands in for the meal';
  const card = { name, website: 'https://venue.example/', photo: 'https://venue.example/front.jpg' };
  const facts = ['Set menu £19.75', 'Lunch costs 18 pounds', 'Dinner is 22 per person', 'Opens at 11:30am', 'Closes at 9pm', 'Bar opens at 4 pm'];
  for (const fact of facts) {
    for (const caveat of ['with no verified photo', 'alongside a representative image', 'and there is only a generic picture']) {
      const reply: AssistantReply = {
        summary: `${name} has a short menu. ${fact} ${caveat}. ${standalone}`,
        sections: [], sources: [], followUp: null,
      };
      const formatted = withoutRedundantVenueMarkup(reply, [card], false, true);
      assert.ok(formatted.summary.includes(fact), `${fact} ${caveat}`);
      assert.ok(!formatted.summary.includes(standalone), `${fact} ${caveat}`);
    }
  }
});

test('A named dining branch matches its own listing without double-counting its words', async () => {
  const { providerPageNames } = await import('../lib/oron/dining.ts');
  const fixtures = [
    { venue: 'Grey Wren', area: 'Harbour Row', sibling: 'North Quay' },
    { venue: 'Bel Épi', area: 'South Wharf', sibling: 'Town Cross' },
    { venue: 'Blue Fern', area: 'King’s Hill', sibling: 'Market Street' },
  ];
  for (const { venue, area, sibling } of fixtures) {
    const named = `${venue} ${area}`;
    for (const display of [named, `${area}: ${venue}`, named.toUpperCase()]) {
      for (const field of ['venue', 'branch']) {
        const page = { venue: '', branch: '', [field]: display };
        for (const given of [venue, named]) {
          assert.equal(providerPageNames(page, given, area), true, `${field} ${display} for ${given} in ${area}`);
          assert.equal(providerPageNames({ ...page, [field]: `${venue} ${sibling}` }, given, area), false, `${given} in ${sibling}`);
          assert.equal(providerPageNames({ ...page, [field]: `Other Café ${area}` }, given, area), false, `other venue in ${area}`);
        }
      }
    }
  }
});

test('Explicit public research keeps its source domains out of the shopping planner', async () => {
  const { parseShoppingRequest } = await import('../lib/oron/shopping.ts');
  const sources = ['science.example.org', 'heights.example.net', 'https://public.example.com/atlas'];
  for (const lead of ['Use only the public web', 'Research the public web', 'Using the public web']) {
    for (const domain of sources) {
      for (const subject of ['the mean heights of two mountains', 'the density of Mars and Venus']) {
        const message = `${lead} and compare ${subject} from ${domain}`;
        assert.equal(parseShoppingRequest(message), null, message);
      }
    }
    for (const retail of ['compare bath towel prices on argos.co.uk and dunelm.com', 'compare ceramic mugs on Amazon and Temu']) {
      const message = `${lead} and ${retail}`;
      assert.equal(parseShoppingRequest(message)?.merchants.length, 2, message);
    }
  }
});

test('Voice MIME variants retain the right multipart extension, media type and bytes', async t => {
  const { env } = await import('cloudflare:workers');
  const { openaiTranscriptionAdapter } = await import('../lib/oron/voice-input.ts');
  const settings = env as unknown as { OPENAI_API_KEY?: string };
  const prior = settings.OPENAI_API_KEY;
  settings.OPENAI_API_KEY = 'fixture-only';
  t.after(() => { if (prior === undefined) delete settings.OPENAI_API_KEY; else settings.OPENAI_API_KEY = prior; });
  const bodies: File[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), 'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(init?.method, 'POST');
    assert.ok(init.body instanceof FormData);
    const audio = init.body.get('file');
    assert.ok(audio instanceof File);
    bodies.push(audio);
    return Response.json({ text: 'Fixture transcript' });
  });
  const adapter = openaiTranscriptionAdapter();
  const types = [['audio/mpeg', 'mp3'], ['audio/ogg', 'ogg'], ['audio/opus', 'ogg'], ['audio/mp4', 'mp4'],
    ['audio/m4a', 'm4a'], ['audio/x-m4a', 'm4a'], ['audio/wav', 'wav'], ['audio/webm', 'webm']];
  for (const [type, extension] of types) {
    for (const variant of [type, type.toUpperCase(), ` ${type}; codecs=fixture `]) {
      const bytes = new Uint8Array([13, 44, bodies.length]);
      const before = bodies.length;
      const result = await adapter.transcribe(bytes, variant, new AbortController().signal);
      assert.equal(result.text, 'Fixture transcript', variant);
      assert.equal(bodies.length, before + 1, variant);
      const file = bodies[before];
      assert.equal(file.name, `voice.${extension}`, variant);
      assert.equal(file.type, type, variant);
      assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes, variant);
    }
  }
  for (const bad of ['video/mp4', 'audio/unknown', 'image/png']) {
    const before = bodies.length;
    await assert.rejects(adapter.transcribe(new Uint8Array([13]), bad, new AbortController().signal), /unsupported voice format/i);
    assert.equal(bodies.length, before, bad);
  }
});
