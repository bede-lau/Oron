import test from 'node:test';
import assert from 'node:assert/strict';
import { assessTaskCompletion } from '../lib/oron/task-completion';
import { taskPresentation } from '../lib/oron/task-presentation';

const reply = { summary: 'A saved reply.', sections: [], sources: [], followUp: null };
const evidence = { mailboxRequested: false, mailboxStatus: 'skipped' as const, mailboxMatches: 0, linksRequested: false, pagesRead: 0, linkFailures: 0, externalActionRequested: false };

test('a saved refusal never looks like a completed external action', () => {
  const completion = assessTaskCompletion(reply, { ...evidence, externalActionRequested: true });
  const result = taskPresentation({ result: 'answered', completion });
  assert.equal(result.status, 'pending');
  assert.equal(result.label, 'Action unavailable');
  assert.match(result.detail, /No external action was performed/);
});
test('clarification and missing evidence remain distinct from reply delivery', () => {
  const question = assessTaskCompletion({ ...reply, followUp: 'Which option?' }, evidence);
  const missing = assessTaskCompletion(reply, { ...evidence, linksRequested: true });
  assert.equal(taskPresentation({ result: 'answered', completion: question }).label, 'Needs input');
  assert.equal(taskPresentation({ result: 'answered', completion: missing }).label, 'Evidence incomplete');
  assert.equal(taskPresentation({ result: 'answered', completion: missing }).status, 'pending');
});
test('ready evidence and legacy outcomes say answered without claiming an action', () => {
  const completion = assessTaskCompletion(reply, evidence);
  for (const outcome of [{ result: 'answered', completion }, { result: 'answered' }, { result: 'success' }, { result: 'answered', completion: { status: 'unknown' } }]) {
    assert.equal(taskPresentation(outcome).label, 'Answered');
  }
});
test('a failed request remains failed even with inconsistent completion metadata', () => {
  assert.equal(taskPresentation({ result: 'failure', completion: { status: 'evidence_ready' } }).label, 'Failed');
});
