# Progress (d1 diagnostic)

- Branch cut from main 61259c2b as codex/d1-diagnostic-1794143500; Node v24.22.2; design written in PLAN.md before code.
- Added site/lib/oron/d1-diagnostic.ts: stripSql/familyOf (literal-free shapes, FNV-1a key, bounded SQL cache), in-memory totals (64 families, overflow counter), wrapStatement (bind/run/all/first/raw pass-through, meta from run/all, metaless for first/raw), wrapD1 proxy overriding only prepare and batch; snapshot/reset exports. Not yet wired into db().
- store.ts: db() returns wrapD1(env.DB) only when D1_QUERY_DIAGNOSTIC==='on' (cached per binding), otherwise env.DB unchanged; OronEnv gains D1_QUERY_DIAGNOSTIC.
- PLAN.md revised after review: allowlisted opaque identifiers (hash key + verb/table/kind enumerations, no shape text), explicit unmeasured gaps (metaless first/raw, other consumers, isolate scope), retrieval via owner GET (this isolate) plus a numeric per-tick console line (zero D1 load); persistence to D1 rejected.
