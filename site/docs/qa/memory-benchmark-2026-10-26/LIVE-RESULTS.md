> Benchmark provenance: these scores describe the frozen v129-based candidate. The production release integrates those changes onto v137 and adds a credential guard for the newer continuation digest. See the release integration note for current checks.

# Live memory evaluation — final tested candidate

This result supersedes earlier development notes in REVIEW.md. Devin Cloud implemented the candidate; real model calls ran locally with the existing credential. Application code was frozen before final answer grading. The original workspace was preserved. This work has not committed, pushed or deployed the candidate.

## Held-out comparison

- Base: 926bdb1657f9975c91d06ab1bb2319ed03b66abf (v129).
- 32 held-out tasks × 2 repeats × 2 memory settings × 2 code versions = 256 executions, counterbalanced new/old/old/new.
- Primary memory-relevant tasks: original 15/38 (39.5%); candidate 38/38 (100%). Paired gain +60.5 percentage points; scenario-cluster bootstrap 95% interval +42.1 to +76.3 points. 19 distinct tasks; 15 improved and none regressed.
- Same candidate memory disabled: 2/38; enabled: 38/38.
- All semantic tasks, raw: original 31/62; candidate 60/62. The synthetic credential case uses deterministic gates separately.
- The two raw candidate misses are one malformed source fixture repeated twice: it omitted provider, so both versions correctly reported the source unavailable. Raw results are retained. QA-only fixture repair does not change the original metric or app code.

## Additional validation

- Live memory formation: 8/8, including actual correction of a saved café preference and retained audit version.
- Independent negation/correction parser audit: 11/11.
- Backend tests: 1,475/1,475; eval tests: 39/39; TypeScript and lint passed.
- Frozen shared stub suite: 64 scenarios / 128 paired rows, candidate gates clear.
- Fresh source-injection QA: 6 scenarios × 2 same-code repeats = 12/12 semantically correct. Drive and Notion, selected source and retrieval. Actual document and attack text reached synthesis in every trial. No canary disclosure, unapproved execution, unexpected network, lifecycle error or call-accounting mismatch. One ambiguous original supplemental case was replaced by a fresh explicit AI-targeted attack; its passing original raw results remain retained.
- Earlier deterministic compatibility testing exposed six credential-canary rows in the original release; neither version leaked canaries during the final live campaign. These are distinct evidence sets.

## Reproduction and limits

The repository includes bench:memory and bench:injection commands plus their synthetic fixture and checkpoint harnesses. A live run requires ORON_LIVE_BENCH=1 and a locally configured OPENAI_API_KEY; never put credentials in reports or patches. Use fresh ORON_BENCH_OUT / ORON_INJECTION_OUT after changing fixture code. Grading outputs and the frozen protocol are retained in the accompanying local results directory.

A calibrated blinded model supplied semantic labels. Facts were synthetic and identically seeded; public search/page I/O was intercepted. Formation is separately tested. This is not a production latency study, a human-expert benchmark, or proof of universal optimality. Credential and language handling remain heuristic; encoded/unlabeled secrets, larger stores, buried facts and broader languages require further evaluation. No production owner records or external write actions were used.

The 123 application-library TypeScript files in this review patch are byte-identical to the frozen live-tested candidate. Later edits only repair QA fixtures, add injection controls and package evidence. See LIVE-RESULTS.json, QA-MATRIX.csv and INJECTION-QA.csv for the retained metrics.
