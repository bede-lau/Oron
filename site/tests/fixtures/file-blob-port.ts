/**
 * A private Blob port over a directory, so a test process and a compiled host process can share one object
 * store. Fixture only: it is not Vercel Blob and makes no network call.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BlobPort } from '../../lib/host/persistence/blob-r2';

class BlobNotFoundError extends Error { constructor() { super('The requested blob does not exist'); this.name = 'BlobNotFoundError'; } }

export function createFileBlobPort(directory: string): BlobPort {
  mkdirSync(directory, { recursive: true });
  const file = (pathname: string) => { if (!/^[A-Za-z0-9._~\/-]+$/.test(pathname)) throw new Error('Unsafe pathname.'); return join(directory, encodeURIComponent(pathname)); };
  const meta = (pathname: string) => { const path = file(pathname); if (!existsSync(path)) return null; const info = JSON.parse(readFileSync(`${path}.meta`, 'utf8')) as { contentType: string; etag: string }; return { path, ...info, size: statSync(path).size, uploadedAt: statSync(path).mtime }; };
  const port = {
    async put(pathname: string, body: Uint8Array, options: { access?: string; allowOverwrite?: boolean; contentType?: string }) {
      if (options.access !== 'private') throw new Error('This store is private.');
      const path = file(pathname);
      if (existsSync(path) && !options.allowOverwrite) throw new Error('This blob already exists.');
      const etag = `"${crypto.randomUUID()}"`;
      writeFileSync(path, body); writeFileSync(`${path}.meta`, JSON.stringify({ contentType: options.contentType ?? 'application/octet-stream', etag }));
      return { pathname, etag };
    },
    async get(pathname: string, options: { access?: string }) {
      if (options.access !== 'private') throw new Error('This store is private.');
      const item = meta(pathname);
      if (!item) return null;
      const bytes = new Uint8Array(readFileSync(item.path));
      return { statusCode: 200, stream: new Blob([bytes]).stream() as ReadableStream<Uint8Array>, blob: { pathname, contentType: item.contentType, size: item.size, uploadedAt: item.uploadedAt, etag: item.etag, contentDisposition: 'inline' } };
    },
    async head(pathname: string) {
      const item = meta(pathname);
      if (!item) throw new BlobNotFoundError();
      return { pathname, size: item.size, uploadedAt: item.uploadedAt, etag: item.etag, contentType: item.contentType, contentDisposition: 'inline' };
    },
    async del(pathnames: string | string[]) { for (const pathname of Array.isArray(pathnames) ? pathnames : [pathnames]) { const path = file(pathname); rmSync(path, { force: true }); rmSync(`${path}.meta`, { force: true }); } },
    async list(options: { prefix?: string; limit?: number; cursor?: string }) {
      const names = readdirSync(directory).filter(name => !name.endsWith('.meta')).map(name => decodeURIComponent(name)).filter(name => name.startsWith(options.prefix ?? '')).sort();
      const start = options.cursor ? Number(options.cursor) : 0, page = names.slice(start, start + (options.limit ?? 1000)), hasMore = start + page.length < names.length;
      return { blobs: page.map(pathname => { const item = meta(pathname)!; return { pathname, size: item.size, uploadedAt: item.uploadedAt, etag: item.etag }; }), hasMore, ...(hasMore ? { cursor: String(start + page.length) } : {}) };
    },
  };
  return port as unknown as BlobPort;
}
