import assert from 'node:assert/strict';
import test from 'node:test';
import { rankKnowledgeRecords } from '../lib/oron/knowledge.ts';
import { linkedVaultSection, rankLinkedVault } from '../lib/oron/linked-vault.ts';

type Note = { id: string; path: string; title: string; content: string; syncedAt?: number; origin?: string; status?: string };
const notes: Note[] = [
  { id: 'analysis', path: 'wiki/analyses/nightjar.md', title: 'Nightjar commissioning', content: 'Start with [[concepts/initial-reading|the initial reading]].' },
  { id: 'concept', path: 'wiki/concepts/initial-reading.md', title: 'Initial reading', content: 'The [[sources/facility-log|relevant report]] explains the discrepancy.' },
  { id: 'source', path: 'wiki/sources/facility-log.md', title: 'Facility log', content: '---\nraw_sources:\n  - "[[raw/logbook#Calibration trial]]"\n---\nAn excerpted account.' },
  { id: 'raw', path: 'raw/logbook.md', title: 'Field logbook', content: '# Setup\nWrong value: 12 ms.\n\n# Calibration trial\nMeasured 37 ms, with a 2 ms margin.\n\n# Wrap-up\nEquipment retired.' },
];
function rank(fixture: Note[], query = 'Nightjar commissioning', limit = 8) {
  const records = fixture.map(note => ({ id: note.id, sourceId: note.id, title: note.title, content: note.content }));
  const sources = fixture.map(note => ({ id: note.id, provider: 'note', origin: note.origin ?? 'vault', reference: 'vault:Desktop/2nd Brain/' + note.path, syncedAt: note.syncedAt, status: note.status }));
  return { ...rankLinkedVault(records, sources, query, limit, false), baseline: rankKnowledgeRecords(records, query, limit, false) };
}

test('three real wiki hops retrieve the original passage that keyword search misses', () => {
  const result = rank(notes);
  assert.deepEqual(result.baseline.map(note => note.id), ['analysis']);
  assert.deepEqual(result.ranked.map(note => note.id), ['analysis', 'concept', 'source', 'raw']);
  assert.deepEqual(result.evidenceIds, ['raw']);
  assert.equal(result.kinds.get('source'), 'wiki');
  assert.equal(result.kinds.get('raw'), 'original');
  assert.equal(result.headings.get('raw'), 'Calibration trial');
  const section = linkedVaultSection(notes[3].content, 'Calibration trial');
  assert.match(section, /37 ms/);
  assert.doesNotMatch(section, /12 ms|retired/);
});

test('alias seeds, absolute and relative paths, and raw body links resolve', () => {
  const result = rank([
    { id: 'seed', path: 'wiki/analyses/seed.md', title: 'Project owner', content: '---\naliases:\n  - "Bright Comet"\nrelated:\n  - "[[../concepts/process]]"\n---\nReview.' },
    { id: 'process', path: 'wiki/concepts/process.md', title: 'Process notes', content: 'Follow [[wiki/sources/checklist]].' },
    { id: 'checklist', path: 'wiki/sources/checklist.md', title: 'Checklist', content: 'Grounded in [[raw/receipt.md]].' },
    { id: 'receipt', path: 'raw/receipt.md', title: 'Receipt', content: 'Final result.' },
  ], 'Bright Comet');
  assert.deepEqual(result.ranked.map(note => note.id), ['seed', 'process', 'checklist', 'receipt']);
});

test('ambiguous names, embeds, examples in code, and escaping paths yield no evidence', () => {
  const result = rank([
    { ...notes[0], content: '[[plan]] ![[raw/attachment]] [[../../../raw/attachment]]\n`[[raw/attachment]]`\n\n~~~ ts\n[[raw/attachment]]\n~~~\n<!-- [[raw/attachment]] -->' },
    { id: 'first', path: 'wiki/concepts/plan.md', title: 'Plan A', content: 'One candidate' },
    { id: 'second', path: 'wiki/sources/plan.md', title: 'Plan B', content: 'Another candidate' },
    { id: 'secret', path: 'raw/attachment.md', title: 'Attachment', content: 'Excluded marker.' },
  ]);
  assert.deepEqual(result.ranked.map(note => note.id), ['analysis']);
});

