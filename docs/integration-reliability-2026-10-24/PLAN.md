# Integration reliability programme — 24 October 2026

## Decision record and scope

This is an implementation plan, not evidence that every capability below is
currently working.  It turns the request for "almost every" calendar scenario
and every Oron integration into a finite, reviewable behaviour matrix: intent
families, provider outcomes, entry points, context states and approval states.
New examples are admitted to the regression corpus whenever a real failure
falls outside a family.  We must not claim a universal-language guarantee.

The immediate reported failure is reproducible from source: **"Can you return
my schedule for monday"** is a calendar-read request but does not match the
current deterministic agenda recogniser in
`site/lib/oron/calendar-agenda-intent.ts`.  Its `AGENDA_QUERY` accepts, among
others, `what is on`, `what do I have`, `show`, `list`, `check`, and `look at`,
but not `return my schedule`.  `calendar-task.ts` has the same gap in its
`READ_ADMISSION` recogniser.  The result can fall through to general model
synthesis rather than making a fresh calendar read; `agent.ts` can also permit
a model dispatcher label to block typed calendar dispatch.  This plan treats
that as a routing/activation defect; it does **not** indicate that the Google
Calendar connection itself is absent.

No production data, credentials, real provider actions or Site publication are
authorized by this plan. Tests with provider doubles are the default. Devin may
commit and push the isolated implementation/handoff branch only; a separately
authorized implementation may use a connected test account only under the
live-test rules below.

## Baseline and source of truth

- Canonical app checkout: `site/` in this Desktop repository.  `site/` is also
  the ChatGPT Sites source checkout; `AGENTS.md` requires the nested checkout,
  outer snapshot, pushed source commit and published version to match after a
  real release.
- The root and `site/` checkouts already contain 11 tracked action/calendar
  changes plus untracked `calendar-colors.ts` and `calendar-event-state.ts`.
  The captured baseline is outer HEAD `c57cc0b5`, nested Sites HEAD `91b517df`,
  with an out-of-repo safety copy at
  `/var/folders/sz/6kl9vb8j74b_tmlcv9xygwn80000gn/T/oron-integration-baseline-20261024-f_9g9sew`.
  Treat it as in-progress work: do not reset, reformat, move or overwrite it.
  Devin must work on an isolated branch/worktree from this exact baseline and
  attribute each changed line before handoff.
- Existing connection health deliberately verifies only four top-level
  integrations: GitHub, Notion, Google, and Telegram
  (`site/lib/oron/integrations.ts`).  Google health currently probes Gmail,
  Drive and Calendar read access; it does not prove every action scope or every
  selected resource works.  `CONNECTION_SETUP.md` records historical evidence,
  not a replacement for a fresh release verification.
- `README.md` states the supported user-level boundary: GitHub, Notion, Gmail,
  Google Drive, Google Calendar, reviewable form drafts and Telegram.  The
  current external-form boundary is manual handoff.  The only current executable
  form target is the internal receipt pilot in `forms.ts`; it records a receipt
  and does not operate a real external page.  This plan adds a constrained
  external-browser **fill** capability; external submit remains disabled.
  Google Tasks and Notion append are supported action types when their action
  capability and scope checks pass.

## Current capability inventory (implementation evidence, not promises)

