import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ProviderApiError} from '../lib/oron/providers.ts';
import {readSelectedSource} from '../lib/oron/sources.ts';

const driveFile=(id:string,name:string,mimeType='application/vnd.google-apps.document')=>({id,name,mimeType});

test('Drive import keeps readable documents when one listed file is oversized or unsupported',async t=>{
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.pathname==='/drive/v3/files')return json({files:[driveFile('good_file','Good'),driveFile('large_file','Large'),driveFile('pdf_file','PDF')]});
  if(url.pathname==='/drive/v3/files/good_file')return json(driveFile('good_file','Good'));
  if(url.pathname==='/drive/v3/files/good_file/export')return new Response('usable notes',{headers:{'content-type':'text/plain'}});
  if(url.pathname==='/drive/v3/files/large_file')return json(driveFile('large_file','Large'));
  if(url.pathname==='/drive/v3/files/large_file/export')return new Response('',{headers:{'content-type':'text/plain','content-length':'1048577'}});
  if(url.pathname==='/drive/v3/files/pdf_file')return json(driveFile('pdf_file','PDF','application/pdf'));
  throw new Error(`Unexpected request ${url}`);
 }) as typeof fetch;

 const result=await readSelectedSource('drive',{limit:3,mimeTypes:['application/vnd.google-apps.document']},'private-token');
 assert.equal(result.documents.length,1);
 assert.equal(result.documents[0].content,'usable notes');
 assert.equal(result.documents[0].metadata.partial,true);
 assert.match(result.coverage,/2 listed files were skipped/);
});

test('Drive import propagates a per-file permission denial',async t=>{
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.pathname==='/drive/v3/files')return json({files:[driveFile('denied_file','Denied')]});
  if(url.pathname==='/drive/v3/files/denied_file')return json({},403);
  throw new Error(`Unexpected request ${url}`);
 }) as typeof fetch;

 await assert.rejects(()=>readSelectedSource('drive',{limit:1,mimeTypes:['application/vnd.google-apps.document']},'private-token'),(error:unknown)=>error instanceof ProviderApiError&&error.status===403);
});

test('Drive import does not mark an all-skipped selection as ready content',async t=>{
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.pathname==='/drive/v3/files')return json({files:[driveFile('pdf_file','PDF')]});
  if(url.pathname==='/drive/v3/files/pdf_file')return json(driveFile('pdf_file','PDF','application/pdf'));
  throw new Error(`Unexpected request ${url}`);
 }) as typeof fetch;

 await assert.rejects(()=>readSelectedSource('drive',{limit:1,mimeTypes:['application/vnd.google-apps.document']},'private-token'),(error:unknown)=>error instanceof ProviderApiError&&error.status===415&&/No readable Drive files/.test(error.message));
});

function json(value:unknown,status=200){return new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});}
