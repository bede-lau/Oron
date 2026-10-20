# Personal reply drafts

This feature is implemented in the local application source. It is disabled by default. It has not been published or connected to a live personal account as part of development.

New private WhatsApp and Telegram messages can produce a reply draft using Oron's current authorized sources and memories. Text, captions, and JPEG/PNG/WebP images up to 4 MiB are supported. Groups, channels, broadcasts, status updates, self messages, bot messages identified by the provider, and WhatsApp history synchronization are excluded. Unsupported media is not interpreted as if it had been read.

The linked owner receives the proposed reply in Telegram. **Edit reply** asks for the full replacement text and creates a new review revision. **Reject** sends nothing. **Approve & send** authorizes only the stored text, original conversation, account generation and revision. An ordinary “yes” never sends a contact reply. The same review and recovery controls are available under Settings → Personal reply drafts.

## Activate after source integration and publication

1. Integrate these changes with the current canonical Oron checkout before publishing. This workspace has a separate unfinished memory branch, and the Desktop checkout has newer calendar changes. Do not publish this older source tree over those changes. Follow the existing private Sites build/publication workflow and retain owner-only access.
2. Confirm the existing owner Telegram pairing and bot transport work. A public relay/webhook gives immediate Telegram intake; the existing service poller is a fallback whose latency depends on its trigger. This feature does not create a scheduler or public ingress.
3. In BotFather, enable the bot's Business/Secretary capability. Connect that bot to the owner's Telegram account in the Business chatbot settings, selecting only the intended personal conversations and granting reply permission. Only a Business connection matching the already-paired owner can be admitted. The existing single bot consumer handles business updates as well as owner commands; do not add a competing poller for the same token. Re-register Oron's webhook once so its allowed updates include Business connection/message/edit/delete events.
4. Enable Personal reply drafts in Oron Settings. The account status must show a real connection; the toggle alone does not connect either provider.
5. For WhatsApp, follow [the companion setup](PERSONAL-INBOX-BRIDGE.md). The always-on Node companion needs private Sites service access, a private local session directory, and QR pairing from WhatsApp Linked devices. It makes outbound HTTPS requests to the existing private Site and does not expose a public local port. Its dependencies are installed separately from the web application.
6. Use a controlled personal conversation to verify receipt of a new text, an image, an edit, and a deletion. Review the exact Telegram recipient/text, edit a draft, reject one, and approve one. Confirm the provider receipt and original chat. This live pairing/smoke check remains a setup step, not a result established by offline tests.

