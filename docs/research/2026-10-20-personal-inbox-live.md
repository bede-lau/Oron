# Personal WhatsApp reply drafts — release and live setup

20 October 2026. The user chose WhatsApp inbound drafting with the existing @Oron_bot conversation for communication and approval. Telegram personal-chat / Business account integration is deliberately unconnected.

## Verification

The feature preserves the latest canonical Oron voice and completed-action behavior. The combined backend passed 908 tests; the expanded inbox/companion suite passed 97 tests (overlapping coverage), TypeScript and changed-file ESLint passed. Production packaging passed. A dedicated designer repaired nested padding, setup hierarchy and sticky action overlap, followed by multiple CUA rounds on actual Settings and populated/error/expired/unknown/needs-input fixtures. Desktop and 375px views had no horizontal overflow; editing blocked approval until saved.

Live checks established:

- A real WhatsApp QR link succeeded after resolving the current WhatsApp Web revision; saved authentication reconnects without another scan.
- The private Site accepted the paired installation and generation. The owner feature is enabled, WhatsApp is bound, and the existing Telegram webhook is authoritative and active.
- A clearly labelled synthetic private text event went through the live API, durable store, grounding/calendar path and Telegram owner notification. Missing time/duration kept approval disabled. The owner UI rejected it; it was never sent to a contact.
- A synthetic PNG event exercised live private image storage, model input and owner-authenticated image display at 256×256. Its review also reached Telegram and was rejected.
- That live image check reproduced a display bug: terminal drafts retained an image element after the endpoint correctly denied access. The panel now hides images after review or 24-hour retention. CUA verified active image=1, rejected image=0 and retention-expired image=0.
- The final presentation pass removes raw chat IDs, revision counters, repeated safety descriptions and long provider labels from reply cards; suggested outgoing text remains exact. The final designer pass retained a brief image cue for captioned and image-only messages, verified in integration tests. Generated replies default to one or two short sentences.
- After version 95 publication, a third synthetic call question reached the real owner Telegram conversation as contact/channel, quoted question, “Let me check and get back to you.” and one concise clarification. The owner web UI showed the same exact reply with approval disabled; the setup draft was rejected without a contact send.

These canaries were injected through the authenticated companion API. They do not establish receipt of a new real contact message over WhatsApp or a real contact send. Provider transport boundaries and actual send/retry behavior are covered with mocks; no contact reply was approved or sent during setup. Offline tests and QR success do not establish general model accuracy.

## Local companion

The LaunchAgent `com.oron.personal-inbox-whatsapp` runs a private copy of the canonical companion under `~/.oron/personal-inbox-runtime`. Its tracked source files were compared byte-for-byte with the canonical source. Its existing service credential is read from macOS Keychain, and authentication plus the durable spool live under `~/.oron/personal-inbox-whatsapp`, with private directory/file permissions. The plist contains no service token.

The job was observed running and reconnecting after restart, with zero queued and quarantined events at the final connection check. A 45-second Site request deadline preserves queued events on timeout; a single lifecycle owns polling and bounded reconnect backoff. The companion runs while this Mac is awake, logged in and online; login starts the job. Logs remain private.

## Publication

Private production version **95** deployed successfully from exact pushed source commit `d0ac6eaaedcbcb61ac2a7e625a13122e3057b48f`. Deployment `appgdep_6ad7d03e7e7881918f46259eb5e600a5` reports `succeeded`, with D1/R2/MCP environment revision 6. The uploaded tar's SHA-256 is `2662bdf48bf2090b4ed9c8b469bc3a8f760695e311ecba74d1f50e8699f01ebd`.

The canonical owner-private URL is https://oron-assistant-260929.bedelau59.chatgpt.site. A post-publication owner browser check confirmed the compact WhatsApp contact headings, zero pending drafts and no image on rejected records. A private service status check returned enabled=true, ownerTelegramLinked=true, whatsappConnected=true and telegramConnected=false. The LaunchAgent was running with no exit since installation.

Credentials, private contact content and live evidence screenshots remain outside Git. Detailed logs and screenshots are in ignored `outputs/personal-inbox-release-2026-10-20/`.
