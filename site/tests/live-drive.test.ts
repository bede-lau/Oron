import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertLiveDriveConnection, requestedDriveName, searchLiveDrive} from '../lib/oron/live-drive.ts';
import {GoogleClient, ProviderApiError} from '../lib/oron/providers.ts';
import {HttpError} from '../lib/oron/auth.ts';
import type {Data, RecordItem} from '../lib/oron/store.ts';

const scope = 'https://www.googleapis.com/auth/drive.readonly';
const modified = '2026-09-26T12:00:00.000Z';
const anchor = (extra: Record<string, unknown> = {}):RecordItem => ({
  id:'source-1',provider:'drive',status:'ready',accessStatus:'available',revision:4,docSyncToken:'sync-4',createdAt:1,updatedAt:1,
  selection:{limit:10,folderId:'folder_123',mimeTypes:['application/vnd.google-apps.document']},
  ...extra,
}) as RecordItem;
const settings = ():Data => ({googleScopes:[scope],googleConnectionId:'connection-1',googleRefreshToken:'sealed',googleClientId:'client-1'});
function deps(options: {onSearch?:()=>void;onRead?:()=>void;mutateSettings?:()=>Data;partial?:boolean;hits?:string[];title?:string;accessOnly?:boolean;noCredentials?:boolean} = {}) {
  const source = anchor();
  const currentSettings:Data = settings();
  if(options.noCredentials){delete currentSettings.googleRefreshToken;delete currentSettings.googleAccessToken;}
  if(options.accessOnly){delete currentSettings.googleRefreshToken;currentSettings.googleAccessToken='sealed-access-1';}
  const calls:{selection?:unknown;name?:string}[] = [];
  let tokenCalls=0;
  const client = {
    async searchDriveByName(name:string, selection:unknown) {
      calls.push({name,selection}); options.onSearch?.();
      return {partial:options.partial??false,documents:(options.hits??['file_123']).map(id=>({
        id:'drive:'+id,title:options.title??'Chrono-Organism',url:'https://drive.google.com/open?id='+id,content:'',updatedAt:modified,
        metadata:{fileId:id,mimeType:'application/vnd.google-apps.document',partial:false},
      }))};
    },
    async readDrive(id:string) {
      options.onRead?.();
      return {id:'drive:'+id,title:options.title??'Chrono-Organism',url:'https://drive.google.com/open?id='+id,content:'Spatial Warping inputs',updatedAt:modified,metadata:{fileId:id,mimeType:'application/vnd.google-apps.document',truncated:false}};
    },
  };
  return {
    source,currentSettings,calls,get tokenCalls(){return tokenCalls;},
    injected:{
      getToken:async()=>{tokenCalls++;return 'private-token';},
      getSettings:async()=>options.mutateSettings?.()??currentSettings,
      getSource:async(_owner:string,id:string)=>id===source.id?source:null,
      keyGet:async()=>null,
      createClient:()=>client,
      now:()=>Date.parse('2026-10-19T10:00:00.000Z'),
      clientId:()=> 'client-1',
    },
  };
}

test('named lookup is parsed only from a bounded explicit Drive citation question',()=>{
  assert.equal(requestedDriveName('In Chrono-Organism’s daisy-chain pipeline, which engine handles Spatial Warping, and what inputs does it take? Under 35 words; cite exact Drive document.'),'Chrono-Organism');
  assert.equal(requestedDriveName('From my Drive file “Chrono-Organism”, which engine handles Spatial Warping? Under 35 words.'),'Chrono-Organism');
  for(const question of [
    'What is in Chrono-Organism?',
    'In Chrono-Organism’s pipeline, email the report? cite exact Drive document.',
    'In Chrono-Organism’s pipeline, what does it do? cite exact Notion document.',
    'From my Drive file https://evil.example/doc, what is inside?',
    'In Chrono-Organism’s pipeline, what is it? What inputs? cite exact Drive document.',
  ]) assert.equal(requestedDriveName(question),null,question);
});

test('lookup searches the anchored folder and selected type, then reads the unique canonical Drive file',async()=>{
  const fixture=deps();
  const result=await searchLiveDrive('owner','Chrono-Organism',[fixture.source as never],fixture.injected);
  assert.equal(result.status,'resolved');
  assert.equal(result.documents.length,1);
  assert.equal(result.documents[0].url,'https://drive.google.com/open?id=file_123');
  assert.equal(result.documents[0].sourceId,'source-1');
  assert.deepEqual(fixture.calls[0],{
    name:'Chrono-Organism',
    selection:{folderId:'folder_123',mimeTypes:['application/vnd.google-apps.document']},
  });
  await assertLiveDriveConnection('owner',result,fixture.injected);
});

