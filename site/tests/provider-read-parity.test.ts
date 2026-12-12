import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import test from 'node:test';
import ts from 'typescript';
import * as current from '../lib/oron/providers.ts';

// Standard CI checks pinned fingerprints and can run from a shallow checkout.
async function pinnedProviders(){
 const revision='97606b4a5fed3f3e49e5f4bf46c3de93db711010';
 const location=new URL('../lib/oron/providers.ts',import.meta.url);
 const source=execFileSync('git',['show',revision+':site/lib/oron/providers.ts'],{cwd:new URL('../',import.meta.url),encoding:'utf8'})
  .replace(/from ['"](\.\/[^'"]+)['"]/g,(_,path)=>'from '+JSON.stringify(new URL(path+'.ts',location).href));
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64')) as typeof current;
}
const pinned=process.env.ORON_COMPARE_PROVIDER_PIN==='1'?await pinnedProviders():null;
// Fingerprints cover the returned value or typed error and ordered synthetic requests.
const pinnedFingerprints:Record<string,string>={
  "Drive list keeps folder/type filters and detects repeated cursor": "ad61e71cd5db8b0e470cd229eeaad59d25fcf53c6a84eb9570149ab90372c461",
  "Drive name query escapes punctuation and uses one partial page": "eeb1ba26f44bc1206feea8cd3008ea50cce2aba412c2db7fa4c7e13c9186200b",
  "Drive selection rejects unsupported MIME before any request": "6ea8d782245ee687ccdacdb53c82e5402580ecc72da3757f0af91c0c80d59db4",
  "Drive exact name rejects normalized quote before any request": "6b8311b1af2b86826279f746afff92586bf3774f53b55652505b2bf6f15461d0",
  "Drive Docs import keeps exact export query and plaintext projection": "a287da9834b1e1af16231e9c697d7d33cb67940ece4c6f61e5b89eead6f464c1",
  "Drive media import keeps accepted JSON media": "ad6fb20a29a2166e6005fba4dfaf95e92484cf3e8a472f34b1c5fa40355d459b",
  "Drive general import rejects binary": "c21eef89c3e3359e13f8a61481959a807d8649367b1ebaadbfc18257508c518f",
  "Drive commitment uses only the exact plaintext export": "a9e24e35e762e0179b984b0fa2c29cf8a13d65fd8ab012c44bc47a0240e15eda",
  "Drive commitment refuses JSON outside its narrow content rules": "22858131c499ec7888eee4fe45984e0292189334a73baac4627091c36fb75b68",
  "Drive commitment rejects unsupported type before any request": "ff43a6b91ebe9f48e7d1734059dd7ca6b10cc98ffaf3e19bfb38c85d37358fcd",
  "Gmail default retains inbox filter": "4c25f093edd051af818f04cebb3427171487918208e5af577ba582a00ced83fd",
  "Gmail selected spam/trash scope and date filters preserve bounded pagination": "3675c7b159ff17283be2d7a96e246fb143600f10f69ac3dc14411ce7291222de",
  "Gmail Calendar search keeps calendar parts, allows default search scope only": "56235d9ae47a6cec821caf7ef5a1979977518b9c4167c9dd5cabe27982178d5c",
  "Gmail Calendar incomplete empty search has its typed failure": "c8d34981361976225348cd44044d9e507eb6d045c7d2a2be4fc7f3a6e4427adc",
  "Gmail exact inline read does not fetch attachment or thread": "d904fbd084c40a7a7f54dda93b6ed178bc4ea6f635081bc1e99bc2da987c3188",
  "Gmail exact inline wrong ID fails closed": "bd5be720c9dfe547c2a333f9e374fe9b9d4cb49319c5582e40b1944a677335ad",
  "Gmail message import enforces exact requested ID": "9010123e375490066123d295b0658025c028cdc95f399e33be555d0ad08d6f6f",
  "Notion breadth-first page reads root continuation before nested content": "b12f6a7f66616302b224a8b6236dd42681ad787323b88f4c093a9ab8080e6fcf",
  "Notion drains siblings and their continuations before the next depth": "afa5c88d664a499a5e88215f9af8922a449139cfc689c8f1439a8ad90eea0099",
  "Notion request cap discloses queued continuation and descendant": "ec991d5ec282596742f26fe71ba6ce229b1ee9e3f44c1565db5515e3de9d823f",
  "Notion depth cap skips grandchild but keeps sibling and cursor": "1e77abbdd93d22f026cc73f0783768cb4e93dd22f67341483026519709ade515",
  "Notion text cap stops before fetching queued children": "f00c0b3c3369a8e9915b87287e1f96d69f93588dee91210e902cfc7336074eb9",
  "Notion selected section reads exact outline and descendant": "b3492d959058719dcdaf751f2f675670a0e1a5f968dd1ce839203dac4196cdf0",
  "Notion commitment rejects paginated root and does not follow cursors": "432aa7176ad61fc1bc502750e97f209e170e21f1fca69005f6a9e431d1c4a4e4",
  "Notion commitment filters unrelated parent and non-text blocks": "061f60ea5d3fbe1120c8463026be8e0645e681ab322291d3e7e7db1785bfc9dd",
  "Notion exact outline fails closed on malformed root blocks": "666ac65a2204f5cf65ef66f561fcbcf4211d8d5b5eb524f7e4af5493a7c9a03f",
  "Notion descendant malformed block list remains partial": "b44263b0cb95e33ddbd70f3ce3de0b07a941a70449029eccbffd85701a5d1ba2",
  "Notion transport retains rate limit metadata and no redirect": "11a4c9235d4ad75353a7c5fd9dfa35df3ef4b970fb0f3011f483dd6b4763d0ad",
};

