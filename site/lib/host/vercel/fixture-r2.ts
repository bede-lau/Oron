/**
 * Fixture R2 for the Vercel preview candidate: an in-memory object map behind the R2 binding methods the
 * application uses (put, get, head, delete, list). Synthetic data only; one function instance; never a file.
 */
type Stored = { bytes: Uint8Array; httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string>; uploaded: Date; etag: string };
type PutValue = string | ArrayBuffer | ArrayBufferView | Blob | ReadableStream | null;

async function toBytes(value: PutValue): Promise<Uint8Array> {
  if (value === null) return new Uint8Array();
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  return new Uint8Array(await new Response(value).arrayBuffer());
}

function describe(key: string, item: Stored) {
  return { key, version: item.etag, size: item.bytes.byteLength, etag: item.etag, httpEtag: `"${item.etag}"`, uploaded: item.uploaded, httpMetadata: item.httpMetadata, customMetadata: item.customMetadata, storageClass: "Standard" };
}

import { isCreateOnly } from "../persistence/blob-r2";

export function createFixtureR2(): R2Bucket {
  const objects = new Map<string, Stored>();
  const bucket = {
    async put(key: string, value: PutValue, options?: { httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string>; onlyIf?: unknown }) {
      const createOnly = isCreateOnly(options?.onlyIf), bytes = await toBytes(value);
      // No await between the check and the write: create-if-absent is atomic here, as on R2 (which returns null).
      if (createOnly && objects.has(key)) return null;
      const item: Stored = { bytes, httpMetadata: options?.httpMetadata, customMetadata: options?.customMetadata, uploaded: new Date(), etag: crypto.randomUUID().replaceAll("-", "") };
      objects.set(key, item);
      return describe(key, item);
    },
    async head(key: string) {
      const item = objects.get(key);
      return item ? describe(key, item) : null;
    },
    /** `range` is honoured for `{ offset, length }` only, the one form the host uses. */
    async get(key: string, options?: { range?: { offset?: number; length?: number } }) {
      const item = objects.get(key);
      if (!item) return null;
      const from = options?.range?.offset ?? 0, to = options?.range?.length === undefined ? item.bytes.byteLength : Math.min(item.bytes.byteLength, from + options.range.length);
      const copy = () => item.bytes.slice(from, to);
      return {
        ...describe(key, item),
        get body() { return new Blob([copy()]).stream(); },
        bodyUsed: false,
        arrayBuffer: async () => copy().buffer,
        bytes: async () => copy(),
        text: async () => new TextDecoder().decode(copy()),
        json: async () => JSON.parse(new TextDecoder().decode(copy())),
        blob: async () => new Blob([copy()], { type: item.httpMetadata?.contentType }),
      };
    },
    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
    async list(options?: { prefix?: string; cursor?: string; limit?: number }) {
      const limit = Math.max(1, Math.min(options?.limit ?? 1000, 1000));
      const keys = [...objects.keys()].filter(key => key.startsWith(options?.prefix ?? "")).sort();
      const start = options?.cursor ? keys.findIndex(key => key > options.cursor!) : 0;
      const page = start < 0 ? [] : keys.slice(start, start + limit);
      const truncated = start >= 0 && start + limit < keys.length;
      return { objects: page.map(key => describe(key, objects.get(key)!)), delimitedPrefixes: [], truncated, ...(truncated ? { cursor: page[page.length - 1] } : {}) };
    },
  };
  return bucket as unknown as R2Bucket;
}
