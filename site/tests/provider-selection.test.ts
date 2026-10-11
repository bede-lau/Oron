import assert from 'node:assert/strict';
import {test} from 'node:test';
import {GoogleClient,NotionClient} from '../lib/oron/providers.ts';
import {GitHubClient} from '../lib/oron/github.ts';
const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
const urlOf=(value:RequestInfo|URL)=>new URL(value instanceof Request?value.url:String(value));

test('Gmail selected labels/search/dates paginate without forcing inbox and report truncation',async()=>{
 let pages=0;const client=new GoogleClient('private',{fetcher:(async input=>{const url=urlOf(input);assert.equal(url.hostname,'gmail.googleapis.com');if(url.pathname.endsWith('/messages')){pages++;assert.equal(url.searchParams.get('q'),'from:person after:2026/01/01 before:2026/03/01');assert.deepEqual(url.searchParams.getAll('labelIds'),['Label_A']);assert.equal(url.searchParams.get('pageToken'),pages===1?null:'next');return json({messages:[{id:`msg${pages}`}],nextPageToken:pages===1?'next':undefined});}return json({payload:{headers:[{name:'Subject',value:`Message ${pages}`}],mimeType:'text/plain',body:{data:btoa('private body')}},internalDate:'1'});}) as typeof fetch});
 const documents=await client.listGmail('from:person',25,{labelIds:['Label_A'],after:'2026-01-01',before:'2026-03-01'});assert.equal(pages,2);assert.equal(documents.length,2);assert.equal(documents[0].metadata.partial,false);
 const limited=new GoogleClient('private',{maxPages:1,fetcher:(async input=>urlOf(input).pathname.endsWith('/messages')?json({messages:[{id:'m'}],nextPageToken:'more'}):json({payload:{headers:[]}})) as typeof fetch});assert.equal((await limited.listGmail('',1,{labelIds:[]}))[0].metadata.partial,true);
});

test('Drive folder and type selection follows page tokens and imports direct text safely',async()=>{
 let lists=0;const client=new GoogleClient('private',{fetcher:(async (input,init)=>{const url=urlOf(input);assert.equal(url.hostname,'www.googleapis.com');assert.equal(init?.redirect,'manual');if(url.pathname==='/drive/v3/files'){lists++;assert.match(url.searchParams.get('q')??'',/'folder_123' in parents/);assert.match(url.searchParams.get('q')??'',/mimeType = 'text\/plain'/);return json({files:[{id:`file_${lists}`,name:'Notes',mimeType:'text/plain'}],nextPageToken:lists===1?'next':undefined});}if(url.searchParams.get('alt')==='media')return new Response('Notes contents',{headers:{'content-type':'text/plain'}});return json({id:'file_1',name:'Notes',mimeType:'text/plain',webViewLink:'https://evil.example/notes'});}) as typeof fetch});
 const files=await client.listDrive(30,{folderId:'folder_123',mimeTypes:['text/plain']});assert.equal(lists,2);assert.equal(files.length,2);assert.equal(files[0].metadata.partial,false);const doc=await client.readDrive('file_1');assert.equal(doc.content,'Notes contents');assert.equal(doc.url,'https://drive.google.com/open?id=file_1');
});

test('Notion traverses nested child pagination and discloses bounded omitted branches',async()=>{
 const root='12345678-1234-5678-1234-567812345678',child='22345678-1234-5678-1234-567812345678';let calls=0;
 const fetcher=(async input=>{const url=urlOf(input);calls++;if(url.pathname.includes('/pages/'))return json({title:'Root'});if(url.pathname.includes(child))return json({results:[{type:'paragraph',paragraph:{rich_text:[{plain_text:'Nested evidence'}]}}]});return json({results:[{id:child,type:'toggle',has_children:true,toggle:{rich_text:[{plain_text:'Parent evidence'}]}}]});}) as typeof fetch;
 const complete=await new NotionClient('private',{fetcher}).readPage(root);assert.equal(complete.content,'Parent evidence\nNested evidence');assert.equal(complete.metadata.partial,false);assert.equal(calls,3);
 const bounded=await new NotionClient('private',{fetcher,maxPages:1}).readPage(root);assert.equal(bounded.metadata.partial,true);assert.equal(bounded.content,'Parent evidence');
});

test('GitHub issue pagination and default-branch search stay repository scoped',async()=>{
 let pages=0;const client=new GitHubClient({token:'private',fetcher:(async input=>{const url=urlOf(input);assert.equal(url.hostname,'api.github.com');if(url.pathname==='/search/code'){assert.match(url.searchParams.get('q')??'',/repo:owner\/repo$/);return json({total_count:2,items:[{path:'a.ts',text_matches:[{fragment:'fragment'}]}],incomplete_results:true});}pages++;return json(Array.from({length:pages===1?20:1},(_,index)=>({number:pages*100+index,title:'Issue',body:'Evidence'})));}) as typeof fetch});
 const docs=await client.listIssues('owner/repo',30);assert.equal(pages,2);assert.equal(docs.length,21);assert.equal(docs[0].metadata.partial,false);const search=await client.searchInRepository('owner/repo','word',1);assert.equal(search[0].metadata.defaultBranchOnly,true);assert.equal(search[0].metadata.partial,true);
});

test('Calendar expands recurring events and excludes cancellations with explicit range',async()=>{
 const client=new GoogleClient('private',{fetcher:(async input=>{const url=urlOf(input);assert.equal(url.pathname,'/calendar/v3/calendars/primary/events');assert.equal(url.searchParams.get('singleEvents'),'true');assert.equal(url.searchParams.get('timeMin'),'2026-10-11T00:00:00Z');return json({items:[{id:'e1',summary:'Meeting',start:{dateTime:'2026-10-11T12:00:00Z'},end:{dateTime:'2026-10-11T13:00:00Z'},htmlLink:'https://calendar.google.com/event?eid=1'},{id:'e2',status:'cancelled'}]});}) as typeof fetch});
 const events=await client.listCalendarEvents({timeMin:'2026-10-11T00:00:00Z',timeMax:'2026-10-12T00:00:00Z'});assert.equal(events.length,1);assert.equal(events[0].metadata.start,'2026-10-11T12:00:00Z');
});
