import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAssistantReply,
  plainTextFallback,
  renderAssistantReply,
  sameReplyText,
  splitTelegram,
  renderTelegramReply,
  type RenderedReply
} from '../lib/oron/format.ts';

const valid = {
  summary: 'The answer is ready.',
  sections: [{ title: 'Next steps', items: ['Review it', 'Send it'] }],
  sources: [{ title: 'Official guidance', url: 'https://example.com/guide?a=1&b=2' }],
  followUp: null
};

test('normalizes valid object and valid JSON input', () => {
  assert.deepEqual(normalizeAssistantReply(valid), valid);
  assert.deepEqual(normalizeAssistantReply(JSON.stringify(valid)), valid);
});

test('Telegram keeps the answer conversational without showing its source list', () => {
  const rendered = renderTelegramReply(valid);
  assert.match(rendered.text, /The answer is ready\./);
  assert.match(rendered.text, /Next steps/);
  assert.match(rendered.text, /• Review it/);
  assert.doesNotMatch(rendered.text, /Sources|Official guidance|example\.com/);
  assert.deepEqual(rendered.entities.filter(entity => entity.type === 'text_link'), []);
  assert.notDeepEqual(rendered, renderAssistantReply(valid));
  assert.equal(rendered.text, 'The answer is ready.\n\nNext steps\n• Review it\n• Send it');
});

test('preserves summary paragraphs while keeping section headings and bullets compact', () => {
  const input = {
    ...valid,
    summary: 'First paragraph.\n\nSecond **paragraph** with [plain link](https://example.com).',
    sections: [{ title: 'Plan', items: ['One', 'Two'] }, { title: 'Later', items: ['Three'] }],
    sources: [],
  };
  const normalized = normalizeAssistantReply(input);
  assert.equal(normalized.summary, 'First paragraph.\n\nSecond paragraph with plain link.');
  assert.equal(sameReplyText('first\n\nparagraph', 'first paragraph'), true);
  assert.equal(renderTelegramReply(input).text,
    'First paragraph.\n\nSecond paragraph with plain link.\n\nPlan\n• One\n• Two\n\nLater\n• Three');
});

test('summary paragraph normalization retains plain text and honors the existing summary cap', () => {
  const normalized = normalizeAssistantReply({ ...valid, summary: `${'a'.repeat(200)}\n\n${'b'.repeat(300)}` });
  assert.ok(normalized.summary.length <= 420);
  assert.match(normalized.summary, /^a{200}\n\nb+/u);
  assert.ok(normalized.summary.endsWith('…'));
  assert.equal(normalizeAssistantReply({ ...valid, summary: 'first\nsecond' }).summary, 'first second');
});

test('Telegram adds exact linked sources only when the caller explicitly asks', () => {
  const rendered = renderTelegramReply(valid, { includeSources: true });
  assert.match(rendered.text, /Sources/);
  assert.match(rendered.text, /Official guidance/);
  assert.ok(rendered.entities.some(entity => entity.type === 'text_link' && entity.url === valid.sources[0].url));
  assert.equal(rendered.text.slice(rendered.text.indexOf('Sources')), 'Sources\nOfficial guidance');
  assertEntitiesValid(rendered);
});

test('renders a follow-up only when it differs from the summary', () => {
  const input = {
    ...valid,
    summary: 'How many minutes do you have?',
    sections: [],
    sources: [],
    followUp: '  how   many minutes do you have?  '
  };

  const normalized = normalizeAssistantReply(input);
  assert.equal(normalized.followUp, 'how many minutes do you have?');
  assert.equal(renderAssistantReply(input).text, input.summary);
  assert.equal(sameReplyText(input.summary, input.followUp), true);

  const distinct = renderAssistantReply({ ...input, followUp: 'What should we focus on?' });
  assert.equal(distinct.text, `${input.summary}\n\nWhat should we focus on?`);
  assert.equal(sameReplyText(input.summary, 'What should we focus on?'), false);
});

test('rejects empty, malformed JSON, and invalid schema', () => {
  for (const value of ['', '{', null, {}, { ...valid, followUp: 1 }, { ...valid, extra: true }]) {
    assert.throws(() => normalizeAssistantReply(value));
  }
});

