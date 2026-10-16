import assert from 'node:assert/strict';
import test from 'node:test';
import {GoogleClient} from '../lib/oron/providers.ts';

const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
const urlOf=(value:RequestInfo|URL)=>new URL(value instanceof Request?value.url:String(value));

test('GoogleClient reads only the requested Gmail message IDs and preserves order',async()=>{
 const requested:string[]=[];
 const client=new GoogleClient('private',{fetcher:(async input=>{
  const url=urlOf(input);assert.equal(url.origin,'https://gmail.googleapis.com');assert.ok(url.pathname.startsWith('/gmail/v1/users/me/messages/'));
  const id=decodeURIComponent(url.pathname.split('/').at(-1)!);requested.push(id);assert.equal(url.searchParams.get('format'),'full');
  return json({id,threadId:'thread-1',snippet:'preview',internalDate:'1780300800000',payload:{mimeType:'text/plain',headers:[{name:'Subject',value:`Subject ${id}`}],body:{data:btoa(`Body ${id}`)}}});
 }) as typeof fetch});
 const docs=await client.readGmailMessages(['fixture-event-17','fixture-id_1']);
 assert.deepEqual(requested,['fixture-event-17','fixture-id_1']);assert.deepEqual(docs.map(doc=>doc.id),['gmail:fixture-event-17','gmail:fixture-id_1']);
 assert.match(docs[0].content,/Body fixture-event-17/);assert.equal(docs[0].metadata.messageId,'fixture-event-17');
});

test('GoogleClient rejects a detail response whose ID differs from an exact request',async()=>{
 const client=new GoogleClient('private',{fetcher:(async()=>json({id:'different-event',payload:{headers:[]}})) as typeof fetch});
 await assert.rejects(client.readGmailMessages(['fixture-event-17']),/different message/);
});

test('GoogleClient rejects invalid, duplicate, or over-limit Gmail message ID lists before reading',async()=>{
 let calls=0;const client=new GoogleClient('private',{fetcher:(async()=>{calls++;return json({});}) as typeof fetch});
 for(const ids of [[],['safe/../id'],['same','same'],Array.from({length:9},(_,i)=>`id${i}`)])await assert.rejects(client.readGmailMessages(ids),TypeError);
 assert.equal(calls,0);
});