function canonical(value:unknown):unknown{
 if(value===undefined)return ['undefined'];
 if(Array.isArray(value))return ['array',value.map(canonical)];
 if(value!==null&&typeof value==='object')return ['object',Object.entries(value)
  .sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,child])=>[key,canonical(child)])];
 return ['primitive',value];
}
function fingerprint(value:unknown){
 return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

type Handler=(url:URL,request:RequestInit)=>Response;
type Run=(google:current.GoogleClient,notion:current.NotionClient)=>Promise<unknown>;
type Case={name:string;run:Run;fetch:Handler;calls:number;error?:string;options?:current.ProviderClientOptions};
const page='12345678-1234-5678-1234-567812345678',child='22345678-1234-5678-1234-567812345678';
const docs='application/vnd.google-apps.document',text='text/plain';
const selected={folderId:'fixture-folder',mimeTypes:[docs,text]};
const file={id:'fixture-file',name:'  Selected   document ',mimeType:docs,webViewLink:'https://docs.google.com/document/d/fixture-file/edit',modifiedTime:'2026-12-08T18:00:00Z',description:' Filename description. ',size:'14'};
const other={id:'fixture-plain',name:null,mimeType:text,webViewLink:'https://outside.test/file'};
const mime=(value:string)=>Buffer.from(value).toString('base64url');
const message=(id:string)=>({id,threadId:'fixture-thread',internalDate:'1796745600000',labelIds:['INBOX'],snippet:'Fixture preview',payload:{headers:[{name:'Subject',value:'Example event'}],parts:[
 {mimeType:'text/plain',body:{data:mime('Synthetic message text')}},
 {mimeType:'text/calendar',body:{data:mime('BEGIN:VCALENDAR\r\nEND:VCALENDAR')}},
]}});
function driveList(url:URL){
 if(url.searchParams.get('pageToken')==='page-2')return Response.json({files:[other],nextPageToken:'page-2'});
 return Response.json({files:[file,{id:'bad'},null],nextPageToken:'page-2'});
}
const driveText=(mimeType:string,contentType:string):Handler=>(url)=>{
 if(url.searchParams.has('fields'))return Response.json({...file,mimeType});
 return new Response('Synthetic document text',{headers:{'content-type':contentType}});
};
const block=(kind:string,value:string,extra={})=>({object:'block',type:kind,[kind]:{rich_text:[{plain_text:value}]},...extra});
const notionPage={object:'page',id:page,last_edited_time:'2026-12-05T12:00:00Z',properties:{Name:{type:'title',title:[{plain_text:'Planning'}]}}};
const notionBlocks:Handler=url=>{
 if(url.pathname==='/v1/pages/'+page)return Response.json(notionPage);
 if(url.pathname==='/v1/blocks/'+child+'/children')return Response.json({results:[block('paragraph','Nested section text')],has_more:false});
 assert.equal(url.pathname,'/v1/blocks/'+page+'/children');
 if(url.searchParams.has('start_cursor'))return Response.json({results:[block('heading_2','Appendix'),block('paragraph','Unrelated text')],has_more:false});
 return Response.json({results:[block('toggle','Planning details',{has_children:true,id:child}),block('paragraph','Intro')],has_more:true,next_cursor:'continue'});
};
const sibling='32345678-1234-5678-1234-567812345678',grandchild='42345678-1234-5678-1234-567812345678';
const notionQueue:Handler=url=>{
 if(url.pathname==='/v1/pages/'+page)return Response.json(notionPage);
 const id=url.pathname.split('/')[3];
 if(id===page)return Response.json({results:[
  block('toggle','First branch',{has_children:true,id:child}),
  block('toggle','Sibling branch',{has_children:true,id:sibling}),
 ],has_more:false});
 if(id===child&&!url.searchParams.has('start_cursor'))return Response.json({
  results:[block('toggle','First branch descendant',{has_children:true,id:grandchild})],has_more:true,next_cursor:'branch-page-2',
 });
 const contents:Record<string,string>={[sibling]:'Sibling text',[child]:'First branch continuation',[grandchild]:'Grandchild text'};
 assert.ok(contents[id]);
 return Response.json({results:[block('paragraph',contents[id])],has_more:false});
};
const cases:Case[]=[
 {name:'Drive list keeps folder/type filters and detects repeated cursor',run:g=>g.listDrive(20,selected),fetch:driveList,calls:2},
 {name:'Drive name query escapes punctuation and uses one partial page',run:g=>g.searchDriveByName("O'Brien \\ notes",selected),fetch:driveList,calls:1},
 {name:'Drive selection rejects unsupported MIME before any request',run:g=>g.listDrive(20,{mimeTypes:['application/pdf']}),fetch:driveList,calls:0,error:'TypeError'},
 {name:'Drive exact name rejects normalized quote before any request',run:g=>g.searchDriveByName('report ＂ aside'),fetch:driveList,calls:0,error:'TypeError'},
 {name:'Drive Docs import keeps exact export query and plaintext projection',run:g=>g.readDrive(file.id),fetch:driveText(docs,text),calls:2},
 {name:'Drive media import keeps accepted JSON media',run:g=>g.readDrive(file.id),fetch:driveText('application/json','application/json'),calls:2},
 {name:'Drive general import rejects binary',run:g=>g.readDrive(file.id),fetch:driveText(text,'image/png'),calls:2,error:'ProviderApiError'},
 {name:'Drive commitment uses only the exact plaintext export',run:g=>g.readDriveCommitmentText(file.id,docs),fetch:driveText(docs,text),calls:1},
 {name:'Drive commitment refuses JSON outside its narrow content rules',run:g=>g.readDriveCommitmentText(file.id,text),fetch:driveText(text,'application/json'),calls:1},
 {name:'Drive commitment rejects unsupported type before any request',run:g=>g.readDriveCommitmentText(file.id,'application/json'),fetch:driveText(text,'application/json'),calls:0},
 {name:'Gmail default retains inbox filter',run:g=>g.listGmail(),fetch:url=>url.pathname.endsWith('/messages')?Response.json({messages:[{id:'one'}]}):Response.json(message('one')),calls:2},
 {name:'Gmail selected spam/trash scope and date filters preserve bounded pagination',run:g=>g.listGmail(' in:trash meeting ',5,{labelIds:['projects','personal'],after:'2026-12-01',before:'2026-12-10'}),fetch:url=>{
  if(!url.pathname.endsWith('/messages'))return Response.json(message(url.pathname.split('/').pop()!));
  return Response.json(url.searchParams.has('pageToken')?{messages:[{id:'two'}],incompleteSearch:true}:{messages:[{id:'one'},null,{id:'bad!'}],nextPageToken:'next'});
 },calls:4},
 {name:'Gmail Calendar search keeps calendar parts, allows default search scope only',run:g=>g.listGmailWithCalendarParts('in:trash invitation'),fetch:url=>url.pathname.endsWith('/messages')?Response.json({messages:[{id:'one'}]}):Response.json(message('one')),calls:2},
 {name:'Gmail Calendar incomplete empty search has its typed failure',run:g=>g.listGmailWithCalendarParts('invitation',1),fetch:()=>Response.json({messages:[{id:'bad!'}],nextPageToken:'next'}),calls:1,error:'GoogleIncompleteSearchError'},
 {name:'Gmail exact inline read does not fetch attachment or thread',run:g=>g.readGmailInlineMessage('one'),fetch:()=>Response.json(message('one')),calls:1},
 {name:'Gmail exact inline wrong ID fails closed',run:g=>g.readGmailInlineMessage('one'),fetch:()=>Response.json(message('other')),calls:1,error:'ProviderApiError'},
 {name:'Gmail message import enforces exact requested ID',run:g=>g.readGmailMessages(['one']),fetch:()=>Response.json(message('other')),calls:1,error:'ProviderApiError'},
 {name:'Notion breadth-first page reads root continuation before nested content',run:(_,n)=>n.readPage(page),fetch:notionBlocks,calls:4},
 {name:'Notion drains siblings and their continuations before the next depth',run:(_,n)=>n.readPage(page),fetch:notionQueue,calls:6},
 {name:'Notion request cap discloses queued continuation and descendant',run:(_,n)=>n.readPage(page),fetch:notionQueue,calls:4,options:{maxPages:3}},
 {name:'Notion depth cap skips grandchild but keeps sibling and cursor',run:(_,n)=>n.readPage(page),fetch:notionQueue,calls:5,options:{maxDepth:1}},
 {name:'Notion text cap stops before fetching queued children',run:(_,n)=>n.readPage(page),fetch:notionQueue,calls:2,options:{maxContentChars:10}},
 {name:'Notion selected section reads exact outline and descendant',run:(_,n)=>n.readPageSection(page,'Planning details'),fetch:notionBlocks,calls:4},
 {name:'Notion commitment rejects paginated root and does not follow cursors',run:(_,n)=>n.readNotionCommitmentText(page),fetch:notionBlocks,calls:1},
 {name:'Notion commitment filters unrelated parent and non-text blocks',run:(_,n)=>n.readNotionCommitmentText(page),fetch:()=>Response.json({has_more:false,results:[
   block('paragraph','Retain this',{parent:{type:'page_id',page_id:page}}),
   block('paragraph','Skip this',{parent:{type:'page_id',page_id:child}}),
   block('image','Skip image'),
 ]}),calls:1},
 {name:'Notion exact outline fails closed on malformed root blocks',run:(_,n)=>n.readPageSection(page,'Planning details'),fetch:url=>url.pathname.startsWith('/v1/pages')?Response.json(notionPage):Response.json({results:null,has_more:false}),calls:2,error:'ProviderApiError'},
 {name:'Notion descendant malformed block list remains partial',run:(_,n)=>n.readPageSection(page,'Planning details'),fetch:(url,init)=>url.pathname.includes(child)?Response.json({results:null}):notionBlocks(url,init),calls:4},
 {name:'Notion transport retains rate limit metadata and no redirect',run:(_,n)=>n.readPage(page),fetch:()=>new Response(null,{status:429,headers:{'retry-after':'12'}}),calls:1,error:'ProviderApiError'},
];

async function observe(mod:typeof current,scenario:Case){
 const requests:unknown[]=[];
 const fetcher:typeof fetch=async(input,init={})=>{
  const url=new URL(String(input));
  assert.ok(['https://gmail.googleapis.com','https://www.googleapis.com','https://api.notion.com'].includes(url.origin));
  requests.push({url:url.href,method:init.method,headers:[...new Headers(init.headers)],body:init.body,redirect:init.redirect,signal:init.signal instanceof AbortSignal});
  return scenario.fetch(url,init);
 };
 let outcome:unknown;
 try {
  const options={...scenario.options,fetcher};
  outcome=await scenario.run(new mod.GoogleClient('synthetic-google-token',options),new mod.NotionClient('synthetic-notion-token',options));
  assert.equal(scenario.error,undefined);
 } catch(error) {
  assert.ok(error instanceof Error);
  assert.equal(error.name,scenario.error);
  outcome={name:error.name,message:error.message,...Object.fromEntries(Object.entries(error))};
 }
 assert.equal(requests.length,scenario.calls);
 return {outcome,requests};
}

for(const scenario of cases)test(scenario.name,async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-10T05:00:00Z')});
 const actual=await observe(current,scenario);
 if(pinned){
  const expected=await observe(pinned,scenario);
  assert.deepEqual(actual,expected);
  assert.equal(fingerprint(expected),pinnedFingerprints[scenario.name]);
 }
 assert.equal(fingerprint(actual),pinnedFingerprints[scenario.name]);
});
