import test from 'node:test';
import assert from 'node:assert/strict';
import { GOV_APPRENTICESHIPS_FEED, GOV_NEWS_FEED, parseGovNewsFeed, readGovApprenticeshipNews, readGovNews } from '../lib/oron/gov-news.ts';

const entry = (name: string, path: string, summary = 'Student finance updates') => `<entry><id>tag:www.gov.uk,2005:${path}</id><updated>2026-10-29T00:01:01+00:00</updated><link rel="alternate" type="text/html" href="https://www.gov.uk${path}"/><title>${name}</title><summary type="html">${summary}</summary></entry>`;
const feed = (entries: string) => `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><id>tag:www.gov.uk,2005:/search/news-and-communications</id><title>GOV.UK news</title><updated>2026-10-29T00:01:01+00:00</updated>${entries}</feed>`;
const one = entry('Student &amp; finance', '/government/news/student-finance');
const two = entry('Other news', '/government/news/other', 'Weather update');

test('Atom entries preserve canonical IDs, text, update time and publisher', () => {
  const items = parseGovNewsFeed(feed(one + two));
  assert.deepEqual(items[0], { id: 'tag:www.gov.uk,2005:/government/news/student-finance', title: 'Student & finance', url: 'https://www.gov.uk/government/news/student-finance', summary: 'Student finance updates', updatedAt: '2026-10-29T00:01:01+00:00', source: 'GOV.UK' });
  assert.equal(parseGovNewsFeed(feed(one + two), 'FINANCE').length, 1);
  assert.equal(parseGovNewsFeed(feed(two + one), 'finance')[0].id, items[0].id, 'feed order cannot change an article identity');
  assert.equal(parseGovNewsFeed(feed(one + two), 'housing').length, 0);
});

test('coverage is the first 20 feed entries and topic filtering is literal', () => {
  const entries = Array.from({length: 21}, (_, i) => entry(`Item ${i}`, `/government/news/item-${i}`, i === 20 ? 'target' : 'other')).join('');
  assert.equal(parseGovNewsFeed(feed(entries)).length, 20);
  assert.equal(parseGovNewsFeed(feed(entries), 'target').length, 0);
  assert.equal(parseGovNewsFeed(feed(one), 'student finance').length, 1);
  assert.throws(() => parseGovNewsFeed(feed(one), 'x'.repeat(101)), /topic/);
});

test('rejects DTD, unknown entities, malformed XML and untrusted article links', () => {
  for (const data of [
    `<!DOCTYPE feed [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>${feed(one)}`,
    feed(one.replace('Student &amp; finance', 'Student &xxe; finance')),
    feed(one).replace('</entry>', '</wrong>'),
    feed(one).replace('<title>GOV.UK news</title>', ''),
    feed(one).replace('Student &amp; finance', 'Bad ]]> title'),
    feed(one).replace('https://www.gov.uk/government/news/student-finance', 'https://www.gov.uk.evil.test/government/news/student-finance'),
    feed(one).replace('https://www.gov.uk/government/news/student-finance', 'https://user:pass@www.gov.uk/government/news/student-finance'),
    feed(one).replace('https://www.gov.uk/government/news/student-finance', 'https://www.gov.uk/government/news/student-finance?token=private'),
    feed(one).replace('Student &amp; finance', 'bad\u0000title'),
    feed(one).replace('2026-10-29', '2026-02-30'),
    feed(one + one),
  ]) assert.throws(() => parseGovNewsFeed(data));
});

test('crawler restrictions, errors, redirects and oversized responses fail closed', async () => {
  let calls = 0;
  await assert.rejects(readGovNews('', async () => { calls++; return new Response('User-agent: *\nDisallow: /search/', { headers: {'content-type':'text/plain'} }); }), /does not allow/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(readGovNews('', async () => { calls++; return calls === 1 ? new Response('User-agent: *\nAllow: /', { headers: {'content-type':'text/plain'} }) : new Response(null, {status:302, headers:{location:'https://127.0.0.1'}}); }), /HTTP 302/);
  assert.equal(calls, 2);
  await assert.rejects(readGovNews('', async () => new Response('x'.repeat(64_001), { headers: {'content-type':'text/plain'} })), /size limit/);
  await assert.rejects(readGovNews('', async () => new Response('denied', {status:503})), /rules could not be checked/);
});

test('fetcher checks robots then exact fixed feed with bounded, credential-free request', async () => {
  const urls: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    urls.push(String(input)); assert.equal(init?.redirect, 'manual'); assert.equal(init?.method, 'GET');
    const headers = new Headers(init?.headers); assert.equal(headers.get('authorization'), null); assert.equal(headers.get('cookie'), null);
    return urls.length === 1 ? new Response('User-agent: *\nAllow: /', {headers:{'content-type':'text/plain'}}) : new Response(feed(one+two), {headers:{'content-type':'application/atom+xml; charset=utf-8'}});
  };
  const result = await readGovNews('finance', fetcher);
  assert.deepEqual(urls, ['https://www.gov.uk/robots.txt', GOV_NEWS_FEED]);
  assert.equal(result.items.length, 1); assert.equal(result.sourceUrl, GOV_NEWS_FEED); assert.match(result.coverage, /20/); assert.ok(result.checkedAt > 0);
});

test('apprenticeship source uses its fixed topic feed and omits feed summaries', async () => {
  assert.equal(GOV_APPRENTICESHIPS_FEED, `${GOV_NEWS_FEED}?topic=aaeb7f58-d410-4c42-8775-05b0bdeceeea`);
  const urls: string[] = [];
  const result = await readGovApprenticeshipNews(async (input, init) => {
    urls.push(String(input));
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    return urls.length === 1
      ? new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } })
      : new Response(feed(`<link rel="self" href="${GOV_APPRENTICESHIPS_FEED}"/>`+entry('£2,000 boost for small businesses who take on young apprentices', '/government/news/2000-boost-for-small-businesses-who-take-on-young-apprentices', 'Summary is deliberately omitted')), { headers: { 'content-type': 'application/atom+xml; charset=utf-8' } });
  });
  assert.deepEqual(urls, ['https://www.gov.uk/robots.txt', GOV_APPRENTICESHIPS_FEED]);
  assert.equal(result.sourceUrl, GOV_APPRENTICESHIPS_FEED);
  assert.match(result.coverage, /apprenticeships topic/);
  assert.equal(result.items[0].id, 'tag:www.gov.uk,2005:/government/news/2000-boost-for-small-businesses-who-take-on-young-apprentices');
  assert.equal(result.items[0].url, 'https://www.gov.uk/government/news/2000-boost-for-small-businesses-who-take-on-young-apprentices');
  assert.equal(result.items[0].updatedAt, '2026-10-29T00:01:01+00:00');
  assert.equal('summary' in result.items[0], false);
});

test('apprenticeship feed rejects the generic feed and honors query-specific robot restrictions', async () => {
  await assert.rejects(readGovApprenticeshipNews(async input => String(input).endsWith('/robots.txt')
    ? new Response('User-agent: *\nAllow: /')
    : new Response(feed(`<link rel="self" href="${GOV_NEWS_FEED}"/>`+one), { headers: { 'content-type': 'application/atom+xml' } })), /does not match the reviewed topic/);
  const urls: string[] = [];
  await assert.rejects(readGovApprenticeshipNews(async input => {
    urls.push(String(input));
    return new Response('User-agent: *\nDisallow: /search/news-and-communications.atom?topic=');
  }), /does not allow/);
  assert.deepEqual(urls, ['https://www.gov.uk/robots.txt']);
});
