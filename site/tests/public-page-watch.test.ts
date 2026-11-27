import test from 'node:test';
import assert from 'node:assert/strict';
import { publicWatchUrl, readPublicWatchPage, robotsAllow, robotsDelayMs, publicPageText } from '../lib/oron/public-page-watch.ts';

test('public page adapter limits hosts, credentials, redirects and private destinations', async () => {
  for (const url of ['http://www.gov.uk/a', 'https://127.0.0.1/', 'https://www.gov.uk.evil.test/', 'https://user:pass@www.gov.uk/', 'https://www.gov.uk/a?token=secret', 'https://www.gov.uk/login']) assert.throws(() => publicWatchUrl(url));
  let calls = 0;
  await assert.rejects(readPublicWatchPage('https://www.gov.uk/example', async () => { calls++; return calls === 1 ? new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } }) : new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/' } }); }), /HTTP 302/);
  assert.equal(calls, 2);
});

test('robots rules choose the longest match, including wildcards and specific agents', () => {
  assert.equal(robotsAllow('User-agent: *\nDisallow: /private\nAllow: /private/help', '/private/help'), true);
  assert.equal(robotsAllow('User-agent: *\nDisallow: /*/print$', '/guidance/print'), false);
  assert.equal(robotsAllow('User-agent: *\nAllow: /\nUser-agent: OronWatch\nDisallow: /', '/guidance'), false);
});

test('a registered Railway reader still requires robots permission and the exact public address', async () => {
  const target='https://www.gov.uk/example';
  const requests:string[]=[];
  const robots=(rule:string):typeof fetch=>async(input)=>{
    requests.push(String(input));
    return new Response(rule,{headers:{'content-type':'text/plain'}});
  };
  const read=async(url:string)=>({url,title:'Example',text:'Rendered   content'});
  const result=await readPublicWatchPage(target,robots('User-agent: *\nAllow: /'),undefined,read);
  assert.equal(result.content,'Rendered content');
  assert.deepEqual(requests,['https://www.gov.uk/robots.txt']);
  await assert.rejects(readPublicWatchPage(target,robots('User-agent: *\nDisallow: /'),undefined,
    async()=>assert.fail('Robots-denied pages may not start a browser')),/does not allow/);
  await assert.rejects(readPublicWatchPage(target,robots('User-agent: *\nAllow: /'),undefined,
    async()=>({url:'https://www.gov.uk/other',title:'Example',text:'wrong page'})),/did not return/);
});

test('adapter reads bounded visible content and fails on unavailable or disallowed pages', async () => {
  const bodies = ['User-agent: *\nDisallow: /private', '<h1>Open now</h1><script>ignore me</script><p>£500</p>']; let calls = 0;
  const fetcher: typeof fetch = async () => new Response(bodies[calls++], { headers: { 'content-type': calls === 1 ? 'text/plain' : 'text/html' } });
  const page = await readPublicWatchPage('https://www.gov.uk/example', fetcher);
  assert.equal(page.content, 'Open now £500');
  await assert.rejects(readPublicWatchPage('https://www.gov.uk/private', async () => new Response('User-agent: *\nDisallow: /private', { headers: { 'content-type': 'text/plain' } })), /does not allow/);
  await assert.rejects(readPublicWatchPage('https://www.gov.uk/example', async () => new Response('x'.repeat(64_001), { headers: { 'content-type': 'text/plain' } })), /too large/);
});


test('page extraction ignores document chrome and preserves common text entities', () => {
  const a = '<html><head><title>Changing site title</title></head><body><nav>Menu one</nav><main><h1>Student &amp; support</h1><p>£&#49;00&nbsp;available</p></main><footer>Footer</footer></body></html>';
  const b = a.replace('Menu one', 'Menu two').replace('Changing site title', 'Different title').replace('Footer', 'New footer');
  assert.equal(publicPageText(a, 'text/html'), 'Student & support £100 available');
  assert.equal(publicPageText(a, 'text/html'), publicPageText(b, 'text/html'));
  assert.equal(publicPageText('plain &amp; simple', 'text/plain'), 'plain &amp; simple');
});

test('a verification challenge served as HTTP 200 is not a page snapshot', async () => {
  let calls = 0;
  await assert.rejects(readPublicWatchPage('https://www.gov.uk/example', async () => {
    calls++;
    return calls === 1 ? new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } }) : new Response('<title>Just a moment</title><main>Verify your browser</main>', { headers: { 'content-type': 'text/html' } });
  }), /verification challenge/);
});


test('crawler delay uses the applicable agent group and rejects unsafe values', () => {
  assert.equal(robotsDelayMs('User-agent: *\nCrawl-delay: 2\nUser-agent: OtherBot\nCrawl-delay: 5'),2000);
  assert.equal(robotsDelayMs('User-agent: *\nCrawl-delay: 2\nUser-agent: OronWatch\nCrawl-delay: 0.1'),100);
  assert.throws(()=>robotsDelayMs('User-agent: *\nCrawl-delay: unknown'),/could not be interpreted/);
});
