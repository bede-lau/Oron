import assert from 'node:assert/strict';
import test from 'node:test';

const NOW = Date.parse('2026-11-26T12:00:00Z');

// The workspace fixture installs its session-header shim before other tests can load auth.
test('Subscription reminder identity survives re-enrollment for the same renewal', async t => {
  const { env } = await import('cloudflare:workers');
  const { studentFixture } = await import('./student-workspace-fixture.ts');
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected external request during subscription review'); });
  const endpoint = '/api/student-workspace/spending-ledger/subscriptions';
  const actor = 'student-a';
  for (const [index, item] of [
    { cadence: 'monthly', starts: '2032-01-31', renewal: '2032-02-29', following: '2032-03-31' },
    { cadence: 'monthly', starts: '2032-03-30', renewal: '2032-04-30', following: '2032-05-30' },
    { cadence: 'yearly', starts: '2032-02-29', renewal: '2033-02-28', following: '2034-02-28' },
  ].entries()) {
    const fixture = studentFixture();
    try {
      Object.assign(env, { STUDENT_LEDGER_PARTICIPANTS: JSON.stringify([actor]), STUDENT_STUDY_GOAL_PARTICIPANTS: JSON.stringify([actor]) });
      const label = `${item.cadence} renewal ${item.renewal}`;
      const id = `00000000-0000-4000-8000-00000000000${index + 1}`;
      const studentPost = (body: object) => fixture.request(actor, endpoint, 'POST', body);
      const reviewed = await studentPost({ operation: 'review', action: 'add', id, expectedVersion: null,
        fields: { name: 'Fixture subscription', amount: '5', currency: 'GBP', billingDate: item.starts, cadence: item.cadence } });
      assert.equal(reviewed.status, 200, label);
      const { token } = await reviewed.json() as { token: string };
      assert.equal((await studentPost({ operation: 'confirm', confirmed: true, token })).status, 200, label);
      async function reviewReminder(renewal: string, time: string) {
        const response = await fixture.request(actor, `${endpoint}?month=${renewal.slice(0, 7)}`);
        assert.equal(response.status, 200, renewal);
        const subscription = (await response.json() as { items: { id: string; version: string }[] }).items.find(row => row.id === id);
        assert.ok(subscription, renewal);
        const review = await studentPost({ operation: 'review-reminder', id, version: subscription.version,
          occurrenceDate: renewal, date: renewal, time });
        assert.equal(review.status, 200, renewal);
        return (await review.json() as { token: string }).token;
      }
      async function confirmReminder(review: string) {
        const confirmation = await studentPost({ operation: 'confirm-reminder', token: review });
        assert.equal(confirmation.status, 200, label);
        return (await confirmation.json() as { reminder: { id: string; date: string; time: string } }).reminder;
      }
      const originalToken = await reviewReminder(item.renewal, '09:00');
      const original = await confirmReminder(originalToken);
      const admin = (body: object) => fixture.request('private-owner', '/api/student-workspace-access', 'POST', body);
      const revoked = await admin({ actor, active: false, generation: null });
      assert.equal(revoked.status, 200, label);
      const member = (await revoked.json() as { participants: { actor: string; generation: string }[] }).participants.find(person => person.actor === actor);
      assert.ok(member, label);
      assert.equal((await admin({ actor, active: true, generation: member.generation })).status, 200, label);
      assert.equal((await studentPost({ operation: 'confirm-reminder', token: originalToken })).status, 409, label);
      const replay = await confirmReminder(await reviewReminder(item.renewal, '10:00'));
      assert.deepEqual(replay, original, label);
      const separate = await confirmReminder(await reviewReminder(item.following, '10:00'));
      assert.notEqual(separate.id, original.id, item.following);
      assert.equal(separate.date, item.following);
      const followups = await fixture.request(actor, '/api/student-workspace/study-goals');
      assert.equal(followups.status, 200, label);
      const { goals } = await followups.json() as { goals: { id: string; workspaceOnly: boolean }[] };
      assert.deepEqual(goals.map(goal => goal.id).sort(), [original.id, separate.id].sort(), label);
      assert.ok(goals.every(goal => goal.workspaceOnly), label);
    } finally {
      fixture.close();
    }
  }
});

