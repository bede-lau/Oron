import { rankKnowledgeRecords } from './knowledge';

const VAULT_REFERENCE = 'vault:Desktop/2nd Brain/';
const MAX_NOTES = 200;
const MAX_NOTE_CHARS = 60_000;
const MAX_LINKS = 32;
const MAX_SEEDS = 3;
const MAX_HOPS = 3;
const MAX_VISITS = 24;
const GRAPH_SLOTS = 3;

type VaultCandidate = { id: string; sourceId: string; title?: string; content?: string };
type VaultSource = { id: string; provider?: string; origin?: string; reference?: string; status?: string; syncedAt?: number; updatedAt?: number };
type Link = { target: string; heading?: string };
type Note<T> = {
  record: T;
  path: string;
  aliases: string[];
  status: string;
  stale: boolean;
  catalog: boolean;
  raw: Link[];
  related: Link[];
  bodyStart: number;
  malformedEvidence: boolean;
  syncedAt: number;
};
type Arrival<T> = { node: Note<T>; heading?: string; depth: number };

function pathKey(value: string) {
  return value.normalize('NFC').toLowerCase().replace(/\.md$/i, '');
}

function safePath(value: string) {
  return value.length <= 512 && !/[\\:\x00-\x1f]/.test(value)
    && value.split('/').every(part => part && part !== '.' && part !== '..');
}

function linkValue(value: string): Link | null {
  const [address] = value.split('|', 1);
  const split = address.indexOf('#');
  const name = (split < 0 ? address : address.slice(0, split)).trim();
  const heading = split < 0 ? undefined : address.slice(split + 1).trim();
  if (!name || name.length > 512 || /[\\:\x00-\x1f]/.test(name)) return null;
  return { target: name, ...(heading && heading.length <= 160 && !heading.startsWith('^') ? { heading } : {}) };
}

function linksIn(text: string): Link[] {
  const links: Link[] = [];
  for (const match of text.matchAll(/(?<![!\\])\[\[([^\[\]\r\n]+)\]\]/g)) {
    const value = linkValue(match[1]);
    if (value) links.push(value);
    if (links.length === MAX_LINKS) break;
  }
  return links;
}

function propertyItems(value: string): string[] {
  if (value.startsWith('[[') || !value.startsWith('[') || !value.endsWith(']')) return [value];
  // Split flat YAML lists on commas outside quotes. Wikilinks in lists are quoted.
  let rest = value.slice(1, -1).trim();
  const items: string[] = [];
  while (rest) {
    const match = /^("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^,\s"'][^,]*?)\s*(,|$)/.exec(rest);
    if (!match) return [value];
    items.push(match[1].trim());
    rest = rest.slice(match[0].length).trim();
  }
  return items;
}

// Read the vault's flat properties. Unreadable declared evidence fails closed.
function readNote<T extends VaultCandidate>(record: T, path: string, syncedAt: number, stale: boolean): Note<T> {
  const text = (record.content ?? '').slice(0, MAX_NOTE_CHARS).replace(/\r\n/g, '\n');
  const front = /^\uFEFF?---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  const props = new Map<string, string[]>();
  let field: string | undefined;
  for (const line of (front?.[1] ?? '').split('\n')) {
    const pair = /^([a-z_]+):[ \t]*(.*)$/.exec(line);
    if (pair) {
      field = pair[1];
      if (props.has(field) && field === 'raw_sources') props.get(field)!.push('invalid duplicate evidence field');
      else props.set(field, pair[2] ? propertyItems(pair[2].trim()) : []);
    } else if (field) {
      const item = /^[ \t]+-[ \t]+(.+)$/.exec(line);
      if (item) props.get(field)!.push(item[1]);
    }
  }
  const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, '$2');
  const propertyLinks = (field: string) => (props.get(field) ?? [])
    .map(value => /^\[\[([^\[\]\r\n]+)\]\]$/.exec(unquote(value)))
    .map(value => value ? linkValue(value[1]) : null);
  const raw = propertyLinks('raw_sources');
  const activeType = unquote(props.get('page_type')?.[0] ?? '');
  return {
    record, path, syncedAt, stale,
    status: path.startsWith('wiki/') || path.startsWith('raw/') ? unquote(props.get('status')?.[0] ?? '') || 'active' : 'active',
    aliases: [...(props.get('aliases') ?? []), ...(props.get('alias') ?? [])].slice(0, 12).map(unquote).filter(alias => alias.length > 0 && alias.length <= 160),
    catalog: ['index', 'overview', 'log'].includes(activeType) || /^wiki\/(?:index|overview|log)$/.test(path),
    raw: raw.filter((value): value is Link => value !== null).slice(0, MAX_LINKS),
    malformedEvidence: (!front && /^\uFEFF?---[ \t]*\n/.test(text)) || raw.some(value => value === null) || raw.length > MAX_LINKS,
    related: propertyLinks('related').filter((value): value is Link => value !== null).slice(0, MAX_LINKS),
    bodyStart: front?.[0].length ?? 0,
  };
}