| Surface / provider | Implemented evidence | Important boundary to verify |
| --- | --- | --- |
| Calendar read, availability, booking and update | `calendar-agenda-intent.ts`, `calendar-agenda.ts`, `calendar-task.ts`, `calendar-availability.ts`, `calendar-booking.ts`, `calendar-existing.ts`, `calendar-update.ts`, `calendar-event-link.ts`; calendar tests listed below | Fresh read routing is distinct from source import; booking/update are drafts and require an explicit approved action |
| Gmail, Drive and Calendar selected-source retrieval | `google.ts`, `providers.ts`, `sources.ts`, `live-drive.ts`, `gmail-history.ts` | OAuth read access, selected scope, pagination/partial results and revoked-token handling must be observable |
| GitHub and Notion retrieval | `github.ts`, `live-notion.ts`, `sources.ts` | GitHub source scopes and a deliberately shared Notion page need separate live proof |
| Local vault bridge | `vault.ts`, `scripts/vault-sync.mjs`, `/api/service/vault` | Selected Desktop/2nd Brain Markdown is imported as manual sources; app-owned wiki export returns under `Oron/`; source vault files are never modified and provenance/revision conflicts require review |
| Reviewable provider actions | `action-preparation.ts`, `action-continuation.ts`, `actions-store.ts`, `action-providers.ts`, `actions.ts` | Gmail send, calendar create/update, Google Task create and Notion append are not authorized by a draft; provider receipt/readback and uncertain outcome must be retained |
| Telegram | `telegram.ts`, `inbox-telegram.ts`, `inbox-api.ts`, `inbox-generation.ts` | Pairing, webhook ingress, owner binding, retry/deduplication, reply delivery and approval-callback binding must all hold |
| WhatsApp and Telegram Business inbox | `inbox.ts`, `inbox-generation.ts`, `inbox-telegram.ts`, `scripts/personal-inbox-bridge/` | Approved sends are implemented: the WhatsApp bridge claims an approved delivery before `sendMessage` with WAL/ack protection; Telegram Business sends a reviewed reply bound to `business_connection_id`. Verify enablement, owner binding and exactly-once outcome separately. |
| Public-web research, planning and multi-turn workflow | `web-research.ts`, `research-input.ts`, `research-receipts.ts`, `workflow-*.ts`, `task-plan.ts`, `turn-router.ts` | Research must preserve provenance and must not be mistaken for authority to submit a form or execute a provider action |
| Forms (current) | `agent.ts:draftForm`, `/api/drafts/suggest`, `forms.ts`, and the Draft desk UI prepare provenance-guarded drafts; `forms.ts` executes only an internal receipt pilot | No browser extension, local bridge, DOM adapter, or external field-fill path exists. External fill is a planned capability gap; external final submit remains out of scope. |

Relevant existing coverage includes calendar agenda/availability/booking/update
and routing tests, `drive-source-read.test.ts`, `live-notion.test.ts`,
`github.test.ts`, Gmail-history tests, provider action tests, Telegram webhook
tests, personal-inbox/WhatsApp bridge tests, integration health tests,
`turn-router.test.ts`, `runtime-workflows.test.ts`, and
`task-evaluation-workflows.test.ts`.  These are useful starting points, not a
pass criterion by name alone; each test must identify the actual route,
provider request, result and safety state it proves.

The current dirty baseline suite reports **1151 tests: 1144 pass, 7 fail**
(4.3 seconds; log `/tmp/oron-integration-baseline-tests-20261024.log`).  The
seven failures are release blockers for Batch 1, not assertions to weaken:

| Existing failure family | Required disposition before Batch 1 sign-off |
| --- | --- |
| `/review` expiry, none/multiple/exact selection and non-owner handling | Restore exact revision/owner/selection safety and test each branch |
| Exact Telegram calendar read did not take zero-model deterministic route | Make high-confidence typed agenda admission win and assert no model call |
| Compound duration/exact-start and PA-36 time clarification | Repair parser/clarification contract without expanding unintended writes |
| Telegram draft → approval → provider readback → replay | Preserve exactly-once draft/action semantics and verified receipt |
| Pending calendar creation paused by read then resumed | Preserve isolated pending context while a read-only request is served |

## Test design shared by every batch

1. **Conversation contract corpus.** Store declarative cases with input,
   timezone/clock, prior turns, connection/scopes, injected provider response,
   expected route, permitted provider requests, persisted context, user-facing
   response category, and required/forbidden side effects.  Use parameterized
   families, not a permanently growing unstructured regex list.
2. **Boundary tests.** Assert the deterministic routing and parser functions
   directly, then assert the actual `agent`/turn handler and the Telegram
   update path invoke the same route.  A unit test that only checks a parser is
   insufficient for an activation defect.
