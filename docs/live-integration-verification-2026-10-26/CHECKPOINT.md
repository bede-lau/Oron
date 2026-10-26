# Checkpoint, live integration verification

Updated: 26 October 2026, 20:41 UTC. Weekly Cursor usage is 51%. Handoff required. Codex takes over.

## Where to resume

- Workspace: `/Users/bedelau/Desktop/Oron`
- Branch: `codex/live-integration-verification-20261026`
- Outer HEAD: `67aad964fcc954ff6037aae9abbc4accf5841ff4`. Ledger and the Google card fix are uncommitted.
- Site HEAD: `bb0428d91d67ba323f23e6b8ba1f4a08fbab1dc9`. Uncommitted saved-versus-live fix. Not published.
- Stashes: outer 2, site 2. Do not drop them.
- Ledger: `docs/live-integration-verification-2026-10-26/LEDGER.md`

## Proven after the write grant

- `#sources` reloaded at 59 connected and 59 available. The four Google cards stayed Ready. They were not revoked, and this batch did not get a new sync time.
- Calendar create, chat readback, update, and second readback for `ORON LIVE E2E 2026-10-26 w7k2`. It now shows Tue 27 Oct, 10:50–11:05 pm.
- Self-email with that subject, verified in Gmail. Google Task with that title, due 27 Oct 2026, verified in Google Tasks.
- Older Action review rows were not opened.
- Notion append `ORON LIVE E2E 2026-10-26 n4p8` on page `3feee538-94e2-81dc-a83b-d9c339ce9fbe`. Action id `f0150382-b4ae-4e53-94bc-7cec7794a320`. Queue succeeded 8:26 PM. Receipt: "Note appended to the selected Notion page and verified."
- Exact new paragraph: `oron-action-f9dfe7fc-cb3a-4cca-98a0-8bb0ee4c1763` then `ORON LIVE E2E 2026-10-26 n4p8`. The Notion block id is not shown on the drafts receipt.

## Handoff

Weekly Plan & Usage read 51% used at 20:41 UTC. Stop further Cursor work. The deployment archive was not built.

Gates already run on the Google-state fix:

- `npm run test:backend`: 1512 pass, 0 fail, exit 0. This run was before the one-line type annotation below.
- `npm run lint`: 0 errors, 27 pre-existing warnings, exit 0.
- `npx tsc --noEmit`: failed once because `delete next.googleLive` in `googleCallback` was not on the inferred settings object. Annotated that object as `Data`. Re-run exit 0.
- `npm run build` and `package-site.mjs`: not started.

## Still open

- The labelled event, task, and email are still there. Oron has no reviewed delete. Do not remove anything that is not the `w7k2` marker.
- The calendar-update queue row reads Succeeded at 8:15 PM. Do not run it again.
- Root removes only the two new Notion lines above, with the existing `update_content` path. Do not delete the page. Chat title search stayed ambiguous and did not select this child page. The write path did. Sharing was not changed.
- Oron's own tools `oron_check_connections`, `oron_import_source`, and `oron_status` are not in this session's tool list.
- Drive chat at 20:22 returned no count. Gmail chat at 20:23 said a live search returned 5 matching messages from a limited set, with no source chip. Google card fix is local only. Browser companion unpaired. Scheduler sign-in gate unchanged. Contacts unsupported.

## Marker and cleanup

`k4m8` is Telegram only. `r8n4` is chat only. `w7k2` created one calendar event, one self-email, and one task. None of those three has been removed. `n4p8` is the two-line paragraph on the child page above. Root removes only that paragraph. The page stays.

Dirty, uncommitted, not published:

- Outer branch `codex/live-integration-verification-20261026`. Nested `site/` is `main`.
- `.gitignore` ignores `.live-probe/`.
- New `site/lib/oron/google-connection.ts`.
- Modified: `site/lib/oron/google.ts`, `integrations.ts`, `workspace.ts`, `site/tests/integrations.test.ts`, `site/app/api/[...path]/route.ts`, `oron-agents-page.tsx`, `oron-app.tsx`, `oron-connections.tsx`, `oron-settings-page.tsx`, `oron-shared.tsx`, `oron-sources-page.tsx`.
- New docs: `docs/live-integration-verification-2026-10-26/`.
- Stashes: outer 2, site 2. Do not drop them.

Pending provider artifacts:

- Calendar event `ORON LIVE E2E 2026-10-26 w7k2`, Tue 27 Oct, 10:50–11:05 pm Europe/London. Event id `a38a170601556e88941c140e012dd21f57d58e9068`. Create and update receipts verified. No reviewed delete.
- Self-email with that subject, verified in Gmail at 8:18 PM. Leave it unless the subject is exactly this marker.
- Google Task, same title, due 27 Oct 2026, list `@default`. Receipt verified at 8:20 PM. No reviewed delete.
- Notion paragraph on page `3feee538-94e2-81dc-a83b-d9c339ce9fbe`, action `f0150382-b4ae-4e53-94bc-7cec7794a320`. Exact text: `oron-action-f9dfe7fc-cb3a-4cca-98a0-8bb0ee4c1763` then `ORON LIVE E2E 2026-10-26 n4p8`. Receipt verified at 8:26 PM. Block id was not shown. Root deletes only those two lines with `update_content`. Do not delete the page.
