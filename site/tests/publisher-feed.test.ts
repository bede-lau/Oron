import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PUBLISHER_FEEDS,
  googleNewsFeedUrl,
  readGoogleNewsFeed,
  readPublisherFeed,
  type PublisherFeedId,
} from '../lib/oron/publisher-feed';

const published = 'Tue, 27 Oct 2026 10:15:00 +0000';
const rssItem = (fields: { title?: string; link?: string; guid?: string; description?: string; date?: string }) => {
  return '<item>'
    + '<title>' + (fields.title ?? 'Student startup raises seed round') + '</title>'
    + '<link>' + (fields.link ?? 'https://techcrunch.com/2026/10/27/student-startup/?utm_source=rss#top') + '</link>'
    + (fields.guid === '' ? '' : '<guid isPermaLink="false">' + (fields.guid ?? 'tc:story:123') + '</guid>')
    + (fields.description === '' ? '' : '<description>' + (fields.description ?? 'A &amp; B launch.') + '</description>')
    + (fields.date === '' ? '' : '<pubDate>' + (fields.date ?? published) + '</pubDate>')
    + '</item>';
};
const rss = (items: string, title = 'TechCrunch') => {
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + '<rss version="2.0"><channel><title>' + title + '</title>' + items + '</channel></rss>';
};
const atom = (entries: string, title = 'Example Publisher') => {
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + '<feed xmlns="http://www.w3.org/2005/Atom"><title>' + title + '</title>' + entries + '</feed>';
};
const atomEntry = (values: { id?: string; title?: string; url?: string; publishedAt?: string; updatedAt?: string; summary?: string }) => {
  return '<entry>'
    + '<id>' + (values.id ?? 'tag:techcrunch.com,2026:story/abc') + '</id>'
    + '<title>' + (values.title ?? 'A new student app') + '</title>'
    + '<link rel="alternate" href="' + (values.url ?? 'https://techcrunch.com/2026/10/27/new-student-app/') + '"/>'
    + (values.publishedAt ? '<published>' + values.publishedAt + '</published>' : '')
    + (values.updatedAt ? '<updated>' + values.updatedAt + '</updated>' : '')
    + (values.summary ? '<summary type="html">' + values.summary + '</summary>' : '')
    + '</entry>';
};
function fetchFor(body: string, init?: { status?: number; contentType?: string }) {
  return async (input: RequestInfo | URL, request?: RequestInit): Promise<Response> => {
    assert.equal(String(input), PUBLISHER_FEEDS.techcrunch.feedUrl);
    assert.equal(request?.method, 'GET');
    assert.equal(request?.redirect, 'manual');
    assert.ok(request?.signal);
    return new Response(body, {
      status: init?.status ?? 200,
      headers: { 'content-type': init?.contentType ?? 'application/rss+xml; charset=utf-8' },
    });
  };
}

test('publisher registry exposes the fixed TechCrunch and ECB RSS endpoints with attribution', () => {
  assert.deepEqual(Object.keys(PUBLISHER_FEEDS).sort(), ['ecb:news','techcrunch']);
  assert.equal(PUBLISHER_FEEDS['ecb:news'].feedUrl,'https://www.ecb.europa.eu/rss/press.html');
  assert.match(PUBLISHER_FEEDS['ecb:news'].attribution,/European Central Bank/);
  assert.equal(PUBLISHER_FEEDS.techcrunch.feedUrl, 'https://techcrunch.com/feed/');
  assert.match(PUBLISHER_FEEDS.techcrunch.attribution, /TechCrunch/);
  assert.match(PUBLISHER_FEEDS.techcrunch.attribution, /attribution and link/);
});

