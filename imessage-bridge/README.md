# Oron iMessage bridge

Separate Node service (Node 20+) that holds the Photon Spectrum managed-cloud iMessage SDK and relays one-to-one text
between an authorized sender and the Oron Site. The Site (a Cloudflare Worker) never imports the SDK. The bridge never
uses `@spectrum-ts/imessage-local` or a Messages database.

Status: development trial. Never connected to Photon; see `docs/photon-imessage-2026-11-17/REPORT.md`.

## Configuration (environment only, never committed)

| Variable | Meaning |
|---|---|
| `SPECTRUM_PROJECT_ID`, `SPECTRUM_PROJECT_SECRET` | Photon project credentials |
| `IMESSAGE_LINE_E164` | The verified iMessage line; DMs on any other line are dropped |
| `IMESSAGE_ALLOWED_SENDERS` | Comma-separated E.164 allowlist (max 20) |
| `IMESSAGE_BRIDGE_SECRET` | 32+ characters, shared with the Site |
| `ORON_BASE_URL` | Site origin; https, or http on localhost |

The Site needs `IMESSAGE_BRIDGE_SECRET` and `IMESSAGE_PROJECT_ID` (equal to `SPECTRUM_PROJECT_ID`). Without both, every
`/api/imessage/*` request is refused. A sender must also be bound to an owner on the Site.

## Run

```
npm ci
npm test
npm start
```

Logs contain event names and reason codes only: no message text, numbers or credentials.
