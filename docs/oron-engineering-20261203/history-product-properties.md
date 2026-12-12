# Historical product properties

The [product regression suite](../../site/tests/historical-product-properties.test.ts) enumerates 111 synthetic cases across five independent fixes. The check-in cases use the workspace and Telegram handlers backed by SQLite and simulated transport. The voice cases inspect the outbound multipart body using a local fetch stub. The other cases call the production reply or parser code directly.

## Historical replay

Each property returned exit 1 at its first parent and exit 0 at the exact fixing commit. All five failures were behavior assertions. Replays used Node 24.21.0 and the historical test loaders in disposable Git archives.

| Fix and first parent | Generated properties | First failure on the parent |
| --- | --- | --- |
| `f746ff4d` / `360b60c1` | Six simulated replies exercise daily and weekly check-ins one millisecond before, exactly at, and one millisecond after the next scheduled slot. An older receipt stops authorizing a check-in at the boundary, even while it remains the latest delivery on file. Rejected replies preserve the current goal version and check-in state. | A daily receipt submitted at the exact expiry still returned `Your check-in was recorded.` |
| `4cb0487f` / `a15ca18f` | Eighteen replies cross six phrases for prices or hours and three photo caveats. Price and time facts stay visible while the independent generic-image sentence is removed. | `Set menu £19.75` disappeared when the same clause mentioned a missing verified photo. |
| `a8116289` / `1fde53c2` | Thirty-six cases vary venue name, branch, provider field, word order and capitalization. The requested branch matches when the owner repeats it in the venue name, and each case rejects a sibling branch and an unrelated venue. | The provider rejected the exact Grey Wren Harbour Row listing when the owner supplied Grey Wren Harbour Row and a separate Harbour Row area. |
| `3edb96ab` / `5c446e12` | Eighteen explicit public research requests vary wording, topic and source domain. Six matched retail requests still identify both stores. | A mountain-height comparison treated `science.example.org` as a merchant. |
| `a49a289b` / `7bee729a` | Twenty-four accepted MIME cases vary container and MIME presentation, preserving the extension, base type and bytes at the multipart boundary. Three unsupported types are rejected before transport. | An `audio/mpeg` upload used `voice.audio` in place of `voice.mp3`. |

## Current verification

All five new properties passed in the isolated checkout based on `9d2b9189`. The product group passed 143 tests and the dining group passed 32. A combined rerun from a disposable archive of the exact `9d2b9189` runtime produced 175 passes, zero failures and two environment-gated skips for real m4a and ogg transcription. ESLint passed for the new test file.

Run both verification groups from `site/`.

```sh
node --experimental-loader ./tests/node-loader.mjs --test \
  tests/historical-product-properties.test.ts \
  tests/student-study-delivery.test.ts tests/telegram-rich-replies.test.ts \
  tests/pr25-live-followup.test.ts tests/shopping.test.ts tests/voice-input.test.ts

node --experimental-loader ./tests/node-loader.mjs --test \
  tests/dining.test.ts tests/telegram-dining.test.ts
```

For each historical replay, unpack `git archive <revision>` into a disposable directory. Copy the product property test into the archive’s `site/tests/` and link the installed `site/node_modules` into the archive’s `site/`. From the archived `site/`, run only the product property file under the historical test loader and pass the relevant `--test-name-pattern`. The prefixes in table order are `Recurring check-in receipts`, `Pricing and hours`, `A named dining branch`, `Explicit public research`, and `Voice MIME variants`.
