import assert from "node:assert/strict";
import { selectSyncBatch } from "../lib/oron/sync-queue.ts";

const sources = [
  ...Array.from({ length: 23 }, (_, index) => ({
    id: `source-${String(index + 1).padStart(2, "0")}`,
    provider: index === 4 ? "note" : "github",
  })),
];

const seen: string[] = [];
let cursor: string | undefined;
let pages = 0;
while (true) {
  const page = selectSyncBatch(sources, cursor, 10);
  seen.push(...page.batch.map((source) => source.id));
  pages++;
  if (!page.remaining) break;
  cursor = page.nextCursor ?? undefined;
}

assert.equal(pages, 3);
assert.equal(seen.length, 22, "manual notes do not need a remote sync");
assert.equal(new Set(seen).size, seen.length, "cursor pages never resync an earlier item in the same pass");
assert.ok(!seen.includes("source-05"));
assert.equal(selectSyncBatch(sources, "source-21", 10).batch.length, 2);

console.log("Oron bounded source sync queue tests passed.");
