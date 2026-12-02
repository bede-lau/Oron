# Offline core candidate: integration of runtime/persistence/freeze with OIDC/link

Status: **in progress.** Branch `codex/oron-vercel-integration` from main ad50ae0 (app tree 2ca205d, checked equal). Fixture environments and a synthetic issuer only. Nothing deployed.

## Checkpoints

- 1: branch created at ad50ae0. Merged b966ac3 (conflicts in `docs/architecture.md`, `decisions.md`, `design.md`: both sides appended; kept both; removed the stray `||||||| 79b8346` line b966ac3 carries in each). Merged 5c74b10 cleanly. e1bc6e3 (attachments) not merged. No conflict marker left; `git diff --check ad50ae0 HEAD` clean.
- 2: source edits, unverified: `lib/host/host-local.ts` (host-local key prefixes) used by `persistence/rehearsal.ts` export filter; `app/host-auth` and `app/account-link` routes wrapped in `fencedApi`; `oidc-composition.ts` stores through `hostDatabase(base.env.DB)`. Next: `npm ci`, tsc, then tests.
