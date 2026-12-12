// Run from the repository root with --experimental-loader ./site/tests/node-loader.mjs.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(process.argv[2] ?? '.');
const { attachmentBookingIntent } = await import(pathToFileURL(resolve(root, 'site/lib/oron/attachment-calendar.ts')));
const lines = readFileSync(new URL('./attachment-cases.tsv', import.meta.url), 'utf8').trim().split('\n').slice(1);
const names = { external_booking: 'provider', calendar_copy: 'calendar' };
const cases = lines.map(line => {
  const [split, intent, request] = line.split('\t');
  assert.ok(['dev','test'].includes(split) && ['provider','calendar','other'].includes(intent) && request?.trim());
  const predicted = names[attachmentBookingIntent(request)] ?? 'other';
  return { split, intent, request, predicted };
});
assert.equal(new Set(cases.map(row => row.request)).size, 48);
for (const split of ['dev','test']) {
  const rows = cases.filter(row => row.split === split);
  assert.equal(rows.length, 24);
  for (const label of ['provider','calendar','other']) assert.equal(rows.filter(r => r.intent === label).length, 8);
  const errors = rows.filter(row => row.intent !== row.predicted);
  console.log(JSON.stringify({ split, total: rows.length, correct: rows.length-errors.length, errors }));
  if (errors.length) process.exitCode = 1;
}
