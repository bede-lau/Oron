/**
 * The only module that opens a hosted store: a libSQL primary over HTTP and a private Blob store, each from
 * its own explicit token. Hosted behaviour is not verified until the contract suite runs against a provisioned
 * synthetic store (docs/vercel-runtime/PERSISTENCE.md).
 */
import { createClient } from "@libsql/client/web";
import { del, get, head, list, put } from "@vercel/blob";
import { createBlobR2, type BlobPort } from "../persistence/blob-r2";
import type { HostedConfig } from "../persistence/hosted";
import { createLibsqlD1, type SqlPort } from "../persistence/libsql-d1";
import { hostPrivateTransport } from "../cutover/transport";

export function createVercelBlobPort(token: string): BlobPort {
  return {
    put: (pathname, body, options) => put(pathname, Buffer.from(body.buffer, body.byteOffset, body.byteLength), { ...options, token }),
    get: (pathname, options) => get(pathname, { ...options, token }),
    head: pathname => head(pathname, { token }),
    del: pathnames => del(pathnames, { token }),
    list: options => list({ ...options, token }),
  };
}

export function connectHostedStores(config: HostedConfig): { db: D1Database; bucket: R2Bucket } {
  // `intMode: "number"` is the driver default: an integer beyond 2^53 throws instead of rounding.
  // The client takes its transport here and never resolves the global `fetch`: it sends reads as POST, which the
  // cutover outbound fence would otherwise take for a provider mutation. Blob uses its own bundled transport.
  const client = createClient({ url: config.databaseUrl, authToken: config.databaseToken, intMode: "number", fetch: hostPrivateTransport() });
  return { db: createLibsqlD1(client as unknown as SqlPort), bucket: createBlobR2(createVercelBlobPort(config.blobToken)) };
}
