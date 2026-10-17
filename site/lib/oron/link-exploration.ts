/**
 * Bounded exploration of public links that were already extracted from an
 * authorized private source. This is intentionally not a web-search client:
 * it never turns private mail content into a search query or forwards cookies,
 * credentials, or a Referer header. Callers must supply the source provenance
 * for each seed and retain the returned trace with the task outcome.
 */

export type TrustedLinkSeed = {
  /** Exact URL extracted from an authorized source document, never user text. */
  url: string;
  sourceId: string;
  documentId?: string;
  label?: string;
};

export type LinkExplorationOptions = {
  fetcher?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  maxDepth?: number;
  maxFetches?: number;
  maxRedirects?: number;
  maxPageBytes?: number;
  maxTotalBytes?: number;
  /** Concurrent public requests. Results retain discovery priority order. */
  concurrency?: number;
  /** Extra public hosts a caller explicitly allowed for this task. */
  allowedHosts?: string[];
};

export type LinkTrace = {
  url: string;
  requestedUrl: string;
  /** Sanitized actual request destination (for example GitHub raw content). */
  fetchUrl?: string;
  sourceId: string;
  documentId?: string;
  depth: number;
  status: number | null;
  contentType?: string;
  bytes: number;
  truncated: boolean;
  kind: "seed" | "linked";
  outcome: "fetched" | "redirect" | "skipped" | "failed";
  detail?: string;
};

export type ExploredPage = {
  url: string;
  requestedUrl: string;
  fetchUrl: string;
  sourceId: string;
  documentId?: string;
  depth: number;
  status: number;
  contentType: string;
  content: string;
  bytes: number;
  truncated: boolean;
  classification: "config" | "architecture" | "readme" | "documentation" | "other";
};

export type LinkExplorationResult = {
  pages: ExploredPage[];
  trace: LinkTrace[];
  complete: boolean;
  coverage: string[];
};

type QueueItem = TrustedLinkSeed & { depth: number; kind: "seed" | "linked"; requestedUrl: string };

const DEFAULTS = {
  timeoutMs: 30_000,
  maxDepth: 3,
  maxFetches: 8,
  maxRedirects: 3,
  maxPageBytes: 250_000,
  maxTotalBytes: 1_500_000,
  concurrency: 3,
} as const;

const CONTENT_TYPES = /^(?:text\/(?:plain|html|markdown)|application\/(?:json|(?:[a-z.+-]+\+)?json|xml))/i;
const RELEVANT_LINK = /(?:config(?:uration)?|readme|architecture|model|event|hackathon|challenge|video|real[-\s]?time|intelligence|docs?|guide|setup|reference|requirements?)/i;
// This is intentionally a small, product-owned catalogue. `allowedHosts` can
// narrow a task's scope but cannot turn an arbitrary email link into a fetch.
const TRUSTED_PUBLIC_HOSTS = new Set([
  "github.com", "api.github.com", "raw.githubusercontent.com", "luma.link", "luma.com", "tokensand.com", "www.tokensand.com",
  "docs.nvidia.com", "developer.nvidia.com", "nvidia.com", "www.nvidia.com", "vastdata.com", "www.vastdata.com",
]);
const ACTION_OR_SECRET_URL = /(?:^|[/?&=._-])(?:access[_-]?token|token|sig(?:nature)?|auth(?:orize|entication)?|api[_-]?key|password|oauth|login|unsubscribe|register|rsvp|checkout|purchase|payment)(?:[/?&=._-]|$)/i;