test('normalizes inline Markdown to safe plain prose and links only structured sources', () => {
  const input = {
    ...valid,
    summary: '<b>Literal</b> & **bold**; [Formatting options](https://example.com/format) and `node --check`; _italic_, snake_case, x_i, and 2 * 3.',
    sources: [{ title: 'Read <this>', url: 'https://example.com/' }]
  };
  const rendered = renderAssistantReply(input);
  assert.match(rendered.text, /<b>Literal<\/b> & bold; Formatting options and node --check; italic, snake_case, x_i, and 2 \* 3\./);
  assert.doesNotMatch(rendered.text, /\[Formatting options\]|\*\*|`/);
  assert.equal(plainTextFallback(rendered), rendered.text);
  assert.deepEqual(rendered.entities.filter(e => e.type === 'text_link'), [
    { type: 'text_link', offset: rendered.text.indexOf('Read <this>'), length: 'Read <this>'.length, url: 'https://example.com/' }
  ]);
});

test('rejects hostile or malformed URLs', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,x', '//example.com', 'https://user:pass@example.com', 'http://']) {
    assert.throws(() => normalizeAssistantReply({ ...valid, sources: [{ title: 'x', url }] }));
  }
});

test('bounds oversized content and collection sizes naturally', () => {
  const normalized = normalizeAssistantReply({
    summary: 'a'.repeat(5000),
    sections: Array.from({ length: 10 }, (_, i) => ({ title: `Section ${i}`, items: Array(10).fill('b'.repeat(1000)) })),
    sources: Array.from({ length: 10 }, (_, i) => ({ title: `S${i}`, url: 'https://example.com/' })),
    followUp: 'c'.repeat(1000)
  });
  assert.ok(normalized.summary.length <= 420);
  assert.equal(normalized.sections.length, 4);
  assert.equal(normalized.sections[0].items.length, 5);
  assert.equal(normalized.sources.length, 5);
  const rendered = renderAssistantReply(normalized);
  assert.ok(rendered.text.length <= 1000);
  assert.ok(rendered.text.includes('…'));
  assert.equal(rendered.entities.filter(entity => entity.type === 'text_link').length, 5);
  assertEntitiesValid(rendered);
});

test('reserves room for every verbose citation and preserves UTF-16 link offsets', () => {
  const titles = [
    'First source: verified guidance',
    'Second source: supporting evidence',
    'Third source: current policy',
    'Fourth source: details and scope',
    '👩🏽‍💻 Fifth source: final reference'
  ];
  const rendered = renderAssistantReply({
    summary: 'A useful summary. '.repeat(24),
    sections: Array.from({ length: 4 }, (_, index) => ({
      title: `Detailed section ${index + 1}`,
      items: Array.from({ length: 5 }, () => 'Long body text that should be shortened before any of the source citations are dropped. '.repeat(2))
    })),
    sources: titles.map((title, index) => ({ title, url: `https://example.com/source/${index}` })),
    followUp: 'Optional follow-up that should never displace source links. '.repeat(8)
  });

  assert.ok(rendered.text.length <= 1000);
  assert.ok(rendered.text.includes('…'));
  assert.ok(rendered.text.includes('Sources'));
  const links = rendered.entities.filter(entity => entity.type === 'text_link');
  assert.equal(links.length, titles.length);
  for (const [index, entity] of links.entries()) {
    assert.equal(rendered.text.slice(entity.offset, entity.offset + entity.length), titles[index]);
    assert.equal(entity.url, `https://example.com/source/${index}`);
  }
  assertEntitiesValid(rendered);
});

test('splits long text on safe boundaries and rebases entity offsets', () => {
  const text = `${'a'.repeat(20)}\n\n${'👩🏽‍💻'.repeat(15)}\n\n${'z'.repeat(20)}`;
  const linkStart = text.indexOf('👩');
  const message: RenderedReply = {
    text,
    entities: [{ type: 'text_link', offset: linkStart, length: '👩🏽‍💻'.repeat(15).length, url: 'https://example.com' }]
  };
  const chunks = splitTelegram(message, 35);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.map(chunk => chunk.text).join(''), text);
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 35);
    assertEntitiesValid(chunk);
    for (const g of Array.from(chunk.text)) assert.ok(g.length === 1 || g.length === 2);
  }
  const allLinkedUnits = chunks.reduce((n, c) => n + c.entities.reduce((m, e) => m + e.length, 0), 0);
  assert.equal(allLinkedUnits, message.entities[0].length);
  assert.throws(() => splitTelegram({ text: 'short', entities: [{ type: 'bold', offset: 4, length: 2 }] }));
});

test('preserves UTF-16 entity ranges around non-BMP emoji', () => {
  const rendered = renderAssistantReply({ ...valid, summary: 'Hi 👋🏽', sections: [{ title: 'Ready', items: [] }] });
  const heading = rendered.entities.find(e => e.type === 'bold');
  assert.ok(heading);
  assert.equal(rendered.text.slice(heading.offset, heading.offset + heading.length), 'Ready');
  assertEntitiesValid(rendered);
});

function assertEntitiesValid(message: RenderedReply): void {
  for (const entity of message.entities) {
    assert.ok(entity.offset >= 0);
    assert.ok(entity.length > 0);
    assert.ok(entity.offset + entity.length <= message.text.length);
    if (entity.type === 'text_link') assert.ok(entity.url?.startsWith('https://') || entity.url?.startsWith('http://'));
  }
}
