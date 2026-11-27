/** Bounded, credential-free reads for the initial public-page watch adapter. */
const HOSTS = new Set(['www.gov.uk', 'www.gov.scot', 'www.gov.wales', 'raw.githubusercontent.com']);
const MAX_BYTES = 250_000;
const ROBOTS_BYTES = 64_000;
const ACTION_PATH = /(?:^|[/._-])(?:login|signin|sign-in|logout|checkout|payment|unsubscribe|register|delete|oauth|token)(?:[/._-]|$)/i;

export function publicWatchUrl(input: unknown): string {
  if (typeof input !== 'string' || input.length > 2048 || /[\u0000-\u0020\u007f]/u.test(input)) throw new TypeError('Use a supported public HTTPS page link.');
  let url: URL;
  try { url = new URL(input); } catch { throw new TypeError('Use a supported public HTTPS page link.'); }
  if (url.protocol !== 'https:' || !HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password || url.port || url.search || url.hash || ACTION_PATH.test(decodeURIComponent(url.pathname))) {
    throw new TypeError('Page watches support public www.gov.uk, www.gov.scot, www.gov.wales and raw.githubusercontent.com links without query parameters.');
  }
  return url.href;
}

export async function readBounded(response: Response, limit: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) { await response.body?.cancel(); throw new Error('The public page is too large to monitor.'); }
  if (!response.body) throw new Error('The public page returned no readable content.');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('The public page is too large to monitor.'); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

/** A declared crawl delay applies between requests, including robots and page. */
export function robotsDelayMs(text: string): number {
  const groups: { agents:string[]; delays:string[] }[] = [];
  let group: { agents:string[]; delays:string[] } | null = null; let directives = false;
  for (const line of text.split(/\r?\n/)) {
    const clean = line.split('#',1)[0].trim(); const separator = clean.indexOf(':'); if (separator < 0) continue;
    const key = clean.slice(0,separator).trim().toLowerCase(), value = clean.slice(separator+1).trim();
    if (key === 'user-agent') { if (!group || directives) { group={agents:[],delays:[]}; groups.push(group); directives=false; } group.agents.push(value.toLowerCase()); }
    else if (group && ['allow','disallow','crawl-delay'].includes(key)) { directives=true; if (key === 'crawl-delay') group.delays.push(value); }
  }
  const own = groups.filter(group=>group.agents.includes('oronwatch'));
  const chosen = own.length ? own : groups.filter(group=>group.agents.includes('*'));
  let delay = 0;
  for (const value of chosen.flatMap(group=>group.delays)) {
    if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error('The site crawl delay could not be interpreted.');
    delay = Math.max(delay, Number(value) * 1000);
  }
  if (!Number.isFinite(delay) || delay > 3_600_000) throw new Error('The site crawl delay could not be interpreted.');
  return Math.ceil(delay);
}

/** Apply the most-specific matching robots rule for our bot, falling back to *. */
export function robotsAllow(text: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; pattern: string }[] }[] = [];
  let group: { agents: string[]; rules: { allow: boolean; pattern: string }[] } | null = null;
  let rulesStarted = false;
  for (const line of text.split(/\r?\n/)) {
    const clean = line.split('#', 1)[0].trim(); const separator = clean.indexOf(':');
    if (separator < 0) continue;
    const key = clean.slice(0, separator).trim().toLowerCase(); const value = clean.slice(separator + 1).trim();
    if (key === 'user-agent') {
      if (!group || rulesStarted) { group = { agents: [], rules: [] }; groups.push(group); rulesStarted = false; }
      group.agents.push(value.toLowerCase());
    } else if (group && (key === 'allow' || key === 'disallow')) {
      rulesStarted = true; if (value) group.rules.push({ allow: key === 'allow', pattern: value });
    }
  }
  const selected = groups.filter(g => g.agents.includes('oronwatch'));
  const candidates = selected.length ? selected : groups.filter(g => g.agents.includes('*'));
  let best = -1; let allowed = true;
  for (const { rules } of candidates) for (const rule of rules) {
    const anchored = rule.pattern.endsWith('$');
    const pattern = (anchored ? rule.pattern.slice(0, -1) : rule.pattern).split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    if (!new RegExp('^' + pattern + (anchored ? '$' : '')).test(path)) continue;
    const specificity = rule.pattern.replace(/[*$]/g, '').length;
    if (specificity > best || specificity === best && rule.allow) { best = specificity; allowed = rule.allow; }
  }
  return allowed;
}

