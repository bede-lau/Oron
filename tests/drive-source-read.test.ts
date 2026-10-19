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

test('Drive import reads at most four files concurrently and keeps listing order',async t=>{
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 const ids=Array.from({length:9},(_,index)=>`file_${index+1}`);let active=0;let peak=0;
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.pathname==='/drive/v3/files')return json({files:ids.map(id=>driveFile(id,id))});
  const match=url.pathname.match(/^\/drive\/v3\/files\/(file_\d+)(\/export)?$/);
  if(match){
   const [,id,isExport]=match;
   if(isExport)return new Response(id,{headers:{'content-type':'text/plain'}});
   active++;peak=Math.max(peak,active);
   await new Promise(resolve=>setTimeout(resolve,id==='file_1'?30:5));
   active--;
   return json(driveFile(id,id));
  }
  throw new Error(`Unexpected request ${url}`);
 }) as typeof fetch;

 const result=await readSelectedSource('drive',{limit:ids.length,mimeTypes:['application/vnd.google-apps.document']},'private-token');
 assert.equal(peak,4);
 assert.deepEqual(result.documents.map(document=>document.metadata.fileId),ids);
});

test('a fatal Drive read stops before starting the next file batch',async t=>{
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 const ids=['file_1','file_2','file_3','file_4','file_5'];const metadataReads:string[]=[];
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.pathname==='/drive/v3/files')return json({files:ids.map(id=>driveFile(id,id))});
  const match=url.pathname.match(/^\/drive\/v3\/files\/(file_\d+)(\/export)?$/);
  if(match){
   const [,id,isExport]=match;
   if(isExport)return new Response(id,{headers:{'content-type':'text/plain'}});
   metadataReads.push(id);
   if(id==='file_2')return json({},403);
   return json(driveFile(id,id));
  }
  throw new Error(`Unexpected request ${url}`);
 }) as typeof fetch;

 await assert.rejects(()=>readSelectedSource('drive',{limit:ids.length,mimeTypes:['application/vnd.google-apps.document']},'private-token'),(error:unknown)=>error instanceof ProviderApiError&&error.status===403);
 assert.deepEqual(metadataReads.sort(),ids.slice(0,4).sort());
});

test('Drive refresh prioritizes a token revocation over another fatal read in the same wave',async t=>{
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 const ids=['file_1','file_2','file_3','file_4','file_5'];
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.pathname==='/drive/v3/files')return json({files:ids.map(id=>driveFile(id,id))});
  const match=url.pathname.match(/^\/drive\/v3\/files\/(file_\d+)(\/export)?$/);
  if(match){
   const [,id,isExport]=match;
   if(isExport)return new Response(id,{headers:{'content-type':'text/plain'}});
   if(id==='file_1')return json({},500);
   if(id==='file_2')return json({},401);
   return json(driveFile(id,id));
  }
  throw new Error(`Unexpected request ${url}`);
 }) as typeof fetch;

 await assert.rejects(()=>readSelectedSource('drive',{limit:ids.length,mimeTypes:['application/vnd.google-apps.document']},'private-token'),(error:unknown)=>error instanceof ProviderApiError&&error.status===401);
});

test('Drive refresh prioritizes a permission denial over quota 403 in the same wave',async t=>{
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 const ids=['file_1','file_2'];
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.pathname==='/drive/v3/files')return json({files:ids.map(id=>driveFile(id,id))});
  const match=url.pathname.match(/^\/drive\/v3\/files\/(file_\d+)(\/export)?$/);
  if(match){
   const [,id,isExport]=match;
   if(isExport)return new Response(id,{headers:{'content-type':'text/plain'}});
   if(id==='file_1')return json({error:{errors:[{reason:'rateLimitExceeded'}]}},403);
   if(id==='file_2')return json({},403);
   return json(driveFile(id,id));
  }
  throw new Error(`Unexpected request ${url}`);
 }) as typeof fetch;

 await assert.rejects(()=>readSelectedSource('drive',{limit:ids.length,mimeTypes:['application/vnd.google-apps.document']},'private-token'),(error:unknown)=>error instanceof ProviderApiError&&error.status===403&&/denied access/i.test(error.message));
});

function json(value:unknown,status=200){return new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});}
