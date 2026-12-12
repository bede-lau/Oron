import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import {mountHistoricalUi} from './historical-ui-browser-fixture.mjs';

test('phone chat edits and cancels watch terms and retries one lost approval without duplicating the watch',{timeout:50000},async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 const actor='student-a',chat='/api/student-workspace/chat',watches='/api/student-workspace/watches';
 Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify([actor])});
 const task={operation:'send',requestId:crypto.randomUUID(),text:'Remind me to bring my workbook',timeZone:'Europe/London'};
 const initial=await (await f.request(actor,chat,'POST',task)).json();
 assert.equal(initial.review.stage,'draft');
 const list=async()=>(await (await f.request(actor,watches)).json()).watches;
 const tokens=[];let lose=true,late;
 const {page,unexpected}=await mountHistoricalUi(t,{source:`
  import Chat from '/app/student-web-chat.tsx';
  import Watches from '/app/student-public-watches.tsx';
  createRoot(document.getElementById('root')).render(React.createElement(React.Fragment,null,
   React.createElement(Chat,{watches:true}),React.createElement(Watches)));
 `,respond:async(req,url)=>{
  if(![chat,watches].includes(url.pathname))return;
  const data=req.postData()?req.postDataJSON():undefined;
  const response=await f.request(actor,url.pathname,req.method(),data);
  const body=await response.text();
  if(url.pathname===watches&&data?.operation==='confirm'){
   assert.deepEqual(Object.keys(data).sort(),['operation','token']);
   tokens.push(data.token);
   if(lose){lose=false;return {status:503,body:'connection lost'};}
   if(tokens.length===2)return {status:200,contentType:'application/json',body:JSON.stringify({...JSON.parse(body),id:'wrong-receipt'})};
  }
  if(late&&url.pathname===chat){late.started.resolve();await late.resume.promise;}
  return {status:response.status,contentType:'application/json',body};
 }});
 await page.setViewportSize({width:375,height:780});
 const composer=page.getByLabel('Message',{exact:true}),taskField=page.getByRole('textbox',{name:'Task',exact:true});
 const panel=page.getByRole('region',{name:'Watch setup'});
 const button=name=>page.getByRole('button',{name,exact:true});
 const send=async text=>{await composer.fill(text);await button('Send message').click();};
 const prompt='Watch Google News for London gigs daily';
 await taskField.fill('Do not lose this edit');
 await send(prompt);
 await panel.getByText(/London gigs/).first().waitFor();
 assert.match(await panel.innerText(),/Every 24 hours · Workspace only/);
 assert.deepEqual(await list(),[]);
 await button('Edit request').click();
 assert.equal(await composer.inputValue(),prompt);
 await send('Monitor TechCrunch every hour');
 await panel.getByText('TechCrunch news',{exact:true}).waitFor();
 await button('Cancel watch review').click();
 assert.deepEqual(await list(),[]);
 await send('Keep an eye on https://www.gov.uk/student-finance every 6 hours and alert me on Telegram');
 await page.getByRole('alert').filter({hasText:/Connect your private Telegram/}).waitFor();
 assert.equal(await taskField.inputValue(),'Do not lose this edit');
 await f.link(actor,101);
 await button('Send message').click();
 await panel.getByText(/private chat ending in 101/).waitFor();
 await button('Confirm watch').click();
 await button('Retry same confirmation').waitFor();
 assert.equal((await list()).length,1);
 await button('Retry same confirmation').click();
 await button('Retry same confirmation').waitFor();
 assert.equal(await panel.getByText('Watch saved').count(),0,'a different watch ID is not a receipt');
 await button('Retry same confirmation').click();
 await panel.getByText('Watch saved').waitFor();
 assert.match(await panel.innerText(),/Next check due/);
 assert.equal(tokens.length,3);assert.equal(new Set(tokens).size,1);
 assert.equal((await list()).length,1);
 const board=page.getByRole('region',{name:'Public page watches'});
 await board.getByText('https://www.gov.uk/student-finance',{exact:true}).first().waitFor();
 await button('Close watch').click();
 assert.equal(await taskField.inputValue(),'Do not lose this edit');
 assert.deepEqual(await (await f.request(actor,chat)).json(),initial);
 late={started:Promise.withResolvers(),resume:Promise.withResolvers()};
 try{
  await send(prompt);await late.started.promise;
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  late.resume.resolve();await page.getByRole('alert').filter({hasText:/fresh watch review/}).waitFor();
  assert.equal(await panel.count(),0);assert.equal(tokens.length,3);assert.deepEqual(unexpected,[]);
 }finally{late.resume.resolve();}
});
