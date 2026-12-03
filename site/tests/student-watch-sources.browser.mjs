import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import react from '@vitejs/plugin-react';
import {build} from 'vite';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('signed students choose and explicitly review exact pages and recurring public topics', {timeout:60_000},async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(['student-a','student-b']),OPENAI_API_KEY:'fixture-openai-key'});
 await f.link('student-a',101);
 const entry='/student-watch-sources.browser.js',searchPath='/api/student-workspace/watch-sources',watchPath='/api/student-workspace/watches';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-watch-sources-browser',resolveId(id){if(id===entry)return '\0student-watch-sources-browser';},
  load(id){if(id==='\0student-watch-sources-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Watches from '/app/student-public-watches.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Watches,{telegram:true}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],searchRequests=[],watchRequests=[];let delayedResolve,delayedStartedResolve;
 const delayedStarted=new Promise(resolve=>{delayedStartedResolve=resolve;});
 const watchableUrl='https://www.gov.uk/free-pop-up-market',openOnlyUrl='https://news.bbc.co.uk/community-pop-ups';
 const videoUrl='https://www.youtube.com/watch?v=abcdefghijk',videoChannelUrl='https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw';
 const videoProof={url:videoUrl,channelUrl:videoChannelUrl,channelName:'Synthetic Science Channel',title:'Synthetic public video',checkedAt:Date.parse('2026-12-03T08:00:00Z')};
 const transport=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=String(input);
  if(url==='https://api.openai.com/v1/responses'){
   const payload=JSON.parse(init.body),query=payload.input;
   if(query==='old pop-up topic'){
    delayedStartedResolve();return await new Promise(resolve=>{delayedResolve=()=>resolve(Response.json({id:'late',status:'completed',output:[{type:'web_search_call',action:{sources:[{url:watchableUrl}] }},{type:'message',content:[{type:'output_text',text:'Stale pop-up lead',annotations:[{type:'url_citation',url:watchableUrl,title:'Stale pop-up lead',start_index:0,end_index:18}]}]}]}));});
   }
   const topicResult=query==='free pop-ups this weekend';
   const sources=topicResult?[{url:watchableUrl},{url:openOnlyUrl}]:[{url:'https://www.gov.scot/publications/'}];
   const text=topicResult?'Free pop-up market this weekend. Community source listing.':'Independent Scottish student listings.';
   const annotations=topicResult?[
    {type:'url_citation',url:watchableUrl,title:'Free pop-up market',start_index:0,end_index:33},
    {type:'url_citation',url:openOnlyUrl,title:'Community source listing',start_index:34,end_index:text.length},
   ]:[{type:'url_citation',url:sources[0].url,title:'Scottish listings',start_index:0,end_index:text.length}];
   return Response.json({id:'synthetic-search',status:'completed',output:[{type:'web_search_call',action:{sources}},{type:'message',content:[{type:'output_text',text,annotations}]}]});
  }
  return transport(input,init);
 };
 t.after(()=>{globalThis.fetch=transport;});
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://student.example.test/',async route=>{
   const {branch,props}=await f.landing(actor);assert.equal(branch,'StudentShell');
   await route.fulfill({contentType:'text/html',body:`<!doctype html><body data-props='${JSON.stringify(props)}'><div id="root"></div><script type="module" src="${entry}"></script></body>`});
  });
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{
   const req=route.request(),url=new URL(req.url()).pathname,body=req.postData()?req.postDataJSON():undefined;
   if(url===searchPath){searchRequests.push({actor,body});}
   if(url===watchPath&&body?.operation==='review')watchRequests.push({actor,body});
   const videoWatchReview=url===watchPath&&body?.operation==='review'&&body.source==='youtube-uploads'&&body.url===videoUrl;
   const routedBody=videoWatchReview?{...body,url:videoChannelUrl}:body;
   const response=await f.request(actor,url,req.method(),routedBody);
   let responseBody=await response.text();
   if(videoWatchReview&&response.status===200){const data=JSON.parse(responseBody);data.youtubeVideo=videoProof;responseBody=JSON.stringify(data);}
   if(url===watchPath&&req.method()==='GET'&&response.status===200){
    const data=JSON.parse(responseBody);
    for(const watch of data.watches??[])if(watch.source==='govuk-apprenticeships')watch.news=[{kind:'Posted',id:'govuk-apprenticeship-story',url:'https://www.gov.uk/government/news/apprenticeship-guidance',title:'New apprenticeship guidance announced',published:Date.parse('2026-11-30T00:00:00Z'),publisher:'govuk'}];
    responseBody=JSON.stringify(data);
   }
   await route.fulfill({status:response.status,contentType:'application/json',body:responseBody});
  });
  await page.goto('https://student.example.test/');await page.getByRole('heading',{name:'Public page watches'}).waitFor();
  return page;
 }
 async function saved(actor){return (await (await f.request(actor,watchPath)).json()).watches;}
 async function reviewAndConfirm(page,url){
  await page.getByLabel('Public page URL').fill(url);await page.getByRole('button',{name:'Review public page watch'}).click();
  const review=page.getByRole('region',{name:'Review public page watch'});await review.getByText(url,{exact:true}).waitFor();
  return review;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const searchRegion=a.getByRole('region',{name:'Find public sources'});
 await searchRegion.getByText('Your topic goes to the public search provider. Check dates, location and entry details on the linked page before you add a watch.').waitFor();
 await searchRegion.getByLabel('Topic to search').fill('old pop-up topic');await searchRegion.getByRole('button',{name:'Search public sources'}).click();await delayedStarted;
 await searchRegion.getByLabel('Topic to search').fill('free pop-ups this weekend');
 delayedResolve();await a.waitForTimeout(50);assert.equal(await searchRegion.getByText('Stale pop-up lead').count(),0);
 await searchRegion.getByRole('button',{name:'Search public sources'}).click();
 const results=searchRegion.getByRole('region',{name:'Public source search results'});
 await results.getByRole('link',{name:'Free pop-up market'}).waitFor();await results.getByRole('link',{name:'Community source listing'}).waitFor();
 assert.equal(await results.getByRole('button',{name:'Use this page'}).count(),1);await results.getByText('Open-only result').waitFor();
 assert.deepEqual(searchRequests.map(item=>item.body),[
  {query:'old pop-up topic',consent:'search-public'},
  {query:'free pop-ups this weekend',consent:'search-public'},
 ]);
 const manual=await reviewAndConfirm(a,'https://www.gov.scot/publications/');
 assert.equal(await saved('student-a').then(rows=>rows.length),0);
 assert.equal(await results.getByRole('button',{name:'Use this page'}).isDisabled(),true);
 assert.equal(await manual.getByText('https://www.gov.scot/publications/',{exact:true}).count(),1);
 await manual.getByRole('button',{name:'Edit watch review'}).click();
 await a.getByLabel('Watch source').selectOption('tfl-line');await a.getByLabel('Tube line',{exact:true}).selectOption('victoria');
 await a.getByLabel('Check frequency').selectOption(String(5/60));await a.getByRole('checkbox',{name:/Alert my verified private Telegram/}).check();
 await results.getByRole('button',{name:'Use this page'}).click();
 await a.getByLabel('Public page URL').waitFor();assert.equal(await a.getByLabel('Public page URL').inputValue(),watchableUrl);
 assert.equal(await a.getByLabel('Public page URL').evaluate(node=>document.activeElement===node),true);
 assert.equal(await a.getByLabel('Check frequency').inputValue(),'1');assert.equal(await a.getByRole('checkbox',{name:/Alert my verified private Telegram/}).isChecked(),false);
 assert.equal(await saved('student-a').then(rows=>rows.length),0);
 const finalReview=await reviewAndConfirm(a,watchableUrl);
 await finalReview.getByText(/Every 1 hour · Workspace only/).waitFor();assert.equal(await saved('student-a').then(rows=>rows.length),0);
 await finalReview.getByRole('button',{name:'Confirm watch'}).click();
 await a.getByRole('article',{name:watchableUrl}).getByText('Awaiting first check').waitFor();
 assert.equal((await saved('student-a')).length,1);assert.equal((await saved('student-a'))[0].url,watchableUrl);
 assert.deepEqual(searchRequests.map(item=>item.actor),['student-a','student-a']);
 await b.getByLabel('Topic to search').fill('glasgow community listings');await b.getByRole('button',{name:'Search public sources'}).click();
 const bResults=b.getByRole('region',{name:'Public source search results'});await bResults.getByRole('link',{name:'Scottish listings'}).waitFor();
 assert.equal(await bResults.getByRole('link',{name:'Free pop-up market'}).count(),0);assert.equal(await b.getByRole('article',{name:watchableUrl}).count(),0);
 assert.equal(await saved('student-b').then(rows=>rows.length),0);assert.deepEqual(searchRequests.map(item=>item.actor),['student-a','student-a','student-b']);
 const topic='free pop-ups in London';
 assert.equal(await a.getByRole('option',{name:'Public topic',exact:true}).count(),0);
 env.STUDENT_TOPIC_WATCHES_ENABLED='true';
 await a.getByRole('button',{name:'Refresh watch status'}).click();
 await a.getByRole('option',{name:'Public topic',exact:true}).waitFor({state:'attached',timeout:3000});
 await results.getByRole('button',{name:'Watch this topic'}).click();
 assert.equal(await a.getByLabel('Watch source').inputValue(),'public-topic');
 assert.equal(await a.getByLabel('Public topic to monitor').inputValue(),'free pop-ups this weekend');
 await a.getByLabel('Public topic to monitor').fill(topic);
 await a.getByLabel('Check frequency').selectOption('6');
 const delivery=a.getByRole('checkbox',{name:/Alert my verified private Telegram/});
 await delivery.waitFor();assert.equal(await delivery.isChecked(),false);await delivery.check();
 await a.getByRole('button',{name:'Review topic watch'}).click();
 const topicReview=a.getByRole('region',{name:'Review topic watch'});
 await topicReview.getByText(topic,{exact:true}).waitFor();
 await topicReview.getByText(/Every 6 hours · Your verified private chat ending in 101/).waitFor();
 assert.equal((await saved('student-a')).length,1);
 await topicReview.getByRole('button',{name:'Confirm watch'}).click();
 const topicCard=a.getByRole('article',{name:topic,exact:true});
 await topicCard.getByText(/Private Telegram alerts/).waitFor();
 assert.equal(await delivery.isChecked(),false,'The next topic starts without Telegram consent');
 assert.equal(await topicCard.getByRole('button',{name:'Check source now'}).count(),0);
 assert.equal((await saved('student-a')).find(row=>row.source==='public-topic').query,topic);
 await a.getByLabel('Watch source').selectOption('govuk-apprenticeships');
 await a.getByLabel('Check frequency').selectOption('6');
 const govukAlert=a.getByRole('checkbox',{name:/Alert my verified private Telegram/});await govukAlert.check();
 await a.getByRole('button',{name:'Review GOV.UK apprenticeship news watch'}).click();
 const govukReview=a.getByRole('region',{name:'Review GOV.UK apprenticeship news watch'});
 await govukReview.getByRole('link',{name:'Open Government Licence v3.0'}).waitFor();
 assert.equal(await govukReview.getByRole('link',{name:'Open the official GOV.UK feed'}).getAttribute('href'),'https://www.gov.uk/search/news-and-communications.atom?topic=aaeb7f58-d410-4c42-8775-05b0bdeceeea');
 assert.match(await govukReview.innerText(),/GOV\.UK apprenticeship news/);
 assert.equal(watchRequests.at(-1).body.source,'govuk-apprenticeships');assert.equal(watchRequests.at(-1).body.hours,6);assert.equal(watchRequests.at(-1).body.telegram,true);
 await govukReview.getByRole('button',{name:'Confirm watch'}).click();
 const govukCard=a.getByRole('article',{name:'GOV.UK apprenticeship news'});
 await govukCard.getByRole('link',{name:'New apprenticeship guidance announced'}).waitFor();
 await govukCard.getByText('Feed date 30 Nov 2026', {exact:false}).waitFor();
 await govukCard.getByRole('link',{name:'Open Government Licence v3.0'}).waitFor();
 const savedGovuk=(await saved('student-a')).find(row=>row.source==='govuk-apprenticeships');assert.ok(savedGovuk);assert.equal(savedGovuk.telegram,true);
 assert.equal(await a.getByLabel('Watch source').inputValue(),'govuk-apprenticeships');
 await a.getByRole('button',{name:'Refresh watch status'}).click();
 assert.equal(await a.getByRole('option',{name:'GOV.UK apprenticeship news',exact:true}).count(),1);
 await b.getByRole('button',{name:'Refresh watch status'}).click();
 await b.getByRole('option',{name:'Public topic',exact:true}).waitFor({state:'attached'});
 assert.equal(await b.getByRole('article',{name:topic,exact:true}).count(),0);
 assert.deepEqual(await saved('student-b'),[]);
 assert.equal(searchRequests.length,3,'Topic review and save do not search');
 await a.getByLabel('Watch source').selectOption('youtube-uploads');
 const youtubeInput=a.getByLabel('YouTube channel URL or ID');await youtubeInput.fill(videoUrl);
 await a.getByText(/future public uploads from that channel, not edits to the video/i).waitFor();
 const beforeYoutube=(await saved('student-a')).filter(row=>row.source==='youtube-uploads');assert.equal(beforeYoutube.length,0);
 await a.getByRole('button',{name:'Review channel watch'}).click();
 const youtubeReview=a.getByRole('region',{name:'Review channel watch'});
 const originalVideo=youtubeReview.getByRole('link',{name:'Synthetic public video'}),verifiedChannel=youtubeReview.getByRole('link',{name:'Synthetic Science Channel'});
 await originalVideo.waitFor();await verifiedChannel.waitFor();
 assert.equal(await originalVideo.getAttribute('href'),videoUrl);assert.equal(await verifiedChannel.getAttribute('href'),videoChannelUrl);
 await youtubeReview.getByText(/future public uploads from this channel/i).waitFor();await youtubeReview.getByText(/changes to the selected video are outside this watch/i).waitFor();
 assert.equal(await youtubeReview.locator('iframe,video').count(),0,'video link is not auto-embedded or played');
 assert.equal((await saved('student-a')).filter(row=>row.source==='youtube-uploads').length,0,'review does not create the watch');
 assert.equal(watchRequests.at(-1).body.url,videoUrl,'review request preserves the pasted video link');
 await youtubeReview.getByRole('button',{name:'Confirm watch'}).click();
 await a.getByRole('article',{name:videoChannelUrl}).waitFor();
 const savedYoutube=(await saved('student-a')).filter(row=>row.source==='youtube-uploads');assert.equal(savedYoutube.length,1);
 assert.equal(savedYoutube[0].url,videoChannelUrl,'saved monitor uses the verified channel URL');
 assert.deepEqual(errors,[]);
});