function isPrivateIpv4(host: string) {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isPublicHttps(value: string): URL | null {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (url.protocol !== "https:" || !host || host.includes(":") || /^\d+(?:\.\d+){3}$/.test(host) || url.username || url.password || url.port ||
      host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      isPrivateIpv4(host) || host === "::1" || host === "::" ||
      host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return null;
    url.hash = "";
    return url;
  } catch { return null; }
}

function isTrustedPublicUrl(value: string, allowedHosts: ReadonlySet<string>, permitOpaqueLuma = false): URL | null {
  const url = isPublicHttps(value);
  if (!url || !TRUSTED_PUBLIC_HOSTS.has(url.hostname.toLowerCase()) || !allowedHosts.has(url.hostname.toLowerCase())) return null;
  const hasSensitivePart = ACTION_OR_SECRET_URL.test(`${url.pathname}${url.search}`);
  // A user can explicitly ask us to follow a short Luma invite. The opaque URL
  // is used only for this transient request and is redacted from all receipts.
  if (hasSensitivePart && !(permitOpaqueLuma && url.hostname.toLowerCase() === "luma.link")) return null;
  return url;
}

/** URLs from email often have opaque tracking parameters; don't persist them. */
function safeUrl(value: URL | string) {
  const url = typeof value === "string" ? new URL(value) : new URL(value.href);
  url.search = ""; url.hash = "";
  return url.href;
}

/** GitHub's HTML blob pages are converted to public raw content for bounded reading. */
function githubFetchUrl(url: URL) {
  if (url.hostname.toLowerCase() !== "github.com") return url;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length === 2) {
    const [owner, repo] = parts;
    return new URL(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents`);
  }
  if (parts.length === 4 && parts[2] === "tree") {
    const [owner, repo, , ref] = parts;
    if (owner && repo && ref) return new URL(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents?ref=${encodeURIComponent(ref)}`);
  }
  if (parts.length < 5 || parts[2] !== "blob") return url;
  const [owner, repo, , ref, ...path] = parts;
  if (!owner || !repo || !ref || !path.length) return url;
  return new URL(`https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(ref)}/${path.map(encodeURIComponent).join("/")}`);
}

function sameHost(a: URL, b: URL) { return a.hostname.toLowerCase() === b.hostname.toLowerCase(); }

function decodeHtml(value: string) {
  return value.replace(/&(?:amp|quot|#39|lt|gt);/g, (entity) => ({ "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" })[entity] || entity);
}

function textContent(value: string) {
  return decodeHtml(value)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function classify(url: string, content: string): ExploredPage["classification"] {
  const value = `${url}\n${content.slice(0, 4_000)}`.toLowerCase();
  if (/\bconfig(?:uration)?\b|\.(?:ya?ml|json|toml|ini|env)\b/.test(value)) return "config";
  if (/\barchitecture\b/.test(value)) return "architecture";
  if (/\breadme\b/.test(value)) return "readme";
  if (/\b(?:docs?|guide|reference)\b/.test(value)) return "documentation";
  return "other";
}

function linkedUrls(content: string, base: URL): { url: URL; label: string }[] {
  const found: { url: URL; label: string }[] = [];
  const add = (target: string, label: string) => {
    const url = isPublicHttps(new URL(decodeHtml(target), base).href);
    if (url && RELEVANT_LINK.test(`${label}\n${url.pathname}`)) found.push({ url, label });
  };
  for (const match of content.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) add(match[1], textContent(match[2]));
  for (const match of content.matchAll(/\[([^\]]{1,300})\]\((https:\/\/[^\s)]+)\)/g)) add(match[2], match[1]);
  // GitHub's public HTML carries the actual file tree before its rendered
  // links. Parse this inert JSON only as same-repository URL leads.
  if (base.hostname === 'github.com') {
    const baseParts = base.pathname.split('/').filter(Boolean), [owner, repo] = baseParts;
    for (const match of content.matchAll(/<script\b[^>]*data-target=["']react-app\.embeddedData["'][^>]*>([\s\S]*?)<\/script>/g)) {
      try {
        const payload = JSON.parse(match[1]).payload;
        const route = payload?.codeViewRepoRoute, identity = payload?.codeViewLayoutRoute?.repo;
        const ref = route?.refInfo?.name;
        if (identity?.name !== repo || String(identity?.ownerLogin).toLowerCase() !== owner?.toLowerCase() || typeof ref !== 'string' || !/^[\w.-]{1,100}$/.test(ref)) continue;
        if (baseParts[2] === 'tree' && ref !== decodeURIComponent(baseParts[3] || '')) continue;
        for (const entry of (Array.isArray(route?.tree?.items) ? route.tree.items : []).slice(0,100)) {
          if (entry?.contentType !== 'file' || typeof entry.path !== 'string' || entry.path.length > 300) continue;
          const parts = entry.path.split('/');
          if (parts.some((part:string) => !part || part === '.' || part === '..')) continue;
          add(`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${encodeURIComponent(ref)}/${parts.map(encodeURIComponent).join('/')}`,entry.path);
        }
      } catch { /* Partial or unrelated script data supplies no leads. */ }
    }
  }
  // GitHub contents API is deliberately used for repository roots so the
  // explorer discovers actual files rather than scraping a large UI page.
  try {
    const parsed: unknown = JSON.parse(content);
    if (Array.isArray(parsed)) for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as {name?: unknown; html_url?: unknown; type?: unknown};
      if (row.type === "file" && typeof row.name === "string" && typeof row.html_url === "string") add(row.html_url, row.name);
    }
  } catch { /* HTML and Markdown are expected most of the time. */ }
  return found;
}

function linkPriority(link: { url: URL; label: string }) {
  const parts = link.url.pathname.split('/').filter(Boolean);
  // A repository name such as "builders-challenge" is shared by every file;
  // score the actual resource so it cannot erase the decisive-file priority.
  const resource = link.url.hostname === 'github.com' && ['blob', 'tree'].includes(parts[2]) ? parts.slice(4).join('/') : link.url.pathname;
  const value = `${link.label}\n${resource}`.toLowerCase();
  if (/config(?:uration)?|\.(?:ya?ml|json|toml|ini|env)\b/.test(value)) return 6;
  if (/architecture/.test(value)) return 5;
  if (/event|challenge|hackathon|video|real[-\s]?time|intelligence/.test(value)) return 4;
  if (/readme/.test(value)) return 3;
  return 1;
}

function navigationUrl(url: URL) {
  const host = url.hostname.toLowerCase(), path = url.pathname.toLowerCase().replace(/\/$/, "");
  return host === "luma.com" && /\/(?:discover|tokensand|calendar|communities|about|terms|privacy)$/.test(path) ||
    (host === "www.vastdata.com" && /^\/(?:events|about|company|careers)$/.test(path));
}

async function readBounded(response: Response, limit: number, readPrefix = false): Promise<{ text: string; bytes: number; truncated: boolean }> {
  const declared = Number(response.headers.get("content-length"));
  if (!readPrefix && Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    return { text: "", bytes: 0, truncated: true };
  }
  if (!response.body) return { text: "", bytes: 0, truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0, truncated = false;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      const available = Math.max(0, limit - bytes);
      if (item.value.byteLength > available) {
        if (available) chunks.push(item.value.slice(0, available));
        bytes += available; truncated = true; await reader.cancel(); break;
      }
      chunks.push(item.value); bytes += item.value.byteLength;
    }
  } finally { reader.releaseLock(); }
  const merged = new Uint8Array(bytes); let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(merged), bytes, truncated };
}