test('Coordinated Calendar omissions clear prior details and inferred optional fields', async () => {
  const { emptyEventState, eventFieldsFromArgs, eventFieldsFromText, eventStateDraft, mergeEventState } = await import('../lib/oron/calendar-event-state.ts');
  const initial = mergeEventState(emptyEventState('Europe/London'), {
    title: 'Fixture planning', date: '2026-12-17', startTime: '15:45', endTime: '16:00', location: 'Original Room',
    description: 'Original notes', venueSearchQuery: 'Original venue query',
  });
  const cases = [
    { phrase: 'No guests, location or notes.', location: true, description: true },
    { phrase: 'Without attendees, venue and description.', location: true, description: true },
    { phrase: 'Leave the invitees, place and notes empty.', location: true, description: true },
    { phrase: 'Keep the location and description unset.', location: true, description: true },
    { phrase: 'No guests or notes.', location: false, description: true },
    { phrase: 'No guests or venue.', location: true, description: false },
  ];
  for (const { phrase, location, description } of cases) {
    const message = `Draft a private Google Calendar event. ${phrase}`;
    const inferred = eventFieldsFromArgs({ location: 'Inferred Room', description: 'Inferred notes', venueSearchQuery: 'Inferred venue query' }, message);
    for (const useModel of [false, true]) {
      const state = useModel ? mergeEventState(initial, inferred) : initial;
      const revised = mergeEventState(state, eventFieldsFromText(message, state, NOW));
      const draft = eventStateDraft(revised, message);
      const label = `${useModel ? 'router and owner' : 'owner only'}: ${phrase}`;
      assert.ok(draft, label);
      assert.deepEqual([draft.payload.location, draft.payload.description, revised.venueSearchQuery],
        [location ? '' : 'Original Room', description ? '' : useModel ? 'Inferred notes' : 'Original notes',
          location ? null : useModel ? 'Inferred venue query' : 'Original venue query'], label);
      assert.deepEqual([draft.payload.title, draft.payload.start, draft.payload.end, draft.payload.visibility],
        ['Fixture planning', '2026-12-17T15:45:00+00:00', '2026-12-17T16:00:00+00:00', 'private'], label);
    }
  }
});

test('A detached commitment keeps its reminder time until the owner explicitly resumes it', async () => {
  const { commitmentFromTurn } = await import('../lib/oron/commitment-conversation.ts');
  const options = { now: NOW, timeZone: 'UTC', telegramReady: true };
  for (const task of ['file the notes', 'review the outline', 'return the sample']) {
    const begun = commitmentFromTurn(`Remind me to ${task} tomorrow`, undefined, options);
    assert.ok(begun?.kind === 'reply' && begun.draft?.pendingReminderDate, task);
    for (const [time, normalized] of [['6 pm', '18:00'], ['at 14:05', '14:05'], ['8:15 am', '08:15']]) {
      const label = `${task} at ${time}`;
      assert.equal(commitmentFromTurn(time, begun.draft, { ...options, detached: true }), null, label);
      const attached = commitmentFromTurn(time, begun.draft, options);
      assert.ok(attached?.kind === 'reply' && attached.draft?.reminder, label);
      assert.deepEqual([attached.draft.id, attached.draft.reminder.time], [begun.draft.id, normalized], label);
      const explicit = commitmentFromTurn('confirm commitment', attached.draft, { ...options, detached: true });
      assert.equal(explicit?.kind, 'confirm', label);
      if (explicit?.kind === 'confirm') assert.equal(explicit.draft.id, begun.draft.id, label);
    }
  }
});

test('Factual web question prefixes do not convert source domains into merchants', async () => {
  const { parseShoppingRequest } = await import('../lib/oron/shopping.ts');
  for (const prefix of ['Search the web for', 'Check the web for', 'Please search the web for']) {
    for (const question of ['what the guide says about tides from science.example.org',
      'why markers use different colours from maps.example.org', 'how the museum labels its exhibits from exhibits.example.org']) {
      const message = `${prefix} ${question}`;
      assert.equal(parseShoppingRequest(message), null, message);
    }
    for (const [product, merchant] of [['a cotton towel to buy from Dunelm under £20', 'dunelm'],
      ['a stainless steel bottle to buy from argos.co.uk under £25', 'store:argos.co.uk']]) {
      const message = `${prefix} ${product}`;
      assert.deepEqual(parseShoppingRequest(message)?.merchants.map(item => item.id), [merchant], message);
    }
  }
});

test('Short rival venue names keep the verified venue in the shortlist', async () => {
  const { buildVenueCards } = await import('../lib/oron/venue-cards.ts');
  const website = 'https://greywren.example/';
  const photo = `${website}front.jpg`;
  const fields = { message: 'Is Grey Wren a good place for dinner? Send a photo',
    evidence: { urls: [website], citations: [{ url: website, title: 'Grey Wren' }] },
    places: [{ url: website, name: 'Grey Wren', address: '7 Harbour Road London W1A 1AA', photo, self: true, food: true }] };
  for (const separator of [': ', ' – ']) {
    for (const [label, rival] of [['Sides', true], ['Mains', true], ['Families', true], ['Access', true],
      ['Walk-ins', false], ['Opening hours', false], ['Notes', false]] as const) {
      const row = `${label}${separator}Dinner from £12`;
      const built = buildVenueCards({ ...fields, reply: { summary: 'Grey Wren is a good pick',
        sections: [{ title: 'Options', items: ['Grey Wren: Small seasonal menu', row] }], sources: [], followUp: null } });
      assert.equal(built.cards.length, 1, row);
      assert.deepEqual([built.cards[0]?.name, built.cards[0]?.photo, built.cards[0]?.listed],
        ['Grey Wren', photo, rival ? true : undefined], row);
    }
  }
});