test('Google News query RSS uses fixed UK parameters and only normalized result URLs with publisher names', async () => {
  const query='Blackpink concert London',feed=googleNewsFeedUrl(query),link='https://news.google.com/rss/articles/CBMiFixture/?oc=5&amp;hl=en-GB';
  assert.equal(feed,'https://news.google.com/rss/search?q=Blackpink+concert+London&hl=en-GB&gl=GB&ceid=GB%3Aen');
  const body=rss('<item><guid>fixture-guid</guid><title>London concert announced</title><link>'+link+'</link><pubDate>'+published+'</pubDate><source url="https://publisher.example/story">Fixture Music Desk</source></item>','Google News').replace('?>',' standalone="yes"?>');
  const snapshot=await readGoogleNewsFeed(query,async(input,request)=>{
    assert.equal(String(input),feed);assert.equal(request?.method,'GET');assert.equal(request?.redirect,'manual');
    return new Response(body,{headers:{'content-type':'application/rss+xml'}});
  });
  assert.equal(snapshot.feedId,'google-news');assert.equal(snapshot.feedUrl,feed);
  assert.deepEqual(snapshot.items[0],{id:'fixture-guid',title:'London concert announced',url:'https://news.google.com/rss/articles/CBMiFixture',summary:'',publishedAt:'2026-10-27T10:15:00.000Z',updatedAt:null,publisher:'Google News',sourceName:'Fixture Music Desk'});
  assert.throws(()=>googleNewsFeedUrl('https://evil.example'),/short public Google News query/);
  await assert.rejects(()=>readGoogleNewsFeed(query,async()=>new Response(rss(rssItem({link:'https://news.google.com/other/path'})),{headers:{'content-type':'application/rss+xml'}})),/unsafe result link/);
  const unsafeSource=rss('<item><guid>unsafe-source</guid><title>Another headline</title><link>https://news.google.com/rss/articles/CBMiOther</link><source url="https://theverge.com/">theverge.com</source></item>');
  const withoutLink=await readGoogleNewsFeed(query,async()=>new Response(unsafeSource,{headers:{'content-type':'application/rss+xml'}}));
  assert.equal(withoutLink.items[0].sourceName,undefined);
  const invalidDeclaration=rss(rssItem({})).replace('?>',' standalone="maybe"?>');
  await assert.rejects(()=>readPublisherFeed('techcrunch',fetchFor(invalidDeclaration)),/unsupported XML declaration/);
});

test('reads RSS 2.0 items with stable ID, normalized same-host URL, source title and dates', async () => {
  const snapshot = await readPublisherFeed('techcrunch', fetchFor(rss(rssItem({}))));
  assert.equal(snapshot.feedId, 'techcrunch');
  assert.equal(snapshot.feedTitle, 'TechCrunch');
  assert.equal(snapshot.feedUrl, 'https://techcrunch.com/feed/');
  assert.ok(snapshot.checkedAt > 0);
  assert.equal(snapshot.items.length, 1);
  assert.deepEqual(snapshot.items[0], {
    id: 'tc:story:123',
    title: 'Student startup raises seed round',
    url: 'https://techcrunch.com/2026/10/27/student-startup/',
    summary: '',
    publishedAt: '2026-10-27T10:15:00.000Z',
    updatedAt: null,
    publisher: 'TechCrunch',
  });
  assert.match(snapshot.coverage, /TechCrunch RSS feed only/);
});

test('reads Atom entry identity, source title and dates without rewriting body content', async () => {
  const body = atom(atomEntry({
    title: 'A  new student app',
    publishedAt: '2026-10-27T10:15:00Z',
    updatedAt: '2026-10-27T11:00:00+01:00',
    summary: 'A <b>useful</b> update &amp; link.',
  }));
  const snapshot = await readPublisherFeed('techcrunch', fetchFor(body, { contentType: 'application/atom+xml' }));
  assert.equal(snapshot.feedTitle, 'Example Publisher');
  assert.equal(snapshot.items[0].id, 'tag:techcrunch.com,2026:story/abc');
  assert.equal(snapshot.items[0].title, 'A  new student app');
  assert.equal(snapshot.items[0].summary, '');
  assert.equal(snapshot.items[0].publishedAt, '2026-10-27T10:15:00.000Z');
  assert.equal(snapshot.items[0].updatedAt, '2026-10-27T10:00:00.000Z');
});

test('uses the canonical item URL as the stable ID when a feed omits its identifier', async () => {
  const snapshot = await readPublisherFeed('techcrunch', fetchFor(rss(rssItem({ guid: '' }))));
  assert.equal(snapshot.items[0].id, snapshot.items[0].url);
});

