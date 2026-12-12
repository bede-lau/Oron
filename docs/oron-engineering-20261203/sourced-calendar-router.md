# Telegram image review and Calendar draft routing

A synthetic poster reproduced the same failure for a captioned photo and a photo followed by a separate scheduling message. The live Terra model extracted the event successfully. After Oron displayed the event and offered `Prepare calendar draft`, the next model call got the command in isolation and asked which event it referred to. No draft or provider write followed.

The owner command already matched the current sourced review in the fenced conversation. The workspace router received the redacted command, empty history and an empty attachment list. Its tool description referred to an active review, but the prompt did not say that admission had already matched one. The fixture captured that omission independently of the model's behavior.

The agent now sets a flag only for the recognized owner controls bound to a sourced review and routed with the sourced-review tool. The router adds a trusted instruction that the command refers to that review. The request body still carries the original redacted text with empty history and attachments. The existing tool scope lets the model select a review operation or clarification. The handler still checks the original upload, review expiry, scope and missing details. A draft goes through the separate approval flow before a Calendar write. An explicit merchant booking or registration from an image continues through the unsupported-booking notice.

| Check | Observed result |
| --- | --- |
| Synthetic fixture on prior source | Caption draft, split draft and correction each failed the request assertion for the missing review context. Unbound text and explicit provider booking controls passed. |
| Fixture model and local D1-compatible routing integration | 42 of 42 passed. Covered caption and split, prepare/correct/cancel, no-review and provider-booking controls, expiry, provider errors, approval and verified readback. |
| Compiled Worker and simulated providers | An isolated `npm run build` completed. The compiled Telegram attachment routing test passed with one approval-gated Calendar write, one readback and verified receipt. |
| Live Terra and synthetic providers | 5 of 5 passed. Caption and split both created one draft with zero writes, then one simulated Calendar write and a verified receipt after the separate approval, with `Added to your calendar` as the final reply. The provider-offer, merchant-booking and clinic cases each produced zero drafts and writes. |

The unrestricted live calls in this check were synthetic image and routing prompts to OpenAI using the authorized local key. Telegram and Google Calendar were fixture services. The provider and model logs for the before and after runs are `candidate-live-image-regression.log` and `candidate-live-image-fixed.log` in the engineering evidence directory. Fixture, build, lint and compiled results are in `sourced-calendar-router-*.log` there. The build copied the candidate source to a temporary directory without local environment files, and the three scoped build input hashes are saved beside the logs.

From `site`, run the router and image integration fixtures with:

```sh
node --experimental-loader ./tests/node-loader.mjs --test tests/telegram-image-scheduling.test.ts tests/turn-router*.test.ts
```

From the built copy's `site` directory, run the compiled fixture with:

```sh
node --test --test-name-pattern='compiled Telegram routes attachment requests' tests/private-providers-workerd.e2e.mjs
```


A later exact release-source rerun also reproduced clarification before any extraction for an explicit photo request. The scoped release passes a separate fixed instruction for accepted attachments, and only when the owner explicitly refers to the attached material. Missing details are still resolved by the same handler. The supervised Calendar action and distinct external-provider controls retain their existing scope.

Sites deployed v382 at 09:41:45 London from `80d68b559ee8ad7fd391f780fc160b286ac2662b`. The exact commit passed the backend, live synthetic and compiled scope checks. [Published Oron](https://oron-assistant-260929.bedelau59.chatgpt.site) · [Merged PR](https://github.com/bede-lau/Oron/pull/245)
