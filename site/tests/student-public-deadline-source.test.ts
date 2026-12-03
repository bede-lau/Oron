import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePublicDeadlineEvidence,publicDeadlineUrl,readPublicDeadlineSource} from '../lib/oron/student-public-deadline-source';

const discoverHtml=`<html><head><title>Deadlines</title></head><body><main>
<h2>Deadlines for applications - 2027 entry</h2>
<p>15 October 2026 - (18:00 UK time) Equal consideration date for some courses.</p>
<p>15 December 2026 – (18:00 UK time) Application deadline for PGCE teacher training courses in Wales</p>
<p>13 January 2027 - (18:00 UK time) Equal consideration date for most undergraduate courses.</p>
<p>Applications open 1 September 2026.</p>
</main></body></html>`;

test('public deadline URLs allow only supported, direct HTTPS course pages',()=>{
 assert.equal(publicDeadlineUrl('https://discoveruni.gov.uk/how-apply/'),'https://discoveruni.gov.uk/how-apply/');
 assert.equal(publicDeadlineUrl('https://cscuk.fcdo.gov.uk/shared/'),'https://cscuk.fcdo.gov.uk/shared/');
 assert.equal(publicDeadlineUrl('https://raw.githubusercontent.com/example/course/main/deadlines.md'),'https://raw.githubusercontent.com/example/course/main/deadlines.md');
 for(const value of [
  'http://discoveruni.gov.uk/how-apply/','https://www.discoveruni.gov.uk/how-apply/','https://discoveruni.gov.uk/a/../b',
  'https://discoveruni.gov.uk/%2e%2e/private','https://discoveruni.gov.uk/%ZZ','https://user@discoveruni.gov.uk/page',
  'https://discoveruni.gov.uk/page?x=1','https://discoveruni.gov.uk/login','https://raw.githubusercontent.com/a/b/feature/file.md'
 ]) assert.equal(publicDeadlineUrl(value),null,value);
});

test('HTML paragraph boundaries preserve exact independent deadline evidence and do not read date days as times',()=>{
 const candidates=parsePublicDeadlineEvidence(discoverHtml
  .replace(/<[^>]+>/g,'\n')
  .replace(/&ndash;/g,'–'));
 assert.equal(candidates.length,3);
 assert.deepEqual(candidates.map(({date,time,timeZone})=>({date,time,timeZone})),[
  {date:'2026-10-15',time:'18:00',timeZone:'Europe/London'},
  {date:'2026-12-15',time:'18:00',timeZone:'Europe/London'},
  {date:'2027-01-13',time:'18:00',timeZone:'Europe/London'}
 ]);
 assert.match(candidates[1].quote,/Deadlines for applications - 2027 entry\n15 December 2026/u);
 assert.doesNotMatch(candidates[1].quote,/13 January/u);
});

test('plain text explicit closing date parses GMT, while opening dates and inferred years are omitted',()=>{
 const candidates=parsePublicDeadlineEvidence([
  'Closing date: 16:00 GMT Tuesday 8 December 2026.',
  'Applications open 1 September 2026.',
  'Deadline 8 December.',
  'Deadline in two weeks.'
 ].join('\n'));
 assert.deepEqual(candidates,[{quote:'Closing date: 16:00 GMT Tuesday 8 December 2026.',date:'2026-12-08',time:'16:00',timeZone:'UTC'}]);
});

test('rows with multiple dates or distinct clocks fail closed instead of guessing a binding',()=>{
 assert.deepEqual(parsePublicDeadlineEvidence([
  'Application deadline 8 December 2026 or 9 December 2026 at 16:00 GMT.',
  'Application deadline 8 December 2026, 16:00 GMT or 17:00 GMT.'
 ].join('\n')),[]);
});

test('bounded reader requires robots permission, makes direct credential-free GETs, and rejects redirects',async()=>{
 const calls:string[]=[];
 const fetcher=async(input:string|URL|Request,init?:RequestInit):Promise<Response>=>{
  const address=String(input);calls.push(address);
  assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
  if(address.endsWith('/robots.txt'))return new Response('User-agent: OronWatch\nAllow: /how-apply/',{status:200,headers:{'content-type':'text/plain'}});
  return new Response(discoverHtml,{status:200,headers:{'content-type':'text/html; charset=utf-8'}});
 };
 const snapshot=await readPublicDeadlineSource('https://discoveruni.gov.uk/how-apply/',fetcher as typeof fetch);
 assert.equal(snapshot.candidates.length,3);assert.deepEqual(calls,['https://discoveruni.gov.uk/robots.txt','https://discoveruni.gov.uk/how-apply/']);
 const deniedFetcher=async(address:string|URL|Request,init?:RequestInit):Promise<Response>=>{
  if(String(address).endsWith('/robots.txt'))return new Response('User-agent: *\nDisallow: /',{status:200,headers:{'content-type':'text/plain'}});
  return new Response('',{status:200});
 };
 await assert.rejects(()=>readPublicDeadlineSource('https://discoveruni.gov.uk/how-apply/',deniedFetcher as typeof fetch),/does not allow/u);
 const redirectFetcher=async(address:string|URL|Request):Promise<Response>=>String(address).endsWith('/robots.txt')
  ?new Response('User-agent: *\nAllow: /',{status:200,headers:{'content-type':'text/plain'}})
  :new Response('',{status:301,headers:{location:'https://elsewhere.example/'}});
 await assert.rejects(()=>readPublicDeadlineSource('https://discoveruni.gov.uk/how-apply/',redirectFetcher as typeof fetch),/could not be read/u);
});
