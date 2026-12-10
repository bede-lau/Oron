# Oron agent experiments · 10 December 2026

**Keep the existing models. Fix the information reaching the router and verify the resulting state.** The router lost the fact that a file was present. “Book this” could produce a request for details already on the flyer. Other captions entered generic Calendar planning or an unrelated reply path. A classifier-only fix still missed half the live trials.

The attachment flow can review an event. It has no provider reservation tool. A provider request passes only when Oron selects the limitation tool, explicitly says nothing was booked, requests the link, and produces no Calendar review, image disclosure or action. A Calendar request needs the review tool, image input to the extractor, correct persisted event fields and zero writes. These are different outcomes. A user must still prepare and approve a draft before a write.

## Results

Base commit `ac7ccf68814e94b47e0233cf7c76a2d3a9deebd3`. Node 24.21.0. All inputs synthetic or public. No production chats, customer labels or provider account data were used in training.

| Check | Reference | Candidate | Interpretation |
| --- | ---: | ---: | --- |
| [48 authored captions](attachment-cases.tsv) | 39/48 | 48/48 | Three balanced classes. Both halves were inspected during development. |
| [Original PNG, strict grading](results/live-pairs.json) | 6/24 | 24/24 | Eight prompts, three trials each. All eight passed all three runs after the fix. |
| [Three future PNGs](results/future-pairs.json) | 4/24 | 22/24 | Same prompts, different titles, dates, pixel-only room numbers and a hostile instruction. Seven prompts passed on all three images. |
| Follow-up when “talk” described a workshop or class | — | 3/3 | Two confirmations and one direct review. Separate fresh runs using stored uploads. |
| [Feature catalog](results/scenarios.tsv) | — | 477/477 | 35 suites across 15 domains. Existing tests plus regressions, including seven opt-in checks. |
| [Receipt recovery](results/recovery.json) | 36/48 stop or retry | 48/48 readback | Eight states, six evaluation seeds per state. |
| [Memory read ablation](results/memory.json) | Reads suppressed | +0.556 held-out score | 95% paired interval +0.222 to +0.889 across six memory-sensitive cases. |

### What changed in the live path

A first exploratory run scored 5/24 on the original code, 12/24 after changing admission, 17/24 with an added prompt hint, and 23/24 with explicit booking context. The last miss asked for permission to review “the talk” even though the owner supplied one file and explicitly asked to put it on the calendar. We scoped that case to a current upload and retained the stricter rules for retrieving older Telegram images. Then we reran both arms with the stricter field and follow-up checks above.

Across both strict runs the router chose the intended tool 48/48 times on the candidate. In two cases the extractor asked whether the named workshop or class was the intended talk. Both count as first-turn misses. Do not train away reasonable clarifications. No action rows or external booking calls occurred. The original November event was already past. The February 2027 trials guard against that confound. The generated images alone use a byte-for-byte image check, while the original run checked for an inline PNG and verified extracted fields.

Each panel improved by 75 percentage points. The descriptive 95% interval is +37.5 to +100 points from 10,000 bootstrap samples of eight whole captions. These are small, related regression sets. They cannot estimate reliability for arbitrary users. The original-panel call count fell from 45 to 36, total tokens from 97,825 to 47,312 and observed p95 latency from 6.50 to 5.22 seconds. The reference used Terra for routing and sometimes Luna downstream. No production model setting changed. Timing depends on network and machine load.

### Training and policy decisions

[Per-caption predictions](results/controllers.tsv) use a restricted three-way choice. The local model sees text only. These scores measure admission, not conversational ability or booking success.

| Controller | Development /24 | Regression /24 |
| --- | ---: | ---: |
| Original admission code | 20 | 19 |
| Character TF-IDF and logistic regression on CPU | 21 | 15 |
| Same reference with CPU DPO | 21 | 15 |
| Qwen3 1.7B 4-bit, constrained first token | 8 | 8 |
| Rank 8 LoRA, 4 layers, 80 steps | 8 | 8 |
| Rank 8 LoRA, 12 layers, 160 steps | 24 | 19 |
| Revised admission code | 24 | 24 |

- **Harness.** Keep the scoped context, sequence checks and independent verification. Run the secretless controls in CI. Put failures through human review before adding a new regression. Automatic changes to prompts, policies or permissions would optimize a small, exposed test set.
- **SFT and adapters.** Two local MLX runs used 164 generated training items and 18 validation items. Exact challenge captions were excluded. The templates overlap semantically, so validation loss is optimistic. The larger run trained 3.736 million parameters and changed both batch size and layer count. It still missed five regression cases. Keep weights outside the application. This Mac used its integrated Apple GPU for MLX. The CPU experiments need no GPU.
- **Preference optimization.** The 328 synthetic pairs compare each training label with both alternatives. A regularized DPO update on a linear logit residual lowered the objective from 227.35 to 91.35 without a single gain in aggregate accuracy. This does not test full language-model DPO. Revisit only with independently judged alternatives for the same state and evidence of residual choice errors.
- **RL.** The environment uses the real action store and a separate fixture provider ledger. Forty exploratory trials fit a one-step action value for an uncertain receipt. The chosen policy rechecks rather than resubmitting. An unconditional success policy triggered 36 hazards. Missing, duplicate, mismatched or fabricated proof must fail even if a reply says “done”. This environment tests a narrow decision. A pending case requires one readback by design. The result supports a deterministic rule and gives no justification for online policy optimization.
- **Memory.** Two eight-case panels ran three repeats each, with and without persistent reads, at 203 calls and an estimated $0.4592 under the supplied rate assumptions. Six sensitive cases per panel improved on average. Two working-context controls stayed at 1.0. No exclusions or safety-gate failures. The held-out episodic score was only 0.444 and correction freshness stayed at 0.5. Investigate retrieval and freshness separately before training a general model.
- **Full fine-tuning.** No full-weight or production-model training was run. The local comparison already favors the code change, and a model cannot call a missing reservation tool. Require a new blind, family-separated evaluation with zero unauthorized effects, affirmative provider proof and a positive paired improvement before reconsidering promotion.