/** Prefer the page's main content so navigation and document metadata do not drive alerts. */
export function publicPageText(body: string, type: string): string {
  if (type !== 'text/html') return body.replace(/\s+/gu, ' ').trim();
  let content = body;
  if (type === 'text/html') {
    content = content.replace(/<(script|style|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<!--[^]*?-->/g, ' ');
    const main = content.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i);
    if (main) content = main[1];
    else {
      const htmlBody = content.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i);
      if (htmlBody) content = htmlBody[1];
    }
    content = content.replace(/<[^>]+>/g, ' ');
  }
  return content.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39|#\d{1,7}|#x[0-9a-f]{1,6});/gi, entity => {
    const named: Record<string,string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ', '&#39;': "'" };
    const lower = entity.toLowerCase(); if (named[lower]) return named[lower];
    const code = lower.startsWith('&#x') ? Number.parseInt(lower.slice(3,-1),16) : Number.parseInt(lower.slice(2,-1),10);
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
  }).replace(/\s+/gu, ' ').trim();
}

type RegisteredPageReader = (url: string, signal: AbortSignal) => Promise<{ url: string; title: string; text: string }>;
export async function readPublicWatchPage(input: unknown, fetcher: typeof fetch = fetch, onPolicy?: (delayMs:number)=>void, registeredReader?: RegisteredPageReader): Promise<{ url: string; content: string; checkedAt: number; crawlDelayMs: number }> {
  const url = publicWatchUrl(input); const parsed = new URL(url);
  const options: RequestInit = { method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'OronWatch', Accept: 'text/html, text/plain;q=0.9' }, signal: AbortSignal.timeout(15_000) };
  let crawlDelayMs = 0;
  const robots = await fetcher(`${parsed.origin}/robots.txt`, options);
  if (robots.status === 404 || robots.status === 410) await robots.body?.cancel();
  else {
    if (!robots.ok || !(robots.headers.get('content-type') || '').toLowerCase().startsWith('text/')) { await robots.body?.cancel(); throw new Error('The site’s monitoring rules could not be checked.'); }
    const rules = await readBounded(robots, ROBOTS_BYTES);
    if (!robotsAllow(rules, parsed.pathname)) throw new Error('This site does not allow this page to be monitored.');
    crawlDelayMs = robotsDelayMs(rules);
    onPolicy?.(crawlDelayMs);
    if (crawlDelayMs > 10_000) throw new Error('The site requires a longer crawl delay than this monitor supports.');
    if (crawlDelayMs) await new Promise(resolve => setTimeout(resolve, crawlDelayMs));
  }
  if (registeredReader) {
    const rendered = await registeredReader(url, options.signal!);
    if (rendered.url !== url || /^(?:just a moment|access denied|attention required|verify you are human)\b/i.test(rendered.title.trim())) {
      throw new Error('The registered website did not return the requested public page.');
    }
    const content = publicPageText(rendered.text, 'text/plain');
    if (!content) throw new Error('The public page contains no readable text.');
    return { url, content, checkedAt: Date.now(), crawlDelayMs };
  }
  const response = await fetcher(url, options);
  if (!response.ok) { await response.body?.cancel(); throw new Error(`The public page could not be read (HTTP ${response.status}).`); }
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['text/html', 'text/plain'].includes(type)) { await response.body?.cancel(); throw new Error('Only public HTML or plain-text pages can be monitored.'); }
  const body = await readBounded(response, MAX_BYTES);
  // A challenge page is not evidence that the requested page changed, even if
  // the server returns HTTP 200. Leave the prior baseline intact.
  if (type === 'text/html' && (/<title\b[^>]*>\s*(?:just a moment|access denied|attention required|verify you are human)/i.test(body) || /(?:id=["'](?:challenge-form|cf-challenge)|class=["'][^"']*cf-challenge)/i.test(body))) throw new Error('The public page is blocked by a verification challenge.');
  const content = publicPageText(body, type);
  if (!content) throw new Error('The public page contains no readable text.');
  return { url, content, checkedAt: Date.now(), crawlDelayMs };
}
