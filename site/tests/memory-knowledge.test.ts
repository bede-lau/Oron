import assert from "node:assert/strict";
import test from "node:test";
import { indexedDocumentCount, sourceKnowledgeStatus, summarizeMemoryKnowledge } from "../lib/oron/memory-knowledge.ts";

const source = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  provider: "notion",
  title: id,
  status: "ready",
  ...overrides,
});

test("knowledge overview groups only current eligible source records", () => {
  const data = summarizeMemoryKnowledge([
    source("notion-a", { indexedCount: 4 }),
    source("notion-b", { status: "stale", indexedCount: 2 }),
    source("revoked", { accessStatus: "revoked", indexedCount: 90 }),
    source("expired", { expiresAt: 99, indexedCount: 80 }),
    source("disconnected", { accessStatus: "disconnected" }),
  ], 100);

  assert.deepEqual(data.available.map((item) => item.id), ["notion-a", "notion-b"]);
  assert.deepEqual(data.attention.map((item) => item.id), ["revoked", "expired", "disconnected"]);
  assert.equal(data.groups.length, 1);
  assert.equal(data.groups[0].label, "Notion");
  assert.deepEqual(data.groups[0].sources.map((item) => item.id), ["notion-a", "notion-b"]);
});

test("knowledge status marks stale and partial captures without inventing document counts", () => {
  const stale = source("stale", { status: "stale", partial: true, indexTruncated: true });
  const unknownCount = source("unknown");

  assert.deepEqual(sourceKnowledgeStatus(stale), ["Refresh needed", "Limited capture"]);
  assert.equal(indexedDocumentCount(unknownCount), undefined);
  assert.equal(indexedDocumentCount(source("counted", { indexedCount: 0 })), 0);
  assert.equal(indexedDocumentCount(source("invalid", { indexedCount: 1.5 })), undefined);
});

test("knowledge overview labels known providers and preserves unknown providers", () => {
  const data = summarizeMemoryKnowledge([
    source("calendar", { provider: "calendar" }),
    source("github", { provider: "github" }),
    source("obsidian", { provider: "manual", reference: "vault:Desktop/2nd Brain/Notes/Task.md" }),
    source("manual", { provider: "manual" }),
    source("other", { provider: "custom-provider" }),
  ]);

  assert.deepEqual(data.groups.map((group) => group.label), ["Google Calendar", "GitHub", "Obsidian", "Notes", "custom-provider"]);
});
