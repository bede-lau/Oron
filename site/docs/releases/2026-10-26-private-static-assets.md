# Private dispatch static-asset compatibility

Production smoke checks found packaged immutable JavaScript returning 404 through the private Site dispatch path. The pre-release log also contains a static-chunk 404, so this is not counted as a memory-quality regression. Application/API smoke checks already pass.

The build now declares a named ASSETS binding, and the worker explicitly forwards GET/HEAD requests under /_next/static/ to that binding before application routing. It preserves the original request and the asset response (conditional requests, ranges, cache headers, status and HEAD behavior). Missing bindings fall through. API, source, identity and webhook routes retain existing handlers; writes never enter the asset binding. The Sites owner-private boundary remains unchanged. No user data, migrations, runtime credentials or memory code change.

Four focused tests cover request/response identity, conditional/range headers, HEAD/404 behavior, non-asset paths, normalized traversal, write methods and unavailable bindings. TypeScript, lint, production build and the full backend suite are rechecked. Live asset results and final version provenance are recorded in the accompanying release smoke evidence. This is a narrow compatibility fix; a successful native deployment alone is not treated as proof that the asset path works.
