# Historical Calendar and transport regressions

Each witness runs against an exact first parent and its fixing revision. The first-parent failures identify the expected user-visible or persisted-state difference. The same witness bytes pass in the current checkout.

| Fix | Test | Observable property |
| --- | --- | --- |
| `853238f9` | [Google refresh](../../site/tests/runtime-workflows.test.ts#L878) | An OAuth refresh preserves concurrent preferences. A provider rejection from the old connection cannot mark a replacement connection as revoked or replace its tokens. |
| `881b4ad9` | [Durable Calendar end time](../../site/tests/personal-agent-acceptance.test.ts#L1736) | Two unresolved clarifications leave the quoted event pending without adding a draft. A later midnight answer completes one draft with its exact title and start, without another planner call or a Calendar write. |
| `cedd0776` | [Venue confirmation punctuation](../../site/tests/action-intent.test.ts#L249) | Straight and curly apostrophes produce the same outcome for venue acceptance and rejection. Confirming keeps the planned date and exact venue, while rejection discards the candidate. |
| `2c5e814f` | [Completed Telegram receipt](../../site/tests/calendar-booking-agent.test.ts#L1390) | An already verified booking gets one status message on each request, with no new approval message and no additional Calendar write. |
| `cf478a25` | [New Calendar date isolation](../../site/tests/calendar-booking-agent.test.ts#L1415) | A separate event keeps its new title, local midnight boundary, and empty optional fields when the model proposes stale details from a previous dinner. |
| `e6ef0919` | [Fresh availability at approval](../../site/tests/actions-store.test.ts#L868) | A busy or unavailable recheck before execution produces zero writes. The busy result fails the previous approval and the unavailable result retains it for a later status check or retry. |

All providers use synthetic fixtures. The full-file suite retains its two opt-in upload skips.
