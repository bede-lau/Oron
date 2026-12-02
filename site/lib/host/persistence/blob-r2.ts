/**
 * The R2 binding methods Oron uses (put, get, head, delete, list) over a private Vercel Blob store.
 * Constraints are recorded in docs/vercel-runtime/PERSISTENCE.md: objects are always private and never
 * addressed by URL, keys are escaped reversibly into the URL-safe pathname alphabet, reads bypass the cache,
 * and only `contentType` is stored. Only the hosted synthetic mode of the Vercel composition binds it,
 * behind the restore gate.
 */
import { storeCall } from "./store-error";

type BlobBody = Uint8Array;
type BlobInfo = { pathname: string; size: number; uploadedAt: Date; etag: string; contentType?: string | null; contentDisposition?: string };
/** Satisfied structurally by the `put`, `get`, `head`, `del` and `list` functions of `@vercel/blob` bound to one store token. */
export interface BlobPort {
  put(pathname: string, body: BlobBody, options: { access: "private"; addRandomSuffix: false; allowOverwrite: boolean; contentType?: string }): Promise<{ pathname: string; etag: string }>;
  get(pathname: string, options: { access: "private"; useCache: false }): Promise<null | { statusCode: number; stream: ReadableStream<Uint8Array> | null; blob: { pathname: string; contentType: string | null; size: number | null; uploadedAt: Date; etag: string; contentDisposition: string } }>;
  /** Rejects with an error named BlobNotFoundError when the pathname does not exist. */
  head(pathname: string): Promise<BlobInfo>;
  del(pathnames: string | string[]): Promise<void>;
  list(options: { prefix?: string; limit?: number; cursor?: string }): Promise<{ blobs: Array<{ pathname: string; size: number; uploadedAt: Date; etag: string }>; cursor?: string; hasMore: boolean }>;
}
type PutValue = string | ArrayBuffer | ArrayBufferView | Blob | ReadableStream | null;
export const BLOB_LIST_LIMIT = 1000;
/** True for exactly the create-if-absent condition, false for none, and an error for any other. */
export function isCreateOnly(onlyIf: unknown) {
  if (onlyIf === undefined) return false;
  const condition = onlyIf as Record<string, unknown> | null;
  if (condition && typeof condition === "object" && !(condition instanceof Headers) && Object.keys(condition).length === 1 && condition.etagDoesNotMatch === "*") return true;
  throw new Error("This store supports only the create-if-absent condition.");
}

/** Per-byte escape, so a key prefix always maps to a pathname prefix. */
export function blobPathname(key: string) {
  let out = "";
  for (const byte of new TextEncoder().encode(key)) {
    const character = String.fromCharCode(byte);
    out += /[A-Za-z0-9._\/-]/.test(character) ? character : `~${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}
export function blobKey(pathname: string) {
  const bytes: number[] = [];
  for (let index = 0; index < pathname.length; index += 1) {
    if (pathname[index] !== "~") { bytes.push(pathname.charCodeAt(index)); continue; }
    const value = Number.parseInt(pathname.slice(index + 1, index + 3), 16);
    if (!/^[0-9A-F]{2}$/.test(pathname.slice(index + 1, index + 3))) throw new Error("The object store returned a pathname this adapter did not write.");
    bytes.push(value);
    index += 2;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
}

async function toBytes(value: PutValue): Promise<Uint8Array> {
  if (value === null) return new Uint8Array();
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  return new Uint8Array(await new Response(value).arrayBuffer());
}
function describe(key: string, info: { size: number; uploadedAt: Date; etag: string; contentType?: string | null; contentDisposition?: string }) {
  const httpMetadata = info.contentType || info.contentDisposition ? { ...(info.contentType ? { contentType: info.contentType } : {}), ...(info.contentDisposition ? { contentDisposition: info.contentDisposition } : {}) } : undefined;
  return { key, version: info.etag, size: info.size, etag: info.etag, httpEtag: `"${info.etag}"`, uploaded: info.uploadedAt, httpMetadata, customMetadata: undefined, storageClass: "Standard" };
}
const notFound = (error: unknown) => error instanceof Error && error.name === "BlobNotFoundError";

export function createBlobR2(port: BlobPort): R2Bucket {
  const bucket = {
    /**
     * `onlyIf: { etagDoesNotMatch: "*" }` is create-if-absent, carried by the store's own `allowOverwrite: false`.
     * The store does not name that refusal, so a refused or failed create rejects; the caller reads the key to
     * learn which. Every other condition is refused here rather than ignored.
     */
    async put(key: string, value: PutValue, options?: { httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string>; onlyIf?: unknown }) {
      const createOnly = isCreateOnly(options?.onlyIf);
      if (options?.customMetadata && Object.keys(options.customMetadata).length) throw new Error("Custom object metadata is not supported by this store.");
      const bytes = await toBytes(value);
      const contentType = options?.httpMetadata?.contentType;
      const saved = await storeCall("object store", () => port.put(blobPathname(key), bytes, { access: "private", addRandomSuffix: false, allowOverwrite: !createOnly, ...(contentType ? { contentType } : {}) }));
      return describe(key, { size: bytes.byteLength, uploadedAt: new Date(), etag: saved.etag, contentType });
    },
    async head(key: string) {
      try { return describe(key, await storeCall("object store", () => port.head(blobPathname(key)))); }
      catch (error) { if (notFound(error)) return null; throw error; }
    },
    async get(key: string) {
      const found = await storeCall("object store", () => port.get(blobPathname(key), { access: "private", useCache: false }));
      if (!found) return null;
      if (found.statusCode !== 200 || !found.stream) throw new Error("The object store did not return the object body.");
      const bytes = new Uint8Array(await new Response(found.stream).arrayBuffer());
      const copy = () => bytes.slice();
      return {
        ...describe(key, { size: bytes.byteLength, uploadedAt: found.blob.uploadedAt, etag: found.blob.etag, contentType: found.blob.contentType, contentDisposition: found.blob.contentDisposition }),
        get body() { return new Blob([copy()]).stream(); },
        bodyUsed: false,
        arrayBuffer: async () => copy().buffer,
        bytes: async () => copy(),
        text: async () => new TextDecoder().decode(bytes),
        json: async () => JSON.parse(new TextDecoder().decode(bytes)),
        blob: async () => new Blob([copy()], { type: found.blob.contentType ?? undefined }),
      };
    },
    async delete(keys: string | string[]) {
      const pathnames = (Array.isArray(keys) ? keys : [keys]).map(blobPathname);
      if (pathnames.length) await storeCall("object store", () => port.del(pathnames));
    },
    async list(options?: { prefix?: string; cursor?: string; limit?: number }) {
      const limit = Math.max(1, Math.min(options?.limit ?? BLOB_LIST_LIMIT, BLOB_LIST_LIMIT));
      const page = await storeCall("object store", () => port.list({ ...(options?.prefix ? { prefix: blobPathname(options.prefix) } : {}), limit, ...(options?.cursor ? { cursor: options.cursor } : {}) }));
      const truncated = page.hasMore && Boolean(page.cursor);
      return { objects: page.blobs.map(item => describe(blobKey(item.pathname), item)), delimitedPrefixes: [], truncated, ...(truncated ? { cursor: page.cursor } : {}) };
    },
  };
  return bucket as unknown as R2Bucket;
}
