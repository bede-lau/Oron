// Run with node --experimental-loader ./tests/node-loader.mjs --test tests/student-publication-cursor-parity.mjs
// Copy this same fixture to a pinned source archive and compare the PUBLICATION_CURSOR lines.
import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const {observeStudentFeed,studentFeedLabel,studentFeedUrl}=await import('../lib/oron/student-watch-feeds.ts');
const {tickStudentWatches}=await import('../lib/oron/student-public-watch.ts');
const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
const {unseal}=await import('../lib/oron/store.ts');
const a='student-a',b='student-b',owner='private-owner';
const endpoint='/api/student-workspace/watches',prefs='/api/student-workspace/notification-preferences';
const wordPressBlog='https://terrytao.wordpress.com/',channel='UC_x5XG1OV2P6uZZ5FSM9Ttw';
const techStory='https://techcrunch.com/2026/11/25/fixture-student-cursor/';
const googleStory='https://news.google.com/rss/articles/CBMiRml4dHVyZVN0dWRlbnRTdG9yeQ';
const govStory='https://www.gov.uk/government/news/fixture-cursor-announcement';
const storyFor={gov:govStory,tech:techStory,google:googleStory,wp:wordPressBlog+'2026/11/25/fixture-cursor/'};
const asSite={gov:'govuk-apprenticeships',tech:'techcrunch-news',google:'google-news',wp:'wordpress-posts',youtube:'youtube-uploads'};
const url=id=>studentFeedUrl(asSite[id],id==='google'?'campus jazz':id==='youtube'?channel:undefined);

function feed(rows,name){
 const entries=rows.map(({id,title,link,at})=>name==='gov'
  ?`<entry><id>tag:www.gov.uk,2005:${new URL(link).pathname}</id><title>${title}</title><updated>${new Date(at).toISOString()}</updated><link rel="alternate" href="${link}"/><summary>Fixture one</summary></entry>`
  :`<item><guid isPermaLink="false">${id}</guid><title>${title}</title><link>${link}</link><pubDate>${new Date(at).toUTCString()}</pubDate>${name==='google'?'<source url="https://fixture-music.example.test/">Fixture Music Desk</source>':''}</item>`);
 return name==='gov'?new Response(`<feed xmlns="http://www.w3.org/2005/Atom"><id>fixture-feed</id><title>News and communications</title><updated>${new Date(rows[0].at).toISOString()}</updated><link rel="self" href="${url('gov')}"/>${entries.join('')}</feed>`,{headers:{'content-type':'application/atom+xml'}})
  :new Response(`<rss version="2.0"><channel><title>${name==='tech'?'TechCrunch':'Google News'}</title>${entries.join('')}</channel></rss>`,{headers:{'content-type':'application/rss+xml'}});
}

