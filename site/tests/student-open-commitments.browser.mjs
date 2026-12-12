import test from 'node:test';
import assert from 'node:assert/strict';
import {mountHistoricalUi} from './historical-ui-browser-fixture.mjs';
import {studentFixture} from './student-workspace-fixture.ts';
test('signed browser, real local routes, approval and readback on mobile',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 const requests=[];
 const {page,unexpected}=await mountHistoricalUi(t,{source:"import Chat from '/app/student-web-chat.tsx';import Day from '/app/student-day.tsx';createRoot(document.getElementById('root')).render(React.createElement(React.Fragment,null,React.createElement(Chat),React.createElement(Day,{telegram:false})));",respond:async(req,url)=>{
 if(!url.pathname.startsWith('/api/student-workspace/'))return;
 const body=req.postData()?req.postDataJSON():undefined;
 const res=await f.request('student-a',url.pathname+url.search,req.method(),body);
 requests.push([body?.operation??url.pathname.split('/').at(-1),res.status]);
 return {status:res.status,contentType:'application/json',body:await res.text()};
 }});
 await page.setViewportSize({width:375,height:760});
 const click=name=>page.getByRole('button',{name,exact:true}).click();
 const send=async text=>{await page.getByLabel('Message',{exact:true}).fill(text);await click('Send message');};
 const date=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
 try{
 await send('I promised Maya I would bring seminar notes by '+date+' at 15:00 Europe/London.');
 await click('Review exact task');await click('Save task');
 await page.getByText(/Saved .*to your private workspace/).waitFor();
 const before=await (await f.request('student-a','/api/student-workspace/chat')).json();assert.deepEqual(before.messages.map(m=>m.role),['user','assistant','assistant']);await send('What do I owe Maya?');
 await page.getByRole('button',{name:/Open in Your day/}).click();
 await page.waitForFunction(()=>document.activeElement?.id.startsWith('student-commitment-'));
 await click('Mark completed');await click('Confirm mark completed');
 await page.getByText('Commitment marked completed.').waitFor();
 await send("What haven't I finished?");
 await page.getByText(/No matching open commitments/).waitFor();
 const history=await (await f.request('student-a','/api/student-workspace/chat')).json();
 assert.deepEqual(history,before);
 const other=await (await f.request('student-b','/api/student-workspace/day')).json();
 assert.deepEqual(other.commitments,[]);
 assert.deepEqual(unexpected,[]);assert.ok(requests.every(r=>r[1]===200));
 }finally{t.diagnostic('Local route statuses '+JSON.stringify(requests));}
});
