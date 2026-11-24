import { HttpError } from './auth';
import { researchWeb, type WebResearch } from './web-research';
import { sanitizeMarkdown } from './wiki';

const kind = 'project-page';
const pageLimit = 100;
const fieldLimits = { title: 120, criteria: 4000, notes: 12000, query: 1000 };

type ProjectFields = Record<keyof typeof fieldLimits, string>;
export type ProjectReport = {
  query: string;
  text: string;
  sources: { title: string; url: string }[];
  createdAt: number;
};
type ProjectData = ProjectFields & {
  revision: number;
  report?: ProjectReport;
  previousReport?: ProjectReport;
};
export type ProjectPage = ProjectData & { id: string; createdAt: number; updatedAt: number };
type Row = { id: string; data: string; created_at: number; updated_at: number };
type Research = (query: string, signal?: AbortSignal) => Promise<WebResearch>;

function readPage(row: Row): ProjectPage {
  return { ...JSON.parse(row.data) as ProjectData, id: row.id, createdAt: row.created_at, updatedAt: row.updated_at };
}

function requestObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Use a project request object.');
  return input as Record<string, unknown>;
}

function readFields(input: Record<string, unknown>): ProjectFields {
  function field(name: keyof ProjectFields, label: string) {
    const value = input[name] ?? '';
    if (typeof value !== 'string' || value.length > fieldLimits[name]) {
      throw new HttpError(400, `${label} must be ${fieldLimits[name]} characters or fewer.`);
    }
    return value.trim();
  }
  const title = field('title', 'Title');
  if (!title) throw new HttpError(400, 'Give the project a title.');
  return { title, criteria: field('criteria', 'Criteria'), notes: field('notes', 'Notes'), query: field('query', 'Public search question') };
}

function readRevision(input: Record<string, unknown>): number {
  const revision = input.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    throw new HttpError(400, 'Reload the project before making changes.');
  }
  return revision;
}

function revisionConflict() {
  return new HttpError(409, 'The project changed. Reload the latest version and try again.');
}

export function projectPages(database: D1Database, search: Research = (query, signal) => researchWeb(query, signal, undefined, { timeoutMs: 30000 })) {
  async function current(owner: string, id: string, revision: number) {
    const row = await database.prepare('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?')
      .bind(owner, kind, id).first<Row>();
    if (!row) throw new HttpError(404, 'Project not found.');
    const page = readPage(row);
    if (page.revision !== revision) throw revisionConflict();
    return page;
  }

  async function save(owner: string, page: ProjectPage, data: ProjectData): Promise<ProjectPage> {
    const updatedAt = Math.max(Date.now(), page.updatedAt + 1);
    const next = { ...data, revision: page.revision + 1 };
    const written = await database.prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=?")
      .bind(JSON.stringify(next), updatedAt, owner, kind, page.id, page.revision).run();
    if (written.meta.changes !== 1) throw revisionConflict();
    return { ...next, id: page.id, createdAt: page.createdAt, updatedAt };
  }

  return {
    async list(owner: string): Promise<ProjectPage[]> {
      const { results } = await database.prepare('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? ORDER BY updated_at DESC, id LIMIT ?')
        .bind(owner, kind, pageLimit).all<Row>();
      return results.map(readPage);
    },
    async create(owner: string, input: unknown): Promise<ProjectPage> {
      const data = { ...readFields(requestObject(input)), revision: 1 };
      const id = crypto.randomUUID();
      const now = Date.now();
      const written = await database.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?) < ?')
        .bind(id, owner, kind, JSON.stringify(data), now, now, owner, kind, pageLimit).run();
      if (written.meta.changes !== 1) throw new HttpError(409, `Oron can store up to ${pageLimit} projects.`);
      return { ...data, id, createdAt: now, updatedAt: now };
    },
    async edit(owner: string, id: string, input: unknown): Promise<ProjectPage> {
      const body = requestObject(input);
      const fields = readFields(body);
      const page = await current(owner, id, readRevision(body));
      return save(owner, page, { ...fields, revision: page.revision, report: page.report, previousReport: page.previousReport });
    },
    async saveReportToWiki(owner: string, id: string, input: unknown): Promise<{ noteId: string; created: boolean }> {
      const page = await current(owner, id, readRevision(requestObject(input)));
      const report = page.report;
      if (!report) throw new HttpError(409, 'Refresh research before saving a wiki draft.');
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([owner, id, report])));
      const noteId = `project-report-${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
      const references: string[] = [];
      let referenceChars = 0;
      for (const source of report.sources) {
        if (!/^https:\/\/[^<>\s]+$/.test(source.url)) continue;
        const reference = `- <${source.url}>`;
        if (referenceChars + reference.length > 4500) continue;
        references.push(reference);
        referenceChars += reference.length + 1;
      }
      const captured = new Date(report.createdAt).toISOString();
      const content = sanitizeMarkdown([
        `Research captured ${captured.slice(0, 10)}.`,
        `## Public search query

${report.query}`,
        `## Research report

${report.text.slice(0, 13500)}`,
        ...(references.length ? [`## References

${references.join('\n')}`] : []),
      ].join('\n\n'));
      const note = { title: `${page.title} — ${captured.slice(0, 10)}`, content, sourceIds: [], links: [], reviewed: false, version: 1, origin: 'project-report', projectId: id };
      const now = Date.now();
      const written = await database.prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
        SELECT ?,?,'wiki-page',?,?,? WHERE EXISTS (SELECT 1 FROM records p WHERE p.owner=? AND p.kind=? AND p.id=? AND json_extract(p.data,'$.revision')=?)
        AND NOT EXISTS (SELECT 1 FROM records f WHERE f.owner=? AND f.kind='forget-tombstone' AND json_extract(f.data,'$.targetKind')='wiki-page' AND json_extract(f.data,'$.targetId')=?)`)
        .bind(noteId, owner, JSON.stringify(note), now, now, owner, kind, id, page.revision, owner, noteId).run();
      if (written.meta.changes === 1) return { noteId, created: true };
      await current(owner, id, page.revision);
      const existing = await database.prepare("SELECT id FROM records WHERE owner=? AND kind='wiki-page' AND id=?").bind(owner, noteId).first();
      if (existing) return { noteId, created: false };
      throw new HttpError(409, 'This report was forgotten from the wiki. Refresh the project to save current research.');
    },
    async refresh(owner: string, id: string, input: unknown, signal?: AbortSignal): Promise<ProjectPage> {
      const page = await current(owner, id, readRevision(requestObject(input)));
      if (!page.query) throw new HttpError(400, 'Save a public search question before refreshing.');
      let result: WebResearch;
      try {
        // Only the explicitly public field is sent to the search provider.
        result = await search(page.query, signal);
      } catch {
        throw new HttpError(502, 'Public research is temporarily unavailable. Try again shortly.');
      }
      signal?.throwIfAborted();
      const text = result.content.trim().slice(0, 18000);
      const sources = result.citations.slice(0, 25).map(({ title, url }) => ({ title, url }));
      if (!text || !sources.length) throw new HttpError(422, 'The search found no citable results. Try a more specific public question.');
      const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...data } = page;
      return save(owner, page, { ...data, report: { query: page.query, text, sources, createdAt: Date.now() }, previousReport: page.report });
    },
  };
}
