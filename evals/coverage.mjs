// Run the actual feature tests. Report the case names observed by node:test.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { run } from 'node:test';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const domains = {
  attachments: ['telegram-image-scheduling'],
  routing: ['turn-router', 'workflow-chat'],
  approval: ['actions-store'],
  reservations: ['student-cheeky-table', 'student-appointments', 'student-appointment-reschedule', 'student-appointment-cancel'],
  calendar: ['student-google-event', 'student-google-event-move', 'student-telegram-calendar'],
  mail: ['student-gmail-label', 'student-gmail-content', 'student-gmail-reply-drafts'],
  shopping: ['student-grocery', 'student-shoe-comparison'],
  memory: ['student-memory', 'student-journal-privacy'],
  reminders: ['student-commitment-capture', 'student-voice-reminder', 'student-reminder-brief'],
  money: ['student-budget-math', 'student-spending-ledger', 'student-subscriptions'],
  collaboration: ['group-plan', 'group-task-ownership', 'student-workspace'],
  goals: ['student-goal-chat', 'student-goal-achievement'],
  monitoring: ['student-public-watch', 'student-topic-watch'],
  research: ['research-receipts', 'research-subtask-workflow'],
  privacy: ['calendar-venue-ambiguous-privacy', 'source-policy'],
};
const site = fileURLToPath(new URL('../site/', import.meta.url));
const files = new Map(Object.entries(domains).flatMap(([domain, names]) =>
  names.map(name => [site + 'tests/' + name + '.test.ts', domain])));
const output = process.argv[2] && resolve(process.argv[2]);
process.chdir(site);
const rows = [];
const stream = run({ files: [...files.keys()], concurrency: 3,
  execArgv: ['--experimental-loader', './tests/node-loader.mjs'] });
for await (const {type, data} of stream) {
  if (type !== 'test:pass' && type !== 'test:fail') continue;
  const {name, file, line, skip, todo} = data;
  const status = skip || todo ? 'unrun' : type === 'test:pass' ? 'pass' : 'fail';
  if (status !== 'pass') console.error(file, name, data.details?.error?.message ?? status);
  rows.push({domain:files.get(file), file:file.slice(site.length), line, name, status});
}
rows.sort((a,b) => a.file.localeCompare(b.file) || a.line-b.line || a.name.localeCompare(b.name));
const report = {tests:rows.length, passed:rows.filter(r => r.status==='pass').length, rows};
if (output) writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(report.passed, '/', report.tests, 'across', files.size, 'suites');
assert.ok(rows.every(row => row.domain && row.status === 'pass'));
for (const file of files.keys()) assert.ok(rows.some(row => site+row.file === file), file);
assert.ok(rows.length >= 150);