test('deduplicates entries by stable ID and canonical URL', async () => {
  const repeatedId = rssItem({ title: 'First title', guid: 'same-id' })
    + rssItem({ title: 'Duplicate ID', guid: 'same-id', link: 'https://techcrunch.com/2026/10/28/another/' });
  const repeatedUrl = rssItem({ title: 'Duplicate URL', guid: 'different-id' });
  const snapshot = await readPublisherFeed('techcrunch', fetchFor(rss(repeatedId + repeatedUrl)));
  assert.equal(snapshot.items.length, 1);
  assert.equal(snapshot.items[0].title, 'First title');
});

test('allows missing dates but rejects invalid dates', async () => {
  const withoutDates = await readPublisherFeed('techcrunch', fetchFor(rss(rssItem({ date: '' }))));
  assert.equal(withoutDates.items[0].publishedAt, null);
  await assert.rejects(
    () => readPublisherFeed('techcrunch', fetchFor(rss(rssItem({ date: 'not a date' })))),
    /invalid published date/,
  );
  const future = await readPublisherFeed('techcrunch', fetchFor(rss(rssItem({ date: 'Tue, 27 Oct 2099 10:15:00 +0000' }))));
  assert.equal(future.items[0].publishedAt, null, 'far-future publisher dates cannot qualify as recent');
  await assert.rejects(
    () => readPublisherFeed('techcrunch', fetchFor(rss(rssItem({ date: 'Tue, 27 Oct 2200 10:15:00 +0000' })))),
    /invalid published date/,
  );
});

test('refuses unsafe article URLs and duplicate link fields', async () => {
  const unsafe = [
    'http://techcrunch.com/story/',
    'https://example.com/story/',
    'https://user:pass@techcrunch.com/story/',
    'https://techcrunch.com:444/story/',
    'https://techcrunch.com.evil.example/story/',
  ];
  for (const link of unsafe) {
    await assert.rejects(
      () => readPublisherFeed('techcrunch', fetchFor(rss(rssItem({ link })))),
      /unsafe article link/,
    );
  }
  await assert.rejects(
    () => readPublisherFeed('techcrunch', fetchFor(
      rss('<item><title>One</title><link>https://techcrunch.com/a</link><link>https://techcrunch.com/b</link></item>'),
    )),
    /ambiguous link field/,
  );
});

test('rejects unknown feed IDs before making a request', async () => {
  let called = false;
  const fetcher = async () => {
    called = true;
    return new Response('');
  };
  await assert.rejects(
    () => readPublisherFeed('unknown' as PublisherFeedId, fetcher),
    /supported publisher feed/,
  );
  assert.equal(called, false);
});

test('rejects redirects, HTTP errors and unsupported content types', async () => {
  await assert.rejects(
    () => readPublisherFeed('techcrunch', fetchFor('', { status: 302 })),
    /HTTP 302/,
  );
  await assert.rejects(
    () => readPublisherFeed('techcrunch', fetchFor('not XML', { contentType: 'text/html' })),
    /unsupported feed format/,
  );
});

test('fails closed on DTDs, unknown entities, malformed XML and overlarge feeds', async () => {
  const invalidDocuments = [
    '<!DOCTYPE rss [<!ENTITY x "y">]><rss><channel><title>x</title></channel></rss>',
    rss(rssItem({ title: 'Unknown &custom; entity' })),
    '<rss><channel><title>Oops</channel></rss>',
  ];
  for (const body of invalidDocuments) {
    await assert.rejects(
      () => readPublisherFeed('techcrunch', fetchFor(body)),
      /unsupported XML|invalid XML text|mismatched XML tags/,
    );
  }
  await assert.rejects(
    () => readPublisherFeed('techcrunch', fetchFor(' '.repeat(300_001))),
    /size limit/,
  );
});

test('caps the number of parsed entries', async () => {
  const many = Array.from({ length: 60 }, (_unused, index) => rssItem({
    title: 'Story ' + index,
    guid: 'story-' + index,
    link: 'https://techcrunch.com/story-' + index + '/',
  })).join('');
  const snapshot = await readPublisherFeed('techcrunch', fetchFor(rss(many)));
  assert.equal(snapshot.items.length, 50);
});

