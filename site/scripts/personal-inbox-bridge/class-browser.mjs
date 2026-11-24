import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import path from 'node:path';

const ORIGIN = 'https://venio.kcl.ac.uk';

export async function openClassBrowser({directory,modulePath,now=Date.now}) {
  const require = createRequire(import.meta.url);
  const {chromium} = require(modulePath || path.join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
  const context = await chromium.launchPersistentContext(directory,{headless:false});
  const page = await context.newPage();
  await page.goto(ORIGIN,{waitUntil:'domcontentloaded',timeout:15_000});
  let preparedWindow = null;
  return {
    close:()=>context.close(),
    prepare:async window=>{
      const active = window?.classes?.filter(item=>item.start <= now()+30_000 && now() < item.end) ?? [];
      const key = active.map(item=>item.id).sort().join('|');
      if (key && key !== preparedWindow) {
        await page.goto(ORIGIN,{waitUntil:'domcontentloaded',timeout:10_000});
        preparedWindow = key;
      }
    },
    fill:request=>fillClassCode(page,{...request,now})
  };
}

/** Fill a unique code field on the prepared official page and read it back. */
export async function fillClassCode(page,{code,deadlineAt,signal,now=Date.now}) {
  const current = () => !signal.aborted && now() < deadlineAt && new URL(page.url()).origin === ORIGIN;
  if (!/^\d{4}$/.test(code) || !current()) return {status:'unavailable'};
  const timeout = () => Math.max(1,Math.min(1000,deadlineAt-now()));
  let fields = page.getByRole('textbox',{name:/code/i});
  if (await fields.count() === 0) {
    const attend = page.getByRole('button',{name:/^attend$/i});
    if (await attend.count() !== 1 || !current()) return {status:'unavailable'};
    await attend.click({timeout:timeout()});
    if (!current()) return {status:'unavailable'};
    fields = page.getByRole('textbox',{name:/code/i});
  }
  if (await fields.count() !== 1 || !current()) return {status:'unavailable'};
  await fields.fill(code,{timeout:timeout()});
  if (!current()) return {status:'unavailable'};
  return {status:await fields.inputValue({timeout:timeout()}) === code ? 'filled' : 'unavailable'};
}
