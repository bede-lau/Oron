# Contributing to Oron

Oron is a private, single-owner assistant. This guide lets any coding environment work on it from a plain clone of `bede-lau/Oron`, without the original Codex chat, saved Sites source credentials, the `~/Desktop/Oron` checkout, or production connector access.

Nothing here grants production access. The owner identity is the only production access, and that does not change.

## 1. GitHub access

The repository is private. Use one of these, per coding environment:

1. **Connect the owner's existing GitHub account (`bede-lau`) through that environment's normal GitHub authorization** (its GitHub app or OAuth flow), limited to the `Oron` repository where the environment allows it.
2. **Clone with that environment's own scoped Git credentials**, for example a fine-grained personal access token restricted to `bede-lau/Oron` with Contents and Pull requests read/write, or a repository deploy key.

Do not copy a token, SSH key, or credential helper from another machine or session. Each environment holds its own credential, so each can be revoked alone.

Collaborator invitations are not needed for this model. If another person ever contributes, invite them as a repository collaborator with the least role that works; that role still gives no Sites, Cloudflare, Google, Notion, Telegram, or OpenAI access.

```sh
git clone https://github.com/bede-lau/Oron
cd Oron
git switch -c <your-branch> origin/main
```

Work in the outer repository only. The nested Sites source checkout described in [AGENTS.md](AGENTS.md) exists only in the owner's Desktop copy; a GitHub clone has no Sites remote and needs none.

## 2. Local checks (same as CI)

Requirements: Git and Node.js 24. Node 24 is the verified contributor version: CI and the clean-clone checks use it. `site/package.json` allows `>=22.13.0`, but the backend suite is not verified on Node 22. No credentials, `.dev.vars`, or environment variables are needed.

```sh
cd site
npm run install:ci        # locked install through the repo wrapper
npx tsc --noEmit
npm run lint
npm run test:backend
npm run test:evaluations  # fixtures with intercepted provider calls
npm run build

cd ../scheduler-service && npm test
cd ../telegram-relay && node --test tests/*.test.mjs
```

[.github/workflows/ci.yml](.github/workflows/ci.yml) runs exactly these commands on every pull request, on Linux, with a read-only token, no secrets, and no GitHub environment. It never deploys. Keep it that way: do not add `pull_request_target`, secrets, environments, live provider calls, failure allowlists, or `continue-on-error`.

Tests that depend on the date pin their own clock with `t.mock.timers.enable({apis:['Date'],now:...})` inside the test. Do not add a global fake clock.

Live benchmarks stay off unless you set `ORON_LIVE_BENCH=1` together with your own `OPENAI_API_KEY`. Never set these in CI. `ORON_LIVE_FORM_TEST` belongs to the browser e2e file, which CI does not run.

## 3. Local startup and credential-free smoke

The local preview uses the Sites development sign-in mock and a local Miniflare D1 and R2 under `site/.wrangler/`. It holds only synthetic data and proves nothing about production identity or private services.

```sh
cd site
npm run build   # writes dist/server/wrangler.json, used below

# Create the local tables (the hosted platform applies drizzle/ itself; local preview does not)
for f in drizzle/*.sql; do
  npx wrangler d1 execute DB --local --config dist/server/wrangler.json \
    --persist-to .wrangler/state --file "$f"
done

# Ignored by Git. Synthetic local values only. Never overwrites an existing .dev.vars.
if [ -e .dev.vars ]; then
  echo ".dev.vars exists, left untouched. It must define SITE_OWNER_PRIVATE=true and TOKEN_ENCRYPTION_KEY."
else
  printf 'SITE_OWNER_PRIVATE=true\nTOKEN_ENCRYPTION_KEY=%s\n' \
    "$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")" > .dev.vars
fi

npm run dev -- --port 3311
```

