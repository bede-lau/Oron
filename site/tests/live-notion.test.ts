import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertLiveNotionConnection,liveNotionConnectionGuard,readLiveNotionPage,requestedNotionSectionTitle} from '../lib/oron/live-notion.ts';
import {HttpError} from '../lib/oron/auth.ts';
import {ProviderApiError} from '../lib/oron/providers.ts';
import type {Data,RecordItem} from '../lib/oron/store.ts';

const PAGE='282ee538-94e2-8056-97de-e5f26f7e96a1';
const PAGE_COMPACT=PAGE.replaceAll('-','');
const pageSource=(extra:Record<string,unknown>={}):RecordItem=>({
  id:'deep-learning',provider:'notion',pageId:PAGE_COMPACT,title:'Deep Learning',
  status:'ready',accessStatus:'available',revision:4,createdAt:1,updatedAt:1,
  indexTruncated:true,partial:true,documents:[{title:'Deep Learning'}],...extra,
}) as RecordItem;
function pageDocument(options:{partial?:boolean;pageId?:string;title?:string;onRead?:()=>void}={} ){
  const pageId=options.pageId??PAGE;
  return {
    id:`notion:${pageId}`,
    title:options.title??'Deep Learning',
    url:`https://www.notion.so/${pageId.replaceAll('-','')}`,
    content:'Temporal Convolutional Networks\nForecasting\nAction recognition\nPhysical machine health monitoring\nSpeech processing',
    updatedAt:'2026-10-18T11:00:00.000Z',
    metadata:{pageId,partial:options.partial??false},
  };
}
function fixture(options:{source?:RecordItem;onRead?:()=>void;mutateSettings?:()=>Data;document?:ReturnType<typeof pageDocument>;readError?:unknown;sectionTitle?:string}={}){
  const source=options.source??pageSource();
  const currentSettings:Data={notionToken:'sealed-notion-token'};
  const calls:string[]=[];
  const injected={
    getSettings:async()=>options.mutateSettings?.()??currentSettings,
    getSource:async(_owner:string,id:string)=>id===source.id?source:null,
    unsealToken:async(value:string,owner:string)=>{assert.equal(value,'sealed-notion-token');assert.equal(owner,'owner');return 'private-notion-token';},
    createClient:(token:string)=>{
      assert.equal(token,'private-notion-token');
      return {
        readPage:async(id:string)=>{calls.push(id);options.onRead?.();if(options.readError)throw options.readError;return options.document??pageDocument();},
        readPageSection:async(id:string,sectionTitle:string)=>{calls.push(`${id}:${sectionTitle}`);options.onRead?.();if(options.readError)throw options.readError;return {...pageDocument(),content:`${sectionTitle}\nForecasting\nAction recognition\nPhysical machine health monitoring\nSpeech processing`,metadata:{pageId:PAGE,partial:false,sectionTitle:options.sectionTitle??sectionTitle}};},
      };
    },
    now:()=>Date.parse('2026-10-19T10:00:00.000Z'),
  };
  return {source,currentSettings,calls,injected};
}

test('reads the unique explicitly named selected Notion page, never workspace search',async()=>{
  const f=fixture();
  const result=await readLiveNotionPage('owner',{artifactName:'Deep Learning'},[f.source],f.injected);
  assert.equal(result.status,'resolved');
  assert.equal(result.documents.length,1);
  assert.equal(result.documents[0].sourceId,'deep-learning');
  assert.equal(result.documents[0].url,`https://www.notion.so/${PAGE_COMPACT}`);
  assert.equal(result.documents[0].partial,false);
  assert.match(result.documents[0].content,/Speech processing/);
  assert.deepEqual(f.calls,[PAGE_COMPACT]);
  await assertLiveNotionConnection('owner',result,f.injected);
  assert.deepEqual(liveNotionConnectionGuard(result),{field:'notionToken',value:'sealed-notion-token'});
});

test('an official exact page URL selects one authorized identity despite duplicate titles or captures',async()=>{
 const f=fixture();
 const foreign=pageSource({id:'other',pageId:'a'.repeat(32),title:'Deep Learning',updatedAt:0});
 const duplicate=pageSource({id:'older',updatedAt:0});
 const result=await readLiveNotionPage('owner',{artifactName:`https://app.notion.com/p/${PAGE_COMPACT}`},[foreign,duplicate,f.source],f.injected);
 assert.equal(result.status,'resolved');assert.equal(result.documents[0].sourceId,f.source.id);assert.deepEqual(f.calls,[PAGE_COMPACT]);
 await assertLiveNotionConnection('owner',result,f.injected);
 const missing=await readLiveNotionPage('owner',{artifactName:`https://app.notion.com/p/${'b'.repeat(32)}`},[f.source],f.injected);
 assert.equal(missing.status,'missing');assert.equal(f.calls.length,1,'an unselected URL cannot trigger a page read');
});

