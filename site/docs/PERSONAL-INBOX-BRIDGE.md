# Personal WhatsApp inbox bridge

The personal WhatsApp bridge is an optional Node.js companion. It links one WhatsApp account as a linked device using the community Baileys library, then forwards new private text and small image messages to Oron's service inbox. This is an unofficial personal-account integration; WhatsApp does not provide this API as its supported Business Platform. Use a dedicated account if that distinction matters to you. This bridge does not send replies automatically unless Oron has placed a delivery in its authenticated outbox.

The bridge resolves the current WhatsApp Web revision from WhatsApp before opening the socket; a stale bundled revision can show a QR but fail to finish linking. Failed version resolution retries with bounded backoff. One lifecycle owns the reconnect timer and outbox polling, preventing overlapping polls and clearing both on shutdown. Numeric close codes are logged without provider error bodies.

The bridge stays stopped until `--run` is explicitly used. `--check` checks the HTTPS service origin, token availability, and local data directory without loading Baileys, opening a WhatsApp connection, or reading contacts.

## Install and check

Use Node.js 22.13 or newer. Install the bridge's pinned optional dependencies separately from the site:

```sh
npm --prefix scripts/personal-inbox-bridge ci
```

Set `ORON_SITE_ORIGIN` to the assigned `https://<site>.chatgpt.site` origin. Set `ORON_SERVICE_TOKEN` in the process environment, or run the command in a terminal and enter it at the hidden prompt. Do not put the token in a command argument. The token is sent only in the `OAI-Sites-Authorization: Bearer …` header to the configured origin; requests reject redirects.

```sh
ORON_SITE_ORIGIN=https://your-site.chatgpt.site node scripts/personal-inbox-bridge/bridge.mjs --check
ORON_SITE_ORIGIN=https://your-site.chatgpt.site node scripts/personal-inbox-bridge/bridge.mjs --run
```

Scan the displayed QR code using WhatsApp's Linked devices screen. To stop, press Ctrl-C. The local state defaults to `~/.oron/personal-inbox-whatsapp`; set `ORON_WA_DATA_DIR` to choose another private directory. The bridge creates private `0700` data, auth, and spool directories and `0600` session, auth, and spool files, refuses symlinks in the local state path, and permits only one process per spool. Back up or remove this directory only while the bridge is stopped. Removing `auth` requires linking again.

## Message and delivery behavior

Only realtime `messages.upsert` events of type `notify` are handled. The bridge ignores history/append events, groups, status, broadcasts, newsletters, self messages, and messages with no supported text or image content. It unwraps common ephemeral/view-once containers, forwards text, extended text, and image captions up to 12,000 JavaScript characters, and downloads only JPEG, PNG, or WebP image attachments up to 4 MiB. Longer text is recorded in a local metadata-only quarantine with its length and message ID, without truncation, and processing continues with the next message. Image bytes are retained in the local retry spool until the service confirms durable receipt. Edits and deletes invalidate the associated draft; any outgoing message from the linked account invalidates that chat's pending draft.

Inbound events and draft invalidations are atomically spooled before forwarding, and stay on disk until the service accepts them. The bridge serializes message handling, invalidation flushes, and outbox work, so queued invalidations are sent before the next approved delivery. Outbound queue entries are checked against the connected account and a private `@s.whatsapp.net` or `@lid` destination, including the account's canonical and linked-device identities. A durable `inflight` receipt is written before WhatsApp is called. If the process restarts with an inflight receipt, it acknowledges the result as `unknown` and never resends it. Successful sends and unknown outcomes remain in the spool until the server's acknowledgement succeeds, so acknowledgement requests can retry safely. A successful provider send keeps its `sent` status and provider message ID while an acknowledgement is retried.

The service contract is `POST /api/service/inbox/{connect,events,outbox,ack,invalidate}` on the configured origin. An event with an image is sent as `POST /api/service/inbox/image-event` (multipart: `event` JSON without the image data, and `image` as raw bytes), which keeps a 4 MiB image under a 4.5 MB host request cap; if the server does not have that route, the bridge sends the same event to `events` as JSON. For a host without the Sites edge, set `ORON_INBOX_INGRESS_SECRET` (32 characters or more) in the bridge's environment: the bridge then signs every request (`Authorization: Oron-Inbox-HMAC-v1`, timestamp and nonce), accepts any credential-free HTTPS `ORON_SITE_ORIGIN`, does not ask for or send `ORON_SERVICE_TOKEN`, and uses an answer only when its `X-Oron-Inbox-Receipt` verifies. Without that variable nothing changes. A private `session.json` stores one installation UUID and the first linked account ID. Connect sends `{ provider: "whatsapp", accountId, sessionId }` and expects `{ account: { id, generation } }`; an account mismatch requires a new local data directory, and a server conflict requires an explicit owner disconnect. The bridge includes that generation on every event, invalidation, outbox poll, and acknowledgement. It retains the original account ID and generation in each outbound receipt so restart recovery acknowledges the same attempt. Old queued events without a generation receive the current generation only when their account matches the account already bound to the unchanged local installation. A stale generation response stops delivery.

Events use the private inbound schema including `chatId`, `senderId`, `messageId`, Unix-millisecond `receivedAt`, `chatType: "private"`, `incoming: true`, and `isBot: false`; optional image fields contain an allowlisted MIME type and base64 data. Outbox polling includes `{ provider, accountId, generation }` and expects `{ delivery: null | { id, token, provider, accountId, chatId, messageId, text } }`. Acknowledgements include the delivery id, opaque token, provider, account ID, generation, and `sent`, `failed`, or `unknown` status. Permanent event 4xx responses are quarantined locally and later events continue. Transient service errors stop outbox work until retry succeeds. Every Site request has a 45-second deadline; an interrupted request preserves its durable event or receipt for a later pump. Invalidation 4xx responses remain queued and fail closed so no approved reply can be sent before the draft invalidation succeeds.

No live login or real-account connection is part of installation or tests. The root service must provision the scoped service token and implement the endpoint contract before the bridge can forward messages.


Set `ORON_WA_RECEIVE_ONLY=1` (exactly `1`; any other value keeps the default) to run the bridge in receive-only mode, for example during verification. It still forwards incoming events and settles delivery acknowledgements already recorded in the outbound WAL, but never claims new work from `/outbox`. Unset the variable and restart the bridge to resume outbound delivery.

## Unattended macOS operation

The optional `keychain-runner.mjs` reads the existing Generic Password named **Oron personal inbox service**, account **whatsapp-bridge**, and starts the bridge once. The credential stays in memory and the child environment; it is never embedded in its command line or LaunchAgent plist. See [the runner contract](../scripts/personal-inbox-bridge/README-keychain-runner.md). A LaunchAgent can supply only `ORON_SITE_ORIGIN`, use absolute Node and runner paths, and restart unsuccessful exits. Keep session data and logs private.

For a fresh account, complete QR linking before installing the unattended job. Use the same local session directory when moving from interactive pairing to the runner; an already linked account reconnects without another QR. A logged-out or revoked account needs explicit relinking. Service 401/403 responses fail closed; refresh the existing credential in Keychain through the authorized Site setup if needed.
