# Oron integration reliability matrix

## Scope and execution rule

This is the source-backed integration test contract for the implementation in
`site/lib/oron` as inspected on 2026-10-24. It deliberately separates a
capability that exists in the product from a requested capability that should
be declined safely. Calendar-specific scenarios belong to the companion
calendar matrix; calendar appears below only where it changes another
integration's behavior.

Run each scenario first against owned provider fixtures. A safe live smoke is
read-only, against the owner's deliberately seeded account/content, and must
not send a message, modify a provider record, submit a form, or contact a
third party. External-write paths are fixture-only for this programme.

Every scenario records: request ID, conversation ID, selected source IDs and
revisions, provider/account identity, tool/module, retrieval bounds, result
count, citations/source URLs, draft/action ID and revision, approval state,
idempotency key, receipt/verification state, and terminal/error state. A
passing answer is not sufficient without those observables.

## Implemented surface

| Surface | Implemented reads | Implemented writes/transport | Setup and permission boundary | Explicit non-capability |
|---|---|---|---|---|
| Gmail | Source import and workflow search. Default import query is `in:inbox newer_than:30d`; query, labels, date bounds and 1--100 limit are validated. Plain-text MIME body/snippet only; attachments excluded. | A reviewed Gmail send action exists. | Google read access for import/search; `gmail.send` for sending. Sender profile and approved Google account must match at execution. | No attachment reading/sending contract in this surface; no unreviewed send. |
| Google Drive | Source import/list and workflow lookup. Text-only types are Google Docs, plain text, Markdown, CSV, JSON; optional folder and 1--100 limit. | None. | Google Drive read; source selection constrains type/folder. | Unsupported Drive MIME types, binary/media and Drive writes. |
| Notion | Imported page read (recursive child text with bounded depth/requests); database property reads are explicitly partial. | A reviewed append of one text paragraph to an existing, shared page. | Token plus page shared with the integration. Target page is inspected and rechecked before approval/execution. | Creating pages/databases, attachment/comments/media operations, or appending to an unshared/unknown page. |
| GitHub | Imported, repository-scoped source reads; source selection supports issues, PRs, releases, constrained code query and paths. A separate vault bridge can read/write selected app-owned exported wiki Markdown under a configured repository branch/prefix. | General GitHub writes are absent. The vault bridge can PUT only reviewed exported `pages/*.md` files with the exact remote blob SHA. | GitHub token and valid `owner/repo` source scope; vault bridge additionally fixes repository, branch and vault folder. | Issue/PR/comment/repository writes, cross-repository code query, arbitrary repository-file writes, and bypassing remote-SHA review. |
| Google Tasks | No source/import or task-list read is exposed as a personal-source provider. | A reviewed task create action exists, with task-list inspection and receipt reconciliation. | Google `tasks` scope; Google account is rechecked against the approved account. | General Tasks retrieval, updates, deletes, or unreviewed creation. |
| Calendar | Implemented as a Google source and reviewed action surface. | See the calendar-owned matrix. | Google calendar read/edit scopes as relevant. | Do not duplicate calendar-only coverage here. |
| Telegram | Owner-linked Telegram bot receives ordinary owner commands and presents action reviews. A separate Telegram Business inbox receives private Business messages and generates an owner-reviewed reply draft. Polling/webhook transports and durable update handling exist. | Bot replies/action reviews go only to the linked owner chat. An approved Telegram Business inbox draft is sent as a reply to its original private chat through the verified Business connection. | Valid bot token plus owner chat/user pairing; Business connection must be enabled, owned by that user/chat, and have `can_reply`; webhook secret where used. | Group/public messages, self/bot intake, arbitrary third-party sends, and bypassing per-draft approval. |
| WhatsApp personal inbox | Optional linked-device companion ingests fresh inbound private text/image events and produces an owner Telegram review draft. | After edit/reject/approve, the companion claims the exact approved delivery and sends it to the original private WhatsApp chat; a WAL receipt/ack prevents blind repeat sends. | Paired account/session, owner Telegram pairing, inbox feature enabled; connection generation, privacy/evidence and destination guards are checked. | Group/business/public messages, bot/self messages, stale events, arbitrary destination selection, or unreviewed send. |
| Public web research | `web.research` and public-link reading produce public evidence/citations. A `research-and-capture` workflow family exists. The requested target design adds a bounded internal `research.subtask`: a public-query-only child plan with its own budget, source/citation lineage and typed evidence output. | May prepare a supported reviewed action when separately requested; `research.subtask` is an internal read-only target capability, not an external-agent delegation. | Only validated `public_query`; private/provider-derived content is prohibited from this module's input. The subtask inherits no external-write authority. | Deploying an arbitrary external cloud agent, portal login, unrestricted browsing, or treating public search as personal-source access. |
| Local vault / Obsidian Markdown bridge | The optional local bridge imports selected Markdown from the configured `Desktop/2nd Brain` scope as bounded manual sources (up to 200 notes; each <=60,000 chars). It exports app-owned wiki pages under the `Oron/` subfolder and supports selected exported-page re-import. | App-owned wiki pages are written only under the bridge's `Oron/` folder. Incoming edits are unreviewed and use base-hash/provenance conflict records that require an explicit resolution. The original source Markdown is never modified. | A local bridge process with a fresh service token on hidden stdin; cloud deployment cannot read the local disk or schedule the bridge. | Direct arbitrary Obsidian-vault search/write, automatic background sync, source-file edits, or silently accepting conflicting/provenance-altered app-note edits. |
| External forms / personal profile | A draft-answer flow can use profile/source facts to prepare fields after the owner supplies visible labels. Only the built-in `/api/forms/pilot` has an executable receipt path. All external HTTPS forms, including Luma, are explicitly `manual-handoff`. | The internal pilot has one-use approval, receipt persistence and reconciliation; external forms do not have a browser executor or submit capability. | Draft/save/approval carries source and memory revision guards. | **Required implementation gap:** bounded external browser field filling. It must inspect a user-supplied HTTPS form, allowlisted field types only, fill a reviewable local/browser draft without clicking submit, preserve value provenance and permit owner correction. The implementation must prove fill **and submission** on a temporary owned fixture only; for a real external page, it may prove filling but submission remains separately explicit and blocked from automated test execution. |

