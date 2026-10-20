# Personal reply drafts QA — 20 October 2026

The feature was rebased onto canonical Oron source `f1a02256c0bf318fc39820d25665ccfd1e8999aa` (live version 92), preserving the concise voice and Telegram completed-action behavior.

## Automated verification

- Combined backend: **908/908** passed.
- Inbox workflow plus companion suites: **97/97** passed (overlaps backend coverage).
- TypeScript: passed.
- Scoped ESLint: passed across the 23 changed TypeScript, TSX and JavaScript modules/tests.
- Production packaging passed; the final source is packaged again before publication. Whole-repository lint has unrelated existing errors and is not represented as a clean result.

Coverage includes owner and private-chat isolation, group/self/history rejection, input/media bounds, replay dedupe, source/privacy/session revocation, evidence hashes, fresh calendar checks, exact revisions, edit/reject/approve, CAS races, uncertain sends, durable acknowledgement recovery, retention/image cleanup and bridge invalidations. The final companion check adds a 45-second Site request deadline, abort propagation and durable retry without a repeated provider send. The real bridge/API/store/Telegram-review path is covered with provider mocks.

Devin Cloud Ultra supplied the macOS Keychain runner on isolated GitHub commit `aa260f61a23a49f1f02a5b25ec0493ceef254b53`; its eight injected-process tests passed independently. No Cursor was used.

## UI rounds

A dedicated designer corrected nested card padding, setup/status hierarchy and the global sticky-action overlap. Reply actions now use scoped static rows with consistent gaps. Root CUA checks exercised actual Settings plus synthetic populated cards: edit disables approval, save restores approval, approve displays queued status, missing input blocks approval, unknown delivery offers no resend, stale approval reports an error without success, and failed initial load exposes retry with disabled controls.

Desktop and 375px mobile checks passed: no horizontal overflow, wrapped actions, readable account/status rows, and four successfully loaded synthetic images. Shared button focus and coarse-pointer hit areas remain. Screenshots and detailed command output are retained in the canonical root's ignored `outputs/personal-inbox-release-2026-10-20/` evidence folder.

The final presentation pass keeps a contact heading, a bounded incoming-message preview, the exact suggested reply and an optional short question. It removes raw chat identifiers and revision/approval boilerplate. Tests verify friendly phone/LID fallbacks, maximum-length reply preservation and question-only cards without an approval button. Generation defaults to one or two short sentences. A live image-retention defect was fixed and checked again in CUA: active image=1, rejected image=0, retention-expired image=0.

## Live boundary

The first live WhatsApp pairing attempt failed with the bundled Web revision. The bridge now resolves the current revision from WhatsApp with bounded retries and safe diagnostics. A subsequent real QR scan connected successfully; authentication remains in a private local session directory and the existing service credential is held in macOS Keychain.

Live deployment, Business Bot permission, bridge-to-service and provider ingress/send verification results are recorded separately in the canonical root release report. Offline tests and successful QR pairing alone do not prove all provider paths or general model accuracy.
