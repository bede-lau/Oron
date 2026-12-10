# Retired invitation booking implementation

The owner chat route already uses the Calendar evidence preflight and reviewed action store. A positive result can confirm a matching Calendar event or prepare one draft. The signed owner must inspect and approve the draft before execution, and Oron reports a successful change only after provider readback. The Telegram webhook shares the current assistant and action boundaries.

The legacy email invitation provider and Sheffield-specific workflow had no caller outside each other and their two dedicated test suites. The Site package is private and has no module export map. The catch-all API handler, Telegram dispatch, reviewed workflow registry, and production Worker bundle had no registration or references for either module. The retirement removes **756 nonblank production lines and 65,421 bytes**. It removes no stored record type or migration.

## Observable behavior

The active `calendar-evidence-preflight.test.ts` checks the authenticated chat handler with a MIME attachment, an existing event, a newer pending notice in both provider row orders, a cancelled invitation, and an unavailable Gmail response. The acceptance case uses the real request ID replay, inspection, approval and execution handlers. No provider write occurs before approval, and exactly one write is independently verified after it. The pinned and reduced implementations matched on 10 HTTP exchanges and 31 intercepted provider requests, including response bodies, status, headers, request order and provider payloads. The comparison normalizes diagnostic timings, generated UUIDs and the salted connection witness. The test separately asserts the witness stays coherent across the action transitions.

`providers.test.ts` retains the independent Gmail transport assertions for oversized threads and deep calendar MIME attachments. Each runs at two sizes. The active Calendar evidence tests continue to cover pending registration, ambiguous and existing invites, all-day preservation, wrong-account races and deterministic duplicate protection.

## Pinned replay

The prototype's Decisions and Agents session protocol and batch receipt rules were internal to those two test suites. Reproduce all 43 cases from the pinned revision, without storing a second copy of the retired source or installing split packages. In a repository checkout with the ordinary Site dependencies installed, run:

```sh
repo_root="$(git rev-parse --show-toplevel)"
archive_dir="$(mktemp -d)"
git archive c78e6eb8510d24287a2c69d86664b7290f204e14 site | tar -xf - -C "$archive_dir"
ln -s "$repo_root/site/node_modules" "$archive_dir/site/node_modules"
cd "$archive_dir/site"
env -u OPENAI_API_KEY node --experimental-loader ./tests/node-loader.mjs --test tests/email-invitation-provider.test.ts tests/sheffield-event-workflow.test.ts
```

| Pinned source | Git blob |
| --- | --- |
| `site/lib/oron/email-invitation-provider.ts` | `1d57a69322c937aec156f0143f64751ad938e5d8` |
| `site/lib/oron/sheffield-event-workflow.ts` | `b491b6f841abf2d2df3217286995239100eb11f9` |
| `site/tests/email-invitation-provider.test.ts` | `95c252016f37303646d1f0d09d3d3880552ea445` |
| `site/tests/sheffield-event-workflow.test.ts` | `cca209fae5a8fcbfa8332e097d27b422ee6b5868` |

For the current implementation, run from `site`:

```sh
env -u OPENAI_API_KEY node --experimental-loader ./tests/node-loader.mjs --test tests/calendar-evidence.test.ts tests/calendar-evidence-preflight.test.ts tests/calendar-existing.test.ts tests/calendar-booking.test.ts tests/gmail-history.test.ts tests/providers.test.ts
```

Set `ORON_INVITATION_ROUTE_TRACE=1` and pass `--test-name-pattern 'the signed owner invitation route'` when collecting the normalized route trace. The legacy and current tests use simulated providers and did not deploy.
