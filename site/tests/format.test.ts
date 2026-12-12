import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAssistantReply,
  normalizeModelReply,
  renderTelegramVisual,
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

test('summary normalization preserves single line breaks and paragraphs', () => {
  const summary = `${'a'.repeat(200)}\n\n${'b'.repeat(300)}`;
  const normalized = normalizeAssistantReply({ ...valid, summary });
  assert.equal(normalized.summary, summary);
  assert.equal(normalizeAssistantReply({ ...valid, summary: ' first   line \n second\tline ' }).summary, 'first line\nsecond line');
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

test('rejects content beyond hard field and collection bounds instead of silently clipping', () => {
  assert.throws(() => normalizeAssistantReply({ ...valid, summary: 'a'.repeat(8_001) }), /summary exceeds/u);
  assert.throws(() => normalizeAssistantReply({ ...valid, sections: Array(33).fill({ title: 'x', items: [] }) }), /sections must contain at most/u);
  assert.throws(() => normalizeAssistantReply({ ...valid, sections: [{ title: 'x', items: Array(101).fill('x') }] }), /items must contain at most/u);
  assert.throws(() => normalizeAssistantReply({ ...valid, sections: [{ title: 'x', items: ['x'.repeat(8_001)] }] }), /items\[0\] exceeds/u);
  assert.throws(() => normalizeAssistantReply({ ...valid, sources: Array(6).fill({ title: 'source', url: 'https://example.com/' }) }), /sources must contain at most/u);
  assert.throws(() => normalizeAssistantReply({ ...valid, sections: [{ title: 'x'.repeat(1_001), items: [] }] }), /title exceeds/u);
  assert.throws(() => normalizeAssistantReply({ ...valid, followUp: 'x'.repeat(2_001) }), /followUp exceeds/u);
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

  assert.ok(rendered.text.length > 1000);
  assert.ok(rendered.text.includes('Optional follow-up that should never displace source links.'));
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

test('a Luma handoff is a code-owned action link and does not turn on citations', () => {
  const link = 'https://luma.com/fixture-event';
  const handoff = { ...valid, lumaSignupUrl:link };
  const rendered = renderTelegramReply(handoff);
  assert.deepEqual(rendered.entities.filter(entity => entity.type==='text_link').map(entity => [
    rendered.text.slice(entity.offset,entity.offset+entity.length), entity.url,
  ]),[['Open Luma signup',link]]);
  assert.doesNotMatch(rendered.text,/Sources/);
  assert.doesNotMatch(renderTelegramVisual(handoff,{links:false}).text,/Open Luma signup/);
  assert.equal(normalizeModelReply(handoff).lumaSignupUrl,undefined);
  for(const bad of ['https://not-luma.example/fixture-event','https://luma.com/fixture-event?token=fixture','https://luma.com/join/fixture-event']){
    assert.throws(()=>normalizeAssistantReply({...valid,lumaSignupUrl:bad}),/Invalid Luma signup handoff/);
  }
});

test('historical delivered Telegram source list is private by default',async t=>{
 const {env}=await import('cloudflare:workers');
 const {sendReply}=await import('../lib/oron/telegram.ts');
 const config=env as unknown as Record<string,unknown>,oldDB=config.DB,oldToken=config.TELEGRAM_BOT_TOKEN;
 t.after(()=>{config.DB=oldDB;config.TELEGRAM_BOT_TOKEN=oldToken;});
 config.TELEGRAM_BOT_TOKEN='123456:fixture_transport_secret';
 config.DB={prepare:()=>({bind:()=>({first:async()=>({value:JSON.stringify({telegramChatId:'41001',telegramUserId:'51001'})})})})};
 const sends:{chat_id:string;text:string;entities:{type:string;url?:string}[]}[]=[];
 t.mock.method(globalThis,'fetch',async(request:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(request));
  assert.equal(url.origin,'https://api.telegram.org');
  assert.ok(url.pathname.endsWith('/sendMessage'));
  sends.push(JSON.parse(String(init?.body)));
  return Response.json({ok:true,result:{message_id:sends.length}});
 });
 for(const [index,sourceCount] of [0,1,3].entries()){
  const sources=Array.from({length:sourceCount},(_,i)=>({title:'Fixture evidence '+i,url:'https://notes.example.test/evidence-'+i}));
  const input={summary:'The synthetic report is ready.',sections:[{title:'Next step',items:['Review it']}],sources,followUp:null};
  const workspace=renderAssistantReply(input);
  await sendReply('fixture-owner',input);
  const sent=sends[index];
  assert.equal(sent.chat_id,'41001');
  assert.match(sent.text,/The synthetic report is ready\./);
  assert.match(sent.text,/Review it/);
  assert.doesNotMatch(sent.text,/Fixture evidence|notes\.example\.test|\bSources\b/);
  assert.equal(sent.entities.filter(entity=>entity.type==='text_link').length,0);
  assert.deepEqual(workspace.entities.filter(entity=>entity.type==='text_link').map(entity=>entity.url),sources.map(source=>source.url));
  assert.deepEqual(input.sources,sources);
 }
 assert.equal(sends.length,3);
});
