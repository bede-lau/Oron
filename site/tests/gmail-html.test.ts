import assert from 'node:assert/strict';
import {test} from 'node:test';
import {GoogleClient} from '../lib/oron/providers.ts';

const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
const urlOf=(value:RequestInfo|URL)=>new URL(value instanceof Request?value.url:String(value));
const encoded=(value:string)=>btoa(value).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,'');

function gmailClient(payload:unknown, options:ConstructorParameters<typeof GoogleClient>[1]={}) {
 return new GoogleClient('private',{...options,fetcher:(async input=>{
  const url=urlOf(input);
  if(url.pathname.endsWith('/messages'))return json({messages:[{id:'html_message'}]});
  if(url.pathname.endsWith('/messages/html_message'))return json({snippet:'preview',internalDate:'1780300800000',threadId:'thread_html',labelIds:['INBOX'],payload});
  throw new Error(`Unexpected request ${url}`);
 }) as typeof fetch});
}

test('Gmail HTML-only bodies become bounded inert text with visible HTTPS links and headers',async()=>{
 const payload={mimeType:'multipart/mixed',headers:[
  {name:'Subject',value:'Invitation'}, {name:'From',value:'organizer@example.com'}, {name:'To',value:'me@example.com'}, {name:'Date',value:'Tue, 2 Jun 2026 10:00:00 +0000'},
 ],parts:[{mimeType:'multipart/alternative',parts:[{mimeType:'text/html',body:{data:encoded('<html><body><h1>Open evening</h1><p>Join&nbsp;us at <a href="https://events.example/rsvp?a=1&amp;b=2">the event page</a>.</p><script>secretScript()</script><style>.hidden{content:"secretStyle"}</style><noscript>secretNoScript</noscript><form><input value="secretForm">secretForm</form></body></html>')}}]}]};
 const [doc]=await gmailClient(payload).listGmail('subject:invitation',1,{labelIds:[]});
 assert.equal(doc.title,'Invitation');assert.equal(doc.metadata.from,'organizer@example.com');assert.equal(doc.metadata.to,'me@example.com');assert.equal(doc.metadata.date,'Tue, 2 Jun 2026 10:00:00 +0000');
 assert.match(doc.content,/Open evening/);assert.match(doc.content,/Join us at the event page/);assert.match(doc.content,/https:\/\/events\.example\/rsvp\?a=1&b=2/);assert.match(doc.content,/preview/);
 assert.equal(doc.metadata.bodyCoverage,'html');assert.equal(doc.metadata.threadId,'thread_html');assert.deepEqual(doc.metadata.labels,['INBOX']);
 assert.doesNotMatch(doc.content,/secret(?:Script|Style|NoScript|Form)|<script|<form/);
});

test('Gmail multipart prefers plaintext over HTML fallback',async()=>{
 const payload={mimeType:'multipart/alternative',parts:[
  {mimeType:'multipart/mixed',parts:[{mimeType:'text/html',body:{data:encoded('<p>HTML-only paragraph</p>')}}]},
  {mimeType:'text/plain',body:{data:encoded('Plain version')}}
 ]};
 const [doc]=await gmailClient(payload).listGmail('',1,{labelIds:[]});
 assert.match(doc.content,/Plain version/);assert.doesNotMatch(doc.content,/HTML|example\.test/);assert.equal(doc.metadata.bodyCoverage,'plaintext');
});

test('Gmail plaintext keeps its body and appends only missing visible HTML resource links',async()=>{
 const payload={mimeType:'multipart/alternative',parts:[
  {mimeType:'text/plain',body:{data:encoded('Video search overview; Getting started')}} ,
  {mimeType:'text/html',body:{data:encoded('<p>HTML extra prose must stay out.</p><a href="https://luma.link/fixture-video">Video search overview</a><a href="https://luma.link/fixture-start">Getting started</a><a href="https://luma.link/fixture-blog">VAST blog</a>')}}
 ]};
 const [doc]=await gmailClient(payload).listGmail('',1,{labelIds:[]});
 assert.match(doc.content,/Video search overview; Getting started/);assert.match(doc.content,/Video search overview \(https:\/\/luma\.link\/fixture-video\)/);assert.match(doc.content,/Getting started \(https:\/\/luma\.link\/fixture-start\)/);assert.match(doc.content,/VAST blog \(https:\/\/luma\.link\/fixture-blog\)/);
 assert.doesNotMatch(doc.content,/HTML extra prose/);assert.equal(doc.metadata.bodyCoverage,'plaintext');
});

test('Gmail skips malformed encoded parts and keeps safe metadata and snippet',async()=>{
 const payload={mimeType:'multipart/mixed',headers:[{name:'Subject',value:'Malformed'}],parts:[
  {mimeType:'text/plain',body:{data:'%%%bad%%%'}},
  {mimeType:'multipart/alternative',parts:[{mimeType:'text/html',body:{data:'not-valid-base64url!!'}}]},
  null,{mimeType:'text/html',body:{data:42}}
 ]};
 const [doc]=await gmailClient(payload).listGmail('',1,{labelIds:[]});
 assert.equal(doc.title,'Malformed');assert.equal(doc.content,'preview');assert.equal(doc.metadata.bodyCoverage,'snippet_only');
});

test('Gmail HTML fallback obeys configured content character bounds',async()=>{
 const payload={mimeType:'text/html',body:{data:encoded(`<p>${'visible '.repeat(100)}</p>`)}};
 const [doc]=await gmailClient(payload,{maxContentChars:64}).listGmail('',1,{labelIds:[]});
 assert.equal(doc.metadata.bodyCoverage,'html');assert.equal(doc.metadata.truncated,true);assert.match(doc.content,/…\[truncated\]$/);assert.ok(doc.content.length<100);
});
