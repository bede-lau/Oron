import type {Data} from './store';
export interface RepositoryRef {
  owner: string;
  name: string;
  fullName: string;
}

export interface GitHubDocument {
  id: string;
  title: string;
  url: string;
  content: string;
  updatedAt: string | null;
  metadata: Record<string, unknown>;
}

export interface ETagCache {
  /** Cache must be private to the same Oron user/authorization context. */
  get(key: string): Promise<{ etag: string; body: string } | null>;
  set(key: string, etag: string, body: string): Promise<void>;
}

export interface GitHubClientOptions {
  token?: string;
  fetcher?: typeof fetch;
  /** Optional operation-wide read deadline, composed with the per-request timeout. */
  signal?: AbortSignal;
  apiVersion?: string;
  cache?: ETagCache;
  maxResponseBytes?: number;
  maxFileChars?: number;
  maxPages?: number;
}

export class GitHubApiError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class GitHubAuthRequiredError extends Error {
  constructor(message = "GitHub authentication is required for this operation.") {
    super(message);
    this.name = "GitHubAuthRequiredError";
  }
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const SHA_RE = /^[0-9a-f]{40}$/i;
const DEFAULT_API_VERSION = "2026-03-10";
const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;
const DEFAULT_MAX_FILE_CHARS = 20_000;
const MAX_PAGE_ITEMS = 20;

export function validateRepo(input: string | RepositoryRef): RepositoryRef {
  let owner: string;
  let name: string;
  if (typeof input === "string") {
    const parts = input.split("/");
    if (parts.length !== 2) throw new TypeError("Repository must be owner/repo.");
    [owner, name] = parts;
  } else if (input && typeof input === "object") {
    owner = input.owner;
    name = input.name;
  } else {
    throw new TypeError("Repository must be owner/repo.");
  }

  if (
    typeof owner !== "string" ||
    typeof name !== "string" ||
    !OWNER_RE.test(owner) ||
    !REPO_RE.test(name) ||
    name === "." ||
    name === ".." ||
    name.endsWith(".git")
  ) {
    throw new TypeError("Invalid GitHub owner or repository name.");
  }
  return { owner, name, fullName: `${owner}/${name}` };
}

function cleanText(value: string, maxChars: number): string {
  const cleaned = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}\n…[truncated]` : cleaned;
}

function encodePath(path: string): string {
  if (
    typeof path !== "string" ||
    !path ||
    path.length > 1024 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0")
  ) {
    throw new TypeError("Invalid repository file path.");
  }
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /%2f|%5c/i.test(part))) {
    throw new TypeError("Invalid repository file path.");
  }
  return parts.map(encodeURIComponent).join("/");
}

async function boundedText(response: Response, limit: number): Promise<string> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > limit) {
    await response.body?.cancel();
    throw new GitHubApiError("GitHub response exceeded the configured size limit.", response.status);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new GitHubApiError("GitHub response exceeded the configured size limit.", response.status);
      }
      chunks.push(value);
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

function decodeBase64(content: string): string {
  const binary = atob(content.replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function asObject(value: unknown): Data {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Data)
    : {};
}

export class GitHubClient {
  private readonly fetcher: typeof fetch;
  private readonly maxResponseBytes: number;
  private readonly maxFileChars: number;
  private readonly options: GitHubClientOptions;

  constructor(options: GitHubClientOptions = {}) {
    this.options = options;
    if (options.maxPages !== undefined && (!Number.isInteger(options.maxPages) || options.maxPages < 1 || options.maxPages > 10)) throw new TypeError("maxPages must be between 1 and 10.");
    this.fetcher = options.fetcher ?? fetch;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.maxFileChars = options.maxFileChars ?? DEFAULT_MAX_FILE_CHARS;
    if (!Number.isInteger(this.maxResponseBytes) || this.maxResponseBytes < 1024) {
      throw new TypeError("maxResponseBytes must be an integer of at least 1024.");
    }
    if (!Number.isInteger(this.maxFileChars) || this.maxFileChars < 1) {
      throw new TypeError("maxFileChars must be a positive integer.");
    }
  }

  /** Confirms the saved token without reading repository content. */
  async checkConnection(): Promise<void> {
    const user = asObject(await this.getJson(new URL("https://api.github.com/user")));
    if (typeof user.login !== "string") throw new GitHubApiError("GitHub did not confirm the configured account.", 502);
  }

  async readRepository(input: string | RepositoryRef): Promise<GitHubDocument> {
    const repo = validateRepo(input);
    const details = asObject(await this.getJson(this.repoUrl(repo)));
    const branch = typeof details.default_branch === "string" ? details.default_branch : "";
    if (!branch) throw new GitHubApiError("GitHub did not return a default branch.", 502);
    const commit = await this.resolveCommit(repo, branch);
    let readme = ""; let readmeFound = false;
    try {
      readme = (await this.readFileAtCommit(repo, "README.md", commit)).content; readmeFound = true;
    } catch (error) {
      if (!(error instanceof GitHubApiError) || error.status !== 404) throw error;
    }
    const description = typeof details.description === "string" ? details.description : "";
    const content = [description, readme].filter(Boolean).join("\n\n");
    return {
      id: `github:${repo.fullName}@${commit}`,
      title: repo.fullName,
      url: `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`,
      content: cleanText(content, this.maxFileChars),
      updatedAt: typeof details.updated_at === "string" ? details.updated_at : null,
      metadata: {
        repository: repo.fullName,
        private: Boolean(details.private),
        defaultBranch: branch,
        commit,
        description, readmeFound, readmePath: readmeFound ? "README.md" : null,
        sourceUrl: `https://github.com/${repo.owner}/${repo.name}/tree/${commit}`,
      },
    };
  }

  async readFile(
    input: string | RepositoryRef,
    path = "README.md",
    ref?: string,
  ): Promise<GitHubDocument> {
    const repo = validateRepo(input);
    const filePath = encodePath(path);
    const commit = await this.resolveCommit(repo, ref);
    return this.readFileAtCommit(repo, path, commit, filePath);
  }

  async listIssues(input: string | RepositoryRef, limit = MAX_PAGE_ITEMS): Promise<GitHubDocument[]> {
    const repo = validateRepo(input);
    const url = this.repoUrl(repo, "/issues");
    url.searchParams.set("state", "all");
    url.searchParams.set("sort", "updated");
    url.searchParams.set("direction", "desc");
    url.searchParams.set("per_page", String(MAX_PAGE_ITEMS));
    const {rows, partial} = await this.pagedRows(url, limit);
    return rows.filter((row) => !row?.pull_request).map((row) => ({...this.issueDocument(repo, row),metadata:{...this.issueDocument(repo,row).metadata,partial}}));
  }

  async listPulls(input: string | RepositoryRef, limit = MAX_PAGE_ITEMS): Promise<GitHubDocument[]> {
    const repo = validateRepo(input);
    const url = this.repoUrl(repo, "/pulls");
    url.searchParams.set("state", "all");
    url.searchParams.set("sort", "updated");
    url.searchParams.set("direction", "desc");
    url.searchParams.set("per_page", String(MAX_PAGE_ITEMS));
    const {rows, partial} = await this.pagedRows(url, limit);
    return rows.map((row) => ({...this.issueDocument(repo, row, "pull"),metadata:{...this.issueDocument(repo,row,"pull").metadata,partial}}));
  }

  async listReleases(input: string | RepositoryRef, limit = MAX_PAGE_ITEMS): Promise<GitHubDocument[]> {
    const repo = validateRepo(input);
    const url = this.repoUrl(repo, "/releases");
    url.searchParams.set("per_page", String(MAX_PAGE_ITEMS));
    const {rows, partial} = await this.pagedRows(url, limit);
    return rows.map((row) => {
      const tag = typeof row?.tag_name === "string" ? row.tag_name : "unknown";
      return {
        id: `github:${repo.fullName}:release:${String(row?.id ?? tag)}`,
        title: typeof row?.name === "string" && row.name ? row.name : tag,
        url: `https://github.com/${repo.owner}/${repo.name}/releases/tag/${encodeURIComponent(tag)}`,
        content: cleanText(typeof row?.body === "string" ? row.body : "", this.maxFileChars),
        updatedAt: typeof row?.published_at === "string" ? row.published_at : null,
        metadata: { repository: repo.fullName, tag, partial, draft: Boolean(row?.draft), prerelease: Boolean(row?.prerelease) },
      };
    });
  }

  async searchInRepository(input: string | RepositoryRef, query: string, limit = MAX_PAGE_ITEMS): Promise<GitHubDocument[]> {
    if (!this.options.token) throw new GitHubAuthRequiredError("GitHub code search requires a configured token.");
    const repo = validateRepo(input);
    if (
      typeof query !== "string" ||
      !query.trim() ||
      query.length > 160 ||
      /\b(?:repo|user|org):|\b(?:OR|AND|NOT)\b/i.test(query)
    ) {
      throw new TypeError("Search query must be 1 to 160 characters and cannot override repository scope.");
    }
    const url = new URL("https://api.github.com/search/code");
    url.searchParams.set("q", `${query.trim()} repo:${repo.fullName}`);
    url.searchParams.set("per_page", String(MAX_PAGE_ITEMS));
    const {rows: items, partial} = await this.pagedRows(url, limit, true);
    return items.map((item: Data) => {
      const path = typeof item?.path === "string" ? item.path : "";
      const textMatch = Array.isArray(item?.text_matches) ? item.text_matches[0]?.fragment : "";
      const sha = typeof item?.sha === "string" ? item.sha : "";
      const html = typeof item?.html_url === "string" ? item.html_url : "";
      return {
        id: `github:${repo.fullName}:code:${sha || path}`,
        title: path || "Code search result",
        url: this.safeGitHubHtmlUrl(html, repo) ?? `https://github.com/${repo.owner}/${repo.name}/search?q=${encodeURIComponent(query)}`,
        content: cleanText(typeof textMatch === "string" ? textMatch : "", this.maxFileChars),
        updatedAt: null,
        metadata: { repository: repo.fullName, path, blobSha: sha, defaultBranchOnly: true, partial, coverage: "Search fragments from default branch; not full file content" },
      };
    });
  }

  private async pagedRows(url: URL, limit: number, search = false): Promise<{rows: Data[]; partial: boolean}> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TypeError("Result limit must be between 1 and 100.");
    const rows: Data[] = []; let partial = false;
    const pages = Math.min(10, this.options.maxPages ?? 5);
    for (let page = 1; page <= pages; page++) {
      url.searchParams.set("page", String(page));
      const result = await this.getJson(url, search ? "application/vnd.github.text-match+json" : "application/vnd.github+json");
      const data = asObject(result); const items = search ? data.items : result;
      if (!Array.isArray(items)) throw new GitHubApiError("Unexpected GitHub listing response.", 502);
      const remaining = limit - rows.length; rows.push(...items.slice(0,remaining));
      partial ||= Boolean(data.incomplete_results) || items.length > remaining;
      const more = search ? Number(data.total_count ?? 0) > rows.length : items.length === MAX_PAGE_ITEMS;
      if (!more) break;
      if (rows.length >= limit || page === pages) { partial = true; break; }
    }
    return {rows,partial};
  }

  private async resolveCommit(repo: RepositoryRef, ref?: string): Promise<string> {
    if (ref && SHA_RE.test(ref)) return ref.toLowerCase();
    const safeRef = ref ?? (await this.getRepositoryDefaultBranch(repo));
    if (!safeRef || safeRef.length > 255 || /[\r\n\0]/.test(safeRef)) {
      throw new TypeError("Invalid Git reference.");
    }
    const url = this.repoUrl(repo, `/commits/${encodeURIComponent(safeRef)}`);
    const commit = asObject(await this.getJson(url));
    if (typeof commit.sha !== "string" || !SHA_RE.test(commit.sha)) {
      throw new GitHubApiError("GitHub did not return a valid commit SHA.", 502);
    }
    return commit.sha.toLowerCase();
  }

  private async getRepositoryDefaultBranch(repo: RepositoryRef): Promise<string> {
    const details = asObject(await this.getJson(this.repoUrl(repo)));
    if (typeof details.default_branch !== "string") {
      throw new GitHubApiError("GitHub did not return a default branch.", 502);
    }
    return details.default_branch;
  }

  private async readFileAtCommit(
    repo: RepositoryRef,
    path: string,
    commit: string,
    encodedPath = encodePath(path),
  ): Promise<GitHubDocument> {
    const url = this.repoUrl(repo, `/contents/${encodedPath}`);
    url.searchParams.set("ref", commit);
    const raw = await this.getText(url, "application/vnd.github.raw+json");
    let text = raw.body;
    let blobSha = "";
    let contentType = raw.contentType;
    if (/^\s*\{/.test(text)) {
      try {
        const body = asObject(JSON.parse(text));
        if (body.type === "file" && typeof body.content === "string" && body.encoding === "base64") {
          text = decodeBase64(body.content);
          blobSha = typeof body.sha === "string" ? body.sha : "";
          contentType = "text/plain";
        }
      } catch {
        // Raw content can begin with JSON; retain it as plain text if it is not a contents object.
      }
    }
    if (contentType && !/^(text\/|application\/(json|xml|javascript|x-javascript)|application\/vnd\.github\.raw)/i.test(contentType)) {
      throw new GitHubApiError("This repository path is not a supported text file.", 415);
    }
    if (text.includes("\0")) throw new GitHubApiError("This repository path appears to be binary.", 415);
    const bounded = cleanText(text, this.maxFileChars);
    const lineCount = bounded ? bounded.split("\n").length : 0;
    const citedPath = path.split("/").map(encodeURIComponent).join("/");
    return {
      id: `github:${repo.fullName}:${commit}:${path}`,
      title: `${repo.fullName}/${path}`,
      url: `https://github.com/${repo.owner}/${repo.name}/blob/${commit}/${citedPath}`,
      content: bounded,
      updatedAt: null,
      metadata: {
        repository: repo.fullName,
        commit,
        path,
        blobSha,
        lineCount,
        truncated: bounded.endsWith("…[truncated]"),
        retrievedAt: new Date().toISOString(),
      },
    };
  }

  private issueDocument(repo: RepositoryRef, row: Data, kind?: "pull"): GitHubDocument {
    const number = Number(row?.number);
    const title = typeof row?.title === "string" ? row.title : `${kind === "pull" ? "Pull request" : "Issue"} ${number}`;
    const url = `https://github.com/${repo.owner}/${repo.name}/${kind === "pull" ? "pull" : "issues"}/${number}`;
    return {
      id: `github:${repo.fullName}:${kind === "pull" ? "pull" : "issue"}:${number}`,
      title,
      url,
      content: cleanText(typeof row?.body === "string" ? row.body : "", this.maxFileChars),
      updatedAt: typeof row?.updated_at === "string" ? row.updated_at : null,
      metadata: {
        repository: repo.fullName,
        number,
        state: typeof row?.state === "string" ? row.state : null,
        kind: kind === "pull" ? "pull_request" : "issue",
        retrievedAt: new Date().toISOString(),
      },
    };
  }

  private repoUrl(repo: RepositoryRef, suffix = ""): URL {
    return new URL(`/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}${suffix}`, "https://api.github.com");
  }

  private safeGitHubHtmlUrl(value: unknown, repo: RepositoryRef): string | null {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.hostname !== "github.com") return null;
      if (!url.pathname.toLowerCase().startsWith(`/${repo.owner}/${repo.name}/`)) return null;
      return url.toString();
    } catch {
      return null;
    }
  }

  private async getJson(url: URL, accept = "application/vnd.github+json"): Promise<unknown> {
    const { body } = await this.getText(url, accept);
    try {
      return JSON.parse(body);
    } catch {
      throw new GitHubApiError("GitHub returned an invalid API response.", 502);
    }
  }

  private async getText(
    input: URL,
    accept: string,
  ): Promise<{ body: string; contentType: string; etag: string | null }> {
    const url = new URL(input.toString());
    if (
      url.protocol !== "https:" ||
      url.hostname !== "api.github.com" ||
      url.port ||
      url.username ||
      url.password
    ) {
      throw new TypeError("GitHub requests must target api.github.com over HTTPS.");
    }
    const key = `${accept} ${url.toString()}`;
    const cached = await this.options.cache?.get(key);
    const headers = new Headers({
      Accept: accept,
      "X-GitHub-Api-Version": this.options.apiVersion ?? DEFAULT_API_VERSION,
      "User-Agent": "Oron-GitHub-Connector",
    });
    if (this.options.token) headers.set("Authorization", `Bearer ${this.options.token}`);
    if (cached?.etag) headers.set("If-None-Match", cached.etag);

    const response = await this.fetcher(url.toString(), {
      method: "GET",
      headers,
      redirect: "manual",
      signal: this.options.signal ? AbortSignal.any([this.options.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    });
    if (response.status === 304) {
      if (!cached) throw new GitHubApiError("GitHub returned 304 without a cached response.", 502);
      return { body: cached.body, contentType: "", etag: cached.etag };
    }
    if (response.status >= 300 && response.status < 400) {
      throw new GitHubApiError("GitHub redirected this request; redirects are disabled.", response.status);
    }
    if (!response.ok) {
      const retryHeader = response.headers.get("retry-after");
      const retry = retryHeader && Number.isFinite(Number(retryHeader)) ? Number(retryHeader) : undefined;
      if (response.status === 429 || (response.status === 403 && (retry !== undefined || response.headers.get("x-ratelimit-remaining") === "0"))) {
        const resetAt = Number(response.headers.get("x-ratelimit-reset"));
        const wait = retry ?? (Number.isFinite(resetAt) ? Math.max(0, resetAt - Math.floor(Date.now() / 1000)) : undefined);
        throw new GitHubApiError(wait === undefined ? "GitHub rate limit reached. Retry later." : `GitHub rate limit reached. Retry in about ${wait} seconds.`, response.status, wait);
      }
      if (response.status === 401) throw new GitHubApiError("GitHub rejected the configured token.", 401);
      if (response.status === 403) throw new GitHubApiError("GitHub denied access to this repository or operation.", 403);
      if (response.status === 404) throw new GitHubApiError("GitHub repository or resource was not found or is not accessible.", 404);
      if (response.status === 422) throw new GitHubApiError("GitHub rejected this request as invalid.", 422);
      throw new GitHubApiError(`GitHub request failed with status ${response.status}.`, response.status);
    }
    const body = await boundedText(response, this.maxResponseBytes);
    const etag = response.headers.get("etag");
    if (etag) await this.options.cache?.set(key, etag, body);
    return { body, contentType: response.headers.get("content-type") ?? "", etag };
  }
}