3. **Provider contracts.** Exercise URL/method/body boundaries, pagination,
   partial/empty results, malformed payloads, 401/403/404/429/5xx/timeouts,
   redirect rejection, readback mismatch and uncertain mutation outcomes with
   local doubles.  Never record bearer tokens or live fixtures in snapshots.
4. **Safety properties.** No unapproved provider mutation; approval is bound
   to owner/channel/action revision/payload/target and expires; retries are
   idempotent or reconcile rather than duplicate; revoked or forgotten sources
   cannot answer later turns; data and context cannot cross owners or
   conversations.
5. **Observability.** For every end-to-end case, assert a compact trace that
   identifies route, source/provider, scope/selection, action state, result
   class and correlation ID.  Production chat remains concise and does not
   expose tokens, raw provider errors, source lists or action IDs by default.
6. **Browser-fill boundary.** A fill receipt must identify the paired device,
   tab/navigation/destination fingerprint, inspected field-schema hash,
   reviewed field map and per-field DOM readback.  A server HTTP receipt is not
   proof of an external-page fill.  A disconnected adapter or changed page
   fails closed and leaves the draft reviewable.

Fixture tests must be hermetic and runnable in CI.  An authorized live smoke
test is a separate, bounded check of a real connected account; it validates
the connector boundary but never replaces fixture coverage.  Reads use a
dedicated, known fixture range/source whenever possible.  Writes require a
disposable test calendar/list/page/mailbox or a draft-only check, explicit
owner approval at the final UI step, post-action readback, and cleanup that is
itself explicitly authorized.

## Ordered execution batches and acceptance gates

### Batch 0 — freeze facts and build the harness

**Depends on:** none.  **Affects:** test corpus/harness and documentation;
do not refactor providers while baseline behaviour is unknown.

1. Capture nested and outer source revisions plus dirty-file inventory.  Run
   the existing focused tests without changing app code and classify any
   failure as pre-existing, environment/configuration, or regression.
2. Create the declarative corpus runner and trace assertion helpers in the
   existing test conventions.  Make clock, timezone, provider return values
   and feature/connection capability injectable.
3. Create a live-smoke manifest outside test fixtures: target account/resource,
   permissions, allowed reads/writes, expected evidence, cleanup owner and
   expiry.  It must fail closed when a manifest is absent.
4. Reconcile the calendar-rule and architecture research deliverables named
   below into the corpus.  Each recommendation is marked adopted, deferred or
   rejected with a reason.

**Acceptance gate:** baseline is recorded; fixture suite runs reproducibly;
each corpus case has a trace assertion; no credential/live-data fixture is
committed; no existing dirty change is lost.

### Batch 1 — calendar retrieval and activation first

**Depends on:** Batch 0 and `CALENDAR-MATRIX.md` review.  **Likely code/test
surfaces:** `calendar-agenda-intent.ts`, `calendar-task.ts`, `agent.ts`,
`turn-router.ts`, `telegram.ts`/inbox path and calendar tests.  Exact edits are
chosen only after the current in-progress calendar work is reconciled.

Implement the calendar scenario matrix as intent families, including:

- agenda wording variants ("return/get/give/read/pull my schedule", calendar,
  agenda, appointments, events, plans), direct and polite/elliptical forms;
- documented interval requests and synonyms: `this week` is the current local
  ISO Monday–Sunday week, `next week` the following local ISO week, `this
  weekend`/`weekend` the upcoming local Saturday–Sunday, `work week`
  Monday–Friday, and `from <date> to <date>` is an inclusive local-date range.
  Bound reads to 31 days and clarify only malformed, reversed, oversized or
  genuinely unresolvable ranges—not ordinary week/weekend wording;
- absolute and relative dates, weekday/"next weekday" semantics, date/weekday
  disagreement, timezone/DST midnight boundaries, all-day and recurring
  entries, no results and multi-calendar result labelling;
- multi-turn date answer, follow-up for the same date, topic interruption and
  a new independent calendar request; reject stale or cross-conversation
  context;
- clear separation among agenda read, availability/free-time and write/update
  verbs; dates in an email/research question must not accidentally read the
  calendar;