test('Obsidian properties, nested lists and headings preserve intended links', () => {
  const fixture = [
    { ...notes[0], content: '---\naliases: ["Bright, Comet", "Lantern Project"]\n---\n```[[raw/decoy]]```\n\t- [[concepts/initial-reading]]' },
    notes[1],
    { ...notes[2], content: '---\nraw_sources: ["[[raw/logbook#Calibration trial]]"]\n---\nAn excerpted account.' },
    ...notes.slice(3),
    { id: 'decoy', path: 'raw/decoy.md', title: 'Decoy', content: 'Excluded.' },
  ];
  const result = rank(fixture, 'Lantern Project');
  assert.deepEqual(result.ranked.map(note => note.id), ['analysis', 'concept', 'source', 'raw']);
  assert.equal(result.headings.get('raw'), 'Calibration trial');
  const section = linkedVaultSection('```md\n## Calibration trial\nWrong.\n```\n## **Calibration trial**\n37 ms\n```text\n# Example\n```\n2 ms margin\n## Later\nEnd.', 'Calibration trial');
  assert.match(section, /37 ms[\s\S]+2 ms margin/);
  assert.doesNotMatch(section, /Wrong|Later/);
});

test('direct matches and ordinary note status survive linked selection while deep originals survive fanout', () => {
  const direct = { id: 'direct', path: 'journal/measurement.md', title: 'Measurement', content: '---\nstatus: done\n---\nNightjar commissioning measured 37 ms.\n# Budget\nUnrelated.' };
  const near = Array.from({ length: 8 }, (_, id) => ({
    id: 'near-' + id, path: 'wiki/concepts/near-' + id + '.md', title: 'Nearby ' + id, content: id === 7 ? '[[raw/logbook]]' : 'Independent context.',
  }));
  const seed = { ...notes[0], content: '[[journal/measurement#Budget]] ' + near.map(note => '[[' + note.path + ']]').join(' ') };
  const result = rank([seed, direct, ...near, notes[3]]);
  assert.ok(result.ranked.some(note => note.id === 'direct'));
  assert.equal(result.headings.has('direct'), false);
  assert.ok(result.ranked.some(note => note.id === 'raw'));
  assert.equal(result.ranked.length, 8);
});

test('missing, newer, unreviewed, and invalid declared evidence cannot support a wiki source', () => {
  for (const fixture of [
    notes.slice(0, -1),
    notes.map(note => note.id === 'raw' ? { ...note, status: 'stale' } : note),
    notes.map(note => ({ ...note, syncedAt: note.id === 'raw' ? 100 : 99 })),
    notes.map(note => note.id === 'source' ? { ...note, content: note.content.replace('raw_sources:', 'status: needs-review\nraw_sources:') } : note),
    notes.map(note => note.id === 'source' ? { ...note, content: note.content.replace('"[[raw/logbook#Calibration trial]]"', 'invalid path') } : note),
    notes.map(note => note.id === 'source' ? { ...note, content: '---\nraw_sources: [,]\n---\nAn excerpted account.' } : note),
    notes.map(note => note.id === 'raw' ? { ...note, origin: 'note' } : note),
  ]) {
    const result = rank(fixture);
    assert.deepEqual(result.ranked.map(note => note.id), ['analysis', 'concept']);
    assert.deepEqual(result.evidenceIds, []);
  }
});

test('cycles terminate and indexes cannot widen a question in a 200-note vault', t => {
  const large = Array.from({ length: 195 }, (_, id) => ({
    id: 'extra-' + id, path: 'wiki/concepts/x-' + id + '.md', title: 'Irrelevant detail ' + id, content: 'Independent context. '.repeat(400),
  }));
  const fixture = [
    { ...notes[0], content: notes[0].content + ' [[wiki/index]]' },
    { ...notes[1], content: notes[1].content + ' [[wiki/analyses/nightjar]]' },
    ...notes.slice(2), ...large,
    { id: 'index', path: 'wiki/index.md', title: 'Index', content: large.map(note => '[[' + note.path + ']]').join('\n') },
  ];
  const start = performance.now();
  const result = rank(fixture);
  t.diagnostic('Linked and baseline ranking completed in ' + Math.round(performance.now() - start) + ' ms for 200 saved notes');
  assert.deepEqual(result.ranked.map(note => note.id), ['analysis', 'concept', 'source', 'raw']);
  assert.equal(rank(fixture, 'Nightjar commissioning', 2).ranked.length, 2);
  assert.deepEqual(rank(fixture, 'unmatched request').ranked, []);
});
