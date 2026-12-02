# Advisory audit of `social-reader-vercel` dependencies

Source: `npm audit --json` against the npm registry advisory database, run 2026-12-02 on the committed `package-lock.json`. The two advisories named in review are marked.

## Before: `next` 16.3.4 (published 2026-08-31)

| Advisory | Severity | Affected range | Title |
| --- | --- | --- | --- |
| GHSA-2464-fhr4-w9xw (named in review) | critical | `>=16.0.0 <=16.4.0` | Next.js: Unauthenticated Remote Code Execution in Image Optimization API when SVG files are used |
| GHSA-673q-mjm6-r5xr | critical | `>=16.0.0 <=16.4.0` | Next.js: Unauthenticated Remote Code Execution in `use cache` functions returning typed arrays |
| GHSA-vcvr-r3jv-pc5j (named in review) | critical | `>=16.2.0 <16.3.6` | Next.js: Remote Code Execution in next/og ImageResponse |
| GHSA-cjq9-62q9-8jv4 | high | `>=16.0.0 <16.3.8` | Next.js has Server-Side Request Forgery in Image Optimization |
| GHSA-p3m5-59mp-jv5r | high | `>=16.0.0 <=16.4.0` | Next.js: Denial of Service in App Router using Server Actions |
| GHSA-3w37-wq28-93x7 | moderate | `>=16.3.0 <16.3.8` | Next.js: Pending `use cache` fill can leak Draft Mode content into regular responses and persisted pages |
| GHSA-4jqv-mc3x-m676 | moderate | `>=16.0.0 <16.3.8` | Next.js has cache poisoning of SSG and ISR pages in self-hosted applications |
| GHSA-7qx7-33qx-rqx2 | moderate | `>=16.0.0 <=16.4.4` | Next.js: SVG rejection bypass in the image optimization |
| GHSA-f3mh-rxg3-f5g2 | moderate | `>=16.0.0 <=16.4.4` | Next.js: HttpOnly cookie exposure through internal response header on Next.js Edge runtime routes |
| GHSA-f87g-xv8r-7p7x | moderate | `>=16.0.0 <16.3.8` | Next.js has information disclosure in App Router metadata image routes via dynamicParams bypass |
| GHSA-h694-7cp9-m8p3 | moderate | `>=16.3.0 <16.3.8` | next.js cache leak across root param values in nested 'use cache' functions |
| GHSA-mcj8-r9mp-w47p | moderate | `>=16.0.0 <16.3.8` | Next.js has cache poisoning in SSG/ISR rendering that leads to cross-user content substitution and persistent denial of service |
| GHSA-mfr8-8qww-v76h | moderate | `>=16.3.0 <=16.4.4` | Next.js: Information disclosure across root params when a 'use cache' function is called through unstable_cache() |
| GHSA-pc58-hwjq-p385 | moderate | `>=16.0.0 <=16.4.4` | Next.js: Cross-client response injection and disclosure in self-hosted Next.js applications forwarding fetched responses |
| GHSA-rhh4-g77r-r9qj | moderate | `>=16.0.0 <=16.4.4` | Next.js: Cross-user cache disclosure and poisoning in Next.js use cache with binary arguments |
| GHSA-vc7v-qv4w-wrv8 | moderate | `>=16.2.0 <=16.4.4` | Next.js: Cache leak across root param values in nested 'use cache' functions via delayed inner stream metadata |
| GHSA-39w2-rjm5-chcv | low | `>=16.0.0 <16.3.8` | Next.js has information disclosure in development server's Model Context Protocol endpoint |

17 advisories for `next`, none for any other package. The highest upper bound among them is `<=16.4.4`, so 16.4.5 is the first release outside every range.

## After: `next` 16.4.6

- `npm view next dist-tags`: `latest` is 16.4.6, published 2026-11-09. 16.4.5 was published 2026-11-03. Newer versions exist only as `rc`, `preview` and `canary` of 16.5.0.
- Locked: `next` 16.4.6, integrity `sha512-QZJiYhaZLJMo2KpkQGQIwvmd79WVsAWeYIU554a8d7zArS3si/IRy3lBNV/rtYhE70oLwdLYhPAXLPx8HwcwtA==` (equal to the registry's `dist.integrity`).
- `npm audit`: 0 vulnerabilities in 78 dependencies (info 0, low 0, moderate 0, high 0, critical 0).
- `npm audit signatures`: 20 packages have verified attestations; no invalid signature reported.
- The GitHub advisory API confirmed GHSA-vcvr-r3jv-pc5j (critical, `>= 16.2.0, < 16.3.6`, first patched 16.3.6) and then rate-limited the unauthenticated lookup of GHSA-2464-fhr4-w9xw, whose range above is npm's copy of the same record.

## Reachability in this app

- GHSA-vcvr-r3jv-pc5j (`next/og` ImageResponse): the app does not import `next/og`. Not reachable by source inspection; not tested against 16.3.4.
- GHSA-2464-fhr4-w9xw (image optimization): the app uses no images, but a compiled Next app serves `/_next/image` by default. I observed this on the 16.4.6 build before the rewrite below: the endpoint answered 400 and 404 to malformed requests without authentication. The same default applies to 16.3.4, which I did not probe, so the affected code path should be treated as having been reachable. Exploitability was not tested.
- Server Actions and `use cache` (several other advisories): the app defines none; `POST /` with a `Next-Action` header reached the framework and answered 400 (16.4.6, before the rewrite).
- Now, besides the patched version, `next.config.mjs` rewrites every path except `/healthz` and `/v1/read` to a handler that answers 404 before any file or framework route. The compiled test checks `/_next/image` (three forms), `/_next/static`, `/favicon.ico`, `/` and a `Next-Action` POST all answer 404. Middleware was tried first and rejected: with it the server reads the whole request body before the handler, which removes the 8 second upload limit.

## Not covered

- Advisories published after this run. Rerun `npm audit` at build time.
- `site/` on this branch still declares `next` 16.3.4 (from `acbb17b`); it is outside this change.