test('a stale loaded selection cannot widen or redirect a named lookup',async()=>{
  const fixture=deps();
  const stale=anchor({selection:{limit:10,folderId:'folder_other',mimeTypes:['application/vnd.google-apps.document']}});
  await assert.rejects(searchLiveDrive('owner','Chrono-Organism',[stale],fixture.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  assert.equal(fixture.calls.length,0);
  const unscoped=anchor();delete unscoped.selection;
  await assert.rejects(searchLiveDrive('owner','Chrono-Organism',[unscoped],fixture.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  assert.equal(fixture.calls.length,0);
  const legacy=anchor();delete legacy.revision;delete legacy.docSyncToken;delete legacy.selection;
  await assert.rejects(searchLiveDrive('owner','Chrono-Organism',[legacy],fixture.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  assert.equal(fixture.calls.length,0);
});

test('partial provider enumeration and multiple canonical file IDs cannot resolve',async()=>{
  const partial=deps({partial:true});
  const diagnostics:unknown[][]=[];
  const original=console.info;
  console.info=((...args:unknown[])=>{diagnostics.push(args);}) as typeof console.info;
  let partialResult;
  try { partialResult=await searchLiveDrive('owner','Chrono-Organism',[partial.source as never],partial.injected); }
  finally { console.info=original; }
  assert.equal(partialResult?.status,'unavailable');
  assert.deepEqual(diagnostics[0],['[oron.live_drive]',{event:'unavailable',phase:'search',reason:'partial_listing'}]);
  assert.doesNotMatch(JSON.stringify(diagnostics),/private-token|Chrono|folder_123|file_123|https:|Spatial Warping/);
  const ambiguous=deps({hits:['file_123','file_456']});
  assert.equal((await searchLiveDrive('owner','Chrono-Organism',[ambiguous.source as never],ambiguous.injected)).status,'ambiguous');
});

test('a short explicit alias resolves to a unique longer Drive title and preserves its canonical URL',async()=>{
  const fixture=deps({title:'PRD - Chrono-Organism (Moth Hack 2026)'});
  const result=await searchLiveDrive('owner','Chrono-Organism',[fixture.source as never],fixture.injected);
  assert.equal(result.status,'resolved');
  assert.equal(result.documents[0].title,'PRD - Chrono-Organism (Moth Hack 2026)');
  assert.equal(result.documents[0].url,'https://drive.google.com/open?id=file_123');
});

test('provider query is escaped, bounded to one page, and keeps folder/type restrictions',async()=>{
  let requestUrl:URL|undefined;
  const client=new GoogleClient('private-token',{fetcher:(async input=>{
    requestUrl=new URL(input instanceof Request?input.url:String(input));
    return Response.json({files:[{id:'file_123',name:"O'Reilly \\\\ Plan",mimeType:'text/plain',modifiedTime:modified}],nextPageToken:'more'});
  }) as typeof fetch});
  const result=await client.searchDriveByName("O'Reilly \\\\ Plan",{folderId:'folder_123',mimeTypes:['text/plain']});
  assert.equal(requestUrl?.hostname,'www.googleapis.com');
  assert.ok((requestUrl?.searchParams.get('q')??'').includes("fullText contains '\"O\\'Reilly"));
  assert.ok((requestUrl?.searchParams.get('q')??'').includes("\\\\\\\\ Plan"));
  assert.ok((requestUrl?.searchParams.get('q')??'').includes("'folder_123' in parents"));
  assert.ok((requestUrl?.searchParams.get('q')??'').includes("mimeType = 'text/plain'"));
  assert.equal(requestUrl?.searchParams.get('pageSize'),'5');
  assert.equal(result.partial,true);
  await assert.rejects(client.searchDriveByName('name\ntrashed = false'),TypeError);
  await assert.rejects(client.searchDriveByName('name " OR trashed = true'),TypeError);
});

test('Drive search calls an injected fetcher without the GoogleClient receiver',async()=>{
  let called=false;
  const fetcher=function(this:unknown,_input:RequestInfo|URL,_init?:RequestInit):Promise<Response>{
    void _input;void _init;
    assert.equal(this,undefined);
    called=true;
    return Promise.resolve(Response.json({files:[]}));
  };
  const client=new GoogleClient('private-token',{fetcher:fetcher as typeof fetch});
  const result=await client.searchDriveByName('Chrono-Organism',{mimeTypes:['application/vnd.google-apps.document']});
  assert.equal(called,true);
  assert.equal(result.partial,false);
});

test('a revoked or expired selected source is skipped before any provider request',async()=>{
  const revoked=deps();revoked.source.accessStatus='revoked';
  assert.equal((await searchLiveDrive('owner','Chrono-Organism',[revoked.source as never],revoked.injected)).status,'skipped');
  assert.equal(revoked.calls.length,0);
  const expired=deps();expired.source.expiresAt='2026-10-01T00:00:00.000Z';
  assert.equal((await searchLiveDrive('owner','Chrono-Organism',[expired.source as never],expired.injected)).status,'skipped');
  assert.equal(expired.calls.length,0);
});

test('saved Drive captures remain usable when no Google credentials are configured',async()=>{
  const fixture=deps({noCredentials:true});
  const result=await searchLiveDrive('owner','Chrono-Organism',[fixture.source],fixture.injected);
  assert.equal(result.status,'skipped');
  assert.equal(fixture.calls.length,0);
  assert.equal(fixture.tokenCalls,0);
});

test('deletion, expiry, revision changes, and changed OAuth connection during read fail closed',async()=>{
  const revokedDuringRead=deps({onRead:()=>{revokedDuringRead.source.accessStatus='revoked';}});
  await assert.rejects(searchLiveDrive('owner','Chrono-Organism',[revokedDuringRead.source as never],revokedDuringRead.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  const duringRead=deps({onRead:()=>{duringRead.source.revision++;}});
  await assert.rejects(searchLiveDrive('owner','Chrono-Organism',[duringRead.source as never],duringRead.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  const changedConnection=deps({onRead:()=>{changedConnection.currentSettings.googleConnectionId='connection-2';}});
  await assert.rejects(searchLiveDrive('owner','Chrono-Organism',[changedConnection.source as never],changedConnection.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  const replacedAccess=deps({accessOnly:true,onRead:()=>{replacedAccess.currentSettings.googleAccessToken='sealed-access-2';}});
  await assert.rejects(searchLiveDrive('owner','Chrono-Organism',[replacedAccess.source as never],replacedAccess.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  const deleted=deps({onRead:()=>{deleted.source.status='deleted';}});
  await assert.rejects(searchLiveDrive('owner','Chrono-Organism',[deleted.source as never],deleted.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
});

test('provider authentication and deletion failures do not become document evidence',async()=>{
  const fixture=deps();
  fixture.injected.createClient=()=>({
    searchDriveByName:async()=>{throw new ProviderApiError('Google','private provider detail',403);},
    readDrive:async()=>{throw new Error('not reached');},
  });
  const diagnostics:unknown[][]=[];
  const original=console.info;
  console.info=((...args:unknown[])=>{diagnostics.push(args);}) as typeof console.info;
  try {
    await assert.rejects(searchLiveDrive('owner','Chrono-Organism',[fixture.source as never],fixture.injected),(error:unknown)=>error instanceof HttpError&&error.status===409&&!error.message.includes('private provider detail'));
  } finally { console.info=original; }
  assert.deepEqual(diagnostics[0],['[oron.live_drive]',{event:'unavailable',phase:'search',reason:'provider_error',status:403,kind:'provider_api_error'}]);
  assert.doesNotMatch(JSON.stringify(diagnostics),/private-token|private provider detail|Chrono|folder_123|https:/);
});

test('provider network diagnostics use safe enums and omit the raw fetch error',async()=>{
  const fixture=deps();
  fixture.injected.createClient=(() => new GoogleClient('private-token',{fetcher:(async()=>{
    throw new TypeError('Illegal invocation: private sentinel');
  }) as typeof fetch})) as unknown as typeof fixture.injected.createClient;
  const diagnostics:unknown[][]=[];
  const original=console.info;
  console.info=((...args:unknown[])=>{diagnostics.push(args);}) as typeof console.info;
  let result;
  try { result=await searchLiveDrive('owner','Chrono-Organism',[fixture.source],fixture.injected); }
  finally { console.info=original; }
  assert.equal(result?.status,'unavailable');
  assert.deepEqual(diagnostics[0],['[oron.live_drive]',{
    event:'unavailable',phase:'search',reason:'provider_error',status:0,kind:'provider_api_error',code:'illegal_invocation',
  }]);
  assert.doesNotMatch(JSON.stringify(diagnostics),/private-token|private sentinel|Chrono|folder_123|https:/);
});

for (const mode of ['list','search','export'] as const) test('Drive fixture fetcher stays detached for ' + mode, async ()=>{
 const requests:URL[]=[],boundReceivers:boolean[]=[];
 const fetcher=async function(this:unknown,input:RequestInfo|URL){
  boundReceivers.push(this !== undefined);
  const url=new URL(String(input));requests.push(url);
  if(url.pathname.endsWith('/export'))return new Response('Fixture document body',{headers:{'content-type':'text/plain'}});
  if(url.pathname.endsWith('/file_123'))return Response.json({id:'file_123',name:'Fixture document',mimeType:'application/vnd.google-apps.document',modifiedTime:modified});
  return Response.json({files:[]});
 };
 const client=new GoogleClient('synthetic',{fetcher:fetcher as typeof fetch});
 if(mode==='list')assert.deepEqual(await client.listDrive(),[]);
 if(mode==='search')assert.deepEqual((await client.searchDriveByName('Fixture document')).documents,[]);
 if(mode==='export')assert.match((await client.readDrive('file_123')).content,/Fixture document body/);
 assert.equal(requests.length,mode==='export'?2:1);
 assert.ok(requests.every(url=>url.hostname==='www.googleapis.com'));
 assert.ok(boundReceivers.every(bound=>!bound),'a native fetcher must be invoked detached for each provider call');
});
