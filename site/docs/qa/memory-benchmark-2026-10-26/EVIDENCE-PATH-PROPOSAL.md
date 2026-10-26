# Proposal: actual-source evidence for research and summary workflows

Status: proposal only. No module contract has changed yet.

## Observed
- `webResearch` (workflow-chat.ts) returns citation documents whose content is labelled "Model claim context (not a fetched source quote)". The citation URL is stored in `doc.url`.
- `evidence.synthesize` correctly abstains on that evidence. A gpt-6-sol replay of proc-verified-0 returned `abstained=true`.
- `linksRead` extracts URLs only from `doc.content` using a regex. Web-research documents keep the URL in `doc.url`, not the content, so `linksRead` reports "No trusted links" even for allowlisted hosts.
- Research-summary plans have no `links.read` step between `web.research` and `evidence.synthesize`.

## Minimal change
1. **`linksRead` seeds:** for documents with `provider === 'web'` only, also seed from `doc.url` when it is https. The `exploreSourceLinks(..., { allowedHosts: TRUSTED_LINK_HOSTS })` path is unchanged, including the allowlist, SSRF and private-host checks, redirect limits and byte bounds. Hosts that are not allowlisted produce no page. That result stays an honest limitation, and synthesis still abstains.
2. **Fetched pages as evidence:** pages fetched by `linksRead` become documents with `provider: 'link'` and the page text as content. Model-claim documents are never relabelled.
3. **Research-summary plan, template version 2:** `web.research` -> `links.read` (evidence from research) -> `evidence.synthesize` (evidence from links). The planner contract already lists `links.read` when `web.search` is allowed.
   - Existing version 1 templates (no reader step) are invalidated for reuse: `listTemplates` treats a family whose current planner shape differs as a candidate needing re-evaluation.
   - Version 2 starts as a candidate and is promoted only through the existing `evaluateTemplate` path, with no auto-promotion.
   - `verifiedSuccess()` is unchanged: an abstained synthesis is never a verified success.
4. **Benchmark:** synthetic fixture pages are served on an already-allowlisted host (for example `https://github.com/example-fixtures/regatta`). The harness intercepts these requests locally and counts them as simulated, so no real page network is used. One fixture uses an unsupported host to confirm the run ends honestly incomplete.

## Focused tests to add
- Unit test for `linksRead`: a `provider=web` doc with an allowlisted `doc.url` yields one `link` document; a non-allowlisted URL yields `unavailable`; a non-web doc's `url` field is ignored.
- Real-path test for the workflow: the fixture page is fetched through the intercepted fetch, synthesis cites the `link-*` evidence ID, and the reply carries the date with that citation. On an unsupported host, completion is `incomplete` and the abstention is presented honestly.
- Template versioning: a v1 verified template is not reused; v2 starts as a candidate and needs `evaluateTemplate` before verified reuse.
