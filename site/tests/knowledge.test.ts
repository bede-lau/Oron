import assert from "node:assert/strict";
import { rankKnowledgeSources } from "../lib/oron/knowledge.ts";

const now = Date.now();
const sources = [
  { id: "n-1", provider: "notion", title: "Q4 launch checklist", content: "Launch readiness depends on resolving the rollout blockers and finishing the migration test.", status: "ready", updatedAt: now },
  { id: "g-1", provider: "github", title: "Repository README", content: "Install the project and run the unit tests.", status: "ready", updatedAt: now },
  { id: "d-1", provider: "drive", title: "Launch meeting notes", content: "The rollout blockers are the open security review and migration test.", status: "stale", updatedAt: now - 86_400_000 },
  { id: "bad-1", provider: "gmail", title: "Private source with errors", content: "launch blocker", status: "error", updatedAt: now },
];

const results = rankKnowledgeSources(sources, "What are the Q4 launch rollout blockers?", undefined, 8);
assert.deepEqual(results.map((source) => source.id).slice(0, 2), ["n-1", "d-1"]);
assert.ok(!results.some((source) => source.id === "bad-1"));
assert.deepEqual(rankKnowledgeSources(sources, "launch blockers", ["d-1"], 8).map((source) => source.id), ["d-1"]);
assert.deepEqual(rankKnowledgeSources(sources, "what do you know about me?", undefined, 2).map((source) => source.id), ["n-1", "g-1"]);

console.log("Oron shared knowledge retrieval tests passed.");
