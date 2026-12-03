import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two Chromium students review independent public watches, pause, resume and stop', {timeout:60_000},async t=>{
 const f=await studentTelegramFixture();t.after(f.close);Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(['student-a','student-b']),SITE_ORIGIN:'https://student-fixture.chatgpt.site'});
 const entry='/private-watch.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{name:'public-watch-fixture',resolveId(id){if(id===entry)return '\0private-watch';},
   load(id){if(id==='\0private-watch')return `import React from 'react';import {createRoot} from 'react-dom/client';
   import Watches from '/app/student-public-watches.tsx';createRoot(document.getElementById('root')).render(React.createElement(Watches,{telegram:true}));`;}}],
  build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(c=>c.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];let loseScheduleAck=false,loseDeleteAck=false,deleteConfirmAttempts=0;
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://student.example.test/',async route=>{
   assert.equal((await f.landing(actor)).props.watches,true);
   await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/watches',async route=>{
   const req=route.request(),r=await f.request(actor,'/api/student-workspace/watches',req.method(),req.postData()?req.postDataJSON():undefined);
   if(req.method()==='POST'&&req.postDataJSON().operation==='confirmDelete')deleteConfirmAttempts++;
   if(loseScheduleAck&&r.ok&&req.method()==='POST'&&req.postDataJSON().operation==='confirmSchedule'){
    loseScheduleAck=false;await route.abort('failed');return;
   }
   if(loseDeleteAck&&r.ok&&req.method()==='POST'&&req.postDataJSON().operation==='confirmDelete'){
    loseDeleteAck=false;await route.abort('failed');return;
   }
   await route.fulfill({status:r.status,contentType:'application/json',body:await r.text()});
  });
  await page.goto('https://student.example.test/');return page;
 }
 const {tickStudentWatches}=await import('../lib/oron/student-public-watch.ts');
 const start=Date.parse('2026-11-25T21:05:00Z');let now=start,revision='Baseline';
 t.mock.method(Date,'now',()=>now);
 await f.link('student-a',101);
 const {youtubePushAtom,youtubePushAtomEntry,youtubePushChallengeRequest,youtubePushSubscribeRequest,youtubePushUploadRequest}=await import('./youtube-websub-fixture.ts');
 const {GET,POST}=await import('../app/api/[...path]/route.ts');
 const youtubeChannel='UC_x5XG1OV2P6uZZ5FSM9Ttw';
 let subscription,tubeSeverity=10,wpPosts=[];
 const blogHome='https://terrytao.wordpress.com/';
 const techCrunchFeed='https://techcrunch.com/feed/',techCrunchStory='https://techcrunch.com/2026/11/26/fixture-campus-search/';
 let techCrunchReads=0,newHeadline=false;
 const variantHome='https://swishbasketball.co.uk/products/nike-fixture',variantUrl=variantHome+'?variant=12345';let price='65.00';
 const priorFetch=globalThis.fetch;
 globalThis.fetch=async(target,init)=>{
  if(String(target)===techCrunchFeed){
   techCrunchReads++;
   const item=newHeadline?`<item><guid>campus-search</guid><title>Campus search launches</title><link>${techCrunchStory}</link><pubDate>${new Date(now-60_000).toUTCString()}</pubDate></item>`:'';
   return new Response(`<rss version="2.0"><channel><title>TechCrunch</title>${item}</channel></rss>`,{headers:{'content-type':'application/rss+xml'}});
  }
  if(String(target)==='https://swishbasketball.co.uk/api/2026-10/graphql.json'){
   return Response.json({data:{localization:{country:{isoCode:'GB'}},node:{__typename:'ProductVariant',id:'gid://shopify/ProductVariant/12345',selectedOptions:[{name:'UK Shoe Size',value:'9'}],availableForSale:true,currentlyNotInStock:false,price:{amount:price,currencyCode:'GBP'},product:{id:'gid://shopify/Product/4321',handle:'nike-fixture',title:'Nike Fixture Basketball Shoe',onlineStoreUrl:variantHome,productType:'Footwear - Mens'}}}},{headers:{date:new Date(now).toUTCString()}});
  }
  if(String(target).startsWith('https://public-api.wordpress.com/rest/v1.1/sites/terrytao.wordpress.com?'))return Response.json({ID:817149,name:"What's new",URL:blogHome});
  if(String(target).startsWith('https://public-api.wordpress.com/rest/v1.1/sites/817149/posts/?'))return Response.json({posts:wpPosts});
  if(String(target)==='https://pubsubhubbub.appspot.com/'){
   assert.equal(init?.method,'POST');
   subscription=youtubePushSubscribeRequest(init.body);
   return new Response(null,{status:202});
  }
  if(String(target).startsWith('https://www.youtube.com/'))throw new Error('A keyless watch must not poll YouTube.');
  if(String(target)==='https://api.tfl.gov.uk/Line/victoria/Status')return Response.json([{id:'victoria',name:'Victoria',modeName:'tube',lineStatuses:[{statusSeverity:tubeSeverity,statusSeverityDescription:tubeSeverity===10?'Good Service':'Minor Delays',validityPeriods:[]}]}],{headers:{date:new Date(now).toUTCString(),age:'0'}});
  if(String(target).startsWith('https://api.telegram.org/'))return priorFetch(target,init);
  if(String(target).endsWith('/robots.txt'))return new Response('User-agent: *\nAllow: /',{headers:{'Content-Type':'text/plain'}});
  return new Response(revision,{headers:{'Content-Type':'text/plain'}});
 };
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 async function watch(page,url,through){
  if(through){await page.getByLabel('Watch through (optional)').fill(through);await page.getByLabel('End date time zone').fill('Europe/London');}
  await page.getByLabel('Public page URL').fill(url);await page.getByRole('button',{name:'Review public page watch'}).click();
  const panel=page.getByRole('region',{name:'Review public page watch'});await panel.getByText(url,{exact:true}).waitFor();
  await panel.getByText(/first successful check/).waitFor();
  if(through)await panel.getByText(/Watch through 2026-11-26 in Europe\/London/).getByText('2026-11-27T00:00:00.000Z').waitFor();
  await panel.getByRole('button',{name:'Confirm watch'}).click();
  const saved=page.getByRole('article',{name:url});await saved.getByText('Awaiting first check').waitFor();return saved;
 }
 const url='https://www.gov.uk/student-finance',other='https://www.gov.scot/publications/';
 await a.getByRole('checkbox',{name:/Alert my verified/}).check();await a.getByLabel('Check frequency').selectOption('1');
 const saved=await watch(a,url);await watch(b,other,'2026-11-26');assert.equal(await b.getByRole('article',{name:url}).count(),0);
 await tickStudentWatches('private-owner',now);now+=3600_000;revision='Quiet change';
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 await saved.getByText(/1 change waiting.*Europe\/London/).waitFor();assert.equal(f.sends.length,0);
 now+=9*3600_000;await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 await saved.getByText(/Delivery attempt.*Europe\/London/).waitFor();await saved.getByText(/Sent · Telegram message/).waitFor();
 assert.equal(await saved.getByText(/Last verified read/).locator('time').getAttribute('datetime'),new Date(now).toISOString());
 assert.equal(await saved.getByText(/Next source check due/).locator('time').getAttribute('datetime'),new Date(now+3600000).toISOString());
 await saved.getByRole('button',{name:'Snooze for 24 hours'}).press('Enter');await saved.getByText(/snoozed ·/).waitFor();
 const watchStatus=a.getByRole('region',{name:'Public page watches'}).getByRole('status');
 await watchStatus.getByText(/Watch snoozed until/).waitFor();
 const watchId=await saved.getAttribute('id');
 await a.waitForFunction(id=>document.activeElement?.id===id,watchId);
 assert.equal(await saved.getByText(/Snooze ends/).locator('time').getAttribute('datetime'),new Date(now+86400000).toISOString());
 assert.equal(await saved.getByText(/Next source check due/).count(),0);
 await b.reload();assert.equal(await b.getByRole('article',{name:url}).count(),0);
 await saved.getByRole('button',{name:'Change watch schedule'}).click();
 const edit=saved.getByRole('form',{name:'Change watch schedule'});
 await edit.getByLabel('New check frequency').selectOption('6');await edit.getByLabel('New end date (optional)').fill('2026-11-28');
 await edit.getByRole('button',{name:'Review schedule change'}).click();await edit.getByText(/Currently every 1 hour/).waitFor();
 await edit.getByText(/Change to every 6 hours.*2026-11-28/).waitFor();
 assert.equal(await edit.getByText('2026-11-29T00:00:00.000Z').count(),1);
 const oldSnooze=await saved.getByText(/Snooze ends/).first().locator('time').getAttribute('datetime');
 loseScheduleAck=true;await edit.getByRole('button',{name:'Confirm schedule change'}).click();await edit.getByRole('alert').waitFor();
 await edit.getByRole('button',{name:'Confirm schedule change'}).click();await saved.getByText(/snoozed · every 6 hours/).waitFor();
 assert.equal(await saved.getByText(/Snooze ends/).locator('time').getAttribute('datetime'),oldSnooze);
 await b.getByRole('button',{name:'Refresh watch status'}).click();assert.equal(await b.getByRole('article',{name:url}).count(),0);
 await saved.getByRole('button',{name:'Pause watch'}).click();await saved.getByText(/paused ·/).waitFor();
 await saved.getByRole('button',{name:'Resume with new baseline'}).click();await saved.getByText('Awaiting new baseline').waitFor();
 await saved.getByRole('button',{name:'Stop watch'}).click();await saved.getByText(/stopped ·/).waitFor();
 await b.reload();await b.getByRole('article',{name:other}).getByText(/active ·/).waitFor();
 await a.getByLabel('Watch source').selectOption('slc-news');
 assert.equal(await a.getByLabel('Public page URL').count(),0);
 await a.getByRole('button',{name:'Review news watch'}).click();
 const review=a.getByRole('region',{name:'Review news watch'});await review.getByText(/three most recently/).waitFor();
 await review.getByRole('button',{name:'Edit watch review'}).click();
 assert.equal(await a.getByRole('link',{name:'Student Loans Company news'}).count(),0);
 await a.getByRole('button',{name:'Review news watch'}).click();await review.getByRole('button',{name:'Confirm watch'}).click();
 const slc=a.getByRole('article',{name:'https://www.gov.uk/government/organisations/student-loans-company'});await slc.getByRole('link',{name:'Student Loans Company news'}).waitFor();
 await b.reload();assert.equal(await b.getByRole('link',{name:'Student Loans Company news'}).count(),0);
 await slc.getByRole('button',{name:'Stop watch'}).click();await slc.getByText(/stopped ·/).waitFor();
 await a.getByLabel('Watch source').selectOption('youtube-uploads');await a.getByLabel('YouTube channel URL or ID').fill(youtubeChannel);
 await a.getByRole('checkbox',{name:/Alert my verified/}).uncheck();await a.getByRole('button',{name:'Review channel watch'}).click();
 const channelReview=a.getByRole('region',{name:'Review channel watch'});await channelReview.getByText(/through YouTube push/).waitFor();
 await channelReview.getByText('https://www.youtube.com/channel/'+youtubeChannel,{exact:true}).waitFor();
 await channelReview.getByRole('button',{name:'Confirm watch'}).click();
 const channel=a.getByRole('article',{name:'https://www.youtube.com/channel/'+youtubeChannel});await channel.getByText('Awaiting first check').waitFor();
 await tickStudentWatches('private-owner',now);
 assert.ok(subscription?.secret);
 const verified=await GET(youtubePushChallengeRequest({...subscription,leaseSeconds:12_000,challenge:'browser-provider-challenge'}));
 assert.equal(await verified.text(),'browser-provider-challenge');
 const result=await f.request('student-a','/api/student-workspace/watches');
 const watched=(await result.json()).watches.find(watch=>watch.url==='https://www.youtube.com/channel/'+youtubeChannel);
 now=watched.nextAt;
 await tickStudentWatches('private-owner',now);
 await a.getByRole('button',{name:'Refresh watch status'}).click();await channel.getByText(/Baseline saved/).waitFor();
 now+=3600_000;const published=new Date(now-60000).toISOString();
 const xml=youtubePushAtom(youtubeChannel,[youtubePushAtomEntry(youtubeChannel,{id:'abcdefgh012',title:'An original upload',published})],now);
 const accepted=await POST(youtubePushUploadRequest({callback:subscription.callback,secret:subscription.secret,xml}));
 assert.equal(accepted.status,204);
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 const upload=channel.getByRole('link',{name:'An original upload'});await upload.waitFor();assert.equal(await upload.getAttribute('href'),'https://www.youtube.com/watch?v=abcdefgh012');
 await channel.getByText('Uploaded '+published.slice(0,16).replace('T',' ')+' UTC',{exact:false}).waitFor();
 await b.reload();assert.equal(await b.getByRole('article',{name:'https://www.youtube.com/channel/'+youtubeChannel}).count(),0);
 await channel.getByRole('button',{name:'Stop watch'}).click();await channel.getByText(/stopped ·/).waitFor();
 await a.getByLabel('Watch source').selectOption('tfl-line');await a.getByLabel('Tube line',{exact:true}).selectOption('victoria');
 await a.getByLabel('Check frequency').selectOption(String(5/60));await a.getByRole('button',{name:'Review Tube watch'}).click();
 const tubeReview=a.getByRole('region',{name:'Review Tube watch'});await tubeReview.getByText('Victoria line status',{exact:true}).waitFor();
 await tubeReview.getByText(/Every 5 minutes.*Workspace only/).waitFor();await tubeReview.getByRole('button',{name:'Confirm watch'}).click();
 const tube=a.getByRole('article',{name:'https://api.tfl.gov.uk/Line/victoria/Status'});await tube.getByText('Awaiting first check').waitFor();
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 const status=tube.getByRole('list',{name:'Last verified Tube line status'});await status.getByRole('link',{name:'Victoria line · Good Service'}).waitFor();
 tubeSeverity=9;now+=300_000;await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 const delay=status.getByRole('link',{name:'Victoria line · Minor Delays'});await delay.waitFor();assert.equal(await delay.getAttribute('href'),'https://tfl.gov.uk/tube-dlr-overground/status/');
 await tube.getByText(/Powered by TfL Open Data/).waitFor();await b.reload();assert.equal(await b.getByRole('article',{name:'https://api.tfl.gov.uk/Line/victoria/Status'}).count(),0);
 await tube.getByRole('button',{name:'Stop watch'}).click();await tube.getByText(/stopped ·/).waitFor();
 await a.getByLabel('Watch source').selectOption('wordpress-posts');await a.getByRole('button',{name:'Review blog watch'}).click();
 const blogReview=a.getByRole('region',{name:'Review blog watch'});await blogReview.getByText('What’s new by Terence Tao',{exact:true}).waitFor();
 await blogReview.getByText(blogHome,{exact:true}).waitFor();await blogReview.getByText(/latest 20/).waitFor();await blogReview.getByRole('button',{name:'Confirm watch'}).click();
 const blog=a.getByRole('article',{name:blogHome});await blog.getByText('Awaiting first check').waitFor();
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();await blog.getByText(/Baseline saved/).waitFor();
 now+=3600_000;wpPosts=[{ID:42,site_ID:817149,title:'Fixture mathematics lecture',URL:blogHome+'lecture',date:new Date(now-60000).toISOString(),status:'publish',type:'post',password:''}];
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 const post=blog.getByRole('list',{name:'Latest verified blog posts'}).getByRole('link',{name:'Fixture mathematics lecture'});await post.waitFor();assert.equal(await post.getAttribute('href'),blogHome+'lecture');
 await b.reload();assert.equal(await b.getByRole('article',{name:blogHome}).count(),0);
 await blog.getByRole('button',{name:'Stop watch'}).click();await blog.getByText(/stopped ·/).waitFor();
 await a.getByLabel('Watch source').selectOption('retail-price');await a.getByLabel('Selected SwiSh variant URL').fill(variantUrl);
 await a.getByLabel('UK shoe size').fill('9');await a.getByLabel('Target item price in GBP').fill('55');await a.getByRole('button',{name:'Review price watch'}).click();
 const priceReview=a.getByRole('region',{name:'Review price watch'});await priceReview.getByText(/at or below £55.00 GBP/).waitFor();
 await priceReview.getByText(variantUrl,{exact:true}).waitFor();await priceReview.getByRole('button',{name:'Confirm watch'}).click();
 const priceCard=a.getByRole('article',{name:variantUrl});await priceCard.getByText('Awaiting first check').waitFor();await tickStudentWatches('private-owner',now);
 await a.getByRole('button',{name:'Refresh watch status'}).click();await priceCard.getByRole('list',{name:'Last verified size and price'}).getByRole('link',{name:/£65.00 GBP in stock/}).waitFor();
 price='54.99';now+=3600_000;await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();await priceCard.getByText(/Price crossed your target/).waitFor();
 assert.equal(await priceCard.getByRole('link',{name:/£54.99 GBP in stock/}).getAttribute('href'),variantUrl);
 await b.reload();assert.equal(await b.getByRole('article',{name:variantUrl}).count(),0);await priceCard.getByRole('button',{name:'Stop watch'}).click();await priceCard.getByText(/stopped ·/).waitFor();
 await a.getByLabel('Watch source').selectOption('techcrunch-news');
 await a.getByLabel('Check frequency').selectOption('1');
 assert.equal(await a.getByLabel('Public page URL').count(),0);
 await a.getByRole('button',{name:'Review TechCrunch news watch'}).click();
 const newsReview=a.getByRole('region',{name:'Review TechCrunch news watch'});
 assert.equal(await newsReview.getByRole('link',{name:techCrunchFeed}).getAttribute('href'),techCrunchFeed);
 await newsReview.getByText(/first successful check/).waitFor();
 await newsReview.getByRole('button',{name:'Confirm watch'}).click();
 const techCrunch=a.getByRole('article',{name:'TechCrunch news'});
 await techCrunch.getByText('Awaiting first check').waitFor();assert.equal(techCrunchReads,0);
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 await techCrunch.getByText('Baseline saved',{exact:true}).waitFor();assert.equal(techCrunchReads,1);
 now+=3600_000;newHeadline=true;await tickStudentWatches('private-owner',now);
 await a.getByRole('button',{name:'Refresh watch status'}).click();
 const headline=techCrunch.getByRole('list',{name:'Latest TechCrunch headlines'}).getByRole('link',{name:'Campus search launches'});
 assert.equal(await headline.getAttribute('href'),techCrunchStory);
 await techCrunch.getByRole('button',{name:'Pause watch'}).click();await techCrunch.getByText(/paused ·/).waitFor();
 await b.reload();assert.equal(await b.getByRole('article',{name:'TechCrunch news'}).count(),0);
 now=Date.parse('2026-11-27T00:00:00Z');await b.getByRole('button',{name:'Refresh watch status'}).click();
 const ended=b.getByRole('article',{name:other});await ended.getByText(/expired ·/).waitFor();await ended.getByText(/Last verified read/).waitFor();
 assert.equal(await ended.getByRole('button').count(),1);await ended.getByRole('button',{name:'Delete watch'}).waitFor();assert.equal(await a.getByRole('article',{name:other}).count(),0);
 const deleteUrl='https://www.gov.uk/education/student-visa';
 await a.getByLabel('Watch source').selectOption('page');
 const deletable=await watch(a,deleteUrl),peerDelete=await watch(b,deleteUrl);
 await deletable.getByRole('button',{name:'Delete watch'}).click();
 const deleteReview=deletable.getByRole('region',{name:'Confirm deletion for '+deleteUrl});
 assert.equal(await deleteReview.getByRole('link',{name:deleteUrl}).getAttribute('href'),deleteUrl);
 await deleteReview.getByText(/Deleting stops future checks/).waitFor();await deleteReview.getByRole('button',{name:'Keep this watch'}).click();
 assert.equal(await deletable.getByRole('button',{name:'Confirm delete watch'}).count(),0);assert.equal(deleteConfirmAttempts,0);
 await deletable.getByRole('button',{name:'Delete watch'}).click();await deletable.getByRole('button',{name:'Pause watch'}).click();await deletable.getByText(/paused ·/).waitFor();
 await deleteReview.getByRole('button',{name:'Confirm delete watch'}).click();await a.getByRole('alert').getByText(/could not confirm deletion.*still saved/i).waitFor();
 await deletable.getByRole('button',{name:'Delete watch'}).click();loseDeleteAck=true;
 const beforeLostAck=deleteConfirmAttempts;await deletable.getByRole('region',{name:'Confirm deletion for '+deleteUrl}).getByRole('button',{name:'Confirm delete watch'}).click();
 await a.getByRole('article',{name:deleteUrl}).waitFor({state:'detached'});assert.equal(deleteConfirmAttempts,beforeLostAck+1);
 await a.reload();assert.equal(await a.getByRole('article',{name:deleteUrl}).count(),0);
 await b.reload();await peerDelete.getByText(/active ·/).waitFor();assert.equal(await b.getByRole('article',{name:deleteUrl}).count(),1);
 await tickStudentWatches('private-owner',now);
 assert.equal(techCrunchReads,2,'the paused publisher watch did not read the source again');
 assert.deepEqual(f.sends.map(s=>s.chatId),['101']);assert.deepEqual(errors,[]);
});
