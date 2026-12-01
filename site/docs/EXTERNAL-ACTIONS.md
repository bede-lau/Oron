# Reviewed external actions

Oron supports one plain-text Gmail send to one recipient, one timed Google Calendar event without guests or reminders, and a text paragraph appended to an existing shared Notion page. It does not send attachments, invite guests, overwrite Notion content, or change database properties.

## Owner workflow

Ask in chat to prepare an action, or open Drafts → Action review. Save the complete payload, verify the destination, inspect the connected Google account or exact Notion page title/ID, and approve. Approval lasts ten minutes. A separate Send email / Create event / Add to Notion button consumes that authorization once. Revising a draft invalidates its destination check and approval. Conversational confirmation, model output, retrieved documents, Telegram and service automation cannot approve or execute an action.

Google requires a new consent granting `gmail.send` and `calendar.events` in addition to existing read scopes. The app records returned granted scopes and a fresh connection identity. Notion needs the page shared with the saved integration and insert-content capability. Token presence alone does not establish write access; provider errors remain explicit.

## Integrity and receipts

Owner-only JSON routes inherit the app's sign-in, pinned-owner, Origin and cross-site checks. Approval binds the canonical stored payload, revision, destination and connection. D1 compare-and-swap checks source access/revisions/expiry and memory/wiki revisions when approval is saved and consumed. Provider credentials are derived from the matching settings snapshot. No client-supplied payload is accepted at execution.

Authorization is committed before the single mutation attempt. Calendar uses a deterministic provider event ID; Gmail binds its returned provider message ID to the receipt (a custom RFC Message-ID may be replaced by Gmail); Notion includes a visible Oron execution marker with the paragraph. The adapters re-read the actual provider result and verify its contents before reporting success. Provider requests use fixed HTTPS hosts, manual redirects, timeouts, bounded response bodies, and safe errors.

A timeout, worker interruption, 5xx or unverifiable read-back leaves an executing/unknown action. Check status performs read-only reconciliation. Gmail retains a returned message ID even when read-back is uncertain. If the response ID was completely lost, the owner can supply an existing Gmail message ID for read-only reconciliation; the message must have the SENT label, match the exact sender/recipient/subject/body and fall within five minutes of execution. Legacy unknown records conservatively infer a short execution window from their last attempt timestamp. There is no automatic resend, retry or approval reuse, and an unknown outcome must not be treated as failure or success. Notion reconciliation is bounded to 1,000 top-level blocks; beyond that it reports pending rather than resending. A successful read-back receipt means the provider object exists with the reviewed contents, not that an email recipient opened it.

## API

`GET /api/actions` returns owner actions and scope capabilities. `POST /api/actions` saves a draft. `PATCH /api/actions/:id` with revision/payload revises draft or approved content. `POST /:id/inspect`, `/approve`, and `/execute` require the current revision; `/reconcile` only reads provider state. `DELETE /:id` cancels an unattempted action and retains its history. No action endpoint is exposed to the MCP/service automation gateway.

Provider references: [Gmail send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send), [Calendar insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert), [Notion append](https://developers.notion.com/reference/patch-block-children).

## Cancellation of an existing Calendar event

Request `Cancel Calendar event “Dinner” on 2026-12-15` in the private web or Telegram chat. Add the start time if more than one event matches. This finds one event organized by the primary Google Calendar. It supports timed and all-day events with no guests, outside recurring series.

Use **Approve cancellation** on the exact saved review to remove the event. **Discard draft** in the web chat, or `Cancel the “Dinner” Calendar draft` in Telegram, closes the review. Oron checks the connected account and event revision before sending one conditional cancellation. If the result is unclear, **Check status** reads the exact event again. Only a matching Google Calendar cancellation record verifies the result.
