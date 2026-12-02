import { gmailInlineBody } from './gmail-inline-body';
import type {Data} from './store';
export interface SourceDocument {
  id: string;
  title: string;
  url: string;
  content: string;
  updatedAt: string | null;
  metadata: Record<string, unknown>;
}

export interface ProviderClientOptions {
  fetcher?: typeof fetch;
  /** Optional operation-wide read deadline, composed with the per-request timeout. */
  signal?: AbortSignal;
  maxResponseBytes?: number;
  maxContentChars?: number;
  timeoutMs?: number;
  maxPages?: number;
  maxDepth?: number;
}

export type ProviderFailureCode = 'illegal_invocation' | 'request_context' | 'connection_lost' | 'timeout' | 'subrequest_limit' | 'network' | 'unknown';

export class ProviderApiError extends Error {
  readonly provider: "Notion" | "Google";
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly safeCode?: ProviderFailureCode;

  constructor(
    provider: "Notion" | "Google",
    message: string,
    status = 0,
    retryAfterSeconds?: number,
    safeCode?: ProviderFailureCode,
  ) {
    super(message);
    this.name = "ProviderApiError";
    this.provider = provider;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.safeCode = safeCode;
  }
}

/** A bounded Google search reached its page limit before proving the empty result complete. */
export class GoogleIncompleteSearchError extends ProviderApiError {
  constructor(){super('Google','Gmail search results are incomplete; no complete empty result can be confirmed.',206);this.name='GoogleIncompleteSearchError';}
}

const NOTION_VERSION = "2026-03-11";
const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;
const DEFAULT_MAX_CONTENT_CHARS = 20_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_ITEMS = 20;
const GMAIL_DETAIL_CONCURRENCY = 3;
const MAX_CALENDAR_PART_CHARS = 64_000;
const MAX_CALENDAR_ATTACHMENT_BYTES = 256_000;
const MAX_CALENDAR_ATTACHMENTS = 2;
const MAX_NOTION_BLOCK_PAGES = 10;
const NOTION_ID_RE = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{5,200}$/;
const GOOGLE_QUOTA_REASONS = new Set(["dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"]);

function cleanText(value: string, limit: number): string {
  const clean = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  return clean.length > limit ? `${clean.slice(0, limit)}\n…[truncated]` : clean;
}

function plainObject(value: unknown): Data {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Data)
    : {};
}

/** Reads only Google's stable machine reason, never a provider-supplied message. */
async function googleQuotaReason(response:Response,limit:number):Promise<string|undefined>{
  const body=await boundedText(response,'Google',limit);
  try{
    const error=plainObject(plainObject(JSON.parse(body)).error);const rows=Array.isArray(error.errors)?error.errors:[];
    for(const row of rows){const reason=plainObject(row).reason;if(typeof reason==='string'&&GOOGLE_QUOTA_REASONS.has(reason))return reason;}
  }catch{}
  return undefined;
}

function notionRichText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .map((item) => {
      const row = plainObject(item);
      return typeof row.plain_text === "string"
        ? row.plain_text
        : typeof row.text?.content === "string"
          ? row.text.content
          : "";
    })
    .join("");
}

function notionTitle(page: Data): string {
  if (typeof page.title === "string") return page.title;
  if (Array.isArray(page.title)) return notionRichText(page.title);
  const properties = plainObject(page.properties);
  for (const [name, value] of Object.entries(properties)) {
    const property = plainObject(value);
    if (property.type === "title" || name.toLowerCase() === "title") {
      const title = notionRichText(property.title);
      if (title) return title;
    }
  }
  return "Untitled Notion page";
}

function notionBlockText(block: Data): string {
  const type = typeof block.type === "string" ? block.type : "";
  const data = plainObject(block[type]);
  if (Array.isArray(data.rich_text)) return notionRichText(data.rich_text);
  if (Array.isArray(data.title)) return notionRichText(data.title);
  if (typeof data.title === "string") return data.title;
  if (Array.isArray(data.cells)) {
    return data.cells.map((cell: unknown) => notionRichText(cell)).filter(Boolean).join(" | ");
  }
  if (typeof data.caption !== "undefined") return notionRichText(data.caption);
  return "";
}

function notionSectionTitleKey(value:string):string{return value.normalize("NFKC").toLocaleLowerCase("en").replace(/[^\p{L}\p{N}]+/gu," ").trim();}
function notionHeadingLevel(value:string):number{
  const match=/^heading_([1-3])$/.exec(value);
  return match?Number(match[1]):0;
}
function isNotionSectionAnchor(block:Data):boolean{return notionHeadingLevel(String(block.type??""))>0||block.type==="toggle";}