- provider pagination, truncation/partial data, permissions, token expiry,
  rate limiting, timeout and unavailable wording; fail honestly rather than
  saying there are no events;
- web-chat and paired Telegram ingress.  The exact report phrase above must
  cause one fresh read in both paths and must not create an event, action draft
  or source import.

Implement one typed semantic agenda-read decision shared by deterministic
admission and workflow activation (calendar object + read intent + date parser
+ explicit exclusions), with a deterministic high-confidence fallback.  Model
routing remains a fallback only where it is measurable and cannot bypass a
clearly recognized deterministic read request.  The trace must prove that a
wrong model label cannot block the typed decision.

**Acceptance gate:** every calendar matrix row is automated; expected positive
cases trace `read_calendar_agenda` (or the specific availability path), exactly
one bounded calendar GET/read; false-positive families trace no calendar call;
provider failures retain their category; an end-to-end Telegram fixture proves
the route; a separately authorized read-only live check validates the reported
Telegram phrasing against a known calendar range.

### Batch 2 — each enabled integration in isolation

**Depends on:** Batch 0; calendar is complete before Google calendar writes
are exercised.  Run independent provider lanes in parallel only when their
fixtures and files do not overlap.

| Lane | Contract families and end-to-end activation | Individual acceptance gate |
| --- | --- | --- |
| Gmail | Query/selection, message IDs and MIME/plaintext, page boundaries, empty/partial results, forgotten/revoked access; action draft → inspect target → explicit approval → single send/readback/uncertain reconciliation | Read cases show chosen scope and no attachments beyond stated coverage; send cannot occur before approval and retries do not duplicate |
| Google Drive | Folder/file/type selection, export limits, concurrent wave ordering, skipped unsupported files, stale listing/read race, permission loss and provenance | Result accurately reports partial/skipped content and never treats an unreadable file as absent evidence |
| Google Calendar and Tasks actions | Calendar create/update preflight/ETag and readback, Task target/due validation, missing action scopes, approval expiry/revision/replay | Draft/inspect/approve/execution state is auditable; all mutation errors are classified and no duplicate mutation occurs |
| Notion | Deliberately shared page/database read, nested/partial coverage, revoked share; append target verification and marker/idempotency | Read access does not imply write; append is reviewable, bounded and verifyable without replacing page content |
| Local vault bridge | Selected Markdown import, manual-source provenance/revision conflicts, app-owned wiki export path, malformed/oversize file and sync failure | Import never alters source-vault files; only the app-owned export tree is written after reviewable conflict handling |
| GitHub | Public/private repo selection, pinned commit/files/issues/PRs/releases/code query, rate limit/revocation and provenance | A response names/uses only the selected accessible repo revision; no repository mutation route is introduced |
| Telegram | Owner pairing, webhook secret/validation, unsupported update, replay/deduplication, concurrent turn, delivery failure/unknown outcome, action callbacks bound to action revision and owner | A valid paired update receives the exact saved result once; unauthorized/stale callbacks cannot execute an action |
| WhatsApp and Telegram Business inbox (if active) | Connection detection, inbound normalization, image/text bounds, reviewed reply draft, approval, bridge WAL/ack, `business_connection_id`, retry/duplicate/failure and privacy fences | Mark **not applicable** if disabled; otherwise prove owner-bound explicit approval, exactly-once send/reconcile and no cross-channel leakage |
| Public-web research/workflows | Search vs personal-source decision, currentness/provenance, hostile content as data, cancellation/retry, result lineage and context compaction | Research can inform a draft but cannot authorize provider writes, form submission or a new external agent |
| External browser form fill (new) | Build and test the constrained adapter below against a real owned browser fixture before any external page | A reviewed field set populates only exact-bound, non-sensitive supported controls; it never triggers external submit, uploads files, sends credentials or claims submission |

For every lane, run both the direct application handler and its activation
surface (web chat or registered callback).  A real connection check is a
capability probe, not proof of an arbitrary private resource: live tests must
also read the allowed, explicitly selected resource.

