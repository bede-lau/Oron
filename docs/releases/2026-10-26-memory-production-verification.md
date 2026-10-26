# Oron memory release — production verification

Oron is deployed privately as **Site v140** at https://oron-assistant-260929.bedelau59.chatgpt.site. Native deployment succeeded on 2026-10-26 at22:46:25UTC. Source commit: `a9d84ab480453e091335f4634088c42c27ed6147`; source tree: `4cd977223aeea41601c1367508127baa8200f81e`. The GitHub release branch contains an identical site/ tree.

## Integrated and live checks

| Check | Result |
|---|---|
| Full integrated backend suite |1,574/1,574|
| Evaluation suite |39/39|
| TypeScript / production build |Pass|
| Lint |0 errors; one pre-existing anonymous worker default-export warning when forcing normally ignored build sources into lint|
| Authenticated UI and saved-memory/evidence screen |Pass|
| Initial arithmetic, same-chat recall, saved preference, learned fact with citation |4/4 on v138|
| Fresh saved-memory recall and arithmetic after final reload |2/2 on v140|
| Previously failing static chunks plus current app/index chunks |4/4 HTTP200 with JavaScript content type on v140|
| Read-only GitHub, Notion, Google and Telegram connection checks |All connected|
| Source/archive credential-literal scan |0 matches|

No provider write, calendar/email send, approval, destructive forget, source refresh, secret change or access-policy change was performed. Owner-only audience, no external visitors and environment revision7 are preserved. Model smoke requests were ordinary read-only tasks; no synthetic owner fact was planted.

## Asset failure found and fixed

Production smoke checks found immutable JavaScript returning404 despite being present in the archive. A static-chunk404 was also in pre-release logs. A named ASSETS binding and a narrow GET/HEAD /_next/static/ worker-forwarding path fixed all four checked URLs. The original failed probes are preserved separately. The first diagnostic incorrectly omitted the Bearer prefix on the service header and returned401; those requests are not counted as asset tests. Correctly authenticated diagnostics then reproduced404 and passed after the fix.

## Concurrent release and provenance

The tested candidate was first integrated onto v137 and deployed as v138 (`4cba1d9d88370a587a428ce303dec68dda9de55e`). Another release then published v139 (`1476e5c8402b1291687f9550a0d9a650968de71a`) with failover and scheduler fixes while retaining memory changes. The asset fix was rebased onto that source, rebuilt and checked again, then published as v140. No forced source push or overwrite was used. Rollback target is v139, which retains the memory and intervening fixes.

## Evidence limits and remaining observations

The original 19-scenario memory benchmark (15/38→38/38) remains evidence for its frozen v129-based candidate; it is not a new performance estimate for the merged runtime. Production smoke is functional verification, not a broad efficacy benchmark or a destructive forgetting test. Recent post-v140 logs contain no5xx or static-asset errors in the observed window. Existing /signin-with-chatgpt404s remain in background logs and were already present before release; the existing signed-in owner session works. A fresh sign-in flow and scheduler delivery were not exercised.

A separate agent reviewed14 memory/routing projects and benchmarks with primary papers and official documentation. Its research report proposes three isolated pilots: provenance-filtered hybrid retrieval, read-only temporal evidence links and offline-calibrated routing. No research proposal or dependency was activated in production.
