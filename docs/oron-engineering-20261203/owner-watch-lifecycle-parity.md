# Owner watch lifecycle parity

Mastodon and Bluesky share the guarded owner watch loop. Both retain their individual source identity evidence, timing floors, post hashes, edited-post history, notification bodies and error wording. Publisher and Search reuse only receipt recording and dispatch handling with the same existing state transitions. The owner registry remains separate from the student consent and delivery flow.

The candidate removes 25 nonblank first-party source lines and 9,086 bytes in the two touched production files. The tracked differential reads the two original production modules from pinned Git revision `c4df9609`. It fixes time and provider payloads, then runs the old and current implementations under the same local SQLite and fake transports. All 54 comparisons matched return values, exact persisted watch/source/receipt rows, provider request bodies, send order, and Telegram text. All 80 native focused watch fixtures passed. Strict TypeScript and whitespace checks passed.

The fixture covers healthy and empty observation windows, older stored baselines, edited content, quiet/manual modes, rate limits, source changes during a read, delivery refusal and loss of acknowledgement.

```sh
cd site
node --experimental-loader ./tests/node-loader.mjs --test tests/owner-watch-lifecycle-differential.mjs
```
