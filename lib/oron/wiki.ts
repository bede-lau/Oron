import type {Data} from './store';
export type WikiMemory = { id: string; title: string; content: string };
export type WikiSource = { id: string; title: string; url: string; content: string; updatedAt: string };
export type WikiPage = { id: string; title: string; content: string; sourceIds: string[]; links: string[]; reviewed: boolean };
export type WikiInput = { memories: WikiMemory[]; sources: WikiSource[]; pages: WikiPage[] };
export type ExportRecord = { path: string; content: string };

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, expected: string[], label: string): void {
  for (const key of Object.keys(value)) if (!expected.includes(key)) throw new TypeError(`Unexpected ${label} field: ${key}`);
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${label} must be a non-empty string`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value)) throw new TypeError(`${label} contains control characters`);
  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value)) throw new TypeError(`${label} contains control characters`);
  return value;
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value.map((item, i) => string(item, `${label}[${i}]`));
}

function safeHttpUrl(value: unknown, label: string): string {
  const raw = string(value, label);
  if (/[\u0000-\u0020\u007F]/u.test(raw)) throw new TypeError(`${label} must be an absolute HTTP(S) URL`);
  let url: URL;
  try { url = new URL(raw); } catch { throw new TypeError(`${label} must be an absolute HTTP(S) URL`); }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new TypeError(`${label} must be a credential-free HTTP(S) URL`);
  }
  return url.toString();
}

function parseMemories(input: unknown): WikiMemory[] {
  if (!Array.isArray(input)) throw new TypeError('memories must be an array');
  return input.map((item, i) => {
    const value = record(item, `memories[${i}]`);
    exactKeys(value, ['id', 'title', 'content'], `memories[${i}]`);
    return {
      id: string(value.id, `memories[${i}].id`),
      title: string(value.title, `memories[${i}].title`),
      content: text(value.content, `memories[${i}].content`)
    };
  });
}

function parseSources(input: unknown): WikiSource[] {
  if (!Array.isArray(input)) throw new TypeError('sources must be an array');
  return input.map((item, i) => {
    const value = record(item, `sources[${i}]`);
    exactKeys(value, ['id', 'title', 'url', 'content', 'updatedAt'], `sources[${i}]`);
    const date = string(value.updatedAt, `sources[${i}].updatedAt`);
    const timestamp = Date.parse(date);
    if (!Number.isFinite(timestamp)) throw new TypeError(`sources[${i}].updatedAt must be a valid date`);
    return {
      id: string(value.id, `sources[${i}].id`),
      title: string(value.title, `sources[${i}].title`),
      url: value.url === '' ? '' : safeHttpUrl(value.url, `sources[${i}].url`),
      content: text(value.content, `sources[${i}].content`),
      updatedAt: new Date(timestamp).toISOString()
    };
  });
}

function parsePages(input: unknown): WikiPage[] {
  if (!Array.isArray(input)) throw new TypeError('pages must be an array');
  return input.map((item, i) => {
    const value = record(item, `pages[${i}]`);
    exactKeys(value, ['id', 'title', 'content', 'sourceIds', 'links', 'reviewed'], `pages[${i}]`);
    if (typeof value.reviewed !== 'boolean') throw new TypeError(`pages[${i}].reviewed must be boolean`);
    return {
      id: string(value.id, `pages[${i}].id`),
      title: string(value.title, `pages[${i}].title`),
      content: text(value.content, `pages[${i}].content`),
      sourceIds: stringArray(value.sourceIds, `pages[${i}].sourceIds`),
      links: stringArray(value.links, `pages[${i}].links`),
      reviewed: value.reviewed
    };
  });
}

/** Escape a YAML scalar in a deterministic, injection-safe quoted form. */
function yaml(value: string): string {
  return JSON.stringify(value);
}

function slug(value: string): string {
  const normalized = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const result = normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/g, '');
  return result || 'note';
}

class Paths {
  private readonly used = new Set<string>();
  allocate(folder: string, title: string): string {
    const base = `${folder}/${slug(title)}`;
    let candidate = `${base}.md`;
    let suffix = 2;
    while (this.used.has(candidate.toLowerCase())) candidate = `${base}-${suffix++}.md`;
    this.used.add(candidate.toLowerCase());
    return candidate;
  }
}

/** Remove unsafe active link destinations while preserving Markdown labels and surrounding prose. */
export function sanitizeMarkdown(input: string): string {
  let output = input;
  output = output.replace(/!??\[([^\]]*)\]\(\s*(?:javascript|data|vbscript)\s*:[^)]*\)/giu, '$1');
  output = output.replace(/^\s*\[[^\]]+\]:\s*(?:javascript|data|vbscript)\s*:\S+.*$/gimu, '');
  output = output.replace(/<a\b[^>]*\bhref\s*=\s*(?:"|')?\s*(?:javascript|data|vbscript)\s*:[^>]*>([\s\S]*?)<\/a\s*>/giu, '$1');
  output = output.replace(/<\s*(?:javascript|data|vbscript)\s*:[^>]*>/giu, '[blocked link]');
  return output;
}

function frontmatter(entries: Array<[string, string | string[] | boolean]>): string {
  const lines = entries.map(([key, value]) => {
    if (Array.isArray(value)) return `${key}: [${value.map(yaml).join(', ')}]`;
    if (typeof value === 'boolean') return `${key}: ${value}`;
    return `${key}: ${yaml(value)}`;
  });
  return `---\n${lines.join('\n')}\n---\n`;
}

function body(title: string, content: string): string {
  const safeContent = sanitizeMarkdown(content).trim();
  return `# ${title}\n\n${safeContent}${safeContent ? '\n' : ''}`;
}

