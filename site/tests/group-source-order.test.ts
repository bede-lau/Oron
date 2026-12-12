import assert from 'node:assert/strict';
import test from 'node:test';
import { eventApi, googleFixture } from './student-google-calendar-fixture.ts';

test('the Calendar create route checks the group plan after its final configuration check', async t => {
  const fixture = googleFixture();
  t.after(fixture.close);
  fixture.enableWrites();

  const owner = 'student-a';
  const participant = 'student-b';
  const googleAccount = '100000000000000101';
  Object.assign(fixture.config, {
    GROUP_COORDINATION_PREVIEW: 'true',
    GROUP_COORDINATION_PILOT_PARTICIPANTS: JSON.stringify([owner, participant]),
  });
  const calendar = await fixture.connect(owner, googleAccount);
  const groupId = crypto.randomUUID();
  const planId = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const start = Math.ceil((Date.now() + 86_400_000) / 1000) * 1000;
  const end = start + 3_600_000;
  const group = {
    title: 'Study group',
    revision,
    members: [owner, participant].map(actor => ({
      actor,
      state: 'joined',
      availability: [{ start: start - 1000, end }],
    })),
    tasks: [],
    plan: { id: planId, title: 'Study session', start, end, proposer: owner, acceptedBy: [owner, participant] },
  };
  fixture.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)')
    .run(groupId, owner, 'coordination-group', JSON.stringify(group), Date.now(), Date.now());

  const operation = (body: object) => fixture.request(owner, eventApi, 'POST', body);
  const review = await operation({
    operation: 'review-group-plan', groupId, groupRevision: revision, planId, readVersion: calendar.version, version: null,
  });
  assert.equal(review.status, 200);
  const proposal = await review.json() as { version: string };
  const authorization = await operation({ operation: 'authorize', version: proposal.version });
  assert.equal(authorization.status, 200);
  const { url } = await authorization.json() as { url: string };
  assert.equal((await fixture.request(owner, fixture.approvalPath(new URL(url), googleAccount))).status, 303);
  const readyResponse = await fixture.request(owner, eventApi);
  assert.equal(readyResponse.status, 200);
  const ready = await readyResponse.json() as { phase: string; version: string };
  assert.equal(ready.phase, 'ready');
  assert.equal(fixture.inserts.length, 0);

  const observed: string[] = [];
  const writeProject = 'STUDENT_GOOGLE_WRITE_PROJECT_NUMBER';
  const original = Object.getOwnPropertyDescriptor(fixture.config, writeProject);
  assert.ok(original);
  const mockedProvider = globalThis.fetch;
  fixture.onNext('INSERT INTO keys(key,value,updated_at) SELECT', () => {
    observed.push('claim');
    fixture.onNext('SELECT id,owner,data FROM records', () => observed.push('group plan'));
  });
  Object.defineProperty(fixture.config, writeProject, {
    configurable: true,
    get() {
      observed.push('write configuration');
      return original.value;
    },
  });
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (init?.method === 'POST' && url.pathname === '/calendar/v3/calendars/primary/events') {
      observed.push('provider insert');
    }
    return mockedProvider(input, init);
  };
  try {
    const response = await operation({ operation: 'create', version: ready.version });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { phase: string }).phase, 'verified');
    assert.equal(fixture.inserts.length, 1);

    const claim = observed.indexOf('claim');
    const dispatched = observed.indexOf('provider insert');
    assert.ok(claim >= 0 && dispatched > claim, observed.join(' → '));
    const afterClaim = observed.slice(claim + 1, dispatched);
    assert.equal(afterClaim.filter(step => step === 'group plan').length, 1);
    const lastConfiguration = afterClaim.lastIndexOf('write configuration');
    assert.ok(lastConfiguration >= 0, afterClaim.join(' → '));
    assert.ok(lastConfiguration < afterClaim.indexOf('group plan'), afterClaim.join(' → '));
  } finally {
    Object.defineProperty(fixture.config, writeProject, original);
    globalThis.fetch = mockedProvider;
  }
});
