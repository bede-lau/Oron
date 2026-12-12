import assert from "node:assert/strict";
import { buildKnowledgeContext, CHAT_CONTEXT_LIMITS, CHAT_CONTEXT_MAX_CHARS, rankKnowledgeRecords, rankKnowledgeSources } from "../lib/oron/knowledge.ts";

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

const personalRecords = [
  { id: "p-1", title: "Writing preference", content: "Use concise prose with concrete next steps.", updatedAt: now - 4 },
  { id: "p-2", title: "Meeting preference", content: "Schedule calls in the afternoon.", updatedAt: now - 3 },
  { id: "p-3", title: "Project context", content: "The Q4 launch is the current priority.", updatedAt: now - 2 },
  { id: "p-4", title: "Travel preference", content: "Prefer direct trains when possible.", updatedAt: now - 1 },
  { id: "p-5", title: "Older note", content: "Archive completed projects after review.", updatedAt: now },
];
assert.equal(rankKnowledgeRecords(personalRecords, "What writing preference applies?", 8)[0].id, "p-1");
assert.deepEqual(
  rankKnowledgeRecords(personalRecords, "unrelated vocabulary", 8).map((record) => record.id),
  ["p-5", "p-4", "p-3", "p-2"],
);

const tailRecord = { id: "tail", title: "Long source", content: `${"opening context\n".repeat(1_000)}\nDecisive blocker: complete the migration review.`, updatedAt: now };
const tailExcerpt = buildKnowledgeContext([tailRecord], "What is the decisive migration blocker?", 180)[0].content;
assert.ok(tailExcerpt.includes("Decisive blocker"));
assert.ok(tailExcerpt.length <= 180);

// Common terms at the beginning/end must not hide the complete middle topic.
const clusteredNote = {
  id: "clustered",
  content: "General network background.\n".repeat(30)
    + "Temporal convolutional network\n"
    + "A detailed explanation of the method and its constraints.\n".repeat(35)
    + "The four uses are queue draining, trace sampling, cache warming, and schema checks.\n"
    + "General network examples and glossary notes.\n".repeat(500)
    + "Temporal and convolutional network glossary.\n",
};
const clusteredExcerpt = buildKnowledgeContext([clusteredNote], "What four uses does my temporal convolutional network note list?", 6_000)[0].content;
for (const fact of ["queue draining", "trace sampling", "cache warming", "schema checks"]) assert.ok(clusteredExcerpt.includes(fact), `the complete topic passage retains ${fact}`);
assert.ok(clusteredExcerpt.length <= 6_000);

const separated = { id: "separated", content: "Alpha deployment uses the blue region.\n" + "Unrelated context.\n".repeat(1_000) + "Omega rollback uses the violet region." };
const separatedExcerpt = buildKnowledgeContext([separated], "Where are Alpha deployment and Omega rollback?", 600)[0].content;
assert.ok(separatedExcerpt.includes("Alpha deployment uses the blue region"));
assert.ok(separatedExcerpt.includes("Omega rollback uses the violet region"));
assert.ok(separatedExcerpt.length <= 600);

const scatteredTerms = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
const scattered = { id: "scattered", content: scatteredTerms.map(term => `${term} checkpoint.\n${"unrelated filler ".repeat(90)}`).join("\n") };
const scatteredExcerpt = buildKnowledgeContext([scattered], scatteredTerms.join(" "), 600)[0].content;
assert.ok(scatteredExcerpt.includes("alpha checkpoint"));
assert.ok(scatteredExcerpt.includes("hotel checkpoint"), "a dense primary passage must not remove late evidence from the remaining coverage");
assert.ok(scatteredExcerpt.length <= 600);

const sourceContext = buildKnowledgeContext(Array.from({ length: CHAT_CONTEXT_LIMITS.sources.maxRecords }, (_, index) => ({ id: `s-${index}`, content: "source evidence ".repeat(1_000) })), "source evidence", CHAT_CONTEXT_LIMITS.sources.maxCharsPerRecord);
const memoryContext = buildKnowledgeContext(Array.from({ length: CHAT_CONTEXT_LIMITS.memories.maxRecords }, (_, index) => ({ id: `m-${index}`, content: "memory evidence ".repeat(1_000) })), "memory evidence", CHAT_CONTEXT_LIMITS.memories.maxCharsPerRecord);
const wikiContext = buildKnowledgeContext(Array.from({ length: CHAT_CONTEXT_LIMITS.wiki.maxRecords }, (_, index) => ({ id: `w-${index}`, content: "wiki evidence ".repeat(1_000) })), "wiki evidence", CHAT_CONTEXT_LIMITS.wiki.maxCharsPerRecord);
const contextChars = [...sourceContext, ...memoryContext, ...wikiContext].reduce((total, item) => total + item.content.length, 0);
assert.ok(contextChars <= CHAT_CONTEXT_MAX_CHARS);
assert.ok(sourceContext.every((item) => item.content.length <= CHAT_CONTEXT_LIMITS.sources.maxCharsPerRecord));
assert.ok(memoryContext.every((item) => item.content.length <= CHAT_CONTEXT_LIMITS.memories.maxCharsPerRecord));
assert.ok(wikiContext.every((item) => item.content.length <= CHAT_CONTEXT_LIMITS.wiki.maxCharsPerRecord));

const immutable = [...personalRecords];
rankKnowledgeRecords(immutable, "", 8);
assert.deepEqual(immutable, personalRecords);

for (const [term, letter] of [["permit", "𐐨"], ["𐐀𐐀", "a"], ["四五六", "京"], ["copper", "9"]]) {
  const records = [
    { id: "adjacent-letter", content: `${letter}${term} ${term}${letter}` },
    { id: "three-occurrences", content: `${term} ${term} ${term}` },
    { id: "extra-occurrences", content: `${term} `.repeat(30) },
    { id: "after-line-break", content: `${letter}\n${term}!` },
  ];
  assert.deepEqual(rankKnowledgeRecords(records, term, 8, false).map(record => record.id),
    ["three-occurrences", "extra-occurrences", "after-line-break"], term);
}

console.log("Oron shared knowledge retrieval tests passed.");
