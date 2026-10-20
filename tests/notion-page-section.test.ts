import assert from 'node:assert/strict';
import {test} from 'node:test';
import {NotionClient} from '../lib/oron/providers.ts';

const PAGE='282ee538-94e2-8056-97de-e5f26f7e96a1';
const TOGGLE='11111111-2222-3333-4444-555555555555';
const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
const urlOf=(value:RequestInfo|URL)=>new URL(value instanceof Request?value.url:String(value));

function heading(id:string,text:string,level:1|2|3|4,options:{children?:boolean;toggleable?:boolean}={}){
 const type=`heading_${level}`;
 return {object:'block',id,type,has_children:options.children??false,[type]:{
  rich_text:[{plain_text:text}],...(options.toggleable?{is_toggleable:true}:{}),
 }};
}
function textBlock(type:'paragraph'|'bulleted_list_item'|'image'|'unsupported',text=''){
 if(type==='image'||type==='unsupported')return {object:'block',type,has_children:false,[type]:{}};
 return {object:'block',type,has_children:false,[type]:{rich_text:[{plain_text:text}]}};
}
function client(options:{
  rootPages?:Array<{results:unknown[];has_more?:boolean;next_cursor?:string|null}>;
  children?:Record<string,Array<{results:unknown[];has_more?:boolean;next_cursor?:string|null}>>;
  maxPages?:number;
  maxContentChars?:number;
}={}){
 const rootPages=options.rootPages??[{results:[heading(TOGGLE,'Temporal Convolutional Network',2,{children:true,toggleable:true})],has_more:false}];
 const children=options.children??{[TOGGLE]:[{results:[
  textBlock('bulleted_list_item','Forecasting'),
  textBlock('bulleted_list_item','Action recognition'),
  textBlock('bulleted_list_item','Physical machine health monitoring'),
  textBlock('bulleted_list_item','Speech processing'),
 ],has_more:false}]};
 const calls:string[]=[];
 const fetcher=(async(input:RequestInfo|URL)=>{
  const url=urlOf(input);calls.push(url.href);
  if(url.pathname===`/v1/pages/${PAGE}`)return json({object:'page',id:PAGE,title:'Deep Learning',last_edited_time:'2026-10-18T11:00:00.000Z'});
  const match=/^\/v1\/blocks\/([^/]+)\/children$/.exec(url.pathname);
  if(!match)throw new Error(`Unexpected Notion request: ${url.pathname}`);
  const parent=match[1];
  const pages=parent===PAGE?rootPages:children[parent];
  if(!pages)throw new Error(`Unexpected block parent: ${parent}`);
  const cursor=url.searchParams.get('start_cursor');
  const pageIndex=cursor?Number(cursor.replace('cursor-','')):0;
  const page=pages[pageIndex];
  if(!page)throw new Error(`Unexpected cursor: ${cursor}`);
  return json(page);
 }) as typeof fetch;
 return {client:new NotionClient('private',{fetcher,maxPages:options.maxPages,maxContentChars:options.maxContentChars}),calls};
}

test('a selected toggle section resolves its four facts despite unrelated media on the page',async()=>{
 const f=client({rootPages:[{results:[
  textBlock('image'),
  heading(TOGGLE,'Temporal Convolutional Network',2,{children:true,toggleable:true}),
 ],has_more:false}]});
 const page=await f.client.readPageSection(PAGE,'Temporal Convolutional Network');
 assert.equal(page.metadata.partial,false);
 assert.equal(page.title,'Deep Learning');
 assert.equal(page.url,`https://www.notion.so/${PAGE.replaceAll('-','')}`);
 for(const fact of ['Forecasting','Action recognition','Physical machine health monitoring','Speech processing'])assert.ok(page.content.includes(fact),`missing ${fact}`);
 assert.equal(f.calls.length,3,'page metadata, page children, and selected toggle children only');
});

test('unsupported or incomplete content inside the selected section remains marked partial',async t=>{
 await t.test('unsupported block',async()=>{
  const f=client({children:{[TOGGLE]:[{results:[textBlock('bulleted_list_item','Forecasting'),textBlock('unsupported')],has_more:false}]}});
  const page=await f.client.readPageSection(PAGE,'Temporal Convolutional Network');
  assert.equal(page.metadata.partial,true);
 });
 await t.test('missing continuation cursor',async()=>{
  const f=client({children:{[TOGGLE]:[{results:[textBlock('bulleted_list_item','Forecasting')],has_more:true}]}});
  const page=await f.client.readPageSection(PAGE,'Temporal Convolutional Network');
  assert.equal(page.metadata.partial,true);
 });
});

test('an ordinary heading captures sibling blocks through the next same-or-higher heading',async()=>{
 const f=client({rootPages:[{results:[
  heading('11111111-2222-3333-4444-555555555551','Temporal Convolutional Network',2),
  textBlock('paragraph','Forecasting'),
  heading('11111111-2222-3333-4444-555555555552','Details',3),
  textBlock('bulleted_list_item','Action recognition'),
  heading('11111111-2222-3333-4444-555555555553','Next section',2),
  textBlock('paragraph','Must not appear'),
 ],has_more:false}]});
 const page=await f.client.readPageSection(PAGE,'Temporal Convolutional Network');
 assert.equal(page.metadata.partial,false);
 assert.match(page.content,/Forecasting/);
 assert.match(page.content,/Details/);
 assert.match(page.content,/Action recognition/);
 assert.doesNotMatch(page.content,/Next section|Must not appear/);
});

test('duplicate exact section headings fail closed',async()=>{
 const f=client({rootPages:[{results:[
  heading('11111111-2222-3333-4444-555555555551','Temporal Convolutional Network',2,{children:true,toggleable:true}),
  heading('11111111-2222-3333-4444-555555555552','Temporal Convolutional Network',2,{children:true,toggleable:true}),
 ],has_more:false}]});
 await assert.rejects(f.client.readPageSection(PAGE,'Temporal Convolutional Network'));
 assert.equal(f.calls.length,2,'ambiguity is detected before reading either section body');
});

test('pagination and request-cap failures mark the selected section partial',async t=>{
 await t.test('section sibling pagination resolves across cursors',async()=>{
  const f=client({rootPages:[
   {results:[heading('11111111-2222-3333-4444-555555555551','Temporal Convolutional Network',2)],has_more:true,next_cursor:'cursor-1'},
   {results:[textBlock('paragraph','Forecasting'),heading('11111111-2222-3333-4444-555555555552','Next section',2)],has_more:false},
  ]});
  const page=await f.client.readPageSection(PAGE,'Temporal Convolutional Network');
  assert.equal(page.metadata.partial,false);
  assert.match(page.content,/Forecasting/);
  assert.doesNotMatch(page.content,/Next section/);
 });
 await t.test('request cap',async()=>{
  const f=client({maxPages:1,rootPages:[{results:[heading(TOGGLE,'Temporal Convolutional Network',2,{children:true,toggleable:true})],has_more:false}]});
  const page=await f.client.readPageSection(PAGE,'Temporal Convolutional Network');
  assert.equal(page.metadata.partial,true);
 });
});