test('a partial page and an explicit unselected page never become evidence',async()=>{
  const partial=fixture({document:pageDocument({partial:true})});
  assert.equal((await readLiveNotionPage('owner',{sourceIds:['deep-learning']},[partial.source],partial.injected)).status,'unavailable');
  const unselected=fixture();
  assert.equal((await readLiveNotionPage('owner',{artifactName:'Some other page'},[unselected.source],unselected.injected)).status,'missing');
  assert.deepEqual(unselected.calls,[]);
  assert.equal((await readLiveNotionPage('owner',{sourceIds:['foreign-page']},[unselected.source],unselected.injected)).status,'missing');
  assert.deepEqual(unselected.calls,[]);
});

test('reads an exact section from only the selected page and validates its title before returning evidence',async()=>{
  const f=fixture();
  const result=await readLiveNotionPage('owner',{artifactName:'Deep Learning',sectionTitle:'Temporal Convolutional Network'},[f.source],f.injected);
  assert.equal(result.status,'resolved');
  assert.deepEqual(f.calls,[`${PAGE_COMPACT}:Temporal Convolutional Network`]);
  assert.match(result.documents[0].content,/Speech processing/);
  await assertLiveNotionConnection('owner',result,f.injected);

  const bad=fixture({sectionTitle:'Different section'});
  const badResult=await readLiveNotionPage('owner',{artifactName:'Deep Learning',sectionTitle:'Temporal Convolutional Network'},[bad.source],bad.injected);
  assert.equal(badResult.status,'unavailable');
});

test('extracts only the concise title immediately before a section mention',()=>{
  assert.equal(requestedNotionSectionTitle('What four uses does my Temporal Convolutional Network section list?'),'Temporal Convolutional Network');
  assert.equal(requestedNotionSectionTitle('From my Notion page Deep Learning, what four uses does the Temporal Convolutional Network section list?'),'Temporal Convolutional Network');
  assert.equal(requestedNotionSectionTitle('What four use cases are listed in my Temporal Convolutional Network section?'),'Temporal Convolutional Network');
  assert.equal(requestedNotionSectionTitle('Can you check the TCN section?'),'TCN');
  assert.equal(requestedNotionSectionTitle('Show me my Notion page'),null);
});

test('ambiguous title matches fail without reading any page',async()=>{
  const one=pageSource();
  const two=pageSource({id:'another-page',pageId:'11111111222233334444555555555555'});
  const f=fixture();
  assert.equal((await readLiveNotionPage('owner',{artifactName:'Deep Learning'},[one,two],f.injected)).status,'ambiguous');
  assert.deepEqual(f.calls,[]);
});

test('revoked, expired, and visitor-bound sources are skipped before provider access',async()=>{
  for(const source of [
    pageSource({accessStatus:'revoked'}),
    pageSource({expiresAt:'2026-10-01T00:00:00.000Z'}),
    pageSource({connectionMode:'sites'}),
  ]){
    const f=fixture({source});
    assert.equal((await readLiveNotionPage('owner',{sourceIds:[source.id]},[source],f.injected)).status,'missing');
    assert.deepEqual(f.calls,[]);
  }
});

test('source deletion, revision/page change, and credential replacement during a read block the result',async()=>{
  const deleted=fixture({onRead:()=>{deleted.source.status='deleted';}});
  await assert.rejects(readLiveNotionPage('owner',{sourceIds:['deep-learning']},[deleted.source],deleted.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  const changedRevision=fixture({onRead:()=>{changedRevision.source.revision++;}});
  await assert.rejects(readLiveNotionPage('owner',{sourceIds:['deep-learning']},[changedRevision.source],changedRevision.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  const changedPage=fixture({onRead:()=>{changedPage.source.pageId='11111111222233334444555555555555';}});
  await assert.rejects(readLiveNotionPage('owner',{sourceIds:['deep-learning']},[changedPage.source],changedPage.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
  const changedToken=fixture({onRead:()=>{changedToken.currentSettings.notionToken='replaced-secret';}});
  await assert.rejects(readLiveNotionPage('owner',{sourceIds:['deep-learning']},[changedToken.source],changedToken.injected),(error:unknown)=>error instanceof HttpError&&error.status===409);
});

test('provider authorization failures fail closed and diagnostics omit private data',async()=>{
  const f=fixture({readError:new ProviderApiError('Notion','private error detail',403)});
  const events:unknown[][]=[];
  const original=console.info;
  console.info=((...args:unknown[])=>{events.push(args);}) as typeof console.info;
  try{
    await assert.rejects(readLiveNotionPage('owner',{sourceIds:['deep-learning']},[f.source],f.injected),(error:unknown)=>error instanceof HttpError&&error.status===409&&!error.message.includes('private error detail'));
  }finally{console.info=original;}
  assert.deepEqual(events[0],['[oron.live_notion]',{event:'unavailable',phase:'read',reason:'provider_error',status:403,kind:'provider_api_error'}]);
  assert.doesNotMatch(JSON.stringify(events),/private-notion-token|private error detail|Deep Learning|282ee538/);
});
