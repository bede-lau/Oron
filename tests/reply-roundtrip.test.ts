import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_RENDERED_REPLY_UNITS,
  normalizeAssistantReply,
  renderAssistantReply,
  splitTelegram,
} from '../lib/oron/format.ts';

test('large normalized replies survive JSON storage, rendering, and Telegram chunking losslessly', () => {
  const input = {
    summary: `${'Opening 👩🏽‍💻 details. '.repeat(55)}\nA second explicit line.\n\nA final paragraph.`,
    sections: [{
      title: `🧭 ${'Detailed heading '.repeat(42)}HEADING-TAIL`,
      items: [
        `${'First row with useful detail. '.repeat(30)}ITEM-TAIL\n${'Continuation with preserved detail. '.repeat(24)}CONTINUATION-TAIL`,
      ],
    }],
    sources: [{
      title: `👩🏽‍💻 ${'Supporting source title '.repeat(31)}SOURCE-TAIL`,
      url: 'https://example.com/reference?part=1&mode=full',
    }],
    followUp: `${'A distinct next question? '.repeat(34)}FOLLOW-UP-TAIL`,
    calendarLocationCandidate: {
      name: `Museum ${'of Art '.repeat(20)}NAME-TAIL`,
      address: `${'123 Long Street, London, UK; '.repeat(9)}ADDRESS-TAIL`,
      url: 'https://example.com/map',
    },
  };

  const normalized = normalizeAssistantReply(input);
  assert.deepEqual(normalizeAssistantReply(JSON.stringify(normalized)), normalized);
  assert.ok(normalized.summary.length > 1_000);
  assert.ok(normalized.summary.includes('\nA second explicit line.\n\n'));
  assert.ok(normalized.sections[0].title.endsWith('HEADING-TAIL'));
  assert.ok(normalized.sections[0].items[0].endsWith('CONTINUATION-TAIL'));
  assert.ok(normalized.sources[0].title.endsWith('SOURCE-TAIL'));
  assert.ok(normalized.followUp?.endsWith('FOLLOW-UP-TAIL'));
  assert.ok(normalized.calendarLocationCandidate?.address.endsWith('ADDRESS-TAIL'));

  const rendered = renderAssistantReply(normalized);
  assert.ok(rendered.text.length > 3_900);
  assert.ok(rendered.text.includes('• First row with useful detail.'));
  assert.ok(rendered.text.includes('\n  Continuation with preserved detail.'));
  assert.ok(rendered.text.endsWith('FOLLOW-UP-TAIL'));
  assert.ok(rendered.text.includes('SOURCE-TAIL'));
  assertEntitiesValid(rendered);

  const chunks = splitTelegram(rendered);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.map(chunk => chunk.text).join(''), rendered.text);
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 3_900);
    assertEntitiesValid(chunk);
  }
  const links = chunks.flatMap(chunk => chunk.entities.filter(entity => entity.type === 'text_link'));
  assert.equal(links.reduce((length, entity) => length + entity.length, 0), normalized.sources[0].title.length);
});

test('rejects normalized replies whose aggregate display text exceeds the bound', () => {
  assert.throws(() => normalizeAssistantReply({
    summary: 's'.repeat(8_000),
    sections: Array.from({ length: 8 }, (_, index) => ({
      title: `Section ${index}`,
      items: Array.from({ length: 8 }, () => 'i'.repeat(8_000)),
    })),
    sources: [],
    followUp: null,
  }), new RegExp(`${MAX_RENDERED_REPLY_UNITS}-unit display limit`, 'u'));
  assert.throws(() => normalizeAssistantReply(' '.repeat(MAX_RENDERED_REPLY_UNITS * 8 + 1)), /input is too large/u);
});

function assertEntitiesValid(message: { text: string; entities: Array<{ offset: number; length: number }> }): void {
  for (const entity of message.entities) {
    assert.ok(entity.offset >= 0);
    assert.ok(entity.length > 0);
    assert.ok(entity.offset + entity.length <= message.text.length);
  }
}