function wikiLink(path: string, title: string): string {
  const notePath = path.replace(/\.md$/i, '');
  const safeTitle = title.replace(/[\[\]|]/g, '');
  return `[[${notePath}|${safeTitle}]]`;
}

function sortByStableKey<T extends { id: string; title: string; content?: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => compare(a.id, b.id) || compare(a.title, b.title) || compare(a.content ?? '', b.content ?? ''));
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Pure deterministic export. Returns relative file records; never writes to disk. */
export function exportObsidian(input: unknown): ExportRecord[] {
  const root = record(input, 'export');
  exactKeys(root, ['memories', 'sources', 'pages'], 'export');
  const memories = parseMemories(root.memories);
  const sources = parseSources(root.sources);
  const pages = parsePages(root.pages);
  const paths = new Paths();
  const output: ExportRecord[] = [];
  const sourcePathById = new Map<string, string>();
  const pagePathById = new Map<string, string>();
  const allocatedPagePaths = new Map<WikiPage, string>();

  const sortedMemories = sortByStableKey(memories);
  const sortedSources = sortByStableKey(sources);
  const sortedPages = sortByStableKey(pages);
  for (const item of sortedMemories) {
    const path = paths.allocate('memories', item.title);
    output.push({
      path,
      content: frontmatter([['kind', 'memory'], ['id', item.id], ['title', item.title]]) + body(item.title, item.content)
    });
  }
  for (const item of sortedSources) {
    const path = paths.allocate('sources', item.title);
    if (!sourcePathById.has(item.id)) sourcePathById.set(item.id, path);
    output.push({
      path,
      content: frontmatter([
        ['kind', 'source-capture'], ['id', item.id], ['title', item.title], ['url', item.url], ['updated_at', item.updatedAt]
      ]) + body(item.title, item.content)
    });
  }
  for (const item of sortedPages) {
    const path = paths.allocate(item.reviewed ? 'pages' : 'drafts', item.title);
    allocatedPagePaths.set(item, path);
    if (item.reviewed && !pagePathById.has(item.id)) pagePathById.set(item.id, path);
  }
  for (const item of sortedPages) {
    const path = allocatedPagePaths.get(item)!;
    const sourceNotes = unique(item.sourceIds).flatMap(id => {
      const sourcePath = sourcePathById.get(id);
      if (!sourcePath) return [];
      const source = sortedSources.find(candidate => candidate.id === id);
      return source ? [wikiLink(sourcePath, source.title)] : [];
    });
    const relatedPages = item.reviewed ? unique(item.links).flatMap(id => {
      if (id === item.id) return [];
      const relatedPath = pagePathById.get(id);
      if (!relatedPath) return [];
      const related = sortedPages.find(candidate => candidate.id === id && candidate.reviewed);
      return related ? [wikiLink(relatedPath, related.title)] : [];
    }) : [];
    const extras = [
      sourceNotes.length ? `\n## Sources\n\n${sourceNotes.map(note => `- ${note}`).join('\n')}` : '',
      relatedPages.length ? `\n## Related pages\n\n${unique(relatedPages).map(note => `- ${note}`).join('\n')}` : ''
    ].join('');
    output.push({
      path,
      content: frontmatter([
        ['kind', item.reviewed ? 'compiled-page' : 'draft-page'],
        ['id', item.id], ['title', item.title], ['reviewed', item.reviewed],
        ['source_ids', unique(item.sourceIds).filter(id => sourcePathById.has(id))]
      ]) + body(item.title, item.content) + (extras ? `${extras}\n` : '')
    });
  }

  const indexSections: string[] = [];
  const groups: Array<[string, ExportRecord[]]> = [
    ['Pages', output.filter(item => item.path.startsWith('pages/'))],
    ['Draft pages', output.filter(item => item.path.startsWith('drafts/'))],
    ['Memories', output.filter(item => item.path.startsWith('memories/'))],
    ['Source captures', output.filter(item => item.path.startsWith('sources/'))]
  ];
  for (const [heading, records] of groups) {
    if (!records.length) continue;
    indexSections.push(`## ${heading}\n\n${records.map(item => {
      const title = titleFromContent(item.content);
      return `- ${wikiLink(item.path, title)}`;
    }).join('\n')}`);
  }
  output.push({ path: 'index.md', content: `# Oron knowledge base\n\n${indexSections.join('\n\n')}\n` });
  return output.sort((a, b) => compare(a.path, b.path));
}