function decodeBase64Url(value: string): string {
  if (typeof value !== "string" || value.length > DEFAULT_MAX_RESPONSE_BYTES * 2 || !/^[A-Za-z0-9_-]*={0,2}$/.test(value) || value.replace(/=+$/, '').length % 4 === 1) {
    throw new TypeError("Malformed base64url data.");
  }
  const standard = value.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard + "=".repeat((4 - (standard.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

const SUPPRESSED_HTML_TAGS = new Set(["script", "style", "noscript", "form"]);
const BLOCK_HTML_TAGS = new Set(["address", "article", "blockquote", "br", "dd", "div", "dl", "dt", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre", "section", "table", "tr", "ul"]);

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39|#x[\da-f]{1,6}|#\d{1,7});/gi, entity => {
    const name = entity.slice(1, -1).toLowerCase();
    const named: Record<string, string> = {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'"};
    if (name in named) return named[name];
    const numeric = name.startsWith("#x") ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
    if (!Number.isInteger(numeric) || numeric < 1 || numeric > 0x10ffff || (numeric >= 0xd800 && numeric <= 0xdfff)) return entity;
    try { return String.fromCodePoint(numeric); } catch { return entity; }
  });
}

/** Converts a bounded Gmail HTML part to inert readable text. It never interprets markup as code or fetches links. */
function htmlToText(html: string, limit: number): string {
  const output: string[] = [];
  const anchors: {href: string; start: number}[] = [];
  const suppressed: string[] = [];
  let length = 0;
  const append = (text: string): void => {
    if (length >= limit + 1 || !text) return;
    const remaining = limit + 1 - length;
    const bounded = text.slice(0, remaining);
    output.push(bounded);
    length += bounded.length;
  };
  const tokens = html.slice(0, Math.min(html.length, Math.max(8192, (limit + 1) * 8)))
    .match(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+|</g) ?? [];
  for (const token of tokens) {
    if (length >= limit + 1) break;
    if (!token.startsWith("<")) {
      if (!suppressed.length) append(decodeHtmlEntities(token));
      continue;
    }
    if (token.startsWith("<!--")) continue;
    const tag = token.match(/^<\s*(\/?)\s*([a-zA-Z][\w:-]*)\b([^>]*)>/);
    if (!tag) { if (!suppressed.length && token === "<") append(token); continue; }
    const closing = Boolean(tag[1]);
    const name = tag[2].toLowerCase();
    if (suppressed.length) {
      if (!closing && SUPPRESSED_HTML_TAGS.has(name) && !/\/\s*>$/.test(token)) suppressed.push(name);
      else if (closing) {
        const index = suppressed.lastIndexOf(name);
        if (index >= 0) suppressed.splice(index);
      }
      continue;
    }
    if (!closing && SUPPRESSED_HTML_TAGS.has(name)) {
      if (!/\/\s*>$/.test(token)) suppressed.push(name);
      continue;
    }
    if (name === "a") {
      if (!closing) {
        const href = tag[3].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
        let safeHref = "";
        if (href) {
          try {
            const url = new URL(decodeHtmlEntities(href[1] ?? href[2] ?? href[3] ?? ""));
            if (url.protocol === "https:" && !url.username && !url.password && url.href.length <= 2048) safeHref = url.href;
          } catch { /* Invalid or relative destinations are omitted. */ }
        }
        anchors.push({href: safeHref, start: length});
      } else {
        const anchor = anchors.pop();
        if (anchor?.href && length > anchor.start) append(` (${anchor.href})`);
      }
    }
    if (BLOCK_HTML_TAGS.has(name)) append("\n");
  }
  return output.join("").replace(/[\t\f\v ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Extracts only visible anchor labels and safe HTTPS destinations for plaintext MIME messages. */
function htmlLinksMissingFromPlaintext(html: string, plaintext: string, limit: number): string {
  const links: {href: string; label: string}[] = [];
  const anchors: {href: string; label: string}[] = [];
  const suppressed: string[] = [];
  const tokens = html.slice(0, Math.min(html.length, Math.max(8192, (limit + 1) * 8)))
    .match(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+|</g) ?? [];
  for (const token of tokens) {
    if (!token.startsWith("<")) {
      if (!suppressed.length && anchors.length) anchors[anchors.length - 1].label += decodeHtmlEntities(token);
      continue;
    }
    if (token.startsWith("<!--")) continue;
    const tag = token.match(/^<\s*(\/?)\s*([a-zA-Z][\w:-]*)\b([^>]*)>/);
    if (!tag) continue;
    const closing = Boolean(tag[1]);
    const name = tag[2].toLowerCase();
    if (suppressed.length) {
      if (!closing && SUPPRESSED_HTML_TAGS.has(name) && !/\/\s*>$/.test(token)) suppressed.push(name);
      else if (closing) {
        const index = suppressed.lastIndexOf(name);
        if (index >= 0) suppressed.splice(index);
      }
      continue;
    }
    if (!closing && SUPPRESSED_HTML_TAGS.has(name)) {
      if (!/\/\s*>$/.test(token)) suppressed.push(name);
      continue;
    }
    if (name !== "a") continue;
    if (!closing) {
      const href = tag[3].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      let safeHref = "";
      if (href) {
        try {
          const url = new URL(decodeHtmlEntities(href[1] ?? href[2] ?? href[3] ?? ""));
          if (url.protocol === "https:" && !url.username && !url.password && url.href.length <= 2048) safeHref = url.href;
        } catch { /* Invalid or relative destinations are omitted. */ }
      }
      anchors.push({href: safeHref, label: ""});
    } else {
      const anchor = anchors.pop();
      const label = anchor?.label.replace(/[\t\f\v\r\n ]+/g, " ").trim() ?? "";
      if (anchor?.href && label && !plaintext.includes(anchor.href)) links.push({href: anchor.href, label});
    }
  }
  const seen = new Set<string>();
  const output: string[] = [];
  let length = 0;
  for (const link of links) {
    if (seen.has(link.href)) continue;
    seen.add(link.href);
    const line = `${link.label} (${link.href})`;
    if (length + line.length + 1 > limit + 1) break;
    output.push(line);
    length += line.length + 1;
  }
  return output.join("\n");
}

function collectHtmlParts(part: unknown, out: string[]): void {
  const pending: {part: unknown; depth: number}[] = [{part, depth: 0}];
  let visited = 0;
  while (pending.length && visited++ < 1000) {
    const current = pending.pop()!;
    if (current.depth > 32) continue;
    const value = plainObject(current.part);
    const body = plainObject(value.body);
    if (value.mimeType === "text/html" && typeof body.data === "string") {
      try { out.push(decodeBase64Url(body.data)); } catch { /* Ignore malformed individual MIME parts. */ }
    }
    if (Array.isArray(value.parts)) {
      for (let index = value.parts.length - 1; index >= 0; index--) pending.push({part: value.parts[index], depth: current.depth + 1});
    }
  }
}

function collectPlainParts(part: unknown, out: string[]): void {
  const pending: {part: unknown; depth: number}[] = [{part, depth: 0}];
  let visited = 0;
  while (pending.length && visited++ < 1000) {
    const current = pending.pop()!;
    if (current.depth > 32) continue;
    const value = plainObject(current.part);
    const body = plainObject(value.body);
    if (value.mimeType === "text/plain" && typeof body.data === "string") {
      try {
        out.push(decodeBase64Url(body.data));
      } catch {
        // Ignore malformed individual MIME parts; the message snippet remains available.
      }
    }
    if (Array.isArray(value.parts)) {
      for (let index = value.parts.length - 1; index >= 0; index--) pending.push({part: value.parts[index], depth: current.depth + 1});
    }
  }
}

/** A Gmail detail batch drains its active requests. Keep a confirmed access loss
 * even when another request times out later, and retain a rate-limit retry hint. */
function gmailReadFailurePriority(error: unknown): number {
  if (!(error instanceof ProviderApiError)) return 0;
  if (error.status === 401) return 3;
  if (error.status === 429 || (error.status === 403 && (error.retryAfterSeconds !== undefined || /rate limit/i.test(error.message)))) return 1;
  if (error.status === 403 || error.status === 404) return 2;
  return 0;
}

async function mapWithConcurrency<T, Result>(items: T[], concurrency: number, mapper: (item: T) => Promise<Result>): Promise<Result[]> {
  const results = new Array<Result>(items.length);
  let next = 0;
  let failure: { error: unknown; priority: number } | undefined;
  function rememberFailure(error: unknown) {
    const priority = gmailReadFailurePriority(error);
    if (!failure || priority > failure.priority) failure = { error, priority };
  }
  const worker = async (): Promise<void> => {
    while (!failure) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index]);
      } catch (error) {
        rememberFailure(error);
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failure) throw failure.error;
  return results;
}

async function boundedText(response: Response, provider: "Notion" | "Google", limit: number): Promise<string> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > limit) {
    await response.body?.cancel();
    throw new ProviderApiError(provider, `${provider} response exceeded the configured size limit.`, response.status);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new ProviderApiError(provider, `${provider} response exceeded the configured size limit.`, response.status);
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function providerFailureCode(error: unknown): ProviderFailureCode {
  const detail = error instanceof Error ? (error.name + ' ' + error.message).toLowerCase() : '';
  if (/illegal invocation|incorrect this reference|incompatible receiver/.test(detail)) return 'illegal_invocation';
  if (/request context|context.*(?:closed|destroyed|unavailable)/.test(detail)) return 'request_context';
  if (/connection (?:lost|closed|reset)|socket.*closed/.test(detail)) return 'connection_lost';
  if (/timed? ?out|timeout|aborterror|aborted|deadline exceeded/.test(detail)) return 'timeout';
  if (/subrequest limit|too many subrequests|exceeded.*subrequest/.test(detail)) return 'subrequest_limit';
  if (/fetch failed|network error|networkerror|dns|enotfound|econn|socket|unreachable|connection refused|connection reset/.test(detail)) return 'network';
  return 'unknown';
}

abstract class ReadOnlyProvider {
  protected readonly fetcher: typeof fetch;
  protected readonly maxResponseBytes: number;
  protected readonly maxContentChars: number;
  protected readonly timeoutMs: number;
  protected readonly signal?: AbortSignal;
  protected readonly provider: "Notion" | "Google";
  protected readonly maxPages: number;
  protected readonly maxDepth: number;

  protected constructor(provider: "Notion" | "Google", options: ProviderClientOptions = {}) {
    this.provider = provider;
    this.fetcher = options.fetcher ?? fetch;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.maxContentChars = options.maxContentChars ?? DEFAULT_MAX_CONTENT_CHARS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.signal = options.signal;
    this.maxPages = options.maxPages ?? MAX_NOTION_BLOCK_PAGES;
    this.maxDepth = options.maxDepth ?? 8;
    if (!Number.isInteger(this.maxPages) || this.maxPages < 1 || this.maxPages > 20) throw new TypeError("maxPages must be between 1 and 20.");
    if (!Number.isInteger(this.maxDepth) || this.maxDepth < 1 || this.maxDepth > 16) throw new TypeError("maxDepth must be between 1 and 16.");
    if (!Number.isInteger(this.maxResponseBytes) || this.maxResponseBytes < 1024) {
      throw new TypeError("maxResponseBytes must be an integer of at least 1024.");
    }
    if (!Number.isInteger(this.maxContentChars) || this.maxContentChars < 1) {
      throw new TypeError("maxContentChars must be a positive integer.");
    }
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 100) {
      throw new TypeError("timeoutMs must be an integer of at least 100.");
    }
  }

  protected async requestText(
    url: URL,
    token: string,
    options: { method?: "GET" | "POST"; body?: unknown; headers?: HeadersInit } = {},
  ): Promise<{ text: string; contentType: string }> {
    const allowed = this.provider === "Notion"
      ? new Set(["api.notion.com"])
      : new Set(["gmail.googleapis.com", "www.googleapis.com", "people.googleapis.com"]);
    if (url.protocol !== "https:" || !allowed.has(url.hostname) || url.port || url.username || url.password) {
      throw new TypeError("Provider requests must use an approved HTTPS API host.");
    }
    const headers = new Headers(options.headers);
    headers.set("Authorization", `Bearer ${token}`);
    headers.set("Accept", "application/json, text/plain;q=0.9, */*;q=0.1");
    if (this.provider === "Notion") headers.set("Notion-Version", NOTION_VERSION);
    if (options.body !== undefined) headers.set("Content-Type", "application/json");

    let response: Response;
    try {
      const fetcher = this.fetcher;
      response = await fetcher(url.toString(), {
        method: options.method ?? "GET",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "manual",
        signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new ProviderApiError(this.provider, `${this.provider} could not be reached. Try again shortly.`, 0, undefined, providerFailureCode(error));
    }
    if (response.status >= 300 && response.status < 400) {
      throw new ProviderApiError(this.provider, `${this.provider} redirected the request; redirects are disabled.`, response.status);
    }
    if (!response.ok) {
      const retryValue = response.headers.get("retry-after");
      const retryAfter = retryValue && Number.isFinite(Number(retryValue)) ? Number(retryValue) : undefined;
      if (response.status === 401) {
        throw new ProviderApiError(this.provider, `${this.provider} token expired or was revoked. Reconnect the account.`, 401);
      }
      if (response.status === 403) {
        const quotaReason=this.provider==='Google'?await googleQuotaReason(response,this.maxResponseBytes):undefined;
        if(quotaReason)throw new ProviderApiError(this.provider,`${this.provider} rate limit reached. Retry later.`,403,retryAfter);
        throw new ProviderApiError(this.provider, `${this.provider} denied access. Check the connection permissions and sharing settings.`, 403, retryAfter);
      }
      if (response.status === 404) {
        throw new ProviderApiError(this.provider, `${this.provider} could not find this item or the connection cannot access it.`, 404);
      }
      if (response.status === 429) {
        throw new ProviderApiError(this.provider, retryAfter === undefined
          ? `${this.provider} rate limit reached. Retry later.`
          : `${this.provider} rate limit reached. Retry in about ${retryAfter} seconds.`, 429, retryAfter);
      }
      throw new ProviderApiError(this.provider, `${this.provider} request failed with status ${response.status}.`, response.status);
    }
    const text = await boundedText(response, this.provider, this.maxResponseBytes);
    return { text, contentType: response.headers.get("content-type") ?? "" };
  }

  protected async requestJson(
    url: URL,
    token: string,
    options: { method?: "GET" | "POST"; body?: unknown; headers?: HeadersInit } = {},
  ): Promise<Data> {
    const result = await this.requestText(url, token, options);
    try {
      return plainObject(JSON.parse(result.text));
    } catch {
      throw new ProviderApiError(this.provider, `${this.provider} returned an invalid response.`, 502);
    }
  }
}

export class NotionClient extends ReadOnlyProvider {
  private readonly token: string;

  constructor(token: string, options: ProviderClientOptions = {}) {
    super("Notion", options);
    if (typeof token !== "string" || !token.trim()) throw new TypeError("A Notion token is required.");
    this.token = token;
  }

  /** Confirms the integration token without reading any page content. */
  async checkConnection(): Promise<void> {
    await this.requestJson(new URL("https://api.notion.com/v1/users/me"), this.token);
  }

  async search(query: string, limit = MAX_ITEMS): Promise<SourceDocument[]> {
    if (typeof query !== "string" || query.length > 200 || /[\r\n\0]/.test(query)) {
      throw new TypeError("Notion search query must be at most 200 characters.");
    }
    const pageSize = boundedCount(limit);
    const body: Record<string, unknown> = {
      filter: { property: "object", value: "page" },
      sort: { direction: "descending", timestamp: "last_edited_time" },
      page_size: pageSize,
    };
    if (query.trim()) body.query = query.trim();
    const result = await this.requestJson(new URL("https://api.notion.com/v1/search"), this.token, { method: "POST", body });
    const pages = Array.isArray(result.results) ? result.results : [];
    return pages
      .filter((page: Data) => page?.object === "page" && typeof page?.id === "string")
      .slice(0, pageSize)
      .map((page: Data) => {
        const title = cleanText(notionTitle(page), 500) || "Untitled Notion page";
        const pageId = normalizeNotionId(page.id);
        return {
          id: `notion:${pageId}`,
          title,
          url: `https://www.notion.so/${pageId.replace(/-/g, "")}`,
          content: title,
          updatedAt: typeof page.last_edited_time === "string" ? page.last_edited_time : null,
          metadata: { pageId, partial: Boolean(result.has_more), source: "notion_search" },
        };
      });
  }

  /** Reads the identity and revision of a page without requesting its blocks. */
  async readNotionPageMetadata(pageIdInput: string) {
    const id = normalizeNotionId(pageIdInput);
    const page = await this.requestJson(new URL(`https://api.notion.com/v1/pages/${id}`), this.token);
    if (page.object !== "page" || page.id !== id || page.archived === true || page.in_trash === true
      || typeof page.last_edited_time !== "string" || !Number.isFinite(Date.parse(page.last_edited_time))) return null;
    return { title: notionTitle(page), version: page.last_edited_time };
  }

  /** Read only the selected page's first level, with no child or embed fetches. */
  async readNotionCommitmentText(pageIdInput: string) {
    const id = normalizeNotionId(pageIdInput);
    const url = new URL(`https://api.notion.com/v1/blocks/${id}/children`);
    url.searchParams.set("page_size", "100");
    const result = await this.requestJson(url, this.token);
    if (result.has_more !== false || !Array.isArray(result.results) || result.results.length > 100) return null;
    return result.results.flatMap((value: unknown) => {
      const block = plainObject(value);
      if (block.object !== "block" || block.archived || block.in_trash) return [];
      if (block.parent && (block.parent.type !== "page_id" || block.parent.page_id !== id)) return [];
      const text = notionBlockText(block).trim();
      if (!text) return [];
      if (block.type === "to_do" && block.to_do?.checked === false && !/[\r\n]/.test(text)) return ["[ ] " + text];
      if (block.type === "paragraph" || block.type === "bulleted_list_item" || block.type === "numbered_list_item") return [text];
      return [];
    }).join("\n");
  }

  async readPage(pageIdInput: string): Promise<SourceDocument> {
    const pageId = normalizeNotionId(pageIdInput);
    let page:Data;
    try {page=await this.requestJson(new URL(`https://api.notion.com/v1/pages/${pageId}`), this.token);}
    catch(error){
      // In API version 2026-03-11 databases are no longer pages. A selected
      // database ID consequently returns 400/404 from the page endpoint.
      // Permission denials deliberately bypass this fallback.
      if(error instanceof ProviderApiError&&(error.status===400||error.status===404))return this.readDatabase(pageId);
      throw error;
    }
    const title = cleanText(notionTitle(page), 500) || "Untitled Notion page";
    type BlockTree = { blocks: Data[] };
    type PageJob = { id: string; tree: BlockTree; cursor?: string; cursors: Set<string> };
    const trees = new Map<string, BlockTree>([[pageId, { blocks: [] }]]);
    const visited = new Set<string>([pageId]);
    const jobsByDepth = new Map<number, PageJob[]>();
    const enqueue = (depth: number, job: PageJob): void => {
      const jobs = jobsByDepth.get(depth) ?? [];
      jobs.push(job);
      jobsByDepth.set(depth, jobs);
    };
    enqueue(0, { id: pageId, tree: trees.get(pageId)!, cursors: new Set() });
    let requestCount = 0, blockCount = 0, fetchedChars = 0, partial = false;
    while (jobsByDepth.size) {
      const depth = Math.min(...jobsByDepth.keys());
      const jobs = jobsByDepth.get(depth)!;
      const job = jobs.shift()!;
      if (!jobs.length) jobsByDepth.delete(depth);
      if (requestCount >= this.maxPages) { partial = true; break; }
      const url = new URL(`https://api.notion.com/v1/blocks/${normalizeNotionId(job.id)}/children`);
      url.searchParams.set("page_size", "100");
      if (job.cursor) url.searchParams.set("start_cursor", job.cursor);
      requestCount++;
      const result = await this.requestJson(url, this.token);
      for (const value of Array.isArray(result.results) ? result.results : []) {
        const block = plainObject(value); blockCount++;
        job.tree.blocks.push(block);
        const text = notionBlockText(block);
        if (text) fetchedChars += text.length + 1;
        if (["unsupported", "image", "file", "pdf", "video", "audio", "embed", "bookmark"].includes(String(block.type))) partial = true;
        if (!block.has_children) continue;
        if (typeof block.id !== "string" || !NOTION_ID_RE.test(block.id)) { partial = true; continue; }
        const childDepth = depth + 1;
        if (childDepth > this.maxDepth) { partial = true; continue; }
        if (visited.has(block.id)) continue;
        visited.add(block.id);
        const tree = { blocks: [] };
        trees.set(block.id, tree);
        enqueue(childDepth, { id: block.id, tree, cursors: new Set() });
      }
      if (result.has_more) {
        if (typeof result.next_cursor !== "string" || job.cursors.has(result.next_cursor)) partial = true;
        else {
          job.cursor = result.next_cursor;
          job.cursors.add(job.cursor);
          enqueue(depth, job);
        }
      }
      if (fetchedChars >= this.maxContentChars && jobsByDepth.size) { partial = true; break; }
    }
    if (jobsByDepth.size) partial = true;

    // Fetching is breadth-first for coverage; emit is still depth-first so child
    // content stays adjacent to its parent, as it did in the source page.
    const pieces: string[] = [];
    const rendered = new Set<string>();
    let chars = 0;
    const render = (id: string): void => {
      if (rendered.has(id) || chars >= this.maxContentChars) return;
      rendered.add(id);
      const tree = trees.get(id);
      if (!tree) return;
      for (const block of tree.blocks) {
        if (chars >= this.maxContentChars) { partial = true; return; }
        const text = notionBlockText(block);
        if (text) { pieces.push(text); chars += text.length + 1; }
        if (block.has_children && typeof block.id === "string") render(block.id);
      }
    };
    render(pageId);
    if (chars >= this.maxContentChars && jobsByDepth.size) partial = true;
    const content = cleanText(pieces.join("\n"), this.maxContentChars);
    partial ||= content.endsWith("…[truncated]");
    return {
      id: `notion:${pageId}`,
      title,
      url: `https://www.notion.so/${pageId.replace(/-/g, "")}`,
      content,
      updatedAt: typeof page.last_edited_time === "string" ? page.last_edited_time : null,
      metadata: { pageId, partial, blockCount, requestCount, maxDepth: this.maxDepth, retrievedAt: new Date().toISOString() },
    };
  }

  /** Reads one exact section from an already selected page; unrelated page blocks do not affect coverage. */
  async readPageSection(pageIdInput:string,sectionTitleInput:string):Promise<SourceDocument>{
    const pageId=normalizeNotionId(pageIdInput);
    if(typeof sectionTitleInput!=="string"||sectionTitleInput.length>160||/[\r\n\0]/.test(sectionTitleInput))throw new TypeError("A short Notion section title is required.");
    const sectionTitle=cleanText(sectionTitleInput,160);
    const targetTitle=notionSectionTitleKey(sectionTitle);
    if(!targetTitle)throw new TypeError("A short Notion section title is required.");
    const page=await this.requestJson(new URL(`https://api.notion.com/v1/pages/${pageId}`),this.token);
    const title=cleanText(notionTitle(page),500)||"Untitled Notion page";

    // Read the selected page's complete top-level outline before accepting an exact
    // title. This detects duplicate headings and lets a normal heading section end
    // at the next heading of equal or greater rank.
    const rootBlocks:Data[]=[];let requestCount=0,blockCount=0,cursor:string|undefined,rootComplete=false;
    const rootCursors=new Set<string>();
    while(requestCount<this.maxPages){
      const url=new URL(`https://api.notion.com/v1/blocks/${pageId}/children`);url.searchParams.set("page_size","100");if(cursor)url.searchParams.set("start_cursor",cursor);
      const result=await this.requestJson(url,this.token);requestCount++;
      if(!Array.isArray(result.results))throw new ProviderApiError("Notion","The selected page returned an invalid block list.",502);
      for(const value of result.results){rootBlocks.push(plainObject(value));blockCount++;}
      if(!result.has_more){rootComplete=true;break;}
      if(typeof result.next_cursor!=="string"||rootCursors.has(result.next_cursor))break;
      cursor=result.next_cursor;rootCursors.add(cursor);
    }
    const matches=rootBlocks.filter(block=>isNotionSectionAnchor(block)&&notionSectionTitleKey(notionBlockText(block))===targetTitle);
    if(!matches.length)throw new ProviderApiError("Notion","The requested section was not found on the selected page.",404);
    if(matches.length!==1)throw new ProviderApiError("Notion","The requested section title is ambiguous on the selected page.",409);
    const section=matches[0];
    const sectionIndex=rootBlocks.indexOf(section);
    const sectionType=String(section.type??"");
    const sectionLevel=notionHeadingLevel(sectionType);
    const usesNestedSection=section.has_children===true;
    const selectedBlocks:Data[]=[section];
    if(!usesNestedSection&&sectionLevel){
      for(const sibling of rootBlocks.slice(sectionIndex+1)){
        const level=notionHeadingLevel(String(sibling.type??""));
        if(level&&level<=sectionLevel)break;
        selectedBlocks.push(sibling);
      }
    }

    const pieces=[sectionTitle];let chars=sectionTitle.length,partial=!rootComplete;
    const visited=new Set<string>();
    const readChildren=async(parentId:string,depth:number):Promise<void>=>{
      if(depth>this.maxDepth){partial=true;return;}
      let next:string|undefined;const seen=new Set<string>();
      for(;;){
        if(requestCount>=this.maxPages){partial=true;return;}
        const url=new URL(`https://api.notion.com/v1/blocks/${normalizeNotionId(parentId)}/children`);url.searchParams.set("page_size","100");if(next)url.searchParams.set("start_cursor",next);
        const result=await this.requestJson(url,this.token);requestCount++;
        if(!Array.isArray(result.results)){partial=true;return;}
        for(const value of result.results){
          const block=plainObject(value);blockCount++;
          const text=notionBlockText(block);
          if(text){if(chars+text.length+1>this.maxContentChars){partial=true;return;}pieces.push(text);chars+=text.length+1;}
          if(["unsupported","image","file","pdf","video","audio","embed","bookmark"].includes(String(block.type)))partial=true;
          if(!block.has_children)continue;
          if(typeof block.id!=="string"||!NOTION_ID_RE.test(block.id)||visited.has(block.id)){partial=true;continue;}
          visited.add(block.id);await readChildren(block.id,depth+1);
          if(chars>=this.maxContentChars)return;
        }
        if(!result.has_more)return;
        if(typeof result.next_cursor!=="string"||seen.has(result.next_cursor)){partial=true;return;}
        next=result.next_cursor;seen.add(next);
      }
    };

    for(const block of selectedBlocks){
      if(block!==section){
        const text=notionBlockText(block);
        if(text){if(chars+text.length+1>this.maxContentChars){partial=true;break;}pieces.push(text);chars+=text.length+1;}
        if(["unsupported","image","file","pdf","video","audio","embed","bookmark"].includes(String(block.type)))partial=true;
      }
      if(!block.has_children)continue;
      if(typeof block.id!=="string"||!NOTION_ID_RE.test(block.id)||visited.has(block.id)){partial=true;continue;}
      visited.add(block.id);await readChildren(block.id,1);
      if(chars>=this.maxContentChars)break;
    }
    const content=cleanText(pieces.join("\n"),this.maxContentChars);
    if(content.length<=sectionTitle.length)partial=true;
    return {id:`notion:${pageId}`,title,url:`https://www.notion.so/${pageId.replace(/-/g,"")}`,content,updatedAt:typeof page.last_edited_time==="string"?page.last_edited_time:null,metadata:{pageId,partial,sectionTitle,sectionType,blockCount,requestCount,maxRequests:this.maxPages,retrievedAt:new Date().toISOString()}};
  }

  /**
   * Database fallback for a selected Notion root. The current Notion API splits
   * databases from data sources, so this reads bounded row properties only.
   * It intentionally does not fetch every row page body.
   */
  private async readDatabase(databaseId:string):Promise<SourceDocument>{
    const database=await this.requestJson(new URL(`https://api.notion.com/v1/databases/${databaseId}`),this.token);
    const title=cleanText(notionTitle(database),500)||'Untitled Notion database';
    const dataSources=(Array.isArray(database.data_sources)?database.data_sources:[])
      .map(plainObject).filter(source=>typeof source.id==='string'&&NOTION_ID_RE.test(source.id as string));
    if(!dataSources.length)throw new ProviderApiError('Notion','This Notion database has no readable data sources.',400);

    const pieces:string[]=[];const queriedDataSourceIds:string[]=[];let requestCount=1,rows=0,chars=0,partial=false;
    for(const dataSource of dataSources){
      const dataSourceId=normalizeNotionId(String(dataSource.id));let cursor:string|undefined;const cursors=new Set<string>();let queried=false;
      while(true){
        if(requestCount>=this.maxPages||chars>=this.maxContentChars){partial=true;break;}
        const body:Record<string,unknown>={page_size:25};if(cursor)body.start_cursor=cursor;
        const result=await this.requestJson(new URL(`https://api.notion.com/v1/data_sources/${dataSourceId}/query`),this.token,{method:'POST',body});
        requestCount++;queried=true;
        for(const value of Array.isArray(result.results)?result.results:[]){
          if(chars>=this.maxContentChars){partial=true;break;}
          const row=plainObject(value);if(row.object!=='page'){partial=true;continue;}
          const rendered=notionDatabaseRowText(row);if(!rendered.text)continue;
          partial||=rendered.partial;pieces.push(rendered.text);rows++;chars+=rendered.text.length+1;
        }
        const requestStatus=plainObject(result.request_status);if(requestStatus.type==='incomplete')partial=true;
        if(!result.has_more)break;
        if(typeof result.next_cursor!=='string'||cursors.has(result.next_cursor)){partial=true;break;}
        cursor=result.next_cursor;cursors.add(cursor);
      }
      if(queried)queriedDataSourceIds.push(dataSourceId);
      if(requestCount>=this.maxPages||chars>=this.maxContentChars){if(queriedDataSourceIds.length<dataSources.length)partial=true;break;}
    }
    const content=cleanText(pieces.join('\n'),this.maxContentChars);partial||=content.endsWith('…[truncated]')||queriedDataSourceIds.length<dataSources.length;
    return {id:`notion:${databaseId}`,title,url:`https://www.notion.so/${databaseId.replace(/-/g,'')}`,content,updatedAt:typeof database.last_edited_time==='string'?database.last_edited_time:null,metadata:{pageId:databaseId,databaseId,dataSourceIds:dataSources.map(source=>normalizeNotionId(String(source.id))),queriedDataSourceIds,partial,rowCount:rows,requestCount,maxRequests:this.maxPages,coverage:'Database row properties only; page bodies, comments and attachments are excluded.',retrievedAt:new Date().toISOString()}};
  }
}

function notionDatabaseRowText(row:Data):{text:string;partial:boolean}{
 const properties=plainObject(row.properties);let partial=false;const values=Object.entries(properties).map(([name,value])=>{
  const property=notionPropertyText(plainObject(value));partial||=property.partial;return property.text?`${cleanText(name,200)}: ${property.text}`:'';
 }).filter(Boolean);
 const title=cleanText(notionTitle(row),500)||'Untitled database row';
 const rowId=typeof row.id==='string'?cleanText(row.id,200):'';const updatedAt=typeof row.last_edited_time==='string'?cleanText(row.last_edited_time,100):'';
 const text=cleanText([`## ${title}`,rowId?`Row ID: ${rowId}`:'',updatedAt?`Last edited: ${updatedAt}`:'',...values].filter(Boolean).join('\n'),4000);
 return {text,partial:partial||text.includes('…[truncated]')};
}

function notionPropertyText(property:Data):{text:string;partial:boolean}{
 const type=typeof property.type==='string'?property.type:'';const value=plainObject(property[type]);
 const bounded=(text:string,limit:number)=>{const clean=cleanText(text,limit);return {text:clean,partial:clean.includes('…[truncated]')};};
 if(type==='title'||type==='rich_text')return bounded(notionRichText(property[type]),1000);
 if(type==='select'||type==='status')return bounded(typeof value.name==='string'?value.name:'',500);
 if(type==='multi_select')return bounded((Array.isArray(property.multi_select)?property.multi_select:[]).map(item=>typeof plainObject(item).name==='string'?plainObject(item).name:'').filter(Boolean).join(', '),1000);
 if(type==='date'){const start=typeof value.start==='string'?value.start:'';const end=typeof value.end==='string'?value.end:'';return bounded([start,end].filter(Boolean).join(' – '),500);}
 if(type==='number'||type==='string')return {text:typeof property[type]==='number'||typeof property[type]==='string'?String(property[type]):'',partial:false};
 if(type==='checkbox'||type==='boolean')return {text:typeof property[type]==='boolean'?String(property[type]):'',partial:false};
 if(['url','email','phone_number','created_time','last_edited_time'].includes(type))return bounded(typeof property[type]==='string'?property[type]:'',1000);
 if(type==='people')return bounded((Array.isArray(property.people)?property.people:[]).map(item=>{const person=plainObject(item);return typeof person.name==='string'?person.name:'';}).filter(Boolean).join(', '),1000);
 if(type==='formula'){const formula=plainObject(property.formula);const formulaType=typeof formula.type==='string'?formula.type:'';return notionPropertyText({type:formulaType,[formulaType]:formula[formulaType]});}
 if(type==='rollup'){const rollup=plainObject(property.rollup);const rollupType=typeof rollup.type==='string'?rollup.type:'';if(rollupType==='array'){const values=(Array.isArray(rollup.array)?rollup.array:[]).map(item=>notionPropertyText(plainObject(item)));const result=bounded(values.map(item=>item.text).filter(Boolean).join(', '),1000);return {...result,partial:result.partial||values.some(item=>item.partial)};}return notionPropertyText({type:rollupType,[rollupType]:rollup[rollupType]});}
 return {text:'',partial:Boolean(type)};
}

export class GoogleClient extends ReadOnlyProvider {
  private readonly accessToken: string;

  constructor(accessToken: string, options: ProviderClientOptions = {}) {
    super("Google", options);
    if (typeof accessToken !== "string" || !accessToken.trim()) throw new TypeError("A Google access token is required.");
    this.accessToken = accessToken;
  }

  /** Checks Gmail and Drive scopes using metadata-only profile endpoints. */
  async checkConnection(): Promise<{ gmail: boolean; drive: boolean }> {
    const [gmail, drive] = await Promise.allSettled([
      this.requestJson(new URL("https://gmail.googleapis.com/gmail/v1/users/me/profile"), this.accessToken),
      this.requestJson(new URL("https://www.googleapis.com/drive/v3/about?fields=kind"), this.accessToken),
    ]);
    return { gmail: gmail.status === "fulfilled", drive: drive.status === "fulfilled" };
  }

  async verifyAccess(provider: "gmail" | "drive" | "calendar"): Promise<void> {
    const endpoints = {gmail:"https://gmail.googleapis.com/gmail/v1/users/me/profile",drive:"https://www.googleapis.com/drive/v3/about?fields=kind",calendar:"https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1&fields=kind"};
    await this.requestJson(new URL(endpoints[provider]),this.accessToken);
  }

  async searchSavedContacts(query: string, includeEmail: boolean) {
    const term = query.trim();
    if (!term || term.length > 100 || /[\u0000-\u001f\u007f]/u.test(term)) throw new TypeError('Choose a contact name or email.');
    const url = new URL('https://people.googleapis.com/v1/people:searchContacts');
    url.search = new URLSearchParams({query:'', readMask:includeEmail?'names,emailAddresses':'names', pageSize:'10', sources:'READ_SOURCE_TYPE_CONTACT'}).toString();
    // Google requires an empty search to warm its contact index.
    await this.requestJson(url,this.accessToken);
    url.searchParams.set('query',term);
    const result = await this.requestJson(url,this.accessToken);
    const rows: unknown = result.results ?? [];
    if (!Array.isArray(rows) || rows.length > 10) throw new ProviderApiError('Google','Google returned an incomplete contact search.',502);
    return rows.map(row => this.contactFields(row?.person,includeEmail));
  }

  async readSavedContact(link: string, includePhones = false) {
    const match = /^https:\/\/contacts\.google\.com\/person\/([a-zA-Z0-9_-]{1,128})$/.exec(link);
    if (!match) throw new TypeError('Choose a saved Google contact.');
    const resource = 'people/'+match[1];
    const url = new URL('https://people.googleapis.com/v1/'+resource);
    url.search = new URLSearchParams({personFields:includePhones?'names,metadata,phoneNumbers':'names,metadata',sources:'READ_SOURCE_TYPE_CONTACT'}).toString();
    const person = await this.requestJson(url,this.accessToken);
    if (person.resourceName !== resource || person.metadata?.deleted === true) throw new ProviderApiError('Google','This contact changed or is no longer available.',409);
    const phones: unknown[] = includePhones && Array.isArray(person.phoneNumbers) ? person.phoneNumbers.map((entry:Data)=>entry?.value) : [];
    return {...this.contactFields(person,false), phones};
  }

  private contactFields(person: Data, includeEmail: boolean) {
    if (typeof person?.resourceName !== 'string' || !/^people\/[a-zA-Z0-9_-]{1,128}$/.test(person.resourceName)) {
      throw new ProviderApiError('Google','Google returned a contact without an identifiable source.',502);
    }
    const names: string[] = Array.isArray(person.names) ? person.names.map((field: Data)=>field?.displayName).filter((name:unknown)=>typeof name === 'string' && name.trim().length > 0) : [];
    const emails: string[] = includeEmail && Array.isArray(person.emailAddresses) ? person.emailAddresses.map((field: Data)=>field?.value).filter((email:unknown)=>typeof email === 'string' && email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+$/.test(email)) : [];
    const name = (names[0] ?? 'Unnamed contact').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,' ').slice(0,140);
    return {name, emails:[...new Set(emails)].slice(0,5), url:'https://contacts.google.com/person/'+person.resourceName.slice(7)};
  }

  async readGmailLabel(name:string){
    const base="https://gmail.googleapis.com/gmail/v1/users/me/labels";
    const labels=await this.listGmailLabels(true);
    const named=labels.filter(label=>label.name.toLocaleLowerCase("en-US")===name.toLocaleLowerCase("en-US"));
    if(named.length!==1)return {label:null};
    const id=named[0].id;
    if(typeof id!=="string"||!/^[A-Za-z0-9_-]{1,200}$/.test(id))throw new ProviderApiError("Google","Gmail returned an invalid label.",502);
    const label=await this.requestJson(new URL(base+"/"+encodeURIComponent(id)+"?fields=id,name,messagesTotal,messagesUnread"),this.accessToken);
    if(label.id!==id||label.name!==named[0].name||!Number.isSafeInteger(label.messagesTotal)||!Number.isSafeInteger(label.messagesUnread)||label.messagesUnread<0||label.messagesTotal<label.messagesUnread)throw new ProviderApiError("Google","Gmail returned incomplete label counts.",502);
    return {label:{name:String(label.name),messages:Number(label.messagesTotal),unread:Number(label.messagesUnread)}};
  }

  async getGmailProfile(): Promise<{emailAddress:string;historyId:string}> {
    const result=await this.requestJson(new URL("https://gmail.googleapis.com/gmail/v1/users/me/profile"),this.accessToken);
    if(typeof result.historyId!=='string'||!/^\d{1,30}$/.test(result.historyId)||typeof result.emailAddress!=='string'||!result.emailAddress.includes('@'))throw new ProviderApiError('Google','Gmail returned an invalid mailbox profile.',502);
    return {emailAddress:result.emailAddress,historyId:result.historyId};
  }

  async listGmailHistory(startHistoryId:string,options:{pageToken?:string;limit?:number}={}):Promise<{historyId:string;nextPageToken:string|null;messageIds:string[]}> {
    if(typeof startHistoryId!=='string'||!/^\d{1,30}$/.test(startHistoryId))throw new TypeError('Invalid Gmail history cursor.');
    const limit=options.limit??20;
    if(!Number.isInteger(limit)||limit<1||limit>20)throw new TypeError('Gmail history limit must be between 1 and 20.');
    if(options.pageToken!==undefined&&(typeof options.pageToken!=='string'||options.pageToken.length>1000||/[\r\n\0]/.test(options.pageToken)))throw new TypeError('Invalid Gmail history page token.');
    const url=new URL('https://gmail.googleapis.com/gmail/v1/users/me/history');
    url.searchParams.set('startHistoryId',startHistoryId);url.searchParams.set('historyTypes','messageAdded');url.searchParams.set('maxResults',String(limit));
    if(options.pageToken)url.searchParams.set('pageToken',options.pageToken);
    const result=await this.requestJson(url,this.accessToken);
    if(typeof result.historyId!=='string'||!/^\d{1,30}$/.test(result.historyId))throw new ProviderApiError('Google','Gmail returned an invalid history cursor.',502);
    if(result.history!==undefined&&!Array.isArray(result.history))throw new ProviderApiError('Google','Gmail returned an invalid history page.',502);
    const messageIds:string[]=[];
    for(const entry of Array.isArray(result.history)?result.history:[]){
      if(entry?.messagesAdded!==undefined&&!Array.isArray(entry.messagesAdded))throw new ProviderApiError('Google','Gmail returned invalid message history.',502);
      for(const added of Array.isArray(entry?.messagesAdded)?entry.messagesAdded:[]){
        const id=added?.message?.id;
        if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(id))throw new ProviderApiError('Google','Gmail returned an invalid message ID in history.',502);
        messageIds.push(id);
      }
    }
    if(result.nextPageToken!==undefined&&(typeof result.nextPageToken!=='string'||!result.nextPageToken||result.nextPageToken.length>1000||/[\r\n\0]/.test(result.nextPageToken)))throw new ProviderApiError('Google','Gmail returned an invalid history page token.',502);
    const nextPageToken=typeof result.nextPageToken==='string'?result.nextPageToken:null;
    return {historyId:result.historyId,nextPageToken,messageIds:[...new Set(messageIds)]};
  }

  async listGmail(query = "in:inbox newer_than:30d", limit = MAX_ITEMS, selection: GmailSelection = {}): Promise<SourceDocument[]> {
    if (typeof query !== "string" || query.length > 200 || /[\r\n\0]/.test(query)) {
      throw new TypeError("Gmail query must be at most 200 characters.");
    }
    const maxResults = boundedCount(limit);
    const labelIds = selection.labelIds ?? (query === "in:inbox newer_than:30d" ? ["INBOX"] : []);
    if (!Array.isArray(labelIds) || labelIds.length > 20 || labelIds.some(id => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(id))) throw new TypeError("Invalid Gmail label IDs.");
    const dateQuery = [selection.after && `after:${validateDate(selection.after)}`, selection.before && `before:${validateDate(selection.before)}`].filter(Boolean).join(" ");
    const listUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
    if (query.trim() || dateQuery) listUrl.searchParams.set("q", [query.trim(), dateQuery].filter(Boolean).join(" "));
    if (/(?:^|[\s({])in:(?:anywhere|spam|trash)\b/i.test(query)) listUrl.searchParams.set("includeSpamTrash", "true");
    for (const label of labelIds) listUrl.searchParams.append("labelIds", label);
    listUrl.searchParams.set("maxResults", String(Math.min(maxResults, MAX_ITEMS)));
    const { rows: refs, partial } = await this.listPages(listUrl, "messages", maxResults);
    const messageIds = refs
      .map(ref => ref?.id)
      .filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(id));
    return mapWithConcurrency(messageIds, GMAIL_DETAIL_CONCURRENCY, messageId => this.readGmailMessage(messageId, partial, false, false, selection.verifyGoogleSender));
  }

  /** One bounded page of important unread inbox subjects. Gmail never returns bodies for this read. */
  async readImportantUnreadInbox(): Promise<{ messages: { id: string; subject: string }[]; partial: boolean }> {
    const mailbox = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
    const labels = ['INBOX', 'IMPORTANT', 'UNREAD'];
    const limit = 5;
    const url = new URL(mailbox);
    for (const label of labels) url.searchParams.append('labelIds', label);
    url.searchParams.set('maxResults', String(limit));
    url.searchParams.set('fields', 'messages(id),nextPageToken,resultSizeEstimate');
    const page = await this.requestJson(url, this.accessToken);
    const refs: unknown = page.messages ?? (page.resultSizeEstimate === 0 ? [] : null);
    if (!Array.isArray(refs) || refs.length > limit || (page.nextPageToken !== undefined && typeof page.nextPageToken !== 'string')) {
      throw new ProviderApiError('Google', 'Gmail returned an invalid inbox page.', 502);
    }
    const ids = refs.map(ref => plainObject(ref).id);
    if (ids.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id)) || new Set(ids).size !== ids.length) {
      throw new ProviderApiError('Google', 'Gmail returned invalid inbox messages.', 502);
    }
    const results = await mapWithConcurrency(ids as string[], GMAIL_DETAIL_CONCURRENCY, async id => {
      const detail = new URL(`${mailbox}/${encodeURIComponent(id)}`);
      detail.search = new URLSearchParams({ format: 'metadata', metadataHeaders: 'Subject', fields: 'id,labelIds,payload(headers(name,value))' }).toString();
      const message = await this.requestJson(detail, this.accessToken);
      const headers = plainObject(message.payload).headers ?? [];
      if (message.id !== id || !Array.isArray(message.labelIds) || !Array.isArray(headers)) {
        throw new ProviderApiError('Google', 'Gmail returned invalid message metadata.', 502);
      }
      if (!labels.every(label => message.labelIds.includes(label))) return null;
      const header = headers.find(entry => String(plainObject(entry).name ?? '').toLowerCase() === 'subject');
      const value: unknown = header?.value;
      const subject = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 180) : '';
      return { id, subject: subject || '(No subject)' };
    });
    const messages = results.filter(result => result !== null);
    return { messages, partial: Boolean(page.nextPageToken) || messages.length !== results.length };
  }

  /** Reads exact Gmail IDs without running a mailbox query. */
  async readGmailMessages(messageIds: string[]): Promise<SourceDocument[]> {
    if (!Array.isArray(messageIds) || messageIds.length < 1 || messageIds.length > 8 || messageIds.some(id => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(id)) || new Set(messageIds).size !== messageIds.length) {
      throw new TypeError("Gmail message IDs must contain between 1 and 8 safe IDs.");
    }
    return mapWithConcurrency(messageIds, GMAIL_DETAIL_CONCURRENCY, messageId => this.readGmailMessage(messageId, false, true));
  }

  /** Reads one selected message's inline body and identity without attachment or thread requests. */
  async readGmailInlineMessage(id: string) {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new TypeError('Invalid Gmail message ID.');
    const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}`);
    url.searchParams.set('format','full');
    url.searchParams.set('fields','id,threadId,internalDate,labelIds,payload');
    const message=await this.requestJson(url,this.accessToken);
    if (message.id!==id) throw new ProviderApiError('Google','Gmail returned a different message than the requested ID.',502);
    return {message,body:gmailInlineBody(message.payload)};
  }

  /** Read only selected headers and IDs in one known Gmail message or thread. */
  async readGmailHeaders(resource: 'messages' | 'threads', id: string, headers: readonly string[]): Promise<Data[]> {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new TypeError('Invalid Gmail message or thread ID.');
    const fields = 'id,threadId,internalDate,labelIds,payload(headers(name,value))';
    const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/${resource}/${encodeURIComponent(id)}`);
    url.searchParams.set('format', 'metadata');
    url.searchParams.set('fields', resource === 'threads' ? `id,messages(${fields})` : fields);
    for (const header of headers) url.searchParams.append('metadataHeaders', header);
    const response = await this.requestJson(url, this.accessToken);
    const messages: unknown = resource === 'threads' ? response.messages : [response];
    if (response.id !== id || !Array.isArray(messages) || !messages.length || messages.length > 80
      || messages.some(message => typeof message?.id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(message.id)
        || resource === 'threads' && message.threadId !== id)
      || new Set(messages.map(message => message.id)).size !== messages.length) {
      throw new ProviderApiError('Google', 'Gmail returned invalid or incomplete thread metadata.', 502);
    }
    return messages;
  }

  /**
   * Bounded search that also captures text/calendar MIME parts and .ics attachments
   * (metadata.calendarParts, metadata.attachmentsRead) for invitation evidence.
   */
  async listGmailWithCalendarParts(query: string, limit = MAX_ITEMS): Promise<SourceDocument[]> {
    if (typeof query !== "string" || !query.trim() || query.length > 200 || /[\r\n\0]/.test(query)) {
      throw new TypeError("Gmail query must be at most 200 characters.");
    }
    const maxResults = boundedCount(limit);
    const listUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
    listUrl.searchParams.set("q", query.trim());
    listUrl.searchParams.set("maxResults", String(Math.min(maxResults, MAX_ITEMS)));
    const { rows: refs, partial } = await this.listPages(listUrl, "messages", maxResults);
    const messageIds = refs.map(ref => ref?.id).filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(id));
    if(partial&&!messageIds.length)throw new GoogleIncompleteSearchError();
    return mapWithConcurrency(messageIds, GMAIL_DETAIL_CONCURRENCY, messageId => this.readGmailMessage(messageId, partial, true, true));
  }

  /**
   * Reads every message in one known Gmail thread with calendar MIME evidence.
   * `threads.get` returns the complete thread in one response; over-limit or
   * malformed threads are rejected instead of silently truncating revisions.
   */
  async getGmailThreadWithCalendarParts(threadId: string, limit = 8): Promise<SourceDocument[]> {
    if (typeof threadId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(threadId)) throw new TypeError('Invalid Gmail thread ID.');
    if (!Number.isInteger(limit) || limit < 1 || limit > 8) throw new TypeError('Gmail thread limit must be between 1 and 8.');
    const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}`);
    url.searchParams.set('format', 'full');
    const thread = await this.requestJson(url, this.accessToken);
    if (thread.id !== threadId || !Array.isArray(thread.messages) || thread.messages.length < 1 || thread.messages.length > limit) {
      throw new ProviderApiError('Google', 'Gmail returned an incomplete or oversized thread.', 502);
    }
    const messageIds = thread.messages.map((message: Data) => message?.id);
    if (messageIds.some((id: unknown) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id)) || new Set(messageIds).size !== messageIds.length || thread.messages.some((message: Data) => message?.threadId !== threadId)) {
      throw new ProviderApiError('Google', 'Gmail returned an invalid thread message set.', 502);
    }
    const documents = await mapWithConcurrency(messageIds as string[], GMAIL_DETAIL_CONCURRENCY, messageId => this.readGmailMessage(messageId, false, true, true));
    if (documents.some(document => (document.metadata as Record<string, unknown>).threadId !== threadId || (document.metadata as Record<string, unknown>).calendarPartsIncomplete !== false)) {
      throw new ProviderApiError('Google', 'Gmail thread message or calendar evidence was incomplete.', 502);
    }
    return documents;
  }

  /** Inline text/calendar bodies plus at most two small .ics attachments, each bounded. */
  private async collectCalendarParts(messageId: string, payload: unknown): Promise<{ parts: string[]; attachmentsRead: number; incomplete: boolean }> {
    const parts: string[] = [];
    let attachmentsRead = 0;
    let incomplete = false;
    const pending: { part: unknown; depth: number }[] = [{ part: payload, depth: 0 }];
    let visited = 0;
    const attachments: string[] = [];
    const completeCalendarPart = (text: string) => {
      const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim().split("\n");
      const begins = lines.filter(line => /^BEGIN:VEVENT[ \t]*$/i.test(line)).length;
      const ends = lines.filter(line => /^END:VEVENT[ \t]*$/i.test(line)).length;
      return !text.includes("\uFFFD") && /^BEGIN:VCALENDAR[ \t]*$/i.test(lines[0] ?? "") && /^END:VCALENDAR[ \t]*$/i.test(lines.at(-1) ?? "") && begins > 0 && begins === ends;
    };
    while (pending.length && visited++ < 1000) {
      const current = pending.pop()!;
      const value = plainObject(current.part);
      const body = plainObject(value.body);
      const mime = typeof value.mimeType === "string" ? value.mimeType.toLowerCase() : "";
      const filename = typeof value.filename === "string" ? value.filename.toLowerCase() : "";
      const calendarLike = mime === "text/calendar" || mime === "application/ics" || filename.endsWith(".ics");
      if (current.depth > 32) { incomplete = true; continue; }
      if (calendarLike && typeof body.data === "string") {
        try {
          const decoded = decodeBase64Url(body.data);
          if (!completeCalendarPart(decoded) || decoded.length > MAX_CALENDAR_PART_CHARS) incomplete = true;
          parts.push(decoded.slice(0, MAX_CALENDAR_PART_CHARS));
        } catch { incomplete = true; }
      } else if (calendarLike && typeof body.attachmentId === "string" && /^[A-Za-z0-9_-]{1,512}$/.test(body.attachmentId) && (typeof body.size !== "number" || body.size <= MAX_CALENDAR_ATTACHMENT_BYTES)) {
        attachments.push(body.attachmentId);
      } else if (calendarLike && !Array.isArray(value.parts)) {
        // A calendar MIME leaf without inline data or a usable attachment handle is omitted evidence.
        incomplete = true;
      }
      if (Array.isArray(value.parts)) {
        for (let index = value.parts.length - 1; index >= 0; index--) pending.push({ part: value.parts[index], depth: current.depth + 1 });
      }
    }
    if (pending.length || attachments.length > MAX_CALENDAR_ATTACHMENTS) incomplete = true;
    for (const attachmentId of attachments.slice(0, MAX_CALENDAR_ATTACHMENTS)) {
      const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
      let attachment: Data;
      try { attachment = await this.requestJson(url, this.accessToken); }
      catch { incomplete = true; continue; }
      if (typeof attachment.data !== "string" || attachment.data.length > MAX_CALENDAR_ATTACHMENT_BYTES * 2) { incomplete = true; continue; }
      try {
        const decoded = decodeBase64Url(attachment.data);
        if (!completeCalendarPart(decoded) || decoded.length > MAX_CALENDAR_PART_CHARS) incomplete = true;
        parts.push(decoded.slice(0, MAX_CALENDAR_PART_CHARS));
        attachmentsRead++;
      } catch { incomplete = true; }
    }
    return { parts, attachmentsRead, incomplete };
  }

  private async readGmailMessage(messageId: string, partial: boolean, requireExactId = false, withCalendarParts = false, verifyGoogleSender = false): Promise<SourceDocument> {
    const detailUrl = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}`);
    detailUrl.searchParams.set("format", "full");
    const message = await this.requestJson(detailUrl, this.accessToken);
    if (requireExactId && message.id !== messageId) {
      throw new ProviderApiError("Google", "Gmail returned a different message than the requested ID.", 502);
    }
    const calendar = withCalendarParts ? await this.collectCalendarParts(messageId, message.payload) : null;
    const headers = Array.isArray(message.payload?.headers) ? message.payload.headers : [];
    const header = (name: string, limit = 500): string => {
      const found = headers.find((item: Data) => typeof item?.name === "string" && item.name.toLowerCase() === name.toLowerCase());
      return typeof found?.value === "string" ? cleanText(found.value, limit) : "";
    };
    const authentication = verifyGoogleSender ? header("Authentication-Results") : "";
    const authenticatedGoogleSender = /^mx\.google\.com\s*;/i.test(authentication)
      && /;\s*dkim=pass[^;]*\bheader\.i=@google\.com(?=\s|;|$)/i.test(authentication)
      && /;\s*dmarc=pass[^;]*\bheader\.from=google\.com(?=\s|;|$)/i.test(authentication);
    const from = header("From");
    const lumaSender = withCalendarParts
      ? /@((?:calendar|user)\.luma-mail\.com)>?$/i.exec(from)?.[1].toLowerCase()
        ?? (/(?:^|<)support@luma\.com>?$/i.test(from) ? 'luma.com' : undefined)
      : undefined;
    const lumaAuthentication = lumaSender ? header("Authentication-Results", 2_000) : "";
    const authenticatedLumaRegistration = Boolean(lumaSender && /^mx\.google\.com\s*;/i.test(lumaAuthentication)
      && [...lumaAuthentication.matchAll(/;\s*dkim=pass[^;]*\bheader\.i=@([a-z.-]+)(?=\s|;|$)/gi)].some(match => match[1].toLowerCase() === lumaSender)
      && /;\s*dmarc=pass[^;]*\bheader\.from=([a-z.-]+)(?=\s|;|$)/i.exec(lumaAuthentication)?.[1].toLowerCase() === lumaSender);
    const bodyParts: string[] = [];
    collectPlainParts(message.payload, bodyParts);
    const snippet = typeof message.snippet === "string" ? cleanText(message.snippet, 2000) : "";
    const hasPlaintext = bodyParts.length > 0;
    let bodyCoverage: "plaintext" | "html" | "snippet_only" = bodyParts.length ? "plaintext" : "snippet_only";
    const htmlParts: string[] = [];
    collectHtmlParts(message.payload, htmlParts);
    if (!hasPlaintext) {
      if (htmlParts.length) {
        const rendered = htmlToText(htmlParts.join("\n"), Math.max(1, this.maxContentChars - snippet.length));
        if (rendered) {
          bodyParts.push(rendered);
          bodyCoverage = "html";
        }
      }
    } else if (htmlParts.length) {
      const plaintext = bodyParts.join("\n");
      const remaining = Math.max(1, this.maxContentChars - snippet.length - plaintext.length);
      const resourceLinks = htmlParts.map(html => htmlLinksMissingFromPlaintext(html, plaintext, remaining)).filter(Boolean).join("\n");
      if (resourceLinks) bodyParts.push(resourceLinks);
    }
    const bodyText = cleanText(bodyParts.join("\n"), Math.max(1, this.maxContentChars - snippet.length));
    const content = cleanText([snippet, bodyText].filter(Boolean).join("\n\n"), this.maxContentChars);
    return {
      id: `gmail:${messageId}`,
      title: header("Subject") || "(no subject)",
      url: `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(messageId)}`,
      content,
      updatedAt: timestampFromMessage(message.internalDate),
      metadata: {
        messageId, partial, bodyCoverage, learningBody: bodyCoverage==='plaintext'?bodyText:'', truncated: content.endsWith("…[truncated]"),
        threadId: typeof message.threadId === "string" ? message.threadId : null,
        from,
        ...(verifyGoogleSender ? { authenticatedGoogleSender } : {}),
        to: header("To"),
        date: header("Date"),
        labels: Array.isArray(message.labelIds) ? message.labelIds : [],
        snippet,
        retrievedAt: new Date().toISOString(),
        ...(calendar ? { calendarParts: calendar.parts, attachmentsRead: calendar.attachmentsRead, calendarPartsIncomplete: calendar.incomplete, authenticatedLumaRegistration } : {}),
      },
    };
  }

  async listDrive(limit = MAX_ITEMS, selection: DriveSelection = {}): Promise<SourceDocument[]> {
    const pageSize = boundedCount(limit);
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    const clauses = ["trashed = false"];
    if (selection.folderId) { validateDriveId(selection.folderId); clauses.push(`'${selection.folderId}' in parents`); }
    if (selection.mimeTypes?.length) {
      if (selection.mimeTypes.some(type => !SUPPORTED_DRIVE_TYPES.includes(type))) throw new TypeError("Unsupported Drive file type.");
      clauses.push(`(${selection.mimeTypes.map(type => `mimeType = '${type}'`).join(" or ")})`);
    }
    url.searchParams.set("q", clauses.join(" and "));
    url.searchParams.set("orderBy", "modifiedTime desc");
    url.searchParams.set("pageSize", String(Math.min(pageSize, MAX_ITEMS)));
    url.searchParams.set("fields", "nextPageToken,incompleteSearch,files(id,name,mimeType,webViewLink,modifiedTime,description,size)");
    const {rows: files, partial} = await this.listPages(url, "files", pageSize);
    return files
      .filter((file: Data) => typeof file?.id === "string" && DRIVE_ID_RE.test(file.id))
      .map((file: Data) => {
        const fileId = file.id as string;
        return {
          id: `drive:${fileId}`,
          title: cleanText(typeof file.name === "string" ? file.name : "Untitled Drive file", 500),
          url: this.driveUrl(file.webViewLink, fileId),
          content: "",
          updatedAt: typeof file.modifiedTime === "string" ? file.modifiedTime : null,
          metadata: {
            fileId,
            mimeType: typeof file.mimeType === "string" ? file.mimeType : null,
            description: typeof file.description === "string" ? cleanText(file.description, 1000) : "",
            size: typeof file.size === "string" ? file.size : null,
            partial,
          },
        };
      });
  }

  /** Searches one exact, user-supplied Drive name in a bounded selected scope. */
  async searchDriveByName(name: string, selection: DriveSelection = {}): Promise<{documents: SourceDocument[]; partial: boolean}> {
    if (typeof name !== "string" || !name.trim() || name.length > 200 || /[\r\n\0]/.test(name)) {
      throw new TypeError("Drive file name must be between 1 and 200 characters.");
    }
    const exactName = name.normalize("NFKC").trim();
    if (!exactName || exactName.length > 200 || exactName.includes('"')) throw new TypeError("Drive file name must be between 1 and 200 characters.");
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    const clauses = ["trashed = false", "fullText contains '\"" + escapeDriveQueryString(exactName) + "\"'"];
    if (selection.folderId) { validateDriveId(selection.folderId); clauses.push(`'${selection.folderId}' in parents`); }
    if (selection.mimeTypes?.length) {
      if (selection.mimeTypes.some(type => !SUPPORTED_DRIVE_TYPES.includes(type))) throw new TypeError("Unsupported Drive file type.");
      clauses.push(`(${selection.mimeTypes.map(type => `mimeType = '${type}'`).join(" or ")})`);
    }
    url.searchParams.set("q", clauses.join(" and "));
    url.searchParams.set("orderBy", "modifiedTime desc");
    url.searchParams.set("pageSize", "5");
    url.searchParams.set("fields", "nextPageToken,incompleteSearch,files(id,name,mimeType,webViewLink,modifiedTime,description,size)");
    const result = await this.requestJson(url, this.accessToken);
    const files = Array.isArray(result.files) ? result.files.slice(0, 5) : [];
    const partial = Boolean(result.incompleteSearch || result.nextPageToken || (Array.isArray(result.files) && result.files.length > 5));
    const documents = files
      .filter((file: Data) => typeof file?.id === "string" && DRIVE_ID_RE.test(file.id))
      .map((file: Data) => {
        const fileId = file.id as string;
        return {
          id: `drive:${fileId}`,
          title: cleanText(typeof file.name === "string" ? file.name : "Untitled Drive file", 500),
          url: this.driveUrl(file.webViewLink, fileId),
          content: "",
          updatedAt: typeof file.modifiedTime === "string" ? file.modifiedTime : null,
          metadata: {
            fileId,
            mimeType: typeof file.mimeType === "string" ? file.mimeType : null,
            description: typeof file.description === "string" ? cleanText(file.description, 1000) : "",
            size: typeof file.size === "string" ? file.size : null,
            partial,
          },
        };
      });
    return {documents, partial};
  }

  /** Reads just the fields needed to scope and bind one explicitly selected file. */
  async readDriveMetadata(fileId: string) {
    validateDriveId(fileId);
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set("fields", "id,name,mimeType,modifiedTime,parents,trashed,version");
    const file = await this.requestJson(url, this.accessToken);
    if (file.id !== fileId || file.trashed !== false || !SUPPORTED_DRIVE_TYPES.includes(file.mimeType)
      || typeof file.name !== "string" || typeof file.version !== "string" || !/^\d{1,30}$/.test(file.version)
      || typeof file.modifiedTime !== "string" || !Number.isFinite(Date.parse(file.modifiedTime))) return null;
    const parents: string[] = file.parents === undefined ? [] : file.parents;
    if (!Array.isArray(parents) || parents.some(id => typeof id !== "string" || !DRIVE_ID_RE.test(id))) return null;
    return {title:file.name, version:file.version+":"+file.modifiedTime, mimeType:String(file.mimeType), parents};
  }

  /** The commitment adapter verifies the approved file's metadata before and after this read. */
  async readDriveCommitmentText(fileId: string, mimeType: string | undefined) {
    validateDriveId(fileId);
    const isDoc = mimeType === "application/vnd.google-apps.document";
    if (!isDoc && mimeType !== "text/plain" && mimeType !== "text/markdown") return null;
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}${isDoc ? "/export" : ""}`);
    url.searchParams.set(isDoc ? "mimeType" : "alt", isDoc ? "text/plain" : "media");
    const {text, contentType} = await this.requestText(url, this.accessToken);
    if (!/^(?:text\/(?:plain|markdown))(?:;|$)/i.test(contentType)) return null;
    return text;
  }

  async readDrive(fileId: string, mimeType = "text/plain"): Promise<SourceDocument> {
    validateDriveId(fileId);
    if (mimeType !== "text/plain") throw new TypeError("Google Docs export currently supports text/plain only.");
    const metaUrl = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
    metaUrl.searchParams.set("fields", "id,name,mimeType,webViewLink,modifiedTime,description,size,ownedByMe");
    const file = await this.requestJson(metaUrl, this.accessToken);
    if (!SUPPORTED_DRIVE_TYPES.includes(file.mimeType)) throw new ProviderApiError("Google", "This Drive file type cannot be imported as text.", 415);
    const isDoc = file.mimeType === "application/vnd.google-apps.document";
    const exportUrl = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}${isDoc ? "/export" : ""}`);
    exportUrl.searchParams.set(isDoc ? "mimeType" : "alt", isDoc ? mimeType : "media");
    const exported = await this.requestText(exportUrl, this.accessToken);
    if (exported.contentType && !/^(text\/|application\/json)/i.test(exported.contentType)) {
      throw new ProviderApiError("Google", "Drive returned a non-plaintext export.", 415);
    }
    const title = cleanText(typeof file.name === "string" ? file.name : "Untitled Google Doc", 500);
    return {
      id: `drive:${fileId}`,
      title,
      url: this.driveUrl(file.webViewLink, fileId),
      content: cleanText(exported.text, this.maxContentChars),
      updatedAt: typeof file.modifiedTime === "string" ? file.modifiedTime : null,
      metadata: {
        fileId, ownedByMe: file.ownedByMe === true,
        mimeType: file.mimeType, truncated: exported.text.length > this.maxContentChars,
        description: typeof file.description === "string" ? cleanText(file.description, 1000) : "",
        retrievedAt: new Date().toISOString(),
      },
    };
  }

  private async listPages(url: URL, field: string, limit: number): Promise<{rows: Data[]; partial: boolean}> {
    const rows: Data[] = []; const seen = new Set<string>(); let partial = false;
    for (let page = 0; page < this.maxPages; page++) {
      const result = await this.requestJson(url, this.accessToken);
      const items = Array.isArray(result[field]) ? result[field] : [];
      const remaining = limit - rows.length;
      rows.push(...items.slice(0, remaining));
      partial ||= Boolean(result.incompleteSearch) || items.length > remaining;
      const cursor = result.nextPageToken;
      if (!cursor) break;
      if (rows.length >= limit || page + 1 === this.maxPages || typeof cursor !== "string" || seen.has(cursor)) { partial = true; break; }
      seen.add(cursor); url.searchParams.set("pageToken", cursor);
    }
    return {rows, partial};
  }

  async listGmailLabels(requireComplete=false): Promise<{id: string; name: string}[]> {
    const result = await this.requestJson(new URL("https://gmail.googleapis.com/gmail/v1/users/me/labels"), this.accessToken);
    if(requireComplete&&!Array.isArray(result.labels))throw new ProviderApiError("Google","Gmail returned an incomplete label list.",502);
    return (Array.isArray(result.labels) ? result.labels : []).filter((label: Data) => typeof label.id === "string" && typeof label.name === "string").map((label: Data) => ({id:label.id,name:label.name}));
  }

  async listCalendarEvents(selection: CalendarSelection = {}): Promise<SourceDocument[]> {
    const calendarId = selection.calendarId ?? "primary";
    if (typeof calendarId !== "string" || calendarId.length > 200 || /[\r\n\0]/.test(calendarId)) throw new TypeError("Invalid calendar ID.");
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
    for (const [key, value] of Object.entries({timeMin: selection.timeMin ?? new Date().toISOString(), timeMax: selection.timeMax ?? new Date(Date.now()+7*86400000).toISOString()})) {
      if (!Number.isFinite(Date.parse(value))) throw new TypeError("Invalid calendar time range."); url.searchParams.set(key, value);
    }
    url.searchParams.set("singleEvents", "true"); url.searchParams.set("orderBy", "startTime"); url.searchParams.set("maxResults", "20");
    const {rows, partial} = await this.listPages(url, "items", boundedCount(selection.limit ?? 50));
    return rows.filter(event => event.status !== "cancelled").map(event => {
      const start = event.start?.dateTime ?? event.start?.date ?? ""; const end = event.end?.dateTime ?? event.end?.date ?? "";
      return {id:`calendar:${calendarId}:${event.id}`,title:cleanText(event.summary ?? "Untitled event",500),url:this.calendarUrl(event.htmlLink),content:cleanText([`Starts: ${start}`,`Ends: ${end}`,event.description ?? "",event.location ?? ""].join("\n"),this.maxContentChars),updatedAt:event.updated ?? null,metadata:{calendarId,eventId:event.id,start,end,allDay:!!event.start?.date,status:event.status,location:event.location ?? null,partial}};
    });
  }

  private calendarUrl(candidate: unknown): string {
    try { const url=new URL(String(candidate)); if(url.protocol==="https:"&&url.hostname==="calendar.google.com"&&!url.username&&!url.password&&!url.port)return url.href; } catch {}
    return "https://calendar.google.com/";
  }

  private driveUrl(candidate: unknown, fileId: string): string {
    if (typeof candidate === "string") {
      try {
        const url = new URL(candidate);
        if (url.protocol === "https:" && ["drive.google.com", "docs.google.com"].includes(url.hostname) && !url.port && !url.username && !url.password) return url.toString();
      } catch {
        // Construct a trusted canonical link below.
      }
    }
    return `https://drive.google.com/open?id=${encodeURIComponent(fileId)}`;
  }
}

