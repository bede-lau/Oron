import assert from 'node:assert/strict';
import test from 'node:test';
import {notionPageIdFromUrl,resumeNotionPageQuestion} from '../lib/oron/notion-page-reference.ts';
import {directSourceRequest} from '../lib/oron/direct-source-reply.ts';
import {isHighConfidenceSourceRead} from '../lib/oron/source-read-intent.ts';
const ID='3feee53894e281dca83bd9c339ce9fbe';
const url=`https://app.notion.com/p/${ID}`;
test('official Notion URL identity and a pending question preserve the question without title matching',()=>{
 const request='From my Notion page Oron verification tests, what is the test note?';
 assert.equal(notionPageIdFromUrl(url),ID);
 const resumed=resumeNotionPageQuestion(url,{request,artifactName:'Oron verification tests'});
 assert.equal(resumed,`From my Notion page ${url}, what is the test note?`);
 assert.deepEqual(directSourceRequest(resumed!),{provider:'notion',artifactName:url});
 assert.equal(isHighConfidenceSourceRead(resumed!)?.operation,'notion.read');
 assert.equal(resumeNotionPageQuestion(url,null),null);
});
test('a URL is identity only, with no external hosts, credentials, multiple URLs or write admission',()=>{
 for(const input of [`https://example.com/${ID}`,`https://user:secret@app.notion.com/p/${ID}`,`http://app.notion.com/p/${ID}`,`${url} ${url}`,`https://app.notion.com/p/${ID}/${ID}`,`https://app.notion.com/other/${ID}`])assert.equal(notionPageIdFromUrl(input),null,input);
 assert.equal(directSourceRequest(`From my Notion page ${url}, what is the test note and then send it?`),null);
});
