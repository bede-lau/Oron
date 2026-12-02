/**
 * The operator's side of the Sites operator surface. It runs on the operator's machine, never in the host:
 * it asks bounded questions, opens the sealed answers with the grant secret, and presents the source as a
 * `SnapshotSource`, so the ordinary export (with its digests, link checks and manifest) runs here against the
 * remote source and writes to an archive the operator controls.
 *
 * `send` carries one request to the surface. How it carries the owner's signed session is the transport's
 * business (docs/vercel-runtime/SITES-OPERATOR.md); the secret never leaves this module except as the header.
 */
import type { EncodedRow, SnapshotSource } from "../persistence/rehearsal";
import { openAnswer, operatorKeys, questionContext, unframe } from "./operator-crypto";

export type OperatorSend = (request: { authorization: string; body: string }) => Promise<Response>;
export class OperatorError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.name = "OperatorError"; this.status = status; }
}
const OBJECT_RANGE = 1024 * 1024, CELL_RANGE = 256 * 1024, ROWS = 100;
type Oversized = { pk: string; cells: Array<{ type: string; bytes: number }> };

export function createOperatorClient(input: { send: OperatorSend; secret: string; now: () => number }) {
  const keys = operatorKeys(input.secret);
  async function ask<T>(op: string, params: Record<string, unknown> = {}): Promise<{ header: T; body: Uint8Array }> {
    const question = { op, ...params }, body = { ...question, nonce: crypto.randomUUID(), issuedAt: input.now() };
    const response = await input.send({ authorization: `Oron-Operator ${input.secret}`, body: JSON.stringify(body) });
    if (!response.ok) {
      let message = "The operator surface refused the request.";
      try { message = String((await response.json() as { error?: unknown }).error ?? message); } catch { /* keep the generic message */ }
      throw new OperatorError(response.status, message);
    }
    return unframe<T>(await openAnswer(await keys, questionContext(question), new Uint8Array(await response.arrayBuffer())));
  }
  const header = async <T>(op: string, params?: Record<string, unknown>) => (await ask<T>(op, params)).header;

  /** The frozen source in `epoch`, read through bounded requests. */
  function source(epoch: number): SnapshotSource {
    let schema: Promise<{ digest: string; columns: Record<string, string[]> }> | null = null;
    const readSchema = () => (schema ??= header("schema", { epoch }));
    return {
      schemaDigest: async () => (await readSchema()).digest,
      columns: async table => (await readSchema()).columns[table],
      async page(table, columns, after, limit) {
        const rows: EncodedRow[] = [];
        let cursor = after;
        while (rows.length < limit) {
          const part = await header<{ rows: EncodedRow[]; exhausted: boolean; after: string | null; oversized?: Oversized }>("rows", { epoch, table, after: cursor, limit: Math.min(ROWS, limit - rows.length) });
          rows.push(...part.rows);
          cursor = part.after;
          if (part.oversized) {
            // A row too large for one answer: each value is read in byte ranges and reassembled exactly.
            const { pk, cells } = part.oversized, row: EncodedRow = [];
            if (cells.length !== columns.length) throw new OperatorError(409, "The source changed while it was read.");
            for (const [index, cell] of cells.entries()) {
              if (cell.type === "null") { row.push(["null"]); continue; }
              if (cell.type !== "integer" && cell.type !== "text") throw new OperatorError(409, "A value of an unsupported type cannot be exported exactly.");
              const bytes = new Uint8Array(cell.bytes);
              let offset = 0;
              while (offset < cell.bytes) {
                const range = await ask<{ bytes: number }>("cell", { epoch, table, pk, column: columns[index], offset, length: Math.min(CELL_RANGE, cell.bytes - offset) });
                if (!range.body.byteLength || offset + range.body.byteLength > cell.bytes) throw new OperatorError(409, "The source changed while it was read.");
                bytes.set(range.body, offset);
                offset += range.body.byteLength;
              }
              row.push([cell.type, new TextDecoder("utf-8", { fatal: true }).decode(bytes)]);
            }
            rows.push(row);
            cursor = pk;
            continue;
          }
          if (part.exhausted || !part.rows.length) break;
        }
        return rows;
      },
      pulse: async () => (await header<{ pulse: string }>("pulse", { epoch })).pulse,
      transient: () => header<{ rows: number; objects: number }>("transient", { epoch }),
      async objectKeys() {
        const found: Array<{ key: string; size: number }> = [];
        let cursor: string | null = null;
        do {
          const page: { items: Array<{ key: string; size: number }>; cursor: string | null } = await header("objects", { epoch, cursor });
          found.push(...page.items);
          cursor = page.cursor;
        } while (cursor);
        return found.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
      },
      async object(key) {
        type Meta = { found: boolean; size: number; etag: string; contentType: string | null; contentDisposition: string | null };
        const parts: Uint8Array[] = [];
        let offset = 0, first: Meta | null = null;
        for (;;) {
          const part = await ask<Meta>("object", { epoch, key, offset, length: OBJECT_RANGE });
          if (!part.header.found) return null;
          first ??= part.header;
          if (part.header.etag !== first.etag || part.header.size !== first.size) throw new OperatorError(409, "The object changed while it was read.");
          parts.push(part.body);
          offset += part.body.byteLength;
          if (offset >= first.size || !part.body.byteLength) break;
        }
        if (offset !== first.size) throw new OperatorError(409, "The object was not read completely.");
        const bytes = new Uint8Array(offset);
        let position = 0;
        for (const part of parts) { bytes.set(part, position); position += part.byteLength; }
        return { bytes, contentType: first.contentType, contentDisposition: first.contentDisposition };
      },
    };
  }

  return {
    freeze: (drainSeconds: number) => header<{ epoch: number; deadline: number }>("freeze", { drainSeconds }),
    status: () => header<{ freeze: { epoch: number; status: string; deadline: number; remaining: number | null } | null; admitted: number; instances: number; admissions: Array<{ id: string; kind: string; admittedAt: number; background: boolean }> }>("status"),
    drain: (epoch: number) => header<{ epoch: number; status: "draining" | "drained" | "failed"; remaining: number }>("drain", { epoch }),
    seal: (epoch: number) => header<{ epoch: number; digest: string; unchanged: true }>("seal", { epoch }),
    thaw: (epoch: number) => header<{ epoch: number; frozen: false }>("thaw", { epoch }),
    releaseAdmission: (id: string, processConfirmedStopped: boolean) => header<{ removed: boolean }>("release-admission", { id, processConfirmedStopped }),
    /** Every durable identity mapping of the frozen store, read in bounded pages. */
    async identityMappings(epoch: number) {
      const rows: Array<{ key: string; value: string }> = [];
      for (let after: string | null = null;;) {
        const page: { rows: Array<{ key: string; value: string }>; exhausted: boolean } = await header("identity-mappings", { epoch, after });
        rows.push(...page.rows);
        if (page.exhausted || !page.rows.length) return rows;
        after = page.rows.at(-1)!.key;
      }
    },
    teardown: () => header<{ removed: number; remaining: number }>("teardown"),
    source,
    ask,
  };
}
