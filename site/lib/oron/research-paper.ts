import { parse } from 'parse5';
import { HttpError } from './auth';
import { readBounded } from './public-page-watch';
import { sanitizeMarkdown } from './wiki';

const citationPage = 'https://arxiv.org/abs/';
const paperPath = /^\/(abs|pdf|html)\/((?:\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}|[a-z][a-z0-9-]{0,20}(?:\.[a-z]{2})?\/\d{2}(?:0[1-9]|1[0-2])\d{3}))(v[1-9]\d{0,3})?(\.pdf)?\/?$/i;
const invalidLink = 'Use an HTTPS arXiv abstract, PDF or HTML link for one paper.';
const titleLimit = 160;
const notesLimit = 18000;
const controls = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;

export function researchPaperReference(input: unknown): { id: string; url: string } {
  if (typeof input !== 'string' || input.length > 2048) throw new HttpError(400, invalidLink);
  const link = input.trim();
  if (!/^https:\/\//i.test(link) || /[\u0000-\u0020\u007f\\]/u.test(link)) throw new HttpError(400, invalidLink);
  let url: URL;
  try { url = new URL(link); } catch { throw new HttpError(400, invalidLink); }
  if (!['arxiv.org', 'www.arxiv.org'].includes(url.hostname) || url.username || url.password || url.port) throw new HttpError(400, invalidLink);
  const match = paperPath.exec(url.pathname);
  if (!match || (match[4] && match[1].toLowerCase() !== 'pdf')) throw new HttpError(400, invalidLink);
  const id = match[2].toLowerCase().replace(/^([a-z][a-z0-9-]*)\.[a-z]{2}\//, '$1/');
  return { id, url: `${citationPage}${id}${match[3]?.toLowerCase() ?? ''}` };
}

export async function lookupResearchPaper(input: unknown, requestSignal?: AbortSignal, fetcher: typeof fetch = fetch) {
  const paper = researchPaperReference(input);
  const timeout = AbortSignal.timeout(7000);
  const signal = requestSignal ? AbortSignal.any([timeout, requestSignal]) : timeout;
  let html: string;
  try {
    const response = await fetcher(paper.url, { redirect: 'manual', signal, headers: { Accept: 'text/html' } });
    if (!response.ok || !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      if (response.status === 404) throw new HttpError(404, 'arXiv could not find this paper. Check the link or version.');
      throw new Error('Unusable arXiv response');
    }
    html = await readBounded(response, 250_000);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'Could not load the title from arXiv. Try again or enter it manually.');
  }
  const root = parse(html).childNodes.find(node => node.nodeName === 'html');
  const head = root && 'childNodes' in root ? root.childNodes.find(node => node.nodeName === 'head') : undefined;
  const citations = new Map<string, string[]>();
  if (head && 'childNodes' in head) {
    for (const node of head.childNodes) {
      if (node.nodeName !== 'meta' || !('attrs' in node)) continue;
      const name = node.attrs.find(attr => attr.name === 'name')?.value.toLowerCase();
      if (!name || !['citation_arxiv_id', 'citation_title', 'citation_author'].includes(name)) continue;
      const value = node.attrs.find(attr => attr.name === 'content')?.value.replace(/\s+/g, ' ').trim();
      if (!value || controls.test(value)) continue;
      const values = citations.get(name) ?? [];
      if (values.length === (name === 'citation_author' ? 8 : 2)) continue;
      values.push(value);
      citations.set(name, values);
    }
  }
  const ids = citations.get('citation_arxiv_id');
  const titles = citations.get('citation_title');
  if (ids?.length !== 1 || ids[0].toLowerCase().replace(/v[1-9]\d*$/, '') !== paper.id || titles?.length !== 1) {
    throw new HttpError(422, 'Could not verify this paper’s title on arXiv. Enter it manually.');
  }
  return { ...paper, title: titles[0].slice(0, titleLimit), authors: (citations.get('citation_author') ?? []).map(author => author.slice(0, titleLimit)) };
}

function readText(input: unknown, label: string, limit: number): string {
  if (input === undefined) return '';
  if (typeof input !== 'string' || input.length > limit || controls.test(input)) {
    throw new HttpError(400, `${label} must be plain text under ${limit + 1} characters.`);
  }
  return input.trim();
}

async function paperRecordId(owner: string, paperId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([owner, paperId])));
  return `arxiv-${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

export const paperBatchLimits = { characters: 20000, links: 100, papers: 25 } as const;
export type PaperBatchEntry = { id: string; url: string; title: string; duplicates: number; existingId: string | null };
export type PaperBatchPreview = { entries: PaperBatchEntry[]; invalid: { text: string; reason: string }[]; overLimit: number; ignoredLines: number };

/** Label of a Markdown link `[label](url)` or `[label](<url>)` whose destination starts at `start`; brackets in the label may nest, be escaped, or sit in inline code. */
function markdownLabel(line: string, start: number): { label: string; labelStart: number; labelEnd: number } {
  const none = { label: '', labelStart: -1, labelEnd: -1 };
  const close = start - (line[start - 1] === '<' ? 3 : 2);
  if (close < 1 || line.slice(close, close + 2) !== '](') return none;
  const escaped = (index: number) => { let slashes = 0; while (line[index - 1 - slashes] === '\\') slashes += 1; return slashes % 2 === 1; };
  if (escaped(close)) return none;
  const code = new Set<number>();
  for (const span of line.slice(0, close).matchAll(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g)) for (let index = span.index; index < span.index + span[0].length; index += 1) code.add(index);
  let depth = 1;
  for (let index = close - 1; index >= Math.max(0, close - 400); index -= 1) {
    if (line[index] !== '[' && line[index] !== ']' || escaped(index) || code.has(index)) continue;
    depth += line[index] === ']' ? 1 : -1;
    if (depth) continue;
    const label = line.slice(index + 1, close).replace(/\\([[\]\\])/g, '$1').replace(/\s+/g, ' ').trim();
    return { label, labelStart: index, labelEnd: close };
  }
  return none;
}

/** Reads pasted bookmark or note text into canonical, deduplicated paper entries. Makes no external request and writes nothing. */
export async function previewResearchPapers(database: D1Database, owner: string, input: unknown): Promise<PaperBatchPreview> {
  const text = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).text : undefined;
  if (typeof text !== 'string' || !text.trim() || text.length > paperBatchLimits.characters || controls.test(text)) {
    throw new HttpError(400, `Paste arXiv links as plain text under ${paperBatchLimits.characters + 1} characters.`);
  }
  const entries = new Map<string, PaperBatchEntry>();
  const invalid: PaperBatchPreview['invalid'] = [];
  let overLimit = 0, ignoredLines = 0, links = 0;
  for (const line of text.split(/\r?\n/)) {
    const found = [...line.matchAll(/\bhttps?:\/\/[^\s<>()[\]"'`]+/gi)].map(match => ({ link: match[0], start: match.index, ...markdownLabel(line, match.index) }));
    if (!found.length) { if (line.trim()) ignoredLines += 1; continue; }
    for (const match of found) {
      // `[url](url)` is one link whose label is its own address; any other link inside a label is still read.
      if (found.some(other => match.start > other.labelStart && match.start < other.labelEnd && other.label.replace(/^<|>$/g, '') === match.link)) continue;
      if (++links > paperBatchLimits.links) { overLimit += 1; continue; }
      const link = match.link.replace(/[.,;:!?*_]+$/, '');
      let paper: { id: string; url: string };
      try { paper = researchPaperReference(link); }
      catch {
        invalid.push({ text: link.slice(0, 200), reason: /^https:\/\/(?:www\.)?arxiv\.org[/?#]/i.test(link) ? 'Not an arXiv abstract, PDF or HTML paper link.' : /^http:\/\/(?:www\.)?arxiv\.org\//i.test(link) ? 'Use the HTTPS arXiv link.' : 'Not an arXiv link.' });
        continue;
      }
      const title = /^(?:<?https?:\/\/|$)/i.test(match.label) ? '' : match.label.slice(0, titleLimit);
      const seen = entries.get(paper.id);
      if (seen) { seen.duplicates += 1; seen.title ||= title; continue; }
      if (entries.size === paperBatchLimits.papers) { overLimit += 1; continue; }
      entries.set(paper.id, { ...paper, title, duplicates: 0, existingId: null });
    }
  }
  const list = [...entries.values()];
  if (list.length) {
    const ids = await Promise.all(list.map(entry => paperRecordId(owner, entry.id)));
    const saved = await database.prepare(`SELECT id FROM records WHERE owner=? AND kind='wiki-page' AND id IN (${ids.map(() => '?').join(',')})`).bind(owner, ...ids).all<{ id: string }>();
    const existing = new Set(saved.results.map(row => row.id));
    list.forEach((entry, index) => { if (existing.has(ids[index])) entry.existingId = ids[index]; });
  }
  return { entries: list, invalid, overLimit, ignoredLines };
}

export async function saveResearchPaper(database: D1Database, owner: string, input: unknown): Promise<{ status: 'created' | 'existing'; id: string }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Use a paper link and optional reading notes.');
  const body = input as Record<string, unknown>;
  const paper = researchPaperReference(body.url);
  const title = readText(body.title, 'Paper title', titleLimit).replace(/\s+/g, ' ') || `arXiv:${paper.id}`;
  const notes = sanitizeMarkdown(readText(body.notes, 'Reading notes', notesLimit));
  const related = readText(body.relatedPageId, 'Related note ID', 200) || null;
  const id = await paperRecordId(owner, paper.id);
  const content = [`## Paper\n<${paper.url}>`, notes ? `## Reading notes\n${notes}` : ''].filter(Boolean).join('\n\n');
  const data = JSON.stringify({ title, content, sourceIds: [], links: related ? [related] : [], reviewed: true, version: 1, paperId: paper.id });
  const now = Date.now();
  const notForgotten = `NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='forget-tombstone' AND json_extract(data,'$.targetKind')='wiki-page' AND json_extract(data,'$.targetId')=?)`;
  const insert = database.prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'wiki-page',?,?,? WHERE ${notForgotten} AND (? IS NULL OR (EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='wiki-page' AND id=? AND json_extract(data,'$.reviewed')=1) AND ${notForgotten}))
    ON CONFLICT(id) DO NOTHING`).bind(id, owner, data, now, now, owner, id, related, owner, related, owner, related);
  const read = database.prepare(`SELECT id FROM records WHERE owner=? AND kind='wiki-page' AND id=? AND ${notForgotten}`).bind(owner, id, owner, id);
  const [written, existing] = await database.batch<{ id: string }>([insert, read]);
  if (!existing.results.length) throw new HttpError(409, 'The paper or related note is unavailable. Check the related note and try again.');
  return { id, status: written.meta.changes === 1 ? 'created' : 'existing' };
}
