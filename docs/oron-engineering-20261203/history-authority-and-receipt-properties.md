# Historical authority and receipt regressions

The same fixtures exercise each fixing commit and its exact first parent. An expected assertion must fail on the first parent, and every case must pass on the fixing revision. The current checkout runs through the same entry points.

| Fix | Test | Observable property |
| --- | --- | --- |
| `354f747a` | [Telegram reply delivery](../../site/tests/format.test.ts#L206) | For zero, one, and three sources, default Telegram delivery keeps the answer and strips structured source titles, URLs, and link entities. Workspace rendering retains the source links. |
| `8864d55a` | [Expired successor review](../../site/tests/workflow-chat.test.ts#L3245) | When the previous Calendar action has a verified receipt and the follow-on review expires, queued, posting, and button stages each report uncertainty once to the paired destination. A duplicate scheduler tick does not repost, attach, or send again. The prior action stays recorded. |
| `3b1470d4` | [Shared plan Calendar review](../../site/tests/group-plan-calendar.browser.mjs#L98) | During review, authorization, and readiness, a private copy of the agreed plan stays read-only. Rejection points back to the group board. An independent manual review still opens an editable form. |

All inputs were synthetic. The test opt-ins use a captured Telegram request, an in-memory storage fixture, and Chromium with a routed local Calendar endpoint. No provider requests were sent.