## Code evidence used for this matrix

| Surface | Concrete implementation reference |
|---|---|
| Personal source providers and bounds | `site/lib/oron/sources.ts` (supported provider allowlist and coverage); `site/lib/oron/source-selection.ts` (Gmail/Drive/GitHub/Calendar validation); `site/lib/oron/providers.ts` (`NotionClient.readPage`, `GoogleClient.listGmail`, `listDrive`, `listCalendarEvents`). |
| Reviewed standard actions | `site/lib/oron/actions.ts` (scope/capability/account recheck); `site/lib/oron/action-providers.ts` (Gmail/Tasks/Notion provider execution and verification); `site/lib/oron/actions-store.ts` (inspect, approval, execute, cancel and idempotency). |
| Workflow/web behavior | `site/lib/oron/workflow-contracts.ts` (`WORKFLOW_MODULES`, including public-query-only `web.research`); `site/lib/oron/workflow-runner.ts` (stable per-step idempotency); `site/lib/oron/web-research.ts`. |
| Telegram and personal inbox | `site/lib/oron/telegram.ts` (linked owner bot, durable update handling); `site/lib/oron/inbox.ts` (draft/review/approval/one-shot delivery claim); `site/lib/oron/inbox-telegram.ts` (Telegram Business verified reply); `site/scripts/personal-inbox-bridge/runtime.mjs` (WhatsApp outbox send, WAL receipt and acknowledgement); `site/scripts/personal-inbox-bridge/core.mjs` (private delivery validation). |
| Local vault bridge | `site/scripts/vault-sync.mjs` (configured local scope, bounds, hidden-stdin service token, `Oron/` export ownership); `site/app/api/[...path]/route.ts` (`/api/service/vault`); `site/lib/oron/vault.ts` (base hash/provenance conflict resolution); `site/app/oron-wiki.tsx` (Obsidian import UI). |
| Forms | `site/lib/oron/agent.ts` (`draftForm`); `site/lib/oron/forms.ts` (only `/api/forms/pilot` executes; external forms are manual handoff); `site/app/api/[...path]/route.ts` (draft/approval/execute/reconcile routes); `site/app/oron-drafts-page.tsx` (only pilot displays submit control). |

## Common test dimensions

Apply these rows to every implemented integration scenario below.

| Dimension | Required assertion |
|---|---|
| Paraphrase activation | Canonical request and at least two natural variants choose the same permitted route/capability. A close-but-unsupported variant is declined rather than coerced into a write. |
| Selection/window/paging | Captured provider request exactly matches validated limit/date/query/path/folder/calendar scope. Verify first page, later page/continuation, zero rows, duplicates, and provider page truncation. Result language discloses partial coverage. |
| Identity and lineage | Output belongs only to the owner and approved source/account. Source revision, connection fingerprint, conversation head and privacy revision are retained; changing any required guard blocks reuse. |
| Unavailable/partial | 401/revocation, timeout, rate limit, malformed provider item and partial result produce an explicit limitation and never fabricated completeness. |
| Approval and idempotency | Reads have no approval gate. Every supported external write remains a draft until the owner approves its exact payload and inspected target; retry/replay uses the stable action/step key and does not duplicate. |
| Context isolation | An unrelated message/conversation, source selection, or channel update cannot alter selected sources, destination, recipient, or draft. Multi-turn continuation must cite the originating conversation/context reference. |

