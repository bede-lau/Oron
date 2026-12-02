import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';


const require = createRequire(import.meta.url);
let browserLibrary;
try { browserLibrary = require('playwright'); }
catch { browserLibrary = require(join(process.env.HOME, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

test('students use independent Chromium sessions to propose, agree, download a personal calendar file and withdraw', {timeout:75_000}, async t => {
  const f=await studentTelegramFixture();
  const {tickGroupNotices}=await import('../lib/oron/group-notice-delivery.ts');
  t.after(f.close);
  f.allow(['sam','mira']);f.allowGoals(['sam','mira']);f.allowDelivery(['sam','mira']);
  Object.assign(env,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify(['sam','mira','lee']),STUDENT_GROUP_TELEGRAM_PARTICIPANTS:'["sam","mira"]'});
  await f.link('sam',101);await f.link('mira',202);
  const fixture={request:(actor,id,body)=>f.request(actor,'/api/group-coordination'+(id?'/'+id:''),body?'POST':'GET',body)};
  const initial = await (await fixture.request('sam', '', {title:'Chemistry revision team'})).json();
  const invited = await (await fixture.request('sam', initial.id, {operation:'invite',participant:'mira',revision:initial.revision})).json();
  assert.equal(invited.access, 'owner');
  const entry = '/group-plan-entry.js';
  const bundle = await build({
    root:process.cwd(), configFile:false, appType:'custom', resolve:{alias:{'@':process.cwd()}},
    plugins:[react(), {
      name:'group-plan-board-fixture',
      resolveId(id) { if (id === entry) return '\0group-plan-entry'; },
      load(id) {
        if (id !== '\0group-plan-entry') return;
        return `import React from 'react';
          import {createRoot} from 'react-dom/client';
          import {GroupBoard} from '/app/group-coordination/group-board.tsx';
          const initial = await (await fetch('/api/group-coordination/${initial.id}')).json();
          createRoot(document.getElementById('root')).render(React.createElement(GroupBoard,{initial,actor:document.body.dataset.actor}));`;
      },
    }], build:{write:false, minify:false, rollupOptions:{input:entry}},
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  const script = output.find(chunk => chunk.type === 'chunk' && chunk.isEntry).code;
  const browser = await browserLibrary.chromium.launch({headless:true});
  t.after(() => browser.close());
  const errors = [];
  async function open(actor) {
    const context = await browser.newContext({acceptDownloads:true});
    const page = await context.newPage();
    if(actor==='sam')await page.clock.install();
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/group-test', async route => {
      const html = `<!doctype html><html><head></head><body data-actor="${actor}"><div id="root"></div><script type="module" src="${entry}"></script></body></html>`;
      await route.fulfill({contentType:'text/html',body:html});
    });
    await page.route('**'+entry, route => route.fulfill({contentType:'application/javascript',body:script}));
    await page.route('**/api/group-coordination/*', async route => {
      const request = route.request();
      const response = await fixture.request(actor, initial.id, request.method() === 'POST' ? request.postDataJSON() : undefined);
      await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    });
    await page.goto('http://group.example.test/group-test');
    await page.getByRole('heading', {name:'Chemistry revision team'}).waitFor();
    return page;
  }
  const sam = await open('sam');
  const mira = await open('mira');
  const click = (page, name) => page.getByRole('button', {name,exact:true}).click();
  const refresh = page => click(page, 'Refresh group');
  const preferences = page => page.getByRole('region', {name:'Meeting preferences'});
  assert.equal(await preferences(mira).count(), 0);
  await click(mira, 'Join group');
  await mira.getByText('Group availability', {exact:true}).waitFor();
  const notices=page=>page.getByRole('region',{name:'My plan notices'});
  await mira.getByLabel('Show plan updates on this board').click();
  await notices(mira).getByText('No new plan notices.').waitFor();
  await refresh(sam);
  await sam.getByLabel('Show plan updates on this board').click();
  await notices(sam).getByText('No new plan notices.').waitFor();
  await sam.getByLabel('Alert my linked private Telegram').click();
  await sam.waitForFunction(()=>document.querySelector('input[aria-describedby="group-telegram-detail"]').checked);
  await preferences(sam).getByLabel('My meeting format').selectOption('in-person');
  await refresh(mira);
  assert.equal(await preferences(mira).getByText(' · In person',{exact:true}).count(),0);
  await click(sam, 'Share my preference');
  await sam.getByRole('status').filter({hasText:'Meeting preference shared.'}).waitFor();
  await refresh(mira);
  await preferences(mira).getByText(' · In person',{exact:true}).waitFor();
  await preferences(mira).getByLabel('My meeting format').selectOption('online');
  await click(mira, 'Share my preference');
  await mira.getByRole('status').filter({hasText:'Meeting preference shared.'}).waitFor();
  await refresh(sam);
  await preferences(sam).getByText(' · Online',{exact:true}).waitFor();
  await click(mira, 'Withdraw my preference');
  await mira.getByRole('status').filter({hasText:'Meeting preference withdrawn.'}).waitFor();
  await refresh(sam);
  await preferences(sam).getByText(' · No preference shared',{exact:true}).waitFor();
  assert.equal(await preferences(sam).getByText(' · Online',{exact:true}).count(),0);
  assert.deepEqual(f.sends,[]);
  const tasks=page=>page.getByRole('region',{name:'Shared tasks'});
  const title='Prepare the practice equations';
  const row=page=>tasks(page).getByRole('listitem',{name:title,exact:true});
  await tasks(sam).getByLabel('Task to share').fill(title);
  await tasks(sam).getByLabel('Task owner').selectOption('mira');
  await tasks(sam).getByRole('button',{name:'Add task'}).click();
  await row(sam).getByText('Awaiting an answer from mira').waitFor();
  assert.equal(await row(sam).getByRole('button',{name:'Mark '+title+' done'}).count(),0);
  await refresh(mira);await row(mira).getByText('sam invited you to own this task.').waitFor();
  await row(mira).getByRole('button',{name:'Decline task'}).click();await row(mira).getByText(/Invitation declined/).waitFor();
  await refresh(sam);await row(sam).getByLabel('Proposed owner').selectOption('mira');
  await row(sam).getByRole('button',{name:'Propose ownership'}).click();await row(sam).getByText('Awaiting an answer from mira').waitFor();
  await refresh(mira);await row(mira).getByRole('button',{name:'Accept task'}).click();
  await row(mira).getByText('Assigned to you').waitFor();
  await refresh(sam);await row(sam).getByText('Assigned to mira').waitFor();
  assert.equal(await row(sam).getByRole('button',{name:'Mark '+title+' done'}).count(),0);
  assert.equal(await row(sam).getByRole('button',{name:'Give up ownership'}).count(),0,'the group owner who is not assigned cannot release this task');
  assert.equal(await row(mira).getByRole('button',{name:'Give up ownership'}).count(),1,'only the accepted assignee can release this task');
  await row(mira).getByRole('button',{name:'Give up ownership'}).click();
  await row(mira).getByText('Unassigned',{exact:true}).waitFor();
  const releasedTaskId=await row(mira).getAttribute('id');
  await mira.waitForFunction(id=>document.activeElement?.id===id,releasedTaskId);
  await mira.getByRole('heading',{name:'Chemistry revision team'}).waitFor();
  await refresh(sam);await row(sam).getByText('Unassigned',{exact:true}).waitFor();
  assert.equal(await row(sam).getByRole('button',{name:'Give up ownership'}).count(),0);
  await row(mira).getByLabel('Proposed owner').selectOption('sam');
  await row(mira).getByRole('button',{name:'Propose ownership'}).click();
  await row(mira).getByText('Awaiting an answer from sam').waitFor();
  await refresh(sam);await row(sam).getByRole('button',{name:'Accept task'}).click();
  await row(sam).getByText('Assigned to you').waitFor();
  await refresh(mira);await row(mira).getByText('Assigned to sam').waitFor();
  assert.equal(await row(mira).getByRole('button',{name:'Give up ownership'}).count(),0);
  await row(sam).getByRole('button',{name:'Mark '+title+' done'}).click();await row(sam).getByText('Completed by you').waitFor();
  assert.equal(await row(sam).getByRole('button',{name:'Give up ownership'}).count(),0,'completed tasks cannot be released');
  await refresh(mira);await row(mira).getByText('Completed by sam').waitFor();
  await notices(sam).getByText('No new plan notices.').waitFor();await notices(mira).getByText('No new plan notices.').waitFor();
  assert.deepEqual(f.sends,[]);
  const day = new Date(Date.now()+2*86_400_000).toISOString().slice(0,10);
  const share = async page => {
    await page.getByLabel('Start (UTC)', {exact:true}).fill(day+'T16:00');
    await page.getByLabel('End (UTC)', {exact:true}).fill(day+'T18:00');
    await click(page, 'Share my availability');
    await page.getByRole('button',{name:'Withdraw my availability'}).waitFor();
  };
  await share(sam);
  await refresh(mira);
  await share(mira);
  await mira.getByLabel('Plan title').fill('Library redox practice');
  await mira.getByLabel('Plan start (UTC)').fill(day+'T16:30');
  await mira.getByLabel('Plan end (UTC)').fill(day+'T17:15');
  const planForm=mira.getByRole('region',{name:'Group plan'});
  await planForm.locator('select[name="format"]').focus();await planForm.locator('select[name="format"]').selectOption('online');
  assert.equal(await planForm.locator('select[name="format"]').inputValue(),'online');
  assert.equal(await mira.evaluate(()=>document.activeElement?.getAttribute('name')),'format','the meeting-format control retains native keyboard focus');
  await planForm.getByLabel('Online platform or detail (optional)',{exact:true}).fill('Campus video room');
  await click(mira, 'Propose a plan');
  await mira.getByText('0 of 2 members accepted.').waitFor();
  await mira.getByText('Meeting format · Online',{exact:true}).waitFor();
  await mira.getByText('Online platform or detail · Campus video room',{exact:true}).waitFor();
  await refresh(sam);
  await sam.getByText('This plan does not match your shared preference. You can still choose your response.',{exact:true}).waitFor();
  await notices(sam).getByText(/A member proposed a plan/).waitFor();
  assert.match(await notices(sam).innerText(),/16:30/);
  await notices(sam).getByText('Telegram queued').waitFor();
  const midday=Date.parse(new Date(Date.now()+86_400_000).toISOString().slice(0,10)+'T12:00:00Z');
  await tickGroupNotices('private-owner',midday);
  await refresh(sam);await notices(sam).getByText('Delivered to your linked Telegram').waitFor();
  assert.deepEqual(f.sends.map(s=>s.chatId),['101']);
  assert.doesNotMatch(f.sends[0].text,/sam|mira|16:30|redox|Chemistry/i);
  assert.equal(await notices(mira).getByText('Delivered to your linked Telegram').count(),0);
  await mira.getByText('Change proposal',{exact:true}).click();
  await planForm.locator('select[name="format"]').selectOption('in-person');
  await planForm.getByLabel('Place',{exact:true}).fill('Science Hall');
  await click(mira,'Review updated proposal');
  await mira.getByText('Meeting format · In person',{exact:true}).waitFor();
  await mira.getByText('Place · Science Hall',{exact:true}).waitFor();
  await click(sam,'Accept this plan');
  await sam.getByRole('alert').filter({hasText:'The plan changed. Current details are refreshed.'}).waitFor();
  await sam.getByText('Meeting format · In person',{exact:true}).waitFor();
  await sam.getByText('This format matches your shared preference.',{exact:true}).waitFor();
  await sam.clock.fastForward(31000);
  await notices(sam).getByText(/The proposer changed plan details/).waitFor({timeout:5000});
  await click(mira, 'Accept this plan');
  await mira.getByText('1 of 2 members accepted.').waitFor();
  await refresh(sam);
  await click(sam, 'Accept this plan');
  await sam.getByText('Everyone accepted.').waitFor();
  await refresh(mira);await click(mira,'Can’t make this time');
  await mira.getByText('Your response · Can’t make this time').waitFor();
  await click(sam,'Download for my calendar');await sam.getByRole('alert').filter({hasText:'Refresh'}).waitFor();
  await refresh(sam);await sam.getByText('1 unavailable · 0 awaiting a response').waitFor();
  await sam.getByText('Your response · Accepted').waitFor();
  assert.equal(await sam.getByRole('button',{name:'Download for my calendar'}).count(),0);
  await click(mira,'Clear my response');await mira.getByText('Your response · No response yet').waitFor();
  await click(mira,'Can’t make this time');await mira.getByText('Your response · Can’t make this time').waitFor();
  await click(mira,'Accept this plan');await mira.getByText('Everyone accepted.').waitFor();
  await refresh(sam);await sam.getByText('Everyone accepted.').waitFor();
  const download = sam.waitForEvent('download');
  await click(sam, 'Download for my calendar');
  const file = await download;
  assert.equal(file.suggestedFilename(), 'oron-group-plan.ics');
  assert.match(await readFile(await file.path(), 'utf8'), /SUMMARY:Library redox practice/);
  await refresh(mira);
  await notices(mira).getByText(/Everyone agreed to the plan/).waitFor();
  await click(mira, 'Withdraw my acceptance');
  await mira.getByText('1 of 2 members accepted.').waitFor();
  await click(sam, 'Download for my calendar');
  await sam.getByRole('alert').filter({hasText:'Refresh'}).waitFor();
  await refresh(sam);
  await sam.getByText('1 of 2 members accepted.').waitFor();
  await notices(sam).getByText(/A member withdrew their acceptance/).waitFor();
  await sam.getByRole('button',{name:'Download for my calendar'}).waitFor({state:'detached'});
  await click(sam, 'Withdraw my availability');
  await sam.getByText('Share an overlapping time to propose a plan.').waitFor();
  await refresh(mira);
  await mira.getByText('Share an overlapping time to propose a plan.').waitFor();
  await notices(mira).getByText('The proposed plan was withdrawn.').waitFor();
  await click(mira,'Clear my notices');
  await notices(mira).getByText('No new plan notices.').waitFor();
  await refresh(sam);
  await click(sam,'Revoke access for mira');
  await mira.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await mira.getByRole('alert').filter({hasText:'no longer available'}).waitFor();
  await notices(mira).waitFor({state:'detached'});
  assert.deepEqual(errors, []);
});

test('a reviewed group ownership handoff is explicit, cancellable, and recovers a lost acceptance without replaying it', {timeout:45_000}, async t=>{
 const f=await studentTelegramFixture();t.after(f.close);f.allow(['sam','mira']);f.allowGoals([]);f.allowDelivery([]);
 Object.assign(env,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify(['sam','mira']),STUDENT_GROUP_TELEGRAM_PARTICIPANTS:'[]'});
 const request=(actor,id,body)=>f.request(actor,'/api/group-coordination'+(id?'/'+id:''),body?'POST':'GET',body);
 const initialResponse=await request('sam','',{title:'Ownership handoff study group'});assert.equal(initialResponse.status,201);const initial=await initialResponse.json();
 let ownerResponse=await request('sam',initial.id);assert.equal(ownerResponse.status,200);let owner=await ownerResponse.json();const invite=await request('sam',initial.id,{operation:'invite',participant:'mira',revision:owner.revision});assert.equal(invite.status,200);
 let invitedResponse=await request('mira',initial.id);assert.equal(invitedResponse.status,200);let invited=await invitedResponse.json();const join=await request('mira',initial.id,{operation:'join',revision:invited.revision});assert.equal(join.status,200);
 // Seed a current plan using signed routes; handoff must preserve it and its responses.
 const start=Math.ceil((Date.now()+2*86_400_000)/60_000)*60_000,end=start+3_600_000;
 ownerResponse=await request('sam',initial.id);assert.equal(ownerResponse.status,200);owner=await ownerResponse.json();assert.equal((await request('sam',initial.id,{operation:'share-availability',start,end,revision:owner.revision})).status,200);
 let memberResponse=await request('mira',initial.id);assert.equal(memberResponse.status,200);let member=await memberResponse.json();assert.equal((await request('mira',initial.id,{operation:'share-availability',start,end,revision:member.revision})).status,200);
 ownerResponse=await request('sam',initial.id);assert.equal(ownerResponse.status,200);owner=await ownerResponse.json();const proposed=await request('sam',initial.id,{operation:'propose-plan',title:'Keep the existing plan',start,end,format:'online',revision:owner.revision});assert.equal(proposed.status,200);assert.equal((await proposed.json()).plan.title,'Keep the existing plan');
 const entry='/group-ownership-handoff.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:'group-ownership-handoff-entry',resolveId(id){if(id===entry)return '\0group-ownership-handoff-entry';},load(id){if(id==='\0group-ownership-handoff-entry')return `import React from 'react';import {createRoot} from 'react-dom/client';import {GroupBoard} from '/app/group-coordination/group-board.tsx';const actor=document.body.dataset.actor;const initial=await(await fetch('/api/group-coordination/${initial.id}')).json();createRoot(document.getElementById('root')).render(React.createElement(GroupBoard,{initial,actor}));`;}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const output=Array.isArray(bundle)?bundle[0].output:bundle.output,script=output.find(chunk=>chunk.type==='chunk'&&chunk.isEntry).code;
 const browser=await browserLibrary.chromium.launch({headless:true});t.after(()=>browser.close());const errors=[],writes=[];
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(7000);let loseAccept=false;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/group-handoff-test',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><body data-actor="${actor}"><div id="root"></div><script type="module" src="${entry}"></script></body>`}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/group-coordination/*',async route=>{const req=route.request(),body=req.method()==='POST'?req.postDataJSON():undefined;if(body)writes.push({actor,operation:body.operation});const response=await request(actor,initial.id,body);if(body?.operation==='accept-ownership'&&loseAccept){loseAccept=false;return route.fulfill({status:503,contentType:'application/json',body:'{"error":"Synthetic lost acknowledgement"}'});}await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});});
  await page.goto('http://group.example.test/group-handoff-test');await page.getByRole('heading',{name:'Ownership handoff study group'}).waitFor();return {page,lose:()=>{loseAccept=true;}};
 }
 const sam=await open('sam'),mira=await open('mira');
 const access=sam.page.getByRole('region',{name:'Group access'});await access.getByLabel('Joined member').selectOption('mira');await access.getByRole('button',{name:'Review ownership handoff'}).click();
 await sam.page.waitForTimeout(100);assert.match(await access.innerText(),/Offer ownership to\s+mira/);const review=access.locator('[aria-label="Review ownership handoff"]');await review.getByRole('button',{name:'Offer ownership handoff'}).click();await sam.page.getByRole('region',{name:'Ownership handoff'}).getByText(/Awaiting an explicit answer from mira/).waitFor();
 await mira.page.getByRole('button',{name:'Refresh group'}).click();await mira.page.getByRole('region',{name:'Ownership handoff'}).getByRole('button',{name:'Decline ownership handoff'}).click();await mira.page.getByText('Ownership handoff cancelled.').waitFor();
 await sam.page.getByRole('button',{name:'Refresh group'}).click();await access.getByRole('button',{name:'Review ownership handoff'}).waitFor();
 await access.getByLabel('Joined member').selectOption('mira');await access.getByRole('button',{name:'Review ownership handoff'}).click();await access.getByRole('button',{name:'Offer ownership handoff'}).click();
 await mira.page.getByRole('button',{name:'Refresh group'}).click();const handoff=mira.page.getByRole('region',{name:'Ownership handoff'});mira.lose();await handoff.getByRole('button',{name:'Accept group ownership'}).click();await mira.page.getByRole('status').getByText('You now own this group. The former owner remains a member.').waitFor();
 assert.equal(writes.filter(item=>item.actor==='mira'&&item.operation==='accept-ownership').length,1,'a lost acknowledgement must not replay acceptance');
 await mira.page.getByRole('button',{name:'Refresh group'}).click();await mira.page.getByRole('region',{name:'Group access'}).waitFor();await mira.page.getByText('Keep the existing plan',{exact:true}).waitFor();
 await sam.page.getByRole('button',{name:'Refresh group'}).click();await sam.page.getByRole('button',{name:'Leave group'}).waitFor();assert.equal(await sam.page.getByRole('region',{name:'Group access'}).count(),0,'former owner remains a member but loses owner controls');await sam.page.getByText('Keep the existing plan',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);
});