/**
 * Fetches a small, provenance-bound public link graph. Failures are traceable
 * incomplete coverage, rather than an exception that erases otherwise useful
 * evidence. Independent candidates are requested in small ordered waves; their
 * responses are integrated in discovery order so receipts remain reproducible.
 */
export async function exploreSourceLinks(seeds: TrustedLinkSeed[], options: LinkExplorationOptions = {}): Promise<LinkExplorationResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
  const maxDepth = options.maxDepth ?? DEFAULTS.maxDepth;
  const maxFetches = options.maxFetches ?? DEFAULTS.maxFetches;
  const maxRedirects = options.maxRedirects ?? DEFAULTS.maxRedirects;
  const maxPageBytes = options.maxPageBytes ?? DEFAULTS.maxPageBytes;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULTS.maxTotalBytes;
  const concurrency = options.concurrency ?? DEFAULTS.concurrency;
  if (![timeoutMs, maxDepth, maxFetches, maxRedirects, maxPageBytes, maxTotalBytes, concurrency].every((value) => Number.isInteger(value) && value > 0)) throw new TypeError("Link exploration limits must be positive integers.");
  const now = options.now ?? Date.now, started = now(), fetcher = options.fetcher ?? fetch;
  const initialTrace: LinkTrace[] = [], coverage: string[] = [];
  const permitted = new Set((options.allowedHosts?.length ? options.allowedHosts : [...TRUSTED_PUBLIC_HOSTS])
    .map((host) => host.toLowerCase()).filter((host) => TRUSTED_PUBLIC_HOSTS.has(host)));
  const queue: QueueItem[] = [];
  for (const seed of seeds) {
    const url = isTrustedPublicUrl(seed.url, permitted, true);
    if (url) queue.push({ ...seed, url: url.href, requestedUrl: url.href, depth: 0, kind: "seed" });
    else {
      initialTrace.push({url: "(unsupported public link)", requestedUrl: "(unsupported public link)", sourceId: seed.sourceId, documentId: seed.documentId, depth: 0, status: null, bytes: 0, truncated: false, kind: "seed", outcome: "skipped", detail: "The link host or URL shape is not approved for exploration."});
      coverage.push("A linked public host or URL shape is not approved for exploration.");
    }
  }
  const seen = new Set<string>();
  type Work = { item: QueueItem; current: URL; redirects: number; htmlFallback: boolean; trace: LinkTrace[]; page?: ExploredPage; complete: boolean };
  type Attempt = { work: Work; target: URL; response?: Response; failed: boolean };
  const work: Work[] = [], active: Work[] = [];
  let totalBytes = 0, reservedBytes = 0, attempts = 0, stopped = false;
  const stopForRequestBudget = () => {
    if (!stopped) coverage.push(`Exploration stopped after ${maxFetches} public requests.`);
    stopped = true;
  };
  // Every dispatch reserves its request slot before any asynchronous work starts.
  const reserveFetch = () => attempts < maxFetches ? (++attempts, true) : false;
  // A body reserves its full read limit before it is consumed, so simultaneous
  // response handling can never exceed the global byte cap.
  const reserveBody = () => {
    const limit = Math.min(maxPageBytes, Math.max(0, maxTotalBytes - totalBytes - reservedBytes));
    reservedBytes += limit;
    return limit;
  };
  const traceFor = (state: Work, entry: Omit<LinkTrace, "sourceId" | "documentId" | "depth" | "kind">) => {
    state.trace.push({ ...state.item, ...entry });
  };
  const startCandidates = () => {
    while (active.length < concurrency && queue.length) {
      const item = queue.shift()!;
      const candidate = isTrustedPublicUrl(item.url, permitted, item.kind === "seed");
      if (!candidate || seen.has(candidate.href)) continue;
      seen.add(candidate.href);
      const state: Work = { item, current: candidate, redirects: 0, htmlFallback: false, trace: [], complete: false };
      work.push(state); active.push(state);
    }
  };
  const followUpReservation = (state: Work) => {
    const redirectsRemaining = maxRedirects - state.redirects;
    const canFallBackFromGitHubApi = !state.htmlFallback && githubFetchUrl(state.current).hostname === "api.github.com";
    return redirectsRemaining + (canFallBackFromGitHubApi ? 1 : 0);
  };
  while ((queue.length || active.length) && !stopped) {
    if (now() - started >= timeoutMs) { coverage.push("The public link exploration deadline elapsed before every candidate could be read."); break; }
    startCandidates();
    if (!active.length) break;
    const wave: Attempt[] = [];
    for (let index = 0; index < active.length; index++) {
      const state = active[index];
      // Keep the full bounded follow-up path available for earlier candidates:
      // their remaining redirects and, for a GitHub root/tree API request, its
      // one public HTML fallback. This preserves discovery priority under a
      // tight global request cap.
      const earlierFollowUps = active.slice(0, index).reduce((sum, earlier) => sum + followUpReservation(earlier), 0);
      if (attempts + earlierFollowUps >= maxFetches) break;
      if (!reserveFetch()) { stopForRequestBudget(); break; }
      const target = state.htmlFallback ? new URL(safeUrl(state.current)) : githubFetchUrl(state.current);
      wave.push({ work: state, target, failed: false });
    }
    if (!wave.length) break;
    await Promise.all(wave.map(async (attempt) => {
      try {
        attempt.response = await fetcher(attempt.target.href, { method: "GET", redirect: "manual", headers: { Accept: "text/html, text/plain, text/markdown, application/json;q=0.9, */*;q=0.1", "User-Agent": "Oron public-link reader" }, signal: AbortSignal.timeout(Math.max(100, timeoutMs - (now() - started))) });
      } catch { attempt.failed = true; }
    }));
    // Process each completed wave in dispatch order, rather than response timing.
    for (const attempt of wave) {
      const state = attempt.work, item = state.item, current = state.current, fetchTarget = attempt.target;
      if (attempt.failed || !attempt.response) {
        traceFor(state, { url: safeUrl(current), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: safeUrl(fetchTarget), status: null, bytes: 0, truncated: false, outcome: "failed", detail: "The public link could not be reached." });
        coverage.push(`Could not read ${current.hostname}.`); state.complete = true; continue;
      }
      const response = attempt.response;
      if (!state.htmlFallback && fetchTarget.hostname === "api.github.com" && [403, 429].includes(response.status)) {
        traceFor(state, { url: safeUrl(current), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: safeUrl(fetchTarget), status: response.status, bytes: 0, truncated: false, outcome: "failed", detail: "Public GitHub API unavailable; trying its public HTML file listing." });
        await response.body?.cancel(); state.htmlFallback = true; continue;
      }
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        const destination = response.headers.get("location");
        const next = destination ? isTrustedPublicUrl(new URL(destination, current).href, permitted, item.kind === "seed") : null;
        traceFor(state, { url: safeUrl(current), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: safeUrl(fetchTarget), status: response.status, bytes: 0, truncated: false, outcome: "redirect", detail: next ? undefined : "Redirect target was not a public HTTPS URL." });
        if (!next) { coverage.push(`A redirect from ${current.hostname} was not safe to follow.`); state.complete = true; continue; }
        state.current = next; state.redirects++;
        if (state.redirects > maxRedirects) {
          traceFor(state, { url: safeUrl(next), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: safeUrl(state.htmlFallback ? next : githubFetchUrl(next)), status: null, bytes: 0, truncated: false, outcome: "skipped", detail: "Redirect limit reached." });
          coverage.push(`Redirect limit reached for ${safeUrl(item.requestedUrl)}.`); state.complete = true;
        }
        continue;
      }
      const completedFetchUrl = safeUrl(state.htmlFallback ? current : githubFetchUrl(current));
      const contentType = response.headers.get("content-type") ?? "";
      if (!response.ok) {
        traceFor(state, { url: safeUrl(current), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: completedFetchUrl, status: response.status, bytes: 0, truncated: false, outcome: "failed", detail: `HTTP ${response.status}.` });
        coverage.push(`${current.hostname} returned HTTP ${response.status}.`); state.complete = true; continue;
      }
      if (!CONTENT_TYPES.test(contentType)) {
        await response.body?.cancel(); traceFor(state, { url: safeUrl(current), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: completedFetchUrl, status: response.status, contentType, bytes: 0, truncated: false, outcome: "skipped", detail: "Unsupported content type." });
        coverage.push(`${current.hostname} returned an unsupported content type.`); state.complete = true; continue;
      }
      const remaining = reserveBody();
      if (!remaining) {
        await response.body?.cancel(); traceFor(state, { url: safeUrl(current), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: completedFetchUrl, status: response.status, contentType, bytes: 0, truncated: false, outcome: "skipped", detail: "Total byte budget reached." });
        coverage.push("The public link byte budget was reached."); state.complete = true; continue;
      }
      const listingFallback = state.htmlFallback && current.hostname === "github.com" && /html/i.test(contentType);
      let body: { text: string; bytes: number; truncated: boolean };
      try { body = await readBounded(response, remaining, listingFallback); }
      catch {
        reservedBytes -= remaining;
        traceFor(state, { url: safeUrl(current), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: completedFetchUrl, status: response.status, contentType, bytes: 0, truncated: false, outcome: "failed", detail: "The public link body could not be read." });
        coverage.push(`Could not read the response body from ${current.hostname}.`); state.complete = true; continue;
      }
      reservedBytes -= remaining; totalBytes += body.bytes;
      const content = /html/i.test(contentType) ? textContent(body.text) : body.text.replace(/\s+/g, " ").trim();
      state.page = { ...item, url: safeUrl(current), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: completedFetchUrl, status: response.status, contentType, content, bytes: body.bytes, truncated: body.truncated, classification: classify(current.href, content) };
      traceFor(state, { url: safeUrl(current), requestedUrl: safeUrl(item.requestedUrl), fetchUrl: completedFetchUrl, status: response.status, contentType, bytes: body.bytes, truncated: body.truncated, outcome: "fetched" });
      if (body.truncated) coverage.push(`${current.hostname} was truncated to the configured byte budget.`);
      state.complete = true;
      if (item.depth >= maxDepth || body.truncated && !listingFallback || !content && !listingFallback) continue;
      for (const link of linkedUrls(body.text, current).sort((a, b) => linkPriority(b) - linkPriority(a) || a.url.href.localeCompare(b.url.href) || a.label.localeCompare(b.label))) {
        const trusted = isTrustedPublicUrl(link.url.href, permitted);
        const allowed = trusted && (sameHost(trusted, current) || permitted.has(trusted.hostname.toLowerCase()));
        if (allowed && !navigationUrl(trusted) && !seen.has(trusted.href)) queue.push({ url: trusted.href, requestedUrl: trusted.href, sourceId: item.sourceId, documentId: item.documentId, label: link.label, depth: item.depth + 1, kind: "linked" });
      }
    }
    for (let index = active.length - 1; index >= 0; index--) if (active[index].complete) active.splice(index, 1);
  }
  if ((queue.length || active.length) && !stopped) stopForRequestBudget();
  const pages = work.flatMap((state) => state.page ? [state.page] : []);
  const trace = [...initialTrace, ...work.flatMap((state) => state.trace)];
  return { pages, trace, complete: coverage.length === 0, coverage };
}