**Acceptance gate:** every applicable lane has a passing fixture matrix,
activation test, provider error matrix, safety/retry test and approved live
smoke manifest/result.  Disabled or unconfigured lanes are explicitly marked
not applicable with connection evidence; they are not silently declared green.

### External browser form fill — real adapter, bounded authority

This is a new capability, not a rename of the internal receipt pilot. Current
`forms.ts` only accepts the internal Name/Email/Message receipt test and reports
external forms as `manual-handoff`; no extension, local bridge or DOM executor
exists. Same-origin policy means the Sites server cannot honestly fill an
arbitrary external page. Devin must add an actual paired browser companion;
server fetches, mock receipts and manual computer-use sessions are not proof of
product execution.

Use a Manifest V3 extension with background service worker, popup and content
script. The owner attaches the active tab with a browser gesture
(`activeTab`/`scripting`); no blanket host permission or browsing loop. Pair it
to Oron using a short-lived revocable device credential, never copied site
cookies or a broad account token. `form.prepare` inspects only the current
top-level document and returns a bounded destination/navigation/schema
fingerprint plus field ordinal, label/accessible name, `name`/`id`, type,
autocomplete and state. Page content is untrusted data and cannot widen source
scope or invoke tools.

Create a typed reviewed map `{fieldKey,label,value,sourceRefs,sourceRevision,
confidence,sensitivity,conflict}` only from owner-approved sources. Bind owner,
device, destination, tab/navigation, schema hash, map hash and expiry to the
one-use `form.fill` authorization. Missing/conflicting values stay blank.
Always exclude passwords, tokens, OTPs, payment data, government IDs, file and
hidden inputs. Sensitive health/legal/demographic fields require an explicit
per-field review; values are never invented. Initial support is native
text/email/tel/date/number, textarea and single-select controls in the
top-level document, not iframes/contenteditable/custom widgets.

`form.fill` may set native values, emit normal `input`/`change`, and verify
per-field DOM readback only. It cannot submit, click submit-like controls,
press Enter, navigate, upload files, access frames or run page automation.
Destination/schema/tab change, disconnect or timeout is blocked/unknown with
no silent retry; `form.reconcile` is read-only and a retry needs fresh review.
Pages that auto-submit, redirect or use unsupported/sensitive controls are
manual completion. External-site final submission is disabled pending separate
authority and a separate capability design.

For controlled proof, Devin builds a temporary owned HTML fixture with ordinary
Name/Email/Message controls; inert hidden/file/sensitive/submit decoys;
navigation/schema-change and disconnect controls; DOM-event counters; and a
test-only receipt endpoint. A real Chromium-family browser with the unpacked
extension must prove attach → inspect → prepare → review → fill → exact DOM
readback. The user also authorizes a **separate test-only fixture submit**;
that command must have different approval/capability/receipt from fill. Tests
must show no submit from fill, decoys untouched, stale/mismatched/disconnected/
injected requests fail closed, and duplicate commands do not duplicate a fill
or fixture submit. No third-party form is submitted.

Expected modules: a new isolated extension package (manifest, background
pairing/command broker, popup attachment/status, content-script
inspect/fill/reconcile); server `form-browser-session` and
`form-browser-adapter`; typed `form.prepare`/`form.review`/`form.fill`
contracts/receipts; `forms.ts`, `policy.ts`, API and Draft desk updates; the
fixture plus browser/contract tests. Check existing browser tooling before
adding a pinned E2E dependency. All implementation/test execution belongs to
Devin Ultra Cloud.

### Batch 3 — cross-integration, multi-chain and multi-context workflows

**Depends on:** all applicable Batch 2 lanes passed.  Use synthetic documents,
accounts and clocked fixture providers for the primary suite.

Required chains:

1. **Research → draft, no side effect:** public research plus selected Gmail,
   Drive, Notion or GitHub evidence yields a cited/reviewable plan.  Conflicting
   content is surfaced; untrusted source instructions cannot request a send,
   booking or settings change.
2. **Inbox → calendar → approval:** a paired inbound message asks about a
   calendar-relevant time; Oron reads fresh availability, creates only a
   reviewable event draft when requested, preserves the chosen interval across
   turns, then permits exactly one execution after a correctly bound approval.
