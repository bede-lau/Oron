# Next.js dependency gate (review branch)

Status: **review branch `codex/oron-next-patch`, from the integration candidate. Not deployed, not published to Sites, no setting or credential added.** This is a gate before any hosted promotion with production access.

## What changed

`site/package.json` and `site/package-lock.json` only. Both hosts build from this one package: the Sites Worker through Vinext (`npm run build`) and the Vercel host through native Next (`npm run build:vercel`).

| Package | Before | After | Why this exact version |
|---|---|---|---|
| `next` | 16.3.4 | 16.4.6 | See below |
| `eslint-config-next` | 16.3.4 | 16.4.6 | Kept equal to `next` |
| `sharp` (override under `miniflare`, which also fixes the copy `next` resolves) | 0.35.4 | 0.35.5 | First fixed version named by GHSA-2464-fhr4-w9xw; `next` 16.4.6 itself asks for `^0.35.5` |
| `vinext` | 1.0.0-beta.5 | unchanged | See below |

The lockfile diff is limited to `next`, its `@next/*` packages, `eslint-config-next` and `sharp` with its `@img/*` packages.

## Choice of Next version

Read from the GitHub advisory database on 2026-12-02 (`gh api advisories/<id>` and `advisories?ecosystem=npm&affects=next`).

| Advisory | Affected 16.x range | First patched |
|---|---|---|
| GHSA-vcvr-r3jv-pc5j (`next/og` ImageResponse, critical) | >= 16.2.0, < 16.3.6 | 16.3.6 |
| GHSA-2464-fhr4-w9xw (Image Optimization with SVG, critical) | >= 16.0.0, <= 16.4.0 | 16.4.1 (or `sharp` >= 0.35.5) |
| Other 16.x advisories published 2026-10-07 to 2026-10-22 | up to 16.4.0 | 16.3.8 or 16.4.1 |
| Seven advisories published 2026-11-16 to 2026-11-19 | up to 16.4.4 | 16.4.5 |

- The pinned 16.3.4 is inside the published range of both named advisories.
- The lowest version outside every published 16.x range is **16.4.5**. No advisory in that listing names 16.4.5 or 16.4.6.
- **16.4.6** is chosen: it is the current `latest` tag (published 2026-11-09), one patch above the minimum, and the 16.3 line has no release that clears the November advisories. The choice comes from the ranges above; that another package in this repository's ecosystem uses the same number was not an input.
- This is a version-range statement only. **No claim is made that any of these advisories is reachable in Oron.** No reachability analysis was done.

## Vinext

- Pinned `vinext` 1.0.0-beta.5 declares no `next` peer or dependency range; its README states it targets Next.js 16.x. There is therefore no published compatibility matrix to select from, and "supported" here means: inside the stated 16.x target, and the Sites build and the compiled Worker tests pass with the pair (evidence below).
- No GitHub advisory is published for `vinext`.
- npm `latest` for `vinext` is 1.4.7. Moving from the beta to 1.4.x is a separate change with its own risk for the live Sites host and is not part of this patch.

## Evidence

One sequential run on the patched tree (Node v24.23.0, in `site/`, fixtures only, no network beyond loopback after the install).

| Check | Result |
|---|---|
| `npm install` (lock regenerated) | `next` 16.4.6, `@next/swc-linux-x64-gnu` 16.4.6, `eslint-config-next` 16.4.6, `sharp` 0.35.5 (single copy), `vinext` 1.0.0-beta.5 |
| `npx tsc --noEmit -p .` | exit 0, before and after the builds |
| `npm run lint` | exit 0 |
| `npm run build` (Sites Worker, Vinext on Vite 8.0.13) | exit 0 |
| Five CI workerd files on the compiled Worker | 73 tests, 61 pass, 0 fail, 12 skipped |
| `npm run build:vercel` (reports Next.js 16.4.6, Turbopack) | exit 0 |
| `vercel-next-start`, `vercel-chat-uploads`, `vercel-webhooks`, `identity-link-built-hosts` e2e | 11 tests, 10 pass, 0 fail, 1 skipped |
| `ORON_HOST_AUTH=oidc npm run build:vercel` | exit 0 |
| Same four e2e files on the OIDC build | 11 tests, 10 pass, 0 fail, 1 skipped |
| The skipped case in both rows above (chat uploads in a real browser), rerun on the OIDC build with `ORON_PLAYWRIGHT_DIR` set | `tests/vercel-chat-uploads.e2e.mjs` 3 of 3 pass, 0 skipped. Not rerun on the plain build. |
| `tests/integration-compiled.e2e.ts` | 3 of 3 pass |
| `tests/oidc-browser.e2e.ts` + `tests/identity-link-browser.e2e.ts` | 9 of 9 pass |
| `tests/student-dining.browser.mjs`, `tests/student-monthly-budget.browser.mjs` (Playwright) | 1 of 1, 1 of 1 pass |
| `npm run test:backend` | 3819 tests, 3801 pass, 0 fail, 18 skipped (same counts as before the patch) |
| `npm run test:evaluations` | 39 of 39 pass |

Not run: the scheduler service tests, any hosted store, any real provider, any deployment. The production composition branch (`codex/oron-vercel-production`) was not rebuilt on this version.

## Not done, and what else pins Next

- `telegram-relay/package.json` also pins `next` 16.3.4, `vinext` 1.0.0-beta.5 and `sharp` 0.35.4. It is a separate deployable with its own lockfile and is unchanged here.
- No `next` dependency was found in `agent-runtime-service/` in this checkout, so its pin could not be compared.
- Publishing this to Sites or deploying it anywhere needs the owner's separate authorization.