In a second shell:

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3311/api/health        # 401 without sign-in
curl -s -L -c /tmp/oron.jar -b /tmp/oron.jar -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3311/   # 200 through the mock sign-in
curl -s -b /tmp/oron.jar -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3311/api/health              # 200
curl -s -b /tmp/oron.jar -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3311/api/state               # 200
```

Without `OPENAI_API_KEY` the app starts and serves these routes, but chat turns fail by design. Delete `site/.wrangler/` to reset local data.

## 4. Synthetic integration smoke

Gmail, Drive, Calendar, Notion, and Telegram behaviour is covered by `npm run test:backend` with an in-memory database and intercepted `fetch`. No account, token, or network access is involved. Useful entry points in `site/tests/`:

| Integration | Examples |
| --- | --- |
| Gmail | `gmail-history.test.ts`, `gmail-html.test.ts`, `proactive-email.test.ts` |
| Drive | `drive-source-read.test.ts`, `live-drive.test.ts` |
| Calendar | `calendar-agenda.test.ts`, `calendar-booking.test.ts`, `calendar-update.test.ts` |
| Notion | `live-notion.test.ts`, `notion-page-reference.test.ts`, `notion-page-section.test.ts` |
| Telegram | `telegram-webhook.test.ts`, `telegram-long-reply.test.ts`, `inbox-telegram.test.ts`, plus `telegram-relay/tests/` |

("live" in a file name refers to the live-read code path; those tests use fixtures.) Run one file with:

```sh
cd site
node --experimental-loader ./tests/node-loader.mjs --test tests/telegram-webhook.test.ts
```

Use only invented names, addresses, and messages in fixtures, logs, screenshots, and pull requests.

## 5. Private staging (opt-in, per owner)

Live tests are optional and never run against production. Whoever wants them provisions their own staging, under a separate or test account, with nothing shared with the owner's Site:

- A separate private Site with its own D1 database and R2 bucket. The app binds them as `DB` and `BUCKET` (`site/.openai/hosting.json`). The `project_id` in that file is the production Site: never publish to it from staging work, and do not commit a changed value.
- Separate integrations: a test Google account and its own OAuth client, a test Notion workspace with its own internal connection, a separate Telegram bot and chat, and a separate OpenAI key with its own spend limit.
- Separate values for every secret. Never reuse a production value.

Variable names, from `OronEnv` in [site/lib/oron/store.ts](site/lib/oron/store.ts) and the [README](README.md#runtime-variable-names):

| Purpose | Names |
| --- | --- |
| Required for a working assistant | `OPENAI_API_KEY`, `TOKEN_ENCRYPTION_KEY` (base64 AES key), `SITE_OWNER_PRIVATE=true`, `SITE_ORIGIN` |
| Google (Gmail, Drive, Calendar) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, or saved in Oron Settings |
| Notion | Internal connection token, saved in Oron Settings (no environment variable) |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_URL`, `TELEGRAM_WEBHOOK_SECRET` |
| Automation and scheduler routes | `AUTOMATION_SECRET`, `SERVICE_TICKS_ENABLED`, `SCHEDULER_SECRET` |
| Scheduler process (`scheduler-service/`) | `ENABLED`, `ORON_SITE_URL`, `ORON_SCHEDULER_SECRET`, `ORON_SITE_ACCESS_TOKEN` |
| Telegram relay (`telegram-relay/`) | `TELEGRAM_RELAY_SECRET`, `ORON_SERVICE_ACCESS` |
| Optional model routing | `OPENAI_MODEL_FAST`, `OPENAI_MODEL_DEFAULT`, `OPENAI_MODEL_REASONING`, `OPENAI_REASONING_ENABLED`, `OPENAI_MAX_OUTPUT_COST_USD`, `OPENAI_OUTPUT_RATES_JSON`, `GENERATION_FALLBACK_*` |

Keep values in the ignored `site/.dev.vars` or in the staging Site's private settings. On staging, follow the verification steps in [CONNECTION_SETUP.md](CONNECTION_SETUP.md) with test accounts and synthetic content.

## 6. Release snapshots and `main`

`main` is not necessarily what is deployed. Before starting work, choose the base on purpose and say which one you used in the pull request.

| Ref | What it is |
| --- | --- |
| `main` | GitHub integration branch. Contributor pull requests and CI target it. |
| `codex/oron-v<N>-…` | Snapshot of the source for a deployed Site version, pushed by the owner. |

Check drift before you start, because it changes:

```sh
git fetch origin
git log --oneline origin/main..origin/<snapshot-branch>   # what that release has that main lacks
git log --oneline origin/<snapshot-branch>..origin/main   # what main has that the release lacks
```

Recorded state on 24 November 2026:

- `main` is `2feed2bcef3ce36d07648b410490ca4419b93945`. It contains the v228 snapshot `codex/oron-v228-routing-base` (`e1a37237b8c717cbf8b12339b150610669a70cbc`, Sites source commit `092286a9072a4a5a4ad8347d80478c468cdfbab8`), so the earlier drift between `main` (`66c64a30`) and v228 is closed.
- The deployed Site is v229, built from Sites source commit `bdcc955fd6648f71f9fe07a673d6f25f3f4fde2b`. Sites source commits live in the owner's Sites remote and are not GitHub commits, so a GitHub clone cannot confirm that `main` matches v229. Only the owner can confirm it, or push a `codex/oron-v229-…` snapshot.

- A fix for behaviour seen in production should be checked against the matching snapshot branch, not only `main`.
- Do not merge, rebase, or force-push snapshot branches; they are records.
- If `main` and the latest snapshot differ, report the drift in your pull request instead of resolving it yourself.

## 7. Production release handoff

Contributors stop at a reviewed pull request with green CI. They do not deploy, and a coding environment never needs production credentials to finish its work.

1. **Contributor:** open a pull request against `main` stating the base ref, the checks run, and any staging evidence (synthetic content only).
2. **Owner:** review and merge on GitHub.
3. **Owner, from the owner's own checkout and identity** (see [AGENTS.md](AGENTS.md)): bring the merged `site/` source into the Sites source checkout, run the checks in section 2, push it to the Sites source remote, publish that exact commit, and confirm the deployment and the live Site.
4. **Owner:** make sure GitHub `main` holds the same `site/` source as the published version, or push a `codex/oron-v<N>-…` snapshot, and record the Site version and source commit so the next contributor can select it.

Handoff passes a commit, never authority: no production secret, Site role, database export, connector session, or owner sign-in is shared with a contributor or a coding environment. If a release needs something only the owner has, the contributor reports it as a prerequisite and stops.
