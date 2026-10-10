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
  maxResponseBytes?: number;
  maxContentChars?: number;
  timeoutMs?: number;
}

export class ProviderApiError extends Error {
  readonly provider: "Notion" | "Google";
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(
    provider: "Notion" | "Google",
    message: string,
    status = 0,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ProviderApiError";
    this.provider = provider;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const NOTION_VERSION = "2026-03-11";
const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;
const DEFAULT_MAX_CONTENT_CHARS = 20_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_ITEMS = 20;
const MAX_NOTION_BLOCK_PAGES = 2;
const NOTION_ID_RE = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{5,200}$/;

function cleanText(value: string, limit: number): string {
  const clean = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  return clean.length > limit ? `${clean.slice(0, limit)}\n…[truncated]` : clean;
}

function plainObject(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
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

function notionTitle(page: Record<string, any>): string {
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

function notionBlockText(block: Record<string, any>): string {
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

function decodeBase64Url(value: string): string {
  const standard = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard + "=".repeat((4 - (standard.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function collectPlainParts(part: unknown, out: string[]): void {
  const value = plainObject(part);
  const body = plainObject(value.body);
  if (value.mimeType === "text/plain" && typeof body.data === "string") {
    try {
      out.push(decodeBase64Url(body.data));
    } catch {
      // Ignore malformed individual MIME parts; the message snippet remains available.
    }
  }
  if (Array.isArray(value.parts)) {
    for (const child of value.parts) collectPlainParts(child, out);
  }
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

abstract class ReadOnlyProvider {
  protected readonly fetcher: typeof fetch;
  protected readonly maxResponseBytes: number;
  protected readonly maxContentChars: number;
  protected readonly timeoutMs: number;
  protected readonly provider: "Notion" | "Google";

  protected constructor(provider: "Notion" | "Google", options: ProviderClientOptions = {}) {
    this.provider = provider;
    this.fetcher = options.fetcher ?? fetch;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.maxContentChars = options.maxContentChars ?? DEFAULT_MAX_CONTENT_CHARS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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
      : new Set(["gmail.googleapis.com", "www.googleapis.com"]);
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
      response = await this.fetcher(url.toString(), {
        method: options.method ?? "GET",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ProviderApiError(this.provider, `${this.provider} could not be reached. Try again shortly.`);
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
  ): Promise<Record<string, any>> {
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
      .filter((page: any) => page?.object === "page" && typeof page?.id === "string")
      .slice(0, pageSize)
      .map((page: Record<string, any>) => {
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

  async readPage(pageIdInput: string): Promise<SourceDocument> {
    const pageId = normalizeNotionId(pageIdInput);
    const page = await this.requestJson(new URL(`https://api.notion.com/v1/pages/${pageId}`), this.token);
    const title = cleanText(notionTitle(page), 500) || "Untitled Notion page";
    const pieces: string[] = [];
    let startCursor: string | undefined;
    let hasMore = false;
    let hasNestedChildren = false;
    for (let pageIndex = 0; pageIndex < MAX_NOTION_BLOCK_PAGES; pageIndex++) {
      const url = new URL(`https://api.notion.com/v1/blocks/${pageId}/children`);
      url.searchParams.set("page_size", "100");
      if (startCursor) url.searchParams.set("start_cursor", startCursor);
      const result = await this.requestJson(url, this.token);
      const blocks = Array.isArray(result.results) ? result.results : [];
      for (const block of blocks) {
        if (block?.has_children) hasNestedChildren = true;
        const text = notionBlockText(plainObject(block));
        if (text) pieces.push(text);
        if (pieces.join("\n").length >= this.maxContentChars) break;
      }
      hasMore = Boolean(result.has_more);
      if (!hasMore || pieces.join("\n").length >= this.maxContentChars) break;
      if (pageIndex + 1 >= MAX_NOTION_BLOCK_PAGES || typeof result.next_cursor !== "string") break;
      startCursor = result.next_cursor;
    }
    const content = cleanText(pieces.join("\n"), this.maxContentChars);
    const partial = hasMore || hasNestedChildren || content.endsWith("…[truncated]");
    return {
      id: `notion:${pageId}`,
      title,
      url: `https://www.notion.so/${pageId.replace(/-/g, "")}`,
      content,
      updatedAt: typeof page.last_edited_time === "string" ? page.last_edited_time : null,
      metadata: { pageId, partial, retrievedAt: new Date().toISOString() },
    };
  }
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

  async listGmail(query = "in:inbox newer_than:30d", limit = MAX_ITEMS): Promise<SourceDocument[]> {
    if (typeof query !== "string" || query.length > 200 || /[\r\n\0]/.test(query)) {
      throw new TypeError("Gmail query must be at most 200 characters.");
    }
    const maxResults = boundedCount(limit);
    const listUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
    listUrl.searchParams.set("q", query.trim() || "newer_than:30d");
    listUrl.searchParams.set("labelIds", "INBOX");
    listUrl.searchParams.set("maxResults", String(maxResults));
    const listing = await this.requestJson(listUrl, this.accessToken);
    const refs = Array.isArray(listing.messages) ? listing.messages.slice(0, maxResults) : [];
    const documents: SourceDocument[] = [];
    for (const ref of refs) {
      if (typeof ref?.id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(ref.id)) continue;
      const detailUrl = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}`);
      detailUrl.searchParams.set("format", "full");
      const message = await this.requestJson(detailUrl, this.accessToken);
      const headers = Array.isArray(message.payload?.headers) ? message.payload.headers : [];
      const header = (name: string): string => {
        const found = headers.find((item: any) => typeof item?.name === "string" && item.name.toLowerCase() === name.toLowerCase());
        return typeof found?.value === "string" ? cleanText(found.value, 500) : "";
      };
      const bodyParts: string[] = [];
      collectPlainParts(message.payload, bodyParts);
      const snippet = typeof message.snippet === "string" ? cleanText(message.snippet, 2000) : "";
      const bodyText = cleanText(bodyParts.join("\n"), Math.max(1, this.maxContentChars - snippet.length));
      const content = cleanText([snippet, bodyText].filter(Boolean).join("\n\n"), this.maxContentChars);
      const messageId = ref.id;
      documents.push({
        id: `gmail:${messageId}`,
        title: header("Subject") || "(no subject)",
        url: `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(messageId)}`,
        content,
        updatedAt: timestampFromMessage(message.internalDate),
        metadata: {
          messageId,
          threadId: typeof message.threadId === "string" ? message.threadId : null,
          from: header("From"),
          to: header("To"),
          date: header("Date"),
          labels: Array.isArray(message.labelIds) ? message.labelIds : [],
          snippet,
          retrievedAt: new Date().toISOString(),
        },
      });
    }
    return documents;
  }

  async listDrive(limit = MAX_ITEMS): Promise<SourceDocument[]> {
    const pageSize = boundedCount(limit);
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    url.searchParams.set("q", "trashed = false");
    url.searchParams.set("orderBy", "modifiedTime desc");
    url.searchParams.set("pageSize", String(pageSize));
    url.searchParams.set("fields", "nextPageToken,incompleteSearch,files(id,name,mimeType,webViewLink,modifiedTime,description,size)");
    const result = await this.requestJson(url, this.accessToken);
    const files = Array.isArray(result.files) ? result.files.slice(0, pageSize) : [];
    return files
      .filter((file: any) => typeof file?.id === "string" && DRIVE_ID_RE.test(file.id))
      .map((file: Record<string, any>) => {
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
            partial: Boolean(result.nextPageToken || result.incompleteSearch),
          },
        };
      });
  }

  async readDrive(fileId: string, mimeType = "text/plain"): Promise<SourceDocument> {
    validateDriveId(fileId);
    if (mimeType !== "text/plain") throw new TypeError("Google Docs export currently supports text/plain only.");
    const metaUrl = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
    metaUrl.searchParams.set("fields", "id,name,mimeType,webViewLink,modifiedTime,description,size");
    const file = await this.requestJson(metaUrl, this.accessToken);
    if (file.mimeType !== "application/vnd.google-apps.document") {
      throw new ProviderApiError("Google", "Only Google Docs files can be exported as plaintext.", 415);
    }
    const exportUrl = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export`);
    exportUrl.searchParams.set("mimeType", mimeType);
    const exported = await this.requestText(exportUrl, this.accessToken);
    if (exported.contentType && !/^text\/plain(?:\s*;|$)/i.test(exported.contentType)) {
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
        fileId,
        mimeType: file.mimeType,
        description: typeof file.description === "string" ? cleanText(file.description, 1000) : "",
        retrievedAt: new Date().toISOString(),
      },
    };
  }

  private driveUrl(candidate: unknown, fileId: string): string {
    if (typeof candidate === "string") {
      try {
        const url = new URL(candidate);
        if (url.protocol === "https:" && url.hostname === "drive.google.com") return url.toString();
      } catch {
        // Construct a trusted canonical link below.
      }
    }
    return `https://drive.google.com/open?id=${encodeURIComponent(fileId)}`;
  }
}

function boundedCount(value: number): number {
  if (!Number.isInteger(value) || value < 1) throw new TypeError("Result limit must be a positive integer.");
  return Math.min(value, MAX_ITEMS);
}

function normalizeNotionId(input: string): string {
  if (typeof input !== "string" || !NOTION_ID_RE.test(input)) throw new TypeError("Invalid Notion page ID.");
  const compact = input.replace(/-/g, "").toLowerCase();
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

function validateDriveId(input: string): void {
  if (typeof input !== "string" || !DRIVE_ID_RE.test(input)) throw new TypeError("Invalid Google Drive file ID.");
}

function timestampFromMessage(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{1,16}$/.test(value)) return null;
  const date = new Date(Number(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
