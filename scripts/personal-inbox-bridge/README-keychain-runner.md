# Keychain runner for the WhatsApp bridge (macOS, unattended)

`keychain-runner.mjs` starts `bridge.mjs --run` with the Site service bearer taken from an
existing macOS Keychain Generic Password, so the token never appears in argv, a plist, a file
or a log.

- Keychain item: service `Oron personal inbox service`, account `whatsapp-bridge`
  (constants `KEYCHAIN_SERVICE` / `KEYCHAIN_ACCOUNT`). The operator provisions it with
  `security add-generic-password` using hidden stdin; this runner never creates or rotates it.
- Required environment: `ORON_SITE_ORIGIN` = `https://<name>.chatgpt.site` (no port, credentials,
  path, query or fragment). The retrieved token is exported to the child only as `ORON_SERVICE_TOKEN`.
- Fails closed (exit 78) on non-macOS, a missing/locked Keychain, or an empty/multi-line item.
  It never reads `.dev.vars` or any fallback token.
- SIGTERM/SIGINT are forwarded to the bridge; the runner exits with the bridge's exit code and
  does not restart it (the LaunchAgent owns retries).

LaunchAgent `ProgramArguments`: `[<node>, <abs path>/keychain-runner.mjs]` with
`EnvironmentVariables.ORON_SITE_ORIGIN` only. Tests: `node --test site/tests/personal-inbox-keychain.test.mjs`.
