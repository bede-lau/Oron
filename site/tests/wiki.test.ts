import test from 'node:test';
import assert from 'node:assert/strict';
import { exportObsidian, sanitizeMarkdown } from '../lib/oron/wiki.ts';

const input = {
  memories: [{ id: 'm1', title: 'User preference', content: 'Keep replies concise.' }],
  sources: [
    { id: 's1', title: 'Field guide', url: 'https://example.com/guide', content: 'Source capture stays separate.', updatedAt: '2026-09-28T12:00:00Z' }
  ],
  pages: [
    { id: 'p1', title: 'Field guide', content: 'Compiled summary from evidence.', sourceIds: ['s1', 'missing'], links: ['p2', 'missing'], reviewed: true },
    { id: 'p2', title: 'Résumé: Field guide', content: 'Related accepted page.', sourceIds: [], links: ['p1'], reviewed: true },
    { id: 'p3', title: 'Unreviewed note', content: 'Draft only.', sourceIds: ['s1'], links: ['p1'], reviewed: false }
  ]
};

test('returns deterministic relative Markdown files with frontmatter, provenance, index and accepted-page links', () => {
  const first = exportObsidian(input);
  const second = exportObsidian(input);
  assert.deepEqual(first, second);
  assert.ok(first.some(file => file.path === 'index.md'));
  const source = first.find(file => file.path.startsWith('sources/'))!;
  const page = first.find(file => file.path.startsWith('pages/field-guide'))!;
  const draft = first.find(file => file.path.startsWith('drafts/'))!;
  assert.match(source.content, /kind: "source-capture"/);
  assert.match(page.content, /kind: "compiled-page"/);
  assert.match(page.content, /\[\[sources\/field-guide\|Field guide\]\]/);
  assert.match(page.content, /\[\[pages\/resume-field-guide\|Résumé: Field guide\]\]/);
  assert.doesNotMatch(page.content, /missing/);
  assert.match(draft.content, /kind: "draft-page"/);
  assert.doesNotMatch(draft.content, /## Related pages/);
  assert.ok(first.find(file => file.path === 'index.md')!.content.includes('Source captures'));
});

test('uses safe unique filenames for traversal, duplicate, and Unicode titles', () => {
  const files = exportObsidian({
    memories: [
      { id: '1', title: '../../x/CON', content: '' },
      { id: '2', title: '../../x/CON', content: '' },
      { id: '3', title: 'Crème brûlée ✨', content: '' }
    ], sources: [], pages: []
  });
  const paths = files.map(file => file.path);
  assert.equal(new Set(paths).size, paths.length);
  assert.ok(paths.includes('memories/x-con.md'));
  assert.ok(paths.includes('memories/x-con-2.md'));
  assert.ok(paths.includes('memories/creme-brulee.md'));
  for (const path of paths) {
    assert.ok(!path.startsWith('/'));
    assert.ok(!path.split('/').includes('..'));
    assert.ok(!path.includes('\\'));
  }
});

test('sanitizes active Markdown and HTML link destinations while preserving labels', () => {
  const result = sanitizeMarkdown('Keep [safe](https://example.com), [bad](javascript:alert(1)), and <a href="javascript:alert(1)">label</a>.');
  assert.match(result, /\[safe\]\(https:\/\/example.com\)/);
  assert.match(result, /bad/);
  assert.match(result, /label/);
  assert.doesNotMatch(result, /javascript\s*:/i);
});

test('rejects unsafe source URLs and malformed records', () => {
  assert.throws(() => exportObsidian({ memories: [], sources: [{ id: 's', title: 'x', url: 'javascript:alert(1)', content: '', updatedAt: '2026-01-01' }], pages: [] }));
  assert.throws(() => exportObsidian({ memories: [], sources: [], pages: [{ id: 'p', title: 'x', content: '', sourceIds: [], links: [], reviewed: 'yes' }] }));
});
