import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const require = createRequire(import.meta.url);
const requireAgentRuntime = createRequire(new URL('../../agent-runtime-service/package.json', import.meta.url));

function loadPlaywright() {
  try {
    return requireAgentRuntime('playwright');
  } catch {
    try {
      return require('playwright');
    } catch {
      return require(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
    }
  }
}

export const playwright = loadPlaywright();
const origin = 'https://history-ui.example.test';
const scriptPath = '/fixture.js';

export function componentEntry(filename, props = {}) {
  return [
    `import Component from ${JSON.stringify('/app/' + filename)};`,
    `createRoot(document.getElementById('root')).render(React.createElement(Component, ${JSON.stringify(props)}));`,
  ].join('\n');
}

export async function mountHistoricalUi(t, {
  source, respond, plugins = [], timeZone = 'Europe/London', clock,
}) {
  const entry = 'virtual:oron-historical-ui';
  const virtual = '\0' + entry;
  const result = await build({
    root: process.cwd(),
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    resolve: { alias: { '@': process.cwd() } },
    plugins: [react(), ...plugins, {
      name: 'oron-historical-ui',
      resolveId(id) {
        if (id === entry) return virtual;
      },
      load(id) {
        if (id !== virtual) return;
        return [
          "import React from 'react';",
          "import { createRoot } from 'react-dom/client';",
          source,
        ].join('\n');
      },
    }],
    build: {
      write: false,
      minify: false,
      rollupOptions: { input: entry, output: { inlineDynamicImports: true } },
    },
  });
  const { code } = (Array.isArray(result) ? result[0] : result).output.find(part => part.isEntry);
  const browser = await playwright.chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'en-GB', serviceWorkers: 'block', timezoneId: timeZone });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  if (clock) await page.clock.install({ time: clock });
  const unexpected = [];
  page.on('pageerror', error => unexpected.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname === '/') return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><div id="root"></div><script type="module" src="' + scriptPath + '"></script>',
      });
      if (url.pathname === scriptPath) return route.fulfill({ contentType: 'application/javascript', body: code });
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 404 });
      const reply = await respond?.(request, url);
      if (reply !== undefined) return route.fulfill(reply);
    }
    unexpected.push(request.method() + ' ' + url.href);
    return route.abort();
  });
  await page.goto(origin);
  return { page, unexpected };
}