function boundedCount(value: number): number {
  if (!Number.isInteger(value) || value < 1) throw new TypeError("Result limit must be a positive integer.");
  return Math.min(value, 100);
}

function normalizeNotionId(input: string): string {
  if (typeof input !== "string" || !NOTION_ID_RE.test(input)) throw new TypeError("Invalid Notion page ID.");
  const compact = input.replace(/-/g, "").toLowerCase();
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

function validateDriveId(input: string): void {
  if (typeof input !== "string" || !DRIVE_ID_RE.test(input)) throw new TypeError("Invalid Google Drive file ID.");
}

function escapeDriveQueryString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function timestampFromMessage(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{1,16}$/.test(value)) return null;
  const date = new Date(Number(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export const SUPPORTED_DRIVE_TYPES = ["application/vnd.google-apps.document", "text/plain", "text/markdown", "text/csv", "application/json"];
export type GmailSelection = {labelIds?: string[]; after?: string; before?: string; verifyGoogleSender?: boolean};
export type DriveSelection = {folderId?: string; mimeTypes?: string[]};
export type CalendarSelection = {calendarId?: string; timeMin?: string; timeMax?: string; limit?: number};
function validateDate(value: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) throw new TypeError("Dates must be valid YYYY-MM-DD values.");
  return value.replace(/-/g,"/");
}