function titleFromContent(content: string): string {
  const match = content.match(/^title: (.+)$/m);
  if (!match) return 'Untitled';
  try { return JSON.parse(match[1]) as string; } catch { return 'Untitled'; }
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/** Atomic provenance check prevents a late model compilation from resurrecting forgotten evidence. */
function wikiExpiryMillis(expression:string){
 return `CASE WHEN typeof(${expression}) IN ('integer','real') OR (typeof(${expression})='text' AND length(trim(${expression}))>0 AND trim(${expression}) NOT GLOB '*[^0-9.]*') THEN CAST(${expression} AS REAL) ELSE COALESCE((julianday(${expression})-2440587.5)*86400000,0) END`;
}
export async function saveWikiProposals(database:D1Database,owner:string,pages:Data[],sourceRevisions:{id:string;revision:string|number;expiresAt?:string|number|null}[]){
 if(!sourceRevisions.length||pages.some(p=>!Array.isArray(p.sourceIds)||!p.sourceIds.length))throw new TypeError('Wiki proposals require bound source evidence.');
 const now=Date.now(),refs=JSON.stringify(sourceRevisions);
 const statements=pages.map(page=>{
  const data={...page};delete data.id;
  return database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'wiki-page',?,?,? WHERE NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN records s
      ON s.owner=? AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
      WHERE s.id IS NULL OR COALESCE(json_extract(s.data,'$.status'),'')<>'ready'
      OR COALESCE(json_extract(s.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten')
      OR (json_extract(s.data,'$.expiresAt') IS NOT NULL AND ${wikiExpiryMillis("json_extract(s.data,'$.expiresAt')")}<=?)
      OR (json_extract(ref.value,'$.expiresAt') IS NOT NULL AND ${wikiExpiryMillis("json_extract(ref.value,'$.expiresAt')")}<=?)
      OR COALESCE(json_extract(s.data,'$.revision'),json_extract(s.data,'$.syncedAt'),s.updated_at)<>json_extract(ref.value,'$.revision'))`)
   .bind(page.id,owner,JSON.stringify(data),now,now,refs,owner,now,now);
 });
 const results=await database.batch(statements);return results.every(result=>result.meta.changes===1);
}