WhatsApp's consumer inbox has no supported official personal-account API. The companion uses the unofficial Baileys linked-device protocol; protocol changes and account enforcement can interrupt it. Meta's official Business Platform is a different integration and does not expose an ordinary consumer inbox. See [WhatsApp terms](https://www.whatsapp.com/legal/terms-of-service?lang=en), [Baileys](https://github.com/WhiskeySockets/Baileys), and [Telegram Business bots](https://core.telegram.org/bots/features#business-bots).

## Grounding and privacy

Drafting has a dedicated, bounded, no-tools synthesis path. Contact text, images, previous contact bubbles, and saved documents are untrusted evidence. They never enter the owner command/action path or automatic memory learning. Missing or sensitive facts request owner input instead of inventing an answer. The complete replacement reply supplied by the owner is still shown for explicit approval.

Saved-source parents, document revisions, memories and learned-memory anchors are hashed from their exact stored records. All supplied evidence is guarded, even if the model omits its evidence ID. Approval and delivery compare the exact current records and connection identity, source eligibility, Forget tombstones and owner privacy revision inside guarded database writes. Earlier sent owner replies are included in same-contact context only while their original evidence remains valid. Contact bubbles cannot establish owner facts.

Availability checks use fresh bounded reads of primary and configured authorized calendars, up to six calendars. Exact, unambiguous intervals produce deterministic free/busy drafts. Ambiguous dates, clocks, durations and timezones request clarification. Partial/failed calendar reads never prove availability. Calendar-derived replies expire after two minutes and compare a fresh calendar fingerprint at both approval and delivery. Other drafts expire after ten minutes. Refreshing a draft creates a new revision and requires fresh approval; an attempted or uncertain send cannot be regenerated for replay. Owner-written replacement text is identified as owner input rather than a generated availability claim.

The owner review can show source citations; provider sends contain only the approved reply text. A requested public profile URL may appear in that text only when present in supporting evidence. Provider tokens are never supplied to the model or returned in drafts.

Images live in private R2 objects, not database JSON. A durable cleanup intent is created before storage. Images are deleted after terminal draft transitions or after 24 hours; failed deletion remains queued for maintenance. Staging intents have a short grace period so maintenance cannot delete an upload before its draft is saved. Source Forget/deletion can remove a draft while its cleanup intent remains available to remove the object. After seven days, maintenance redacts contact text, proposed reply, captions, image metadata and evidence copies. Routing IDs, replay fingerprints and delivery outcome metadata remain as audit/deduplication tombstones. Maintenance runs on service ticks, WhatsApp outbox polls, and manual queue checks; a stopped service cannot execute cleanup until it resumes.

## Reliability contract

- Each provider/account/chat/message identity has one durable event and a content fingerprint. Exact retries reuse it; changed content under the same identity conflicts. New incoming messages and edits/deletes/manual owner replies supersede pending drafts.
- Generation uses a bounded lease and a record compare-and-swap. Late workers cannot overwrite a newer message, revision, privacy change or rejection. There are at most three automatic generation attempts.
- WhatsApp connections bind a persistent installation UUID and a server generation. An owner disconnect revokes the installation, and replacing it requires a new session. Every event, invalidation, outbox poll and acknowledgement validates the current generation.
- Approved delivery is claimed once before the provider call. Concurrent workers, duplicate callbacks and restarted processes cannot claim it again. A provider timeout, interrupted send or missing receipt becomes **Delivery uncertain** and is never automatically resent.
- The companion writes an outbound WAL before the WhatsApp call. A confirmed send retains its provider message ID while acknowledgement retries; a restarted inflight entry is acknowledged as unknown without a second send.
- Inbound invalidations are durably forwarded before further companion sends. Oversized or permanently rejected events are quarantined without their content so one bad message cannot block later messages. Authentication, stale-session and failed-invalidation errors pause delivery.
- Queue workers select active work independently from the 100-row owner history view. Old pending work remains drainable when newer terminal records exist.

There is no claim of atomic transactions across a provider and D1. An uncertain outcome requires inspection of the original chat. A fresh read is a snapshot and cannot prevent the external calendar from changing after the final check.

## Verification and implementation map

Run `npm run test:inbox`, `npm run test:backend`, `npx tsc --noEmit`, the scoped lint check, and `npm run build`. Tests use SQLite as a D1 fixture, synthetic provider/model responses, an in-memory bucket, and temporary bridge spools. They do not read real chats or send real messages. The browser fixture renders the actual review component with synthetic API responses; it does not prove production identity or provider pairing. See [the completed verification record](PERSONAL-INBOX-QA-2026-10-20.md).

- `lib/oron/inbox.ts`: durable inbox/draft, source guards, review, outbox, retention and cleanup.
- `lib/oron/inbox-generation.ts`: source retrieval, image synthesis and calendar verification.
- `lib/oron/inbox-telegram.ts`: owner review callbacks, edits, Telegram Business intake and sends.
- `lib/oron/inbox-api.ts`: authenticated owner controls and private companion service operations.
- `scripts/personal-inbox-bridge/`: optional WhatsApp companion, persistent session, inbound spool and outbound WAL.
- `app/oron-inbox-panel.tsx`: owner setup status and reply review/recovery.

Design review used the project's OpenClaw/Hermes and Manja research: stable channel identities, admission before retrieval, untrusted evidence separation, durable confirmation state, and explicit uncertain delivery. Devin Cloud Ultra reviewed the existing `bede-lau/Oron` architecture through its signed-in UI; Codex and scoped subagents implemented and independently tested this local feature. Cursor was not used.


Private setup can inspect `POST /api/service/inbox/status` and enable with `POST /api/service/inbox/setup` (`{"enabled":true}`). Both run behind the existing owner-private Site service boundary. Status returns only account/link booleans, bot username/capability and exact-owner Business connection permissions; it excludes message bodies, source data and credentials. Setup requires the owner Telegram pairing and never creates a provider account connection. Register the expanded Business webhook types through the existing `/api/service/telegram-setup` operation.