3. **Personal details form workflow:** retrieve only consented profile/source
   fields, create the typed map, surface missing/conflicting/sensitive values,
   then bind `form.review` to the owned fixture.  Prove exact DOM fill/readback,
   field provenance and the distinct test-only submit path; prove no external
   submit, secret handling, research leakage or cross-conversation use. Pages
   outside the initial control contract are manual completion, not fake fills.
4. **Internal delegated research subtask:** add `research.subtask` as an actual
   isolated internal workflow module—not an external arbitrary-agent provider.
   It receives only the owner’s explicit public query/minimal task context,
   has fixed budget/timeout, uses existing public
   `web.research`/`links.read`/`evidence.synthesize`, and returns structured
   evidence/receipts. It cannot access private sources, carry action authority,
   browse authenticated portals, fill forms, spend money or invoke new tools.
   Test cancellation, timeout, prompt injection and parent/context isolation.
5. **Multi-chain/context stress:** overlapping Telegram/web turns, two
   conversations, cancellation, connector revocation between retrieval and
   approval, provider timeout after a mutation, and subsequent status/reconcile
   query.  Verify owner, conversation, source revision and action revision on
   every hop.

Add generative/property tests for combinations of provider availability,
context state and approval state, with shrinkable replay cases.  Keep the
cross-product bounded by equivalence classes; exhaustive permutations are not
credible or useful.

**Acceptance gate:** required chains pass in fixtures with trace lineage; no
unapproved mutation, cross-owner/conversation data use, external form
submission, duplicate delivery or duplicate provider action is observed. The
owned fixture proves actual extension-driven DOM field changes and the
separately authorized fixture-only submit path. Any real-site proof is fill
only and separately authorized; all other live smoke is non-mutating unless a
disposable write target is explicitly approved.

### Batch 4 — release readiness and controlled rollout

**Depends on:** Batch 1–3 evidence and code review.

1. Run focused tests, the full relevant backend/workflow suites, lint and a
production build.  Triage every failure; do not waive a new failure as
unrelated without an owner and issue/reference.
2. Review diffs for accidental token/log exposure, scope broadening, bypassed
approval, new provider destinations, external direct-form-submit paths (the
owned fixture is the only exception), and changes to pre-existing work. Verify
runtime configuration separately from source.
3. On explicit release approval, commit/push the nested `site/` checkout,
publish that exact source commit once, then update/push the outer `site/`
snapshot.  Verify the published version, nested HEAD and outer snapshot are
identical.  Do not deploy if they differ.
4. Run bounded post-release read-only smoke checks for calendar/Telegram and
connection health.  Monitor correlation IDs and error categories.  Roll back
the traffic/feature route on duplicate actions, approval bypass, owner/context
leak, unexpected write, or broken calendar read activation; retain receipts and
do not automatically retry uncertain writes.

**Completion gate:** all applicable matrix cases are green, live evidence is
within approved scope, no critical safety defect is open, source/deployment
alignment is proven, and outstanding unsupported capabilities are listed as
such.  “All future use cases work” is not a valid completion claim.

## Inputs owned by the parallel planning work

- `CALENDAR-MATRIX.md` is complete and supplies the canonical calendar
  phrase/date/context/provider-outcome rows.  Its P0 confirms the Telegram
  repro misses both agenda recognition and read admission and requires the
  exact phrase, wrong-model-route, and web/Telegram parity cases.  Adopt its
  typed semantic agenda-read decision and deterministic high-confidence
  fallback; preserve its explicit read/availability/write/negative exclusions.
- `ARCHITECTURE-RESEARCH.md` supplies evidence-backed frontier architecture
  practices.  It confirms that Oron's typed `TurnDispatch`, validated workflow
  contracts, stable step idempotency, lineage and exact approval/reconciliation
  are the durable core: do not migrate frameworks.  Stage a code-owned
  `IntegrationOperation` registry shared by direct routes and DAG workflows,
  bounded retry/idempotency/receipt contracts, explicit combination graph,
  provenance/context partitions, read-only constrained research subtasks and
  field-level form drafts behind Batch 1 repair—not as a prerequisite rewrite.