test('student publication readers retain cursor and scheduled delivery behavior',async t=>{
 const fixture=await studentTelegramFixture();
 t.after(fixture.close);
 let now=Date.UTC(2026,10,25,12),nonce=0,malformed=false,mode='tech',rows=[];
 t.mock.method(Date,'now',()=>now);
 t.mock.method(crypto,'randomUUID',()=>('00000000-0000-4000-8000-'+String(++nonce).padStart(12,'0')));
 Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify([a,b]),YOUTUBE_DATA_API_KEY:'fixture-only-youtube',SITE_ORIGIN:'https://student-fixture.chatgpt.site'});
 await fixture.link(a,101);
 const access=await studentWorkspace(a);
 assert.equal(access.mode,'student');
 const grant=access.grant;
 const previousFetch=globalThis.fetch,observed=[],transport=[];
 t.mock.method(globalThis,'fetch',async(input,options)=>{
  const address=String(input);
  if(address.startsWith('https://api.telegram.org/'))return previousFetch(input,options);
  transport.push([mode,address,options?.method??'GET',options?.redirect??null]);
  if(address==='https://www.gov.uk/robots.txt')return new Response('User-agent: *\nAllow: /');
  if(address===url(mode))return malformed?new Response('<malformed>',{headers:{'content-type':mode==='gov'?'application/atom+xml':'application/rss+xml'}}):feed(rows,mode);
  if(address.startsWith('https://public-api.wordpress.com/rest/v1.1/sites/terrytao.wordpress.com?'))
   return Response.json({ID:817149,name:'Fixture blog',URL:wordPressBlog});
  if(address.startsWith('https://public-api.wordpress.com/rest/v1.1/sites/817149/posts/'))
   return Response.json(malformed?{posts:{}}:{posts:rows.map(row=>({ID:Number(row.id),site_ID:817149,title:row.title,date:new Date(row.at).toISOString(),URL:row.link,status:'publish',type:'post',password:'',excerpt:''})),found:300});
  if(address.startsWith('https://www.googleapis.com/youtube/v3/channels?')){
   assert.equal(new Headers(options?.headers).get('X-Goog-Api-Key'),'fixture-only-youtube');
   return Response.json({items:[{id:channel,contentDetails:{relatedPlaylists:{uploads:'UUFixture'}}}]});
  }
  if(address.startsWith('https://www.googleapis.com/youtube/v3/playlistItems?'))
   return Response.json(malformed?{items:{}}:{nextPageToken:'fixture-unread-next-page',items:rows.map(row=>({snippet:{title:row.title,channelId:channel,videoOwnerChannelId:channel,resourceId:{kind:'youtube#video',videoId:row.id}},contentDetails:{videoId:row.id,videoPublishedAt:new Date(row.at).toISOString()},status:{privacyStatus:'public'}}))});
  throw new Error('Unexpected provider origin in synthetic fixture: '+address);
 });
 let oldBaseline;
 const legacyHistory=Array.from({length:200},(_,index)=>'old-id-'+index);
 for(const name of Object.keys(asSite)){
  mode=name;
  const item=(label,id,link,delta)=>({title:label,id,link,at:now+delta});
  const baseTitle='Earlier verified headline',freshTitle='New verified headline',futureTitle='Future verified headline';
  function sample(){
   const earlier=mode==='google'?'https://news.google.com/rss/articles/CBMiRml4dHVyZUVhcmxpZXJTdG9yeQ':(storyFor[name]||'')+'-earlier';
   const future=mode==='google'?'https://news.google.com/rss/articles/CBMiRml4dHVyZUZ1dHVyZVN0b3J5':(storyFor[name]||'')+'-future';
   return [
    item(baseTitle,mode==='youtube'?'videoOld001':1,earlier,-120_000),
    item(freshTitle,mode==='youtube'?'videoNew001':2,storyFor[name],-1_000),
    item(futureTitle,mode==='youtube'?'videoFut001':3,future,60_000),
   ];
  }
  async function source(label,raw,expectedChanges){
   const result=await observeStudentFeed(grant,asSite[name],url(name),raw,now);
   assert.equal(result.changes.length,expectedChanges,mode+' '+label+' '+JSON.stringify(result));
   const state=JSON.parse(result.baseline);
   assert.ok(state.seen.length<=200);
   observed.push([mode,label,JSON.stringify(result),result.changes.map(studentFeedLabel)]);
   return result.baseline;
  }
  now+=5*60_000;
  rows=sample();
  const first=JSON.parse(await source('silent baseline',null,0));
  assert.equal(first.seen.length,mode==='tech'||mode==='google'?3:2);
  if(mode==='tech'||mode==='google')assert.equal(first.urls.length,3);
  else assert.equal('urls' in first,false);
  now+=5*60_000;
  rows=sample();
  const legacy=JSON.stringify({asOf:now-30_000,seen:legacyHistory});
  oldBaseline=await source('old high-water mark and fixed-size history',legacy,1);
  assert.equal(JSON.parse(oldBaseline).seen.length,200);
  if(mode==='tech'||mode==='google'){
   now+=5*60_000;
   rows=sample().map(row=>({...row,id:'changed-'+row.id}));
   await source('URL history suppresses a reidentified headline',oldBaseline,0);
  }
  now+=5*60_000;
  malformed=true;
  let failure;
  try{await observeStudentFeed(grant,asSite[name],url(name),oldBaseline,now);}
  catch(error){failure=[error.name,error.message];}
  assert.equal(failure?.[0],'Error',mode);
  observed.push([mode,'malformed provider data',failure]);
  malformed=false;
 }
 assert.ok(transport.some(([,address])=>address.includes('number=20')));
 assert.equal(transport.filter(([,address])=>address.includes('maxResults=50')).length,3);
 assert.equal(transport.some(([,address])=>address.includes('pageToken')),false);
 for(const title of ['Verified student story','Visit https://fixture.example/','Notify @fixture_contact','See fixture.edu/next']){
  for(const item of [
   {kind:'Posted',publisher:'govuk',title},{kind:'Posted',publisher:'techcrunch',title},{kind:'Posted',publisher:'google-news',sourceName:'Fixture Music Desk',title},
   {kind:'Posted',title},{kind:'Uploaded',title},{kind:'LemmyPost',title},
  ])observed.push(['label',item,studentFeedLabel({...item,published:now})]);
 }

 mode='tech';
 now=Date.UTC(2026,10,26,21,30);
 const api=async(path,input,actor=a)=>{
  const response=await fixture.request(actor,path,input?'POST':'GET',input);
  const data=await response.json();
  assert.equal(response.status,200,JSON.stringify(data));
  return data;
 };
 const settings=await api(prefs);
 await api(prefs,{version:settings.version,grantVersion:settings.grantVersion,timeZone:'Europe/London',quietHours:{start:'22:00',end:'07:00'}});
 const review=await api(endpoint,{operation:'review',source:'techcrunch-news',telegram:true,hours:1});
 const saved=await api(endpoint,{operation:'confirm',token:review.token});
 const before=fixture.sends.length,states=[];
 async function tick(label,at,items){
  now=at;rows=items;
  const counts=await tickStudentWatches(owner,now);
  const data=(await api(endpoint)).watches[0];
  const disk=JSON.parse(fixture.sqlite.prepare('SELECT data FROM records WHERE id=?').get(saved.id).data);
  if(disk.config)disk.config=JSON.parse(await unseal(disk.config,grant.scope+':public-watch'+saved.id));
  if(disk.baseline)disk.baseline=JSON.parse(await unseal(disk.baseline,grant.scope+':public-watch'+saved.id+':news-baseline'));
  if(disk.pending?.news)disk.pending.news=JSON.parse(await unseal(disk.pending.news,grant.scope+':public-watch'+saved.id+':articles'));
  if(disk.news)disk.news=JSON.parse(await unseal(disk.news,grant.scope+':public-watch'+saved.id+':articles'));
  states.push([label,counts,data,disk,fixture.sends.slice(before)]);
  return data;
 }
 const prior={id:'scheduled-baseline',title:'Original campus story',link:techStory+'earlier/',at:now-60_000};
 const first=await tick('first silent baseline',now,[prior]);
 assert.equal(first.outcome,'Baseline saved');
 const fresh={id:'scheduled-update',title:'New campus story',link:techStory,at:now+61_000};
 const held=await tick('queued quiet hours update',now+3_600_000,[fresh,prior]);
 assert.equal(held.pending.count,1);
 assert.equal(fixture.sends.length,before);
 const released=await tick('exact next signed delivery',Date.UTC(2026,10,27,7,5),[fresh,prior]);
 assert.equal(released.pending,null);
 assert.equal(fixture.sends.length,before+1);
 await tick('same items do not replay',now+3_600_000,[fresh,prior]);
 assert.equal(fixture.sends.length,before+1);
 assert.deepEqual((await api(endpoint,null,b)).watches,[]);
 console.log('PUBLICATION_CURSOR '+JSON.stringify({observed,transport,states}));
});
