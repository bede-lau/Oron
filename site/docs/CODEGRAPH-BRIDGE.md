# CodeGraph companion

Oron can answer an explicitly requested code question using a local CodeGraph index. The private Site cannot read a local disk, so a companion process must run on the machine containing the repository. The companion is read-only and uses one repository selected at startup; a chat request cannot choose another path or run an arbitrary command.

1. Install CodeGraph and run `codegraph init` in the repository to connect. Use an existing index when one is already present.
2. Confirm the Site has its private service access configured, including `SITE_OWNER_PRIVATE=true` and `SERVICE_TICKS_ENABLED=true`. Obtain its private Sites service token through the supported Sites access workflow.
3. From the app checkout, start the companion in a terminal:

   ```sh
   ORON_SITE_ORIGIN=https://your-private-site.chatgpt.site \
   ORON_CODEGRAPH_PROJECT=/absolute/path/to/indexed/repository \
   node scripts/codegraph-bridge.mjs
   ```

   Enter the Site service token at the hidden prompt. The optional `ORON_SERVICE_TOKEN` environment variable supports noninteractive startup; do not put tokens in source files or command arguments. Stop the companion with Ctrl-C.

4. In Oron chat, ask a question beginning with `/codegraph`, for example `/codegraph where is the request router?`. Clear any selected source filter first. The companion must be running when the request arrives.

Each request is bounded and expires after 25 seconds. Oron tells you when the companion is unavailable. CodeGraph returns a bounded excerpt with paths and line numbers; Oron treats it as untrusted evidence and uses its existing OpenAI connection to compose the answer. The selected code excerpts therefore leave the local machine for the private Site and the configured model provider. The temporary queue entry is deleted after retrieval or timeout. Results can be incomplete or truncated; use the repository for definitive source review.
