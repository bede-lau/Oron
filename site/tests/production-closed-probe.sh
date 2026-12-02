cd /home/ubuntu/repos/Oron-production/site
run(){ label=$1; shift
 env -i PATH="$PATH" HOME="$HOME" NODE_ENV=production ORON_HOST=vercel PORT=4391 "$@" ./node_modules/.bin/next start -p 4391 >/tmp/prod-probe-$label.log 2>&1 & pid=$!
 for i in $(seq 1 40); do curl -s -o /dev/null http://127.0.0.1:4391/host-auth/signin && break; sleep 0.5; done
 echo "== $label"
 for r in "GET /" "GET /host-auth/signin" "GET /host-auth/callback?code=x&state=y" "GET /account-link/begin" "GET /api/service/status" "POST /api/service/tick" "POST /mcp" "POST /api/scheduler/tick" "POST /api/scheduler/student-topic-watches" "POST /api/telegram/webhook" "GET /api/state"; do set -- $r
  code=$(curl -s -o /tmp/prod-body -w '%{http_code}' -X $1 -H 'content-type: application/json' -H 'authorization: Bearer synthetic-legacy-automation-0123456789abcdef' -H 'x-telegram-bot-api-secret-token: synthetic-telegram-secret' --data-binary "$([ $1 = POST ] && echo '{}')" "http://127.0.0.1:4391$2"); echo "$1 $2 -> $code $(head -c 90 /tmp/prod-body | tr '\n' ' ')"; done
 kill $pid; wait $pid 2>/dev/null; echo "synthetic values in the server log: $(grep -c "synthetic-" /tmp/prod-probe-$label.log)"
}
LEGACY="SITE_OWNER_PRIVATE=1 SERVICE_TICKS_ENABLED=1 AUTOMATION_SECRET=synthetic-legacy-automation-0123456789abcdef SCHEDULER_SECRET=synthetic-sites-scheduler-key-0123456789abcdef TELEGRAM_WEBHOOK_SECRET=synthetic-telegram-secret ORON_HOST_AUTH=oidc ORON_PERSISTENCE=hosted-synthetic ORON_CUTOVER_FENCE=synthetic"
run unset $LEGACY
run mode-only $LEGACY ORON_HOST_MODE=production VERCEL_ENV=production
run preview-env $LEGACY ORON_HOST_MODE=production VERCEL_ENV=preview ORON_PRODUCTION_STAGE=active ORON_PRODUCTION_HOST=oron.production.test VERCEL_PROJECT_PRODUCTION_URL=oron.production.test ORON_PRODUCTION_OWNER=vercel-preview-synthetic:owner
run invalid-stores $LEGACY ORON_HOST_MODE=production VERCEL_ENV=production ORON_PRODUCTION_STAGE=active ORON_PRODUCTION_HOST=oron.production.test VERCEL_PROJECT_PRODUCTION_URL=oron.production.test ORON_PRODUCTION_OWNER=vercel-preview-synthetic:owner ORON_PERSISTENCE_DATABASE_URL=file:/tmp/x.db ORON_VERCEL_SCHEDULER_RECEIVER_SECRET=synthetic-vercel-receiver-key-0123456789abcdef
