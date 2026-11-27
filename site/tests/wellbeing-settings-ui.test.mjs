import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); }
catch { playwright = require(join(process.env.HOME, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

test('private Settings reviews local steps and preserves a chosen question through journal edit and export', async t => {
  const server = await createServer({configFile:false, root:process.cwd(), plugins:[react()], resolve:{alias:{'@':process.cwd()}}, server:{host:'127.0.0.1', port:0}});
  await server.listen();
  t.after(() => server.close());
  const browser = await playwright.chromium.launch({headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const today = '2026-03-08';
  const journal = {today, entries:[], overview:null, preferences:{enabled:true, overview:false}};
  const health = {enabled:true, revision:'v1', snapshot:null};
  const journalSaves = [];
  let healthWrites = 0;
  let healthReads = 0;
  await page.route('**/api/journal**', async route => {
    const request = route.request();
    if (request.method() !== 'GET') {
      const body = request.postDataJSON();
      journal.entries = [{...body, id:'entry', revision:'v1'}];
      journalSaves.push(body.requestId);
      if (journalSaves.length === 1) return route.abort('connectionreset');
    }
    await route.fulfill({json:journal});
  });
  await page.route('**/api/healthkit', async route => {
    const request = route.request();
    if (request.method() === 'GET' && ++healthReads === 1) {
      return route.fulfill({status:503, json:{error:'Temporarily unavailable'}});
    }
    if (request.method() === 'POST') { healthWrites++; health.snapshot = request.postDataJSON().snapshot; }
    await route.fulfill({json:health});
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/tests/wellbeing-settings-harness.html');
  await page.getByRole('button',{name:'Retry Apple Health settings'}).click();
  await page.getByText('Where do I get the step file?').click();
  await page.getByText('On My iPhone → Oron Health → Reviewed exports').waitFor();
  assert.equal(healthWrites,0);
  const prompt = page.getByLabel('Reflection question (optional)');
  const goal = page.getByLabel('Growth goal (optional)');
  await goal.fill('Practice drawing after class');
  assert.equal(await page.locator('option[value="What small step would I like to try next?"]').count(),1);
  await prompt.fill('What did I enjoy about studying?');
  await page.getByLabel('Reflection', {exact:true}).fill('Working together.');
  await page.getByRole('button',{name:'Save entry'}).click();
  await page.getByRole('button',{name:'Refresh journal'}).waitFor();
  await page.getByRole('button',{name:'Save entry'}).click();
  assert.match(journalSaves[0],/^[0-9a-f-]{36}$/);
  assert.deepEqual(journalSaves,[journalSaves[0],journalSaves[0]]);
  const saved = page.getByRole('region',{name:'Saved journal entries'});
  await saved.getByText('What did I enjoy about studying?').waitFor();
  await saved.getByRole('button',{name:/Edit/}).click();
  assert.equal(await prompt.inputValue(),'What did I enjoy about studying?');
  assert.equal(await goal.inputValue(),'Practice drawing after class');
  const downloadEvent = page.waitForEvent('download');
  await saved.getByRole('button',{name:'Export entries as JSON'}).click();
  const file = await downloadEvent;
  const stream = await file.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const exported = JSON.parse(Buffer.concat(chunks).toString())[0];
  assert.equal(exported.prompt,'What did I enjoy about studying?');
  assert.equal(exported.growthGoal,'Practice drawing after class');
  const snapshot = {format:'oron.apple-health.steps.v1',generatedAt:today+'T12:00:00Z',timeZone:'UTC',
    days:[0,null,6000,null,6000,22,null].map((steps,index)=>({date:'2026-03-0'+(index+1),steps}))};
  await page.getByLabel('Choose your reviewed Oron Health JSON file').setInputFiles({
    name:'review.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snapshot)),
  });
  const review = page.getByRole('region',{name:'Review step totals'});
  await review.getByText('Weekly step overview').click();
  await review.getByText(/4 of 7 days.*0 to 6,000 steps.*2026-03-03, 2026-03-05/).waitFor();
  assert.equal(healthWrites,0);
  await review.getByRole('button',{name:'Save these totals in Oron'}).click();
  await page.getByRole('region',{name:'Saved step totals'}).waitFor();
  assert.equal(healthWrites,1);
  assert.deepEqual(errors,[]);
});


test('the weekly overview links ratings and growth reflections and hides evidence when turned off', async t => {
  const server = await createServer({configFile:false, root:process.cwd(), plugins:[react()], resolve:{alias:{'@':process.cwd()}}, server:{host:'127.0.0.1', port:0}});
  await server.listen();
  t.after(() => server.close());
  const browser = await playwright.chromium.launch({headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const date = '2026-03-08';
  const entries = [
    {id:'earlier',revision:'v1',date,mood:1,note:'Earlier entry',growthGoal:'Make time to read'},
    {id:'later',revision:'v1',date,mood:4,note:'Later entry'},
    {id:'unrated',revision:'v1',date,mood:null,note:'Unrated entry',growthGoal:'Make time to read'},
  ];
  const overview = {entryCount:3,ratingCount:2,dates:[date],range:null,comparison:null,
    evidence:[{date,entryId:'earlier',entryIds:['earlier','later']}],
    growth:[{goal:'Make time to read',evidence:[{id:'earlier',date},{id:'unrated',date}]}]};
  let preferences = {enabled:true,overview:true};
  await page.route('**/api/journal**', async route => {
    if (route.request().method() === 'POST') {
      preferences = route.request().postDataJSON();
      return route.fulfill({json:preferences});
    }
    await route.fulfill({json:{today:date,entries,preferences,overview:preferences.overview?overview:null}});
  });
  await page.route('**/api/healthkit', route=>route.fulfill({json:{enabled:false,revision:null,snapshot:null}}));
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/tests/wellbeing-settings-harness.html');

  const report = page.getByRole('region',{name:'Seven-day overview'});
  await report.getByText('Ratings on 1 of 7 days.').waitFor();
  await report.getByText('View this week’s ratings').click();
  const evidence = report.getByRole('button',{name:/View entry/});
  assert.equal(await evidence.count(),2);
  await report.getByRole('button',{name:'View entry 1 of 2 from 2026-03-08, rating 1 out of 5'}).click();
  await page.waitForFunction(()=>document.activeElement?.id==='oron-journal-entry-earlier');
  await report.getByRole('button',{name:'View entry 2 of 2 from 2026-03-08, rating 4 out of 5'}).click();
  await page.waitForFunction(()=>document.activeElement?.id==='oron-journal-entry-later');

  const growth = report.getByRole('region',{name:'Growth reflections'});
  await growth.getByText('Make time to read · 2 entries').click();
  await growth.getByRole('button',{name:'View reflection 2 for Make time to read from 2026-03-08'}).press('Enter');
  await page.waitForFunction(()=>document.activeElement?.id==='oron-journal-entry-unrated');

  await page.getByRole('button',{name:'Turn off weekly overview'}).click();
  await report.waitFor({state:'detached'});
  await page.getByRole('region',{name:'Saved journal entries'}).getByText('Unrated entry').waitFor();
});
