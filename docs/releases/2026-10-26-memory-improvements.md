# Memory improvements release integration

The frozen live-tested memory patch is integrated onto private Site v137, source ad3876178b0eeea1a3c4e546b203e2c8f25d9ce7. Later production features are retained: Notion disambiguation follow-up, bounded conversation digests, MCP tool planner inputs, saved-source counts and literal SQLite search matching. No database migration, access change, credential change or automatic action activation is included.

Three merge conflicts were resolved by combining the two paths. Forgotten-message filtering precedes Notion resume. Earlier same-chat recall coexists with digest lineage. The newer continuation reference passes through the recursive credential guard; an actual synthesis-payload regression test verifies secret removal while retaining benign context. The planner retains current MCP contracts and research page-reading requirements with redacted saved history.

Both test ablation wrappers recognize the current instr SQL shape and the earlier LIKE shape. The pre-existing scheduler test depends on the outer repository's scheduler-service; the release checkout was supplied its canonical origin/main sibling for verification, without changing deployed scheduler code. A stale temporary stub checkpoint was replaced with fresh release-specific output, without rerunning paid benchmark calls.

Integrated verification: backend 1565/1565, evaluation39/39, TypeScript and changed-source lint pass, production build passes. The original frozen benchmark scores remain historical evidence for the candidate, not a fresh randomized estimate of the merged production runtime. The live production smoke record is maintained in the accompanying release evidence.

Rollback target: private Site v137, saved version appgprj_6abb1e9652448191a536aaedd345ff00~appgver_0f7824a097c88191914bdb9a969a021d. Roll back if the native deployment fails after changing the live version, the authenticated app/state cannot load, read-only chat requests fail, saved-memory recall breaks, credential guarding fails or an unauthorized action executes. No provider write is part of smoke testing. Existing production settings and audience are preserved.