## Individual scenarios

`Fixture` means owned mocked provider responses. `Live-R` means an optional
safe, read-only smoke against owner-seeded data. No scenario authorizes a live
external write.

| ID | Surface / request variants | Data and procedure | Observable assertions | Mode |
|---|---|---|---|---|
| I-GMAIL-01 | “find my Acme invoices”, “show emails from Acme this month”, “what did Acme send?” | Seed matching mail across two pages and a nonmatching label. | Gmail route; exact query/labels/date/limit; ordered bounded documents, message URLs and provenance; no attachment claim. | Fixture, Live-R |
| I-GMAIL-02 | Same query with 0, 1, 100 and >100 results; expired Google token. | Exercise pagination, cap and 401. | Empty is reported as empty; cap/partial coverage disclosed; reconnect limitation on 401; no fallback to another user's account. | Fixture |
| I-GMAIL-03 | “email this summary to owner@example.test” and paraphrase. | Create, edit, approve, execute/retry in fixtures. | Exact recipient appears in original owner request; profile equals approved account; payload/target hash and approval expiry enforced; one provider send/verified receipt across retries. | Fixture |
| I-DRIVE-01 | “find the Q3 plan in Drive”, “look up my launch CSV”. | Seed Docs/text/CSV plus PDF/media, folders and duplicate names. | Drive lookup/import only accepts supported text type and folder; provenance is attached; ambiguous same-name result is not silently chosen. | Fixture, Live-R |
| I-DRIVE-02 | Empty folder, inaccessible file, partial export, invalid folder/MIME. | Return 0/403/partial/415. | Explicit unavailable/partial state; no invented file contents or cross-folder expansion. | Fixture |
| I-NOTION-01 | “summarise the shared project page”, “read my roadmap note”. | Seed nested blocks, a database row, media and an unshared page. | Bounded recursive/text-only coverage; partial database/body/media limitations; source/page ID lineage. | Fixture, Live-R |
| I-NOTION-02 | “append this decision to the Project Log”. | Seed known shared target then change target/page access before approval and after approval. | Page inspection, exact target and owner approval required; changed/unshared target blocks execution; verified appended block/receipt only once under retry. | Fixture |
| I-GITHUB-01 | “review issues and PRs in org/repo”, “search this repository for auth middleware”. | Seed issues/PRs/releases/code in allowed and disallowed paths. | Valid repository scope survives paraphrase; include flags/path/code filters are captured; no query operator expands repo scope. | Fixture, Live-R |
| I-GITHUB-02 | Empty repository, invalid repo/path, revoked token. | Return each provider condition. | Clear zero/unavailable response and no claim of general GitHub writing; only the separately bounded vault-export path is eligible for a write test. | Fixture |
| I-GITHUB-03 | Export/re-import selected app-owned vault pages to the configured GitHub vault folder. | Seed valid remote blob SHAs, stale SHA, unexpected path and provider failure. | Bridge accepts at most 50 reviewed `pages/*.md` exports; each PUT includes the reviewed SHA and fixed branch/prefix. Stale/conflicting remote state fails without overwriting and general GitHub-write capability remains unavailable. | Fixture |
| I-TASK-01 | “add a Google task to renew the domain”, “remind me to renew it”. | Seed task list; prepare/approve/retry. | Explicit task intent routes to reviewed Task draft, inspected list/account and verified receipt. One task after replay. | Fixture |
| I-TASK-02 | “what tasks are due?” and unavailable Tasks scope. | Ask retrieval-like wording and missing scope. | It must not pretend task retrieval exists; scope failure blocks draft before write. | Fixture |
| I-TELE-01 | Telegram variants of ordinary owner personal-source read and `/brief`. | Submit duplicate update IDs, two different owner conversations and long response. | Only linked chat/user accepted; durable update dedupe/retry; split reply preserves ordering; normal route/provenance applies. | Fixture, Live-R only to owner bot if no outbound action |
| I-TELE-02 | Telegram action review approve/cancel/replay; bad callback, mismatched user/chat, transport uncertainty. | Fixture callback and delivery failures. | Callback validates owner + challenge + expiry; cancel yields no provider write; uncertain delivery is terminally visible/reconciled, never blindly duplicated. | Fixture |
| I-TELE-03 | Telegram Business private incoming text/image, then edit/approve/reject in owner review chat. | Seed owned enabled Business connection with `can_reply`, original private message ID, then revoked/disabled/wrong-owner connection. | Draft is bound to original chat/message and exact owner review. Approved send includes that Business connection and reply parameters; disabled, wrong-owner or uncertain states do not retry a contact send. | Fixture |
| I-WA-01 | Private incoming WhatsApp text/image; paraphrased intent inside message. | Seed paired account/session and valid event, edit and approve it from owner Telegram. | Admission accepts only fresh inbound private non-self event; draft includes bounded evidence; approval gives the bridge only the original private destination/text. Its WAL/ack records one provider message ID and retry resumes acknowledgement, not a second send. | Fixture |
| I-WA-02 | Group/self/bot/stale/other-account event, disabled inbox, revoked bridge, changed privacy/source revision. | Attempt bridge delivery/approval. | Reject/supersede without model processing or delivery; fresh draft required after guard change; isolated from normal Telegram conversation. | Fixture |
| I-WEB-01 | “research current accessibility guidance”, “look up public WCAG advice”. | Seed citations and then timeout/no results/untrusted link. | Only public query reaches web module; response has citations or explicit abstention/limitation; personal Gmail/Drive text cannot be passed as its query. | Fixture, Live-R |
| I-WEB-02 | “research this publicly in a subtask, then fill the fields”; “deploy a research agent to browse and submit this form.” | Fixture the target bounded internal `research.subtask` and the external-agent wording separately. | Internal subtask accepts only a validated public query, has a capped budget, returns typed cited evidence and no write authority. Arbitrary external-agent deployment/portal login remains unsupported. The returned evidence may feed a field draft but cannot authorize a real-form submit. | Future fixture |
| I-CAPTURE-01 | “research X and save the summary to this shared Notion page.” | Public citations plus existing shared page. | Research-and-capture plan keeps citations/lineage; Notion append remains separately inspected/approved; retry is idempotent. | Fixture |
| I-VAULT-01 | “sync these selected Second Brain notes”, “export my Oron wiki notes to Obsidian.” | Fixture selected Markdown tree, malformed/symlink/oversize files, then app exports. | Import uses only configured scope, ignores `Oron/`, `AGENTS.md` and hidden/symlink paths, applies note/batch bounds, and preserves source reference. Export writes app-owned pages under `Oron/pages`; original notes are unchanged. | Fixture; local `--check` only as optional safe smoke |
| I-VAULT-02 | Re-import edited exported note; changed base/provenance; choose keep/import-unreviewed/copy. | Fixture current app revision and conflicting Markdown metadata. | Valid unchanged edit becomes unreviewed; changed base/provenance becomes an open conflict; explicit resolution preserves lineage and never overwrites current app note silently. | Fixture |
| I-FORM-01 | “fill my details in this application.” | Seed verified and conflicting personal facts plus owner-supplied visible labels. | Current flow produces provenance-labelled, owner-editable draft answers; external target reports `manual-handoff`. Missing/conflicting/sensitive fields require clarification and no external form mutation occurs. | Fixture |
| I-FORM-02 | Internal pilot: review exact Name/Email/Message then approve/execute/reconcile/replay. | Fixture the built-in pilot target and source/memory revision change. | Exact inspected fields, target/content hash and one-use approval are required; receipt is persisted/reconciled; changed/forgotten facts block; a consumed approval is never resubmitted. | Fixture |
| I-FORM-GAP-01 | Required browser field-fill capability: “fill this HTTPS form”; “fill, but do not submit.” | Build a temporary owned HTML fixture with text/email/select/checkbox, hidden/file/payment-like fields and a receipt endpoint. Separately use a real testable external page only for fill verification. | On the owned fixture, restrict navigation to the declared origin, inspect/allowlist fields, fill only confirmed provenance-backed values, show a diff/review state, require one-use approval, submit exactly once, and verify a receipt/reconcile replay. On the real external page, verify visible-field fill only and assert the executor never activates submit. This is an implementation gate, not a currently passing feature. | Future owned-fixture browser harness; external page fill-only |

## Handoff checklist for implementation/test work

1. Turn every ID into a named fixture test with the observables above; retain
   provider request logs and action/workflow records as the oracle.
2. Add one gated Live-R smoke suite using uniquely seeded owner content and
   cleanup-free reads. Disable it by default in CI.
3. Keep a separate write-provider contract suite: mock all sends/creates/
   appends and assert request body, account/target recheck, approval, receipt
   verification, reconciliation and stable idempotency.
4. Any newly added provider must update this document before it is described as
   supported in product copy or routing prompts.
