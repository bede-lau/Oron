# Terra workflows: progress

The dated log of every saved edit, command and result is in [status.md](status.md). Decisions and the rules they replace are in [decisions.md](decisions.md).

## State at the last entry

- Terra interpretation policy, Calendar/Tasks/Meet, Forms and Dining core are implemented and fixture-tested.
- Dining is connected to Telegram with one durable workflow record and current revision; older messages cannot approve. No booking driver for real venue sites exists, so a real request ends in an owner handoff with the venue's own link; only the fixture books.
- With a paired browser, table times can be read (read-only) from the venue's own page and matched on exact branch, day, time and party size. The reader has only been run against a synthetic page.
- Private form evidence is credential-guarded and cut to form-relevant passages before any model sees it.
- The served Browser Companion ZIP is rebuilt from source and checked by a test.
- External forms: the companion fill is a locked preview; the owner finishes by manual entry in a fresh tab.

## Not verified

- Live Terra inference from the app (the owner reported a provider-only Responses smoke; see status.md), live Agents API entitlement for `gpt-6.1-terra`, live Telegram, live Google Calendar or Meet, live public search.
- The web review page (`/browser`) in a real browser; any real external form or venue site.
- Nothing was deployed or published; the nested Sites remote was not pushed, so the live Site does not have these changes.
