import test from 'node:test';
import assert from 'node:assert/strict';
import {readWordPressPosts, wordPressFeedFromUrl, wordPressPostMatches} from '../lib/oron/wordpress-posts.ts';
import {parseSpecialWatchRequest} from '../lib/oron/special-watch-requests.ts';

const home = 'https://campusjournal.wordpress.com/';
const site = {ID:42,name:'<b>Campus Journal</b>',URL:'https://campus-journal.example'};
const post = {site_ID:42,ID:12,title:'<b>Undergraduate projects</b>',excerpt:'<p>AI policy for students.</p>',URL:site.URL+'/student-projects/',date:'2025-11-19T10:45:00-05:00',status:'publish',type:'post',password:''};

test('WordPress watch selects a single public blog and a complete optional topic phrase', () => {
  for (const message of [
    'Watch '+home+' for posts about AI policy every 2 hours',
    'Monitor posts about AI policy on '+home+' every 2 hours',
    'Monitor posts on '+home+' about AI policy every 2 hours',
  ]) assert.deepEqual(parseSpecialWatchRequest(message),{condition:'publisher_feed',feedId:'wpcom:campusjournal',query:'AI policy',intervalMinutes:120});
  assert.deepEqual(parseSpecialWatchRequest('Monitor '+home+' for new posts daily'),{condition:'publisher_feed',feedId:'wpcom:campusjournal',query:null,intervalMinutes:1440});
  assert.throws(() => parseSpecialWatchRequest('Watch '+home+' for posts about hourly'),/topic phrase/);
  assert.throws(() => parseSpecialWatchRequest('Watch '+home+' for posts tagged chemistry hourly'),/tag or category/);
  assert.throws(() => parseSpecialWatchRequest('Watch '+home+' and https://other.wordpress.com'),/one HTTPS/);
  for (const input of ['https://campusjournal.wordpress.com/posts/1','https://x.wordpress.com.example','http://campusjournal.wordpress.com','https://a:b@campusjournal.wordpress.com/']) assert.equal(wordPressFeedFromUrl(input),null);
});

test('mapped WordPress blog records original public posts with pinned numeric identity and bounded public reads', async () => {
  const requestPaths: string[] = [];
  let contents = [post,post,{...post,ID:13,status:'draft'},{...post,ID:14,password:'protected'},{...post,ID:15,type:'page'},{...post,ID:16,date:'2099-11-19T10:45:00Z'}];
  const fetcher: typeof fetch = async (input,init) => {
    const url = new URL(String(input));
    assert.equal(url.origin,'https://public-api.wordpress.com');
    assert.equal(init?.redirect,'manual');
    assert.equal(new Headers(init?.headers).has('Authorization'),false);
    requestPaths.push(url.pathname);
    if (url.pathname.endsWith('/campusjournal.wordpress.com')) return Response.json(site);
    assert.equal(url.pathname,'/rest/v1.1/sites/42/posts/');
    assert.equal(url.searchParams.get('number'),'20');
    return Response.json({posts:contents});
  };
  const value = await readWordPressPosts('wpcom:campusjournal',fetcher,42);
  assert.equal(value.items.length,1);
  assert.deepEqual(value.items[0],{id:'42/12',title:'Undergraduate projects',url:post.URL,summary:'AI policy for students.',publishedAt:'2025-11-19T15:45:00.000Z',updatedAt:null,publisher:'Campus Journal'});
  assert.equal(wordPressPostMatches(value.items[0]!, 'ai policy'),true);
  assert.equal(wordPressPostMatches(value.items[0]!, 'AI'),true);
  assert.equal(wordPressPostMatches(value.items[0]!, 'undergrad'),false);
  assert.equal(wordPressPostMatches(value.items[0]!, 'policy AI'),false);
  assert.equal(wordPressPostMatches(value.items[0]!, 'AI students'),false);
  await assert.rejects(readWordPressPosts('wpcom:campusjournal',fetcher,12),/identity changed/);
  assert.equal(requestPaths.filter(path=>path.endsWith('/posts/')).length,1);
  contents=[{...post,site_ID:41}];
  await assert.rejects(readWordPressPosts('wpcom:campusjournal',fetcher),/unverified/);
  contents=[{...post,URL:'https://other.example/a'}];
  await assert.rejects(readWordPressPosts('wpcom:campusjournal',fetcher),/original/);
  await assert.rejects(readWordPressPosts('wpcom:campusjournal',async () => Response.json({...site,URL:'https://localhost'})),/verified HTTPS/);
  const over: typeof fetch = async () => new Response('x'.repeat(160_001),{headers:{'content-type':'application/json'}});
  await assert.rejects(readWordPressPosts('wpcom:campusjournal',over),/too large/);
  await assert.rejects(readWordPressPosts('wpcom:campusjournal',async () => new Response(null,{status:403})),/HTTP 403/);
});
