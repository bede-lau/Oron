/**
 * In-memory stand-in for a private Vercel Blob store, enforcing the documented behaviour the adapter depends on
 * (see docs/vercel-runtime/PERSISTENCE.md). It is fixture evidence only; it is not Vercel Blob.
 */
import type { BlobPort } from '../lib/host/persistence/blob-r2';

type Stored = { bytes: Uint8Array; contentType: string; uploadedAt: Date; etag: string };
class BlobNotFoundError extends Error { constructor() { super('The requested blob does not exist'); this.name = 'BlobNotFoundError'; } }

export function createFakeBlobPort() {
  const blobs = new Map<string, Stored>(), cache = new Map<string, Stored>();
  const calls = { put: 0, get: 0, list: 0, del: 0 };
  const check = (pathname: string) => { if (!/^[A-Za-z0-9._~\/-]+$/.test(pathname)) throw new Error(`Unsafe pathname: ${pathname}`); };
  const disposition = (pathname: string) => `inline; filename="${pathname.split('/').pop()}"`;
  const port: BlobPort = {
    async put(pathname, body, options) {
      calls.put += 1; check(pathname);
      if (options.access !== 'private') throw new Error('This store is private.');
      if (blobs.has(pathname) && !options.allowOverwrite) throw new Error('This blob already exists.');
      const item = { bytes: body.slice(), contentType: options.contentType ?? 'application/octet-stream', uploadedAt: new Date(), etag: `"${crypto.randomUUID()}"` };
      blobs.set(pathname, item);
      return { pathname, etag: item.etag };
    },
    async get(pathname, options) {
      calls.get += 1; check(pathname);
      if (options.access !== 'private') throw new Error('This store is private.');
      // A cached read can be stale; only useCache: false reads the store.
      const item = (options as { useCache?: boolean }).useCache === false ? blobs.get(pathname) : cache.get(pathname) ?? blobs.get(pathname);
      if (item) cache.set(pathname, item);
      if (!item) return null;
      return { statusCode: 200, stream: new Blob([item.bytes.slice()]).stream() as ReadableStream<Uint8Array>, blob: { pathname, contentType: item.contentType, size: item.bytes.byteLength, uploadedAt: item.uploadedAt, etag: item.etag, contentDisposition: disposition(pathname) } };
    },
    async head(pathname) {
      check(pathname);
      const item = blobs.get(pathname);
      if (!item) throw new BlobNotFoundError();
      return { pathname, size: item.bytes.byteLength, uploadedAt: item.uploadedAt, etag: item.etag, contentType: item.contentType, contentDisposition: disposition(pathname) };
    },
    async del(pathnames) { calls.del += 1; for (const pathname of Array.isArray(pathnames) ? pathnames : [pathnames]) { check(pathname); blobs.delete(pathname); } },
    async list(options) {
      calls.list += 1;
      if (options.limit !== undefined && (options.limit < 1 || options.limit > 1000)) throw new Error('limit must be 1 to 1000');
      const names = [...blobs.keys()].filter(name => name.startsWith(options.prefix ?? '')).sort();
      const start = options.cursor ? Number(Buffer.from(options.cursor, 'base64url').toString()) : 0;
      const page = names.slice(start, start + (options.limit ?? 1000)), hasMore = start + page.length < names.length;
      return { blobs: page.map(pathname => { const item = blobs.get(pathname)!; return { pathname, size: item.bytes.byteLength, uploadedAt: item.uploadedAt, etag: item.etag }; }), hasMore, ...(hasMore ? { cursor: Buffer.from(String(start + page.length)).toString('base64url') } : {}) };
    },
  };
  return { port, blobs, calls };
}
