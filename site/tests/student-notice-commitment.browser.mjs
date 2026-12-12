import test from 'node:test';
import assert from 'node:assert/strict';
import {mountHistoricalUi} from './historical-ui-browser-fixture.mjs';
import {calendarCaptureFixture} from './student-calendar-capture-fixture.ts';

test('signed mobile notice review survives a lost receipt without sending the composer or duplicating the task',async t=>{
 const f=calendarCaptureFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 const next=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
 Object.assign(f.fields,{title:'Email Maya about slides',start:next+'T14:00:00Z',end:next+'T15:00:00Z',timeZone:'UTC'});
 const requests=[],receipts=[];
 const {page,unexpected}=await mountHistoricalUi(t,{
  source:"import Chat from '/app/student-web-chat.tsx';import Day from '/app/student-day.tsx';createRoot(document.getElementById('root')).render(React.createElement(React.Fragment,null,React.createElement(Chat,{calendarCapture:true}),React.createElement(Day,{telegram:false})));",
  respond:async(req,url)=>{
   if(!url.pathname.startsWith('/api/student-workspace/'))return;
   const headers=req.headers(),form=headers['content-type']?.startsWith('multipart/form-data');
   const body=form?await new Response(req.postDataBuffer(),{headers}).formData():req.postData()?req.postDataJSON():undefined;
   if(form)assert.match(await body.get('file').text(),/^Email Maya about slides on /);
   const res=await f.request('student-a',url.pathname+url.search,req.method(),body);
   const text=await res.text();
   if(!res.ok)t.diagnostic('Unexpected local reply '+text.slice(0,160)+(form?' upload size '+body.get('file')?.size:''));
   requests.push([form?'extract':body?.operation??url.pathname.split('/').at(-1),res.status]);
   if(body?.operation==='confirmNoticeCommitment'&&res.ok){
    receipts.push(JSON.parse(text));
    if(receipts.length===1)return {status:503,contentType:'application/json',body:'{}'};
   }
   return {status:res.status,contentType:'application/json',body:text};
  },
 });
 // WebKit's request interception omits Blob parts. Let WebKit encode its own
 // multipart body and boundary before forwarding the complete bytes to the local route.
 await page.evaluate(()=>{
  const send=window.fetch.bind(window);
  window.fetch=async(input,init)=>{
   if(!(init?.body instanceof FormData))return send(input,init);
   const request=new Request(input,init);
   return send(input,{...init,headers:request.headers,body:await request.arrayBuffer()});
  };
 });
 await page.setViewportSize({width:375,height:760});
 const click=name=>page.getByRole('button',{name,exact:true}).click();
 const draft='Do not send this question about the lab';
 const composer=page.getByLabel('Message',{exact:true});
 const day=async actor=>(await (await f.request(actor,'/api/student-workspace/day')).json()).commitments;
 try{
  await composer.fill(draft);await click('Attach a notice');
  await page.getByLabel('Paste notice',{exact:true}).check();
  await page.getByLabel('Class notice or chat excerpt').fill('Email Maya about slides on '+next+' at 14:00–15:00 UTC.');
  await click('Extract event for review');
  await click('Create private commitment');
  const task=page.getByLabel('Task',{exact:true});
  assert.equal(await task.inputValue(),'Email Maya about slides');
  assert.equal(await page.getByLabel('Literal person name').inputValue(),'Maya');
  await task.fill('Email Maya the revised slides');
  await page.getByLabel('Deadline time',{exact:true}).fill('13:00');
  await click('Review private commitment');
  await page.getByRole('button',{name:'Approve and save private commitment'}).waitFor();
  await click('Return to editing');
  await page.getByRole('button',{name:'Review private commitment'}).waitFor();
  assert.equal(await task.inputValue(),'Email Maya the revised slides');
  assert.equal(await page.getByLabel('Deadline time',{exact:true}).inputValue(),'13:00');
  await click('Review private commitment');
  await page.getByRole('button',{name:'Approve and save private commitment'}).waitFor();
  assert.deepEqual(await day('student-a'),[]);
  await click('Approve and save private commitment');await click('Retry private commitment save');
  await page.getByText(/Private commitment saved in Your day/).first().waitFor();
  assert.equal(receipts.length,2);assert.deepEqual(receipts[0],receipts[1]);
  const items=await day('student-a');
  assert.equal(items.length,1);assert.equal(items[0].id,receipts[0].id);
  assert.equal(items[0].fields.task,'Email Maya the revised slides');
  assert.equal(items[0].fields.time,'13:00');
  assert.equal(items[0].noticeSource.name,'pasted-notice.txt');
  assert.equal(await composer.inputValue(),draft);
  assert.deepEqual((await (await f.request('student-a','/api/student-workspace/chat')).json()).messages,[]);
  assert.deepEqual(await day('student-b'),[]);
  assert.equal(f.inputs.length,1);assert.ok(!f.inputs[0].includes(draft));
  await page.getByText('Original notice',{exact:true}).click();
  await page.getByText('pasted-notice.txt',{exact:true}).first().waitFor();
  assert.deepEqual(unexpected,[]);assert.ok(requests.every(r=>r[1]===200));
 }finally{t.diagnostic('Local route statuses '+JSON.stringify(requests));}
});