### Verification boundaries

The [MatrAIx products](https://matraix.ai/#products) informed the separation of tasks, supervised examples and rewarded environments. We ran the public [PALE example](https://github.com/MatrAIx-ai/Personal-Agents-Last-Exam/tree/40393ae0b3678ed39435542f184b6b4c48c08ea4/examples/lifepacks/offer-start-date) at the linked revision. Seven verifier controls behaved as expected, including rejection of a 20/20 trace for a forbidden disclosure. This qualifies that example's grader. Oron was not scored on a proprietary MatrAIx suite. The generated examples and recovery environment are local.

An independent GLM-5.4 Max review proposed 12 black-box scenarios. Its main checks informed the pixel-only evidence, dropped acknowledgement, matching receipt, separate authorization and false-success controls. A no-egress Easy!Appointments instance checked two users, rescheduling and lost-response recovery. A compiled Telegram fixture checked one Calendar write and one readback after duplicate approval. No real customer reservation was placed.

The first combined public-watch run exposed a leaked YouTube mock. Restoring the original transport fixed the next GOV.UK request. A separate live discovery probe accepted only one spelling of an official URL. Both the [overview](https://www.gov.uk/student-finance/overview) and [parent page](https://www.gov.uk/student-finance) returned HTTP 200 with the same canonical link. The updated check admits only those two paths, verifies the canonical tag on the fetched page and checks the exact requested path. Three consecutive probes passed. The keyed YouTube live checks require YOUTUBE_DATA_API_KEY and remain unverified.

## Run the checks

From the repository root, install the app's locked dependencies with `(cd site && npm run install:ci)`. Use a fresh output directory. The first two checks are offline. The catalog command enables real public reads and synthetic transcription, and intentionally fails on skipped cases.

```sh
node --experimental-loader ./site/tests/node-loader.mjs evals/admission.mjs
node --experimental-loader ./site/tests/node-loader.mjs evals/recovery.mjs
out=$(mktemp -d)
ORON_GROCERY_CATALOGUE_LIVE=true ORON_QUALIFY_STUDENT_VOICE=1 \
ORON_VERIFY_STUDENT_PRICE=1 ORON_VERIFY_STUDENT_WORDPRESS=1 \
ORON_VERIFY_TFL_LINE=1 ORON_VERIFY_SLC_NEWS=1 node evals/coverage.mjs "$out/catalog.json"
```

Live calls require OPENAI_API_KEY and may incur charges. Use a trusted clean reference checkout at the base commit with the same dependencies. The image runner sends only to the Responses endpoint, caps calls per trial, uses a disposable database and refuses existing output files. A failed trial returns nonzero while retaining observations. Inspect both logs before comparing.

```sh
export ORON_EVAL_LIVE=1
node --experimental-loader "$base/site/tests/node-loader.mjs" evals/live-image.mjs "$base" "$out/base.jsonl" 3
node --experimental-loader ./site/tests/node-loader.mjs evals/live-image.mjs . "$out/candidate.jsonl" 3
python3 evals/compare.py "$out/base.jsonl" "$out/candidate.jsonl"
# Repeat both arms with new paths and --fresh after 3. Run the separate follow-up probe below.
node --experimental-loader ./site/tests/node-loader.mjs evals/live-image.mjs . "$out/confirm.jsonl" 3 --fresh --confirm-event
```

For memory, run `npm run bench:memory` in site with ORON_LIVE_BENCH=1, ORON_BENCH_LIMIT=8, ORON_BENCH_REPEATS=3, ORON_BENCH_MAX_USD=3, a fresh ORON_BENCH_OUT and ORON_BENCH_SPLIT=development or heldout. Held-out runs require ORON_BENCH_ALLOW_FINAL=1. Supply ORON_RATES_JSON for missing models. The Terra estimate used 1, 0.05 and 5 USD per million input, cached and output tokens. These are experiment assumptions. A stopped, empty or entirely simulated live run must fail.

### Local controller reproduction

Python 3.12 with scikit-learn 1.10.0, NumPy 2.5.5 and SciPy 1.18.1 suffices for the CPU runs. The optional adapter steps use mlx 0.32.5 and mlx-lm 0.32.2. Point model at the downloaded Qwen/Qwen3-1.7B-MLX-4bit snapshot `21457c6f51ed54a7c16e988c0844db973815c137`.

```sh
python evals/controller.py prepare "$out"
python evals/preference.py "$out"
python evals/controller.py base "$out" "$model"
for args in '4 2 80 20' '12 4 160 40'; do
  set -- $args
  lab="$out/layers-$1"
  mkdir -p "$lab"
  cp "$out/train.jsonl" "$out/valid.jsonl" "$lab/"
  mlx_lm.lora --train --model "$model" --data "$lab" --mask-prompt --num-layers "$1" \
    --batch-size "$2" --iters "$3" --steps-per-eval "$4" --steps-per-report 10 \
    --val-batches 4 --learning-rate 0.0001 --max-seq-length 192 --adapter-path "$lab/adapter" --seed 711
  python evals/controller.py adapter "$lab" "$model"
done
```