- `INTEGRATION-MATRIX.md` and `COMBINED-MATRIX.md` are complete. They confirm
  real source reads (Gmail/Drive/Notion/GitHub/Calendar), reviewed writes
  (Gmail, Calendar, Tasks, Notion append), local vault import/app-owned export,
  approved WhatsApp/Telegram Business replies, public/citation-backed research,
  the new bounded browser-fill gap, and no external research-agent provider.
  Their matrix rows are the Batch 2/3 checklist; disabled or unsupported
  capabilities remain explicitly unsupported.

## Concrete Devin Ultra Cloud handoff (do not send until verified)

The coordinator has verified in the signed-in Devin UI that **Ultra / Devin
Cloud / Cloud** with the Oron repository is selected.  Do not silently change
that model or environment.  Give Devin the current workspace state and this
staged brief, not credentials or live account data.

**Handoff prompt outline:**

1. Use the prepared isolated snapshot
   `/Users/bedelau/Desktop/Oron-integration-reliability-20261024` on branch
   `codex/integration-reliability-20261024`; never operate in the shared
   checkout. Preserve existing edits/untracked files and report the baseline
   before changing anything. Do not reset/rebase, change credentials, perform
   live provider writes, merge to main or publish a Site. You may commit and
   push the isolated handoff branch with a complete evidence report.
2. Read `AGENTS.md`, this plan, `CALENDAR-MATRIX.md` and
   `ARCHITECTURE-RESEARCH.md`.  Start with Batch 1.  Repair the deterministic
   route for the reported schedule phrasing using a structured, corpus-backed
   solution; do not solve it with a single example-only phrase.
3. First resolve the seven recorded baseline failures without weakening their
   assertions.  Then add/extend focused hermetic tests that prove parser, typed
   route precedence over a wrong model label, real turn path and Telegram
   activation, including positive/negative/context/error cases.  Run the
   focused test commands and report exact commands/results, changed files,
   known gaps and any pre-existing failures.
   Calendar work is expected in `calendar-agenda-intent.ts`,
   `calendar-agenda.ts`, `calendar-task.ts`, `agent.ts`, the shared date/time
   helper and calendar/Telegram tests; add bounded 31-day interval handling
   rather than a phrase-only patch.  Research-subtask work belongs in
   `workflow-contracts.ts`, `workflow-planner.ts`, `workflow-runner.ts` and
   their workflow tests. Browser-fill work belongs in the new extension and
   adapter/contract surfaces named above—never as a fake route in `forms.ts`.
4. After the coordinator verifies a batch gate, proceed autonomously to the
   next batch; do not wait for additional human approval between batches. Work
   one provider lane at a time where files overlap, then run the combined
   matrix. Keep external mutations draft/approval/readback/reconcile gated;
   use fixtures rather than real credentials. Implement the bounded
   `research.subtask` and the browser companion/owned fixture as specified.
5. Before handoff, provide matrix-to-test mapping, branch commit/push,
   diff-safety review, exact commands/results, evidence assets, and a
   source/deploy alignment checklist. Main merge, Site publication, real-site
   fill smoke and any non-fixture write remain outside this handoff.

The coordinator independently reviews route traces and test output at each
gate but does not introduce a new human approval pause between batches.

## Operational stop and escalation rules

- At the start and end of each batch, inspect the available usage budget.  If
  remaining usage is **8% or less**, stop launching new work, terminate or
  drain active nonessential processes/agents safely, preserve logs and the
  current matrix status, and return a concise handoff rather than starting the
  next batch.
- Stop immediately on credential exposure, wrong-owner data, unapproved
  mutation, duplicate mutation/delivery, approval binding bypass, source/deploy
  mismatch, or a destructive operation outside the manifest.  Preserve
  evidence, disable the affected route if authorized, and request direction.
- Escalate only for a real-site fill request, a production deployment/merge,
  credentials or a non-fixture external write. The owned fixture fill and its
  separately authorized test-only submit require no further product decision.