function visibleLines(markdown: string) {
  const lines: { text: string; offset: number }[] = [];
  let fence: string | undefined;
  let offset = 0;
  for (const line of markdown.split('\n')) {
    const lineOffset = offset;
    offset += line.length + 1;
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark?.[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = undefined;
      continue;
    }
    if (mark && (mark[1][0] === '~' || !mark[2].includes('`'))) {
      fence = mark[1];
      continue;
    }
    lines.push({ text: line, offset: lineOffset });
  }
  return lines;
}

function withoutCodeSpans(markdown: string) {
  const delimiters = [...markdown.matchAll(/`+/g)];
  const next = new Map<number, number>();
  const closing = new Map<number, number>();
  for (let index = delimiters.length - 1; index >= 0; index--) {
    const size = delimiters[index][0].length;
    const match = next.get(size);
    if (match !== undefined) closing.set(index, match);
    next.set(size, index);
  }
  const prose: string[] = [];
  let cursor = 0;
  for (let index = 0; index < delimiters.length; index++) {
    const end = closing.get(index);
    if (end === undefined) continue;
    prose.push(markdown.slice(cursor, delimiters[index].index), ' ');
    cursor = delimiters[end].index + delimiters[end][0].length;
    index = end;
  }
  return prose.join('') + markdown.slice(cursor);
}

function bodyLinks(note: Note<VaultCandidate>) {
  const transcript = (note.record.content ?? '').slice(0, MAX_NOTE_CHARS).replace(/\r\n/g, '\n').slice(note.bodyStart).replace(/<!--(?:[\s\S]*?-->|[\s\S]*$)/g, '');
  const markdown = visibleLines(transcript).filter(({text}) => !/^(?: {4}|\t)/.test(text) || /^[ \t]+(?:[-+*]|\d+[.)])[ \t]+/.test(text));
  return linksIn(withoutCodeSpans(markdown.map(line => line.text).join('\n')));
}

function relativePath(from: string, target: string) {
  const parts = from.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const path = parts.join('/');
  return safePath(path) ? path : null;
}

function unique<T>(candidates: T[]) {
  const distinct = [...new Set(candidates)];
  return distinct.length === 1 ? distinct[0] : undefined;
}

/** Expand the lexical shortlist using only the already-scoped saved snapshot. */
export function rankLinkedVault<T extends VaultCandidate>(
  records: T[],
  sources: readonly VaultSource[],
  query: string,
  limit: number,
  allowFallback: boolean,
): { ranked: T[]; evidenceIds: string[]; headings: Map<string, string>; kinds: Map<string, 'original' | 'wiki'> } {
  const kinds = new Map<string, 'original' | 'wiki'>();
  const headings = new Map<string, string>();
  const sourceById = new Map(sources.filter(source => source.provider === 'note' && source.origin === 'vault'
    && source.reference?.startsWith(VAULT_REFERENCE)).map(source => [source.id, source]));
  const notes = new Map<string, Note<T>>();
  const paths = new Map<string, Note<T>[]>();
  const labels = new Map<string, Note<T>[]>();
  for (const record of records) {
    const source = sourceById.get(record.sourceId);
    if (!source || notes.has(record.sourceId) || notes.size >= MAX_NOTES) continue;
    const path = pathKey(source.reference!.slice(VAULT_REFERENCE.length));
    if (!safePath(path)) continue;
    const note = readNote(record, path, source.syncedAt ?? source.updatedAt ?? 0, source.status === 'stale');
    notes.set(record.sourceId, note);
    paths.set(path, [...(paths.get(path) ?? []), note]);
    for (const label of [path.split('/').at(-1)!, record.title ?? '', ...note.aliases]) {
      const key = pathKey(label);
      if (key) labels.set(key, [...(labels.get(key) ?? []), note]);
    }
  }

  function resolve(from: Note<T>, link: Link): Note<T> | undefined {
    const target = pathKey(link.target);
    if (target.startsWith('./') || target.startsWith('../')) {
      const path = relativePath(from.path, target);
      return path ? unique(paths.get(path) ?? []) : undefined;
    }
    if (!safePath(target)) return undefined;
    if (!target.includes('/')) return unique(labels.get(target) ?? []);
    return unique([...(paths.get(target) ?? []), ...(paths.get('wiki/' + target) ?? [])]);
  }

  const dependencies = new Map<Note<T>, Note<T>[]>();
  const excluded = new Set<string>();
  for (const note of notes.values()) {
    const raw = note.raw.map(link => resolve(note, link));
    if (note.status !== 'active' || note.malformedEvidence || raw.some(source =>
      !source || !source.path.startsWith('raw/') || source.status !== 'active' || source.stale
      || source.malformedEvidence || source.raw.length > 0 || source.syncedAt > note.syncedAt
    )) {
      excluded.add(note.record.sourceId);
    } else {
      dependencies.set(note, raw.filter((entry): entry is Note<T> => !!entry));
    }
  }
  const eligible = records.filter(record => !excluded.has(record.sourceId));
  // Labels help exact names find a starting note without modifying the evidence text.
  const seedRecords = [...notes.values()]
    .filter(note => !note.catalog && !note.stale && !excluded.has(note.record.sourceId))
    .map(note => ({ id: note.record.id, title: [note.record.title, ...note.aliases].filter(Boolean).join(' '), note }));
  const matches = rankKnowledgeRecords(eligible, query, limit, false);
  const lexical = matches.length || !allowFallback ? matches : rankKnowledgeRecords(eligible, '', Math.min(4, limit), true);
  const titleSeeds = rankKnowledgeRecords(seedRecords, query, MAX_SEEDS, false).map(record => record.note);
  const contentSeeds = matches.map(record => notes.get(record.sourceId)).filter((note): note is Note<T> =>
    !!note && !note.catalog && !note.stale && !excluded.has(note.record.sourceId));
  const seeds = [...new Set([...titleSeeds, ...contentSeeds])].slice(0, MAX_SEEDS);
  const lexicalMatches = new Set(matches.map(record => record.id));
  const selected = new Map(lexical.slice(0, Math.min(limit, Math.max(1, limit - GRAPH_SLOTS))).map(record => [record.id, record]));
  const visited = new Set<Note<T>>(seeds);
  const graph: Arrival<T>[] = seeds.map(node => ({ node, depth: 0 }));

  for (const { node, depth } of graph) {
    if (depth === MAX_HOPS || node.catalog || visited.size >= MAX_VISITS) continue;
    for (const link of [...node.raw, ...node.related, ...bodyLinks(node)]) {
      if (visited.size >= MAX_VISITS) break;
      const target = resolve(node, link);
      if (!target || target.catalog || target.stale || excluded.has(target.record.sourceId) || visited.has(target)) continue;
      visited.add(target);
      graph.push({ node: target, heading: link.heading, depth: depth + 1 });
    }
  }
  // Select original evidence before nearby wiki commentary can consume the output
  // budget. Keep a direct lexical match's full passage even if it has an anchor.
  const originals = graph.filter(entry => entry.node.path.startsWith('raw/'));
  const context = graph.filter(entry => !entry.node.path.startsWith('raw/'));
  const graphIds = new Set<string>();
  for (const { node, heading } of [...originals, ...context]) {
    if (selected.size >= limit) break;
    if (selected.has(node.record.id)) continue;
    selected.set(node.record.id, node.record);
    graphIds.add(node.record.id);
    if (heading && !lexicalMatches.has(node.record.id)) headings.set(node.record.id, heading);
  }
  for (const record of lexical) {
    if (selected.size >= limit) break;
    selected.set(record.id, record);
  }
  const evidenceIds = new Set<string>();
  for (const record of selected.values()) {
    const note = notes.get(record.sourceId);
    if (!note) continue;
    kinds.set(record.id, note.path.startsWith('raw/') ? 'original' : 'wiki');
    for (const evidence of dependencies.get(note) ?? []) evidenceIds.add(evidence.record.sourceId);
  }
  const ranked = [...selected.values()].filter(record => !graphIds.has(record.id));
  for (const {node} of graph) if (graphIds.has(node.record.id)) ranked.push(node.record);
  return { ranked, evidenceIds: [...evidenceIds], headings, kinds };
}

/** Keep a linked heading's passage as the excerpt source when it exists. */
export function linkedVaultSection(content: string, heading: string) {
  const pattern = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
  const headingKey = (text: string) => text.replace(/\*\*|__|`/g, '').trim().normalize('NFC').toLowerCase();
  const sought = headingKey(heading);
  let start: number | undefined, level = 0;
  for (const line of visibleLines(content)) {
    const match = pattern.exec(line.text.trimEnd());
    if (!match) continue;
    if (start !== undefined && match[1].length <= level) return content.slice(start, line.offset);
    if (start === undefined && headingKey(match[2]) === sought) {
      start = line.offset;
      level = match[1].length;
    }
  }
  return start === undefined ? content : content.slice(start);
}
