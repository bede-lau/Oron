# Historical regression properties

The [generated regression suite](../../site/tests/historical-regressions-properties.test.ts) covers five fixes from Git history and includes a companion check for valid D1 deadlines. It enumerates finite input sets and includes the relevant input in each assertion failure. All booking, venue, and Calendar data in the new suite are fixtures. Calendar execution and reconciliation call the production adapter with an in-memory provider response. The booking property exercises the attachment intent classifier directly, while the existing Telegram image suite exercises the webhook with simulated services.

## Before and after replay

Each matched property returned exit 1 with the assertion below at the first parent and exit 0 at the fixing commit. The replay used Node 24.21.0 and the historical revision’s test loader. The current test file was copied into each independent Git archive so neither runtime tree nor checkout was changed.

| Fix and first parent | Generated cases and pass criteria | First failure on the parent |
| --- | --- | --- |
| `262caa0e` / `c58ad3b5` | The diagnostic stays off for 336 impossible wall-clock hours and overflowing month dates across six Gregorian years and three offsets. The clock sits one millisecond before the invalid time would normalize into a valid instant. The companion check evaluates 648 valid deadlines at four distances from expiry. | `1900-01-31T24:00:00Z` enabled the diagnostic. |
| `6a2bdae3` / `0cd5c5ae` | The Calendar adapter preserves 16 approved location values across 47 provider readback fixtures. It omits the field only for the empty value. Matching readback permits a verified receipt and reconciliation. Missing or changed nonempty values leave the create outcome uncertain and reconciliation yields no receipt. Each case issues one write and two reads. | The provider payload omitted the approved location `blank`. |
| `af7ac49f` / `eb4d813f` | Each of 36 rich reply fixtures crosses a branch name, archived-page claim and image extension. The card heading carries the branch identity. The body drops replaced image markup and the verification claim while retaining the exact address and price. | The archived reply for the synthetic Grey Wren Harbour Row kept its verified store page claim. |
| `57604333` / `717f1716` | The same 36 replies keep the full branch name when there is no rich heading. | Grey Wren Harbour Row disappeared from the classic reply. |
| `0cb5febf` / `69f2a3a5` | The classifier keeps external booking intent in 144 compound booking requests across independent verbs, connectors, calendar instructions and destinations. Eleven controls cover provider-only requests, explicit calendar-only requests and conjunctions that join names. | `Book this class and create an event on my calendar` returned `calendar_copy` where `external_booking` was required. |

## Reproduce

The generated suite and the four existing targeted test files passed in the current worktree with 136 tests, zero failures and zero skips. Run the same check from `site/`.

```sh
node --experimental-loader ./tests/node-loader.mjs --test \
  tests/historical-regressions-properties.test.ts \
  tests/d1-diagnostic.test.ts \
  tests/pr25-live-followup.test.ts \
  tests/telegram-image-scheduling.test.ts \
  tests/telegram-rich-replies.test.ts
```

To replay one historical pair from the repository root, set `fix` and `pattern` to the corresponding fixing commit and property name, then run this for both `revision="$fix^"` and `revision="$fix"`.

```sh
scratch=$(mktemp -d)
git archive "$revision" site | tar -x -C "$scratch"
cp site/tests/historical-regressions-properties.test.ts "$scratch/site/tests/"
ln -s "$PWD/site/node_modules" "$scratch/site/node_modules"
(
  cd "$scratch/site" &&
  node --experimental-loader ./tests/node-loader.mjs --test \
    --test-name-pattern "$pattern" tests/historical-regressions-properties.test.ts
)
```

Historical replay used patterns `D1 diagnostic never enables`, `Calendar faithfully writes`, `Telegram rich venue heading`, `Telegram classic venue replies`, and `Attachment booking keeps`, in table order.

## Coverage gaps

This batch verifies the five listed fixes. Browser focus restoration in `7a2e0b73` still needs generated Playwright coverage of the React commit and navigation lifecycle. The program’s broader history inventory still needs classification and replay. The generated attachment cases check classification. Live model interpretation and live booking completion require separate evidence.