test('ambiguous group membership writes stay closed until a signed status read resolves access', {timeout:45_000}, async t => {
  const f=await studentTelegramFixture();t.after(f.close);
  f.allow(['sam','mira','lee']);f.allowGoals([]);f.allowDelivery([]);
  Object.assign(env,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify(['sam','mira','lee']),STUDENT_GROUP_TELEGRAM_PARTICIPANTS:'[]'});
  const fixture={request:(actor,id,body)=>f.request(actor,'/api/group-coordination'+(id?'/'+id:''),body?'POST':'GET',body)};
  const create=async(title,participant)=>{
    const group=await (await fixture.request('sam','',{title})).json();
    const invited=await fixture.request('sam',group.id,{operation:'invite',participant,revision:group.revision});
    assert.equal(invited.status,200);return group.id;
  };
  const joinedGroup=await create('Join and leave recovery','mira');
  const declinedGroup=await create('Decline recovery','lee');
  const malformedGroup=await create('Malformed membership response','lee');
  const entry='/group-membership-recovery.js';
  const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
    name:'group-membership-recovery-entry',resolveId(id){if(id===entry)return '\0group-membership-recovery-entry';},
    load(id){if(id==='\0group-membership-recovery-entry')return `import React from 'react';import {createRoot} from 'react-dom/client';import {GroupBoard} from '/app/group-coordination/group-board.tsx';const groupId=document.body.dataset.group;const actor=document.body.dataset.actor;const initial=await(await fetch('/api/group-coordination/'+encodeURIComponent(groupId))).json();createRoot(document.getElementById('root')).render(React.createElement(GroupBoard,{initial,actor}));`;},
  }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
  const output=Array.isArray(bundle)?bundle[0].output:bundle.output;
  const script=output.find(chunk=>chunk.type==='chunk'&&chunk.isEntry).code;
  const browser=await browserLibrary.chromium.launch({headless:true});t.after(()=>browser.close());
  const errors=[],writes=[],requests=[],sends=f.sends;
  async function open(actor,groupId){
    const context=await browser.newContext();const page=await context.newPage();
    const state={loseAck:null,wrongOutcomeAck:null,failStatusGets:0,statusFailuresAfterAck:1};
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/group-test',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><body data-actor="${actor}" data-group="${groupId}"><div id="root"></div><script type="module" src="${entry}"></script></body>`}));
    await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
    await page.route('**/api/group-coordination/*',async route=>{
      const request=route.request(),url=new URL(request.url()),body=request.method()==='POST'?request.postDataJSON():undefined;
      if(!url.pathname.endsWith('/'+groupId))throw Error('Unexpected group route '+url.pathname);
      requests.push({actor,groupId,method:request.method()});
      if(body)writes.push({actor,groupId,operation:body.operation});
      if(!body&&state.failStatusGets>0){state.failStatusGets--;return route.fulfill({status:503,contentType:'application/json',body:'{"error":"Synthetic status outage"}'});}
      const response=await fixture.request(actor,groupId,body);
      if(body&&state.wrongOutcomeAck===body.operation){state.wrongOutcomeAck=null;state.failStatusGets=state.statusFailuresAfterAck;const result=await response.json();return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({...result,access:'declined'})});}
      if(body&&state.loseAck===body.operation){state.loseAck=null;state.failStatusGets=state.statusFailuresAfterAck;return route.fulfill({status:503,contentType:'application/json',body:'{"error":"Synthetic lost acknowledgement"}'});}
      await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    });
    await page.goto('http://group.example.test/group-test');
    await page.getByRole('heading').first().waitFor();
    return {context,page,state};
  }
  const mira=await open('mira',joinedGroup);
  mira.state.loseAck='join';mira.state.statusFailuresAfterAck=2;
  await mira.page.getByRole('button',{name:'Join group',exact:true}).click();
  const uncertainCopy='We couldn’t confirm that change. Check the current group status.';
  await mira.page.getByRole('alert').getByText(uncertainCopy).waitFor();
  await mira.page.getByRole('button',{name:'Refresh group status',exact:true}).waitFor();
  assert.equal(await mira.page.getByRole('button',{name:'Join group',exact:true}).count(),0);
  assert.equal(await mira.page.getByRole('button',{name:'Decline invitation',exact:true}).count(),0);
  assert.deepEqual((await mira.page.getByRole('button').allTextContents()).map(value=>value.trim()),['Refresh group status']);
  const uncertainGets=requests.filter(request=>request.actor==='mira'&&request.groupId===joinedGroup&&request.method==='GET').length;
  const focusFetches=await mira.page.evaluate(()=>{let count=0;const original=window.fetch;window.fetch=(...args)=>{count++;return original(...args)};window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));return count;});
  assert.equal(focusFetches,0,'focus and visibility changes must not trigger membership writes or automatic polling while uncertain');
  assert.equal(requests.filter(request=>request.actor==='mira'&&request.groupId===joinedGroup&&request.method==='GET').length,uncertainGets);
  assert.equal(writes.filter(write=>write.actor==='mira'&&write.groupId===joinedGroup&&write.operation==='join').length,1);
  assert.deepEqual(writes.filter(write=>write.actor==='mira'&&write.groupId===joinedGroup).map(write=>write.operation),['join']);
  await mira.page.getByRole('button',{name:'Refresh group status',exact:true}).click();
  await mira.page.getByRole('alert').getByText(uncertainCopy).waitFor();
  assert.equal(writes.filter(write=>write.actor==='mira'&&write.groupId===joinedGroup&&write.operation==='join').length,1,'a failed status read never retries join');
  await mira.page.getByRole('button',{name:'Refresh group status',exact:true}).click();
  await mira.page.getByRole('region',{name:'Group availability'}).waitFor();
  assert.equal(await mira.page.getByRole('button',{name:'Leave group',exact:true}).count(),1);
  assert.equal(await mira.page.getByRole('button',{name:'Join group',exact:true}).count(),0);
  await mira.page.reload();
  await mira.page.getByRole('button',{name:'Leave group',exact:true}).waitFor();
  const owner=await open('sam',joinedGroup);
  await owner.page.getByRole('region',{name:'Group access'}).getByText('mira · Joined',{exact:true}).waitFor();

  mira.state.loseAck='leave';mira.state.failStatusGets=0;mira.state.statusFailuresAfterAck=1;
  await mira.page.getByRole('button',{name:'Leave group',exact:true}).click();
  await mira.page.getByRole('alert').getByText(uncertainCopy).waitFor();
  await mira.page.getByRole('button',{name:'Refresh group status',exact:true}).waitFor();
  assert.equal(await mira.page.getByRole('button',{name:'Leave group',exact:true}).count(),0);
  assert.equal(writes.filter(write=>write.actor==='mira'&&write.groupId===joinedGroup&&write.operation==='leave').length,1);
  assert.equal((await fixture.request('mira',joinedGroup)).status,404,'the committed leave removes participant access');
  await mira.page.getByRole('button',{name:'Refresh group status',exact:true}).click();
  await mira.page.getByRole('alert').getByText(/no longer available to this account/i).waitFor();
  await mira.page.getByRole('button',{name:'Refresh group status',exact:true}).waitFor({state:'detached'});
  assert.equal(await mira.page.getByRole('region',{name:'Group availability'}).count(),0);
  await owner.page.getByRole('button',{name:'Refresh group'}).click();
  await owner.page.getByRole('region',{name:'Group access'}).getByText('mira · Joined',{exact:true}).waitFor({state:'detached'});

  const lee=await open('lee',declinedGroup);
  lee.state.loseAck='decline';
  await lee.page.getByRole('button',{name:'Decline invitation',exact:true}).click();
  await lee.page.getByRole('alert').getByText(uncertainCopy).waitFor();
  await lee.page.getByRole('button',{name:'Refresh group status',exact:true}).click();
  await lee.page.getByRole('alert').getByText(/no longer available to this account/i).waitFor();
  await lee.page.getByRole('button',{name:'Refresh group status',exact:true}).waitFor({state:'detached'});
  assert.equal(await lee.page.getByRole('button',{name:'Join group',exact:true}).count(),0);
  assert.equal(await lee.page.getByRole('button',{name:'Decline invitation',exact:true}).count(),0);
  assert.equal(writes.filter(write=>write.actor==='lee'&&write.groupId===declinedGroup&&write.operation==='decline').length,1);
  assert.equal((await fixture.request('lee',declinedGroup)).status,404,'the committed decline removes invitation access');
  const ownerAfterDecline=await fixture.request('sam',declinedGroup);
  assert.equal(ownerAfterDecline.status,200);assert.equal((await ownerAfterDecline.json()).members.some(member=>member.actor==='lee'),false);

  const malformed=await open('lee',malformedGroup);
  malformed.state.wrongOutcomeAck='join';
  await malformed.page.getByRole('button',{name:'Join group',exact:true}).click();
  await malformed.page.getByRole('alert').getByText(uncertainCopy).waitFor();
  assert.equal(await malformed.page.getByRole('button',{name:'Join group',exact:true}).count(),0);
  await malformed.page.getByRole('button',{name:'Refresh group status',exact:true}).click();
  await malformed.page.getByRole('region',{name:'Group availability'}).waitFor();
  assert.equal(writes.filter(write=>write.actor==='lee'&&write.groupId===malformedGroup&&write.operation==='join').length,1,'a mismatched 200 response reconciles with GET without repeating join');
  assert.equal((await fixture.request('lee',malformedGroup)).status,200);
  assert.deepEqual(sends,[],'membership recovery must not contact anyone');
  assert.deepEqual(errors,[]);
  await Promise.all([mira.context.close(),owner.context.close(),lee.context.close(),malformed.context.close()]);
});
