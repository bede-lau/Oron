import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two Chromium sessions independently review their private Telegram account, link or cancel, and unlink', {timeout:60_000},async t=>{
 const fixture=await studentTelegramFixture();t.after(fixture.close);
 const current=Date.now;let now=Date.parse('2026-11-25T17:45:00Z');Date.now=()=>now;t.after(()=>{Date.now=current;});
 const entry='/telegram-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{name:'student-channel-browser',resolveId(id){if(id===entry)return '\0student-channel';},
   load(id){if(id==='\0student-channel')return `import React from 'react';import {createRoot} from 'react-dom/client';
    import StudentJournal from '/app/student-journal.tsx';createRoot(document.getElementById('root')).render(React.createElement(StudentJournal,{studyGoals:true,telegram:true}));`;}}],
  build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://student.example.test/',async route=>{
   const pageState=await fixture.landing(actor);
   assert.equal(pageState.props.telegram,true);
   await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/student-workspace/**',async r=>{
   const req=r.request(),res=await fixture.request(actor,new URL(req.url()).pathname+new URL(req.url()).search,req.method(),req.postData()?req.postDataJSON():undefined);
   await r.fulfill({status:res.status,contentType:'application/json',body:await res.text()});
  });
  await page.goto('https://student.example.test/');return page;
 }
 async function offer(page,chatId){
  await page.getByRole('button',{name:'Connect my private Telegram'}).click();
  const link=await page.getByRole('link',{name:'Open @StudentFixtureBot in Telegram'}).getAttribute('href');
  const code=new URL(link).searchParams.get('start');
  await fixture.hook(fixture.update(chatId,'/start '+code));
  await page.getByRole('button',{name:'Check Telegram connection'}).click();
  await page.getByText(new RegExp('Telegram returned @fixture'+chatId)).waitFor();
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const quiet=page=>page.getByRole('region',{name:'Notification quiet hours'});
 await quiet(a).getByLabel('Quiet hours start').fill('12:15');
 await quiet(a).getByLabel('Quiet hours end').fill('13:45');
 await quiet(a).getByLabel('Delivery timezone').fill('America/New_York');
 await quiet(a).getByRole('button',{name:'Save quiet hours'}).click();
 await quiet(a).getByText('Quiet hours saved.').waitFor();await a.reload();
 await quiet(a).getByRole('button',{name:'Save quiet hours'}).waitFor();
 assert.equal(await quiet(a).getByLabel('Delivery timezone').inputValue(),'America/New_York');
 assert.equal(await quiet(a).getByLabel('Quiet hours start').inputValue(),'12:15');
 assert.equal(await quiet(b).getByLabel('Quiet hours start').inputValue(),'22:00');assert.equal(await quiet(b).getByLabel('Delivery timezone').inputValue(),'');
 await quiet(a).getByLabel('Quiet hours start').fill('22:00');await quiet(a).getByLabel('Quiet hours end').fill('07:00');
 await quiet(a).getByLabel('Delivery timezone').fill('');
 await quiet(a).getByRole('button',{name:'Save quiet hours'}).click();await quiet(a).getByText('Quiet hours saved.').waitFor();
 const memory=a.getByRole('region',{name:'Private memory'}),otherMemory=b.getByRole('region',{name:'Private memory'});
 await memory.getByLabel('Memory title').fill('Art studio locker');
 await memory.getByLabel('What to remember').fill('Use the red sketchbook.');
 await memory.getByRole('button',{name:'Review memory',exact:true}).click();
 await memory.getByRole('region',{name:'Memory review'}).getByText('Use the red sketchbook.').waitFor();
 assert.equal(await memory.getByRole('article').count(),0);
 await memory.getByRole('button',{name:'Confirm memory'}).click();
 const note=memory.getByRole('article',{name:'Art studio locker'});
 await note.getByText('Use the red sketchbook.').waitFor();
 await note.getByRole('button',{name:'Edit memory'}).click();
 await memory.getByLabel('What to remember').fill('Use the emerald sketchbook.');
 await memory.getByRole('button',{name:'Review memory',exact:true}).click();await memory.getByRole('button',{name:'Confirm memory'}).click();
 await memory.getByLabel('Recall a memory').fill('emerald');await memory.getByRole('button',{name:'Recall',exact:true}).click();
 await note.getByText('Use the emerald sketchbook.').waitFor();
 await otherMemory.getByLabel('Recall a memory').fill('emerald');await otherMemory.getByRole('button',{name:'Recall',exact:true}).click();
 await otherMemory.getByText('No saved memory matches those words.').waitFor();
 await note.getByRole('button',{name:'Forget memory'}).click();await memory.getByRole('button',{name:'Confirm forget'}).click();
 await memory.getByText('No saved memory matches those words.').waitFor();
 const personalDay=a.getByRole('region',{name:'Your day'});
 await personalDay.getByLabel('Brief time zone').fill('America/New_York');
 await personalDay.getByLabel('One-time reminder').fill('Remind me to bring the cyan sketchbook tomorrow at 09:30');
 await personalDay.getByRole('button',{name:'Review reminder',exact:true}).click();
 await personalDay.getByText(/One-time reminder: bring the cyan sketchbook/).waitFor();
 await personalDay.getByLabel('One-time reminder').fill('Actually, 10:15');
 await personalDay.getByRole('button',{name:'Update reminder review'}).click();
 await personalDay.getByText(/10:15 America\/New_York/).waitFor();
 await personalDay.getByRole('button',{name:'Confirm reminder'}).click();
 await personalDay.getByText(/Saved “bring the cyan sketchbook”/).waitFor();
 await personalDay.getByRole('button',{name:'Tomorrow'}).click();
 await personalDay.getByText(/10:15 · Reminder · bring the cyan sketchbook/).waitFor();
 await b.getByRole('region',{name:'Your day'}).getByRole('button',{name:'Tomorrow'}).click();
 await b.getByText(/no private reminders or study goals/).waitFor();
 assert.equal(await b.getByText(/cyan sketchbook/).count(),0);
 await personalDay.getByRole('button',{name:'Dismiss bring the cyan sketchbook'}).click();
 await personalDay.getByText(/no private reminders or study goals/).waitFor();
 const upload=personalDay.getByLabel('Calendar file (.ics)');
 const fileText=(method,events)=>['BEGIN:VCALENDAR','VERSION:2.0','METHOD:'+method,...events,'END:VCALENDAR'].join('\r\n');
 const localEvent=(uid,title)=>['BEGIN:VEVENT','UID:'+uid,'SEQUENCE:1','SUMMARY:'+title,'DTSTART:20261126T170000Z','DTEND:20261126T180000Z','END:VEVENT'].join('\r\n');
 await upload.setInputFiles({name:'Term schedule.ics',mimeType:'text/calendar',buffer:Buffer.from(fileText('PUBLISH',[localEvent('algebra','Algebra laboratory'),localEvent('skip','Unselected lunch')]))});
 const saveCalendar=personalDay.getByRole('button',{name:'Save selected events'});await saveCalendar.waitFor();
 assert.equal(await saveCalendar.isDisabled(),true);
 await personalDay.getByRole('checkbox',{name:/Algebra laboratory/}).check();await saveCalendar.click();
 await personalDay.getByText(/Imported calendar · Algebra laboratory/).waitFor();
 assert.equal(await personalDay.getByText(/Unselected lunch/).count(),0);
 await b.reload();await b.getByRole('region',{name:'Your day'}).getByRole('button',{name:'Tomorrow'}).click();
 await b.getByText(/no private reminders or study goals/).waitFor();assert.equal(await b.getByText(/Algebra laboratory/).count(),0);
 await upload.setInputFiles({name:'Cancellation.ics',mimeType:'text/calendar',buffer:Buffer.from(fileText('CANCEL',['BEGIN:VEVENT\r\nUID:algebra\r\nSEQUENCE:2\r\nEND:VEVENT']))});
 await personalDay.getByRole('checkbox',{name:/Cancel imported event: Algebra laboratory/}).check();await saveCalendar.click();
 await personalDay.getByText(/No imported events, private reminders or study goals/).waitFor();
 const forgetCalendar=personalDay.getByRole('button',{name:'Forget imported calendar',exact:true});
 await forgetCalendar.click();
 const removal=personalDay.getByRole('region',{name:'Forget calendar review'});
 await removal.getByText(/0 saved events and 1 saved cancellation/).waitFor();await removal.getByText('Cancellation.ics').waitFor();
 await removal.getByRole('button',{name:'Keep imported calendar'}).click();await personalDay.getByText('Imported calendar kept.').waitFor();
 await forgetCalendar.click();await removal.getByRole('button',{name:'Confirm forget'}).click();
 await personalDay.getByText('Imported calendar forgotten.').waitFor();await forgetCalendar.waitFor({state:'hidden'});
 await personalDay.getByText(/Your student calendar is not connected/).waitFor();
 assert.equal(await b.getByRole('button',{name:'Forget imported calendar',exact:true}).count(),0);
 await offer(a,101);await offer(b,202);
 await a.getByRole('button',{name:'Confirm my Telegram account'}).click();
 await a.getByText(/Linked to @fixture101/).waitFor();
 await b.getByRole('button',{name:'Cancel connection'}).click();
 await b.getByRole('button',{name:'Connect my private Telegram'}).waitFor();
 await offer(b,202);await b.getByRole('button',{name:'Confirm my Telegram account'}).click();
 await b.getByText(/Linked to @fixture202/).waitFor();
 await a.getByLabel('Study goal',{exact:true}).fill('Chemistry notes');
 await a.getByLabel('First step').fill('Review the first page');
 await a.getByRole('button',{name:'Review study goal',exact:true}).click();
 await a.getByRole('button',{name:'Save study goal'}).click();
 const goal=a.getByRole('article',{name:'Chemistry notes'});
 await goal.getByRole('button',{name:'Enable Telegram check-ins'}).click();
 await goal.getByRole('button',{name:'Pause Telegram check-ins'}).click();
 await goal.getByRole('button',{name:'Resume Telegram check-ins'}).click();
 await goal.getByRole('button',{name:'Pause Telegram check-ins'}).waitFor();
 now=Date.parse('2026-11-25T18:00:00Z');
 const {tickStudentStudyGoals}=await import('../lib/oron/student-study-delivery.ts');
 assert.equal((await tickStudentStudyGoals('private-owner',now,'/internal/serviceTick')).sent,1);
 await a.getByRole('button',{name:'Refresh study goals'}).click();
 await goal.getByText(/Last Telegram check-in.*Delivered/).waitFor();
 await goal.getByRole('button',{name:'Stop goal'}).click();await goal.getByText('Stopped',{exact:true}).waitFor();
 assert.equal(await b.getByRole('article',{name:'Chemistry notes'}).count(),0);
 await a.getByRole('button',{name:'Unlink Telegram'}).click();await a.getByRole('button',{name:'Connect my private Telegram'}).waitFor();
 await b.reload();await b.getByText(/Linked to @fixture202/).waitFor();
 assert.equal(await b.getByText(/fixture101/).count(),0);assert.deepEqual(fixture.sends.map(send=>send.chatId),['101']);assert.deepEqual(errors,[]);
});
