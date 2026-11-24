import assert from 'node:assert/strict';
import test from 'node:test';
import { projectCriteriaDraft, projectWatchDraft } from '../lib/oron/project-followups';
import { parseSpecialWatchRequest } from '../lib/oron/special-watch-requests';

test('a typical project search becomes a daily public watch proposal with the same criteria', () => {
  const draft = projectWatchDraft('  Find UK undergraduate robotics internships\nwith application deadlines.  ');
  assert.ok(draft);
  assert.deepEqual(parseSpecialWatchRequest(draft), {
    condition: 'topic_watch',
    query: 'UK undergraduate robotics internships with application deadlines',
    intervalMinutes: 1440,
  });
});

test('the draft builder leaves long, non-topic and negated queries for the owner to edit', () => {
  for (const invalid of ['  ', 'ok', 'x'.repeat(241), 'Find careers at https://example.com', 'Do not monitor this topic']) {
    assert.equal(projectWatchDraft(invalid), null);
  }
});

test('a criteria comparison draft asks for evidence and preserves multiline criteria', () => {
  const criteria = 'Civilian robotics\nUK based\nEmbedded programming';
  const draft = projectCriteriaDraft(criteria);
  assert.ok(draft.endsWith(criteria));
  assert.match(draft, /match, conflict, and unknown/i);
  assert.match(draft, /cite evidence/i);
});
