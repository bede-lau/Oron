# Telegram venue photo, live fix (2026-11-26)

Branch `codex/telegram-venue-photo-live-20261126` from `main` at `a184dcfd`. Devin, Ultra Cloud. No merge, no deploy, no secrets, no production writes.

## Live evidence (public GET from the build VM, 2026-11-26 03:34 GMT)

| URL | Result |
|---|---|
| `https://www.brasseriezedel.com/` | 200, `text/html`, 269,869 bytes, 1.2 s |
| `https://www.brasseriezedel.com/brasserie-zedel/` | 200, `text/html`, 261,146 bytes, 1.2 s |
| JSON-LD `image` `.../2020/02/bg-hero-3.jpg` (both pages) | 404 |
| home `og:image` `.../2021/05/Brasserie-Zedel.jpg` (1440x915) | 200, `image/jpeg`, 146,947 bytes |
| detail `og:image` `.../2025/09/4.png` (686x457) | 200, `image/png`, 206,599 bytes |

Both pages are inside the existing limits (1 MiB page, 3 s request). Both declare one `Restaurant` "Brasserie Zédel", 20 Sherwood St, with `url` and `@id` at the site root. `og:title` names the venue on both.

## Gaps confirmed in code

1. `isVenueDiscoveryRequest` had no "brasserie".
2. `buildVenueCards` dropped any venue whose name is in the prompt.
3. Other same-site pages (`/bar-americain/`, `/crazy-coqs/`) were read as branches, which blocked the home page read.
4. The only photo source was the JSON-LD `image`, which is dead on this site.
5. Raw Markdown links and photo URLs in the reply text were sent literally.
6. "don't include a photo" was not recognised as declining a photo.

## Changes

- `venue-public-page.ts`: `venuePagePlaces` reads Open Graph tags; the same-host `og:image` is the photo when the page declares one place, `og:title` names it and `og:url` is this page; the JSON-LD image becomes `photoBackup`. Places carry `food`, `self`, `about`.
- `venue-cards.ts`: wider discovery gate; a typed name is dropped only when typed as a location, otherwise kept once its page declares a food place of that name; a home page next to other pages is read only when the place declares the site root or that page as its own and matches the asked area, never under a branch list; reply-only slugs need a venue-led title to count as a branch; "a/an/the" accepted after a decline.
- `format.ts`: `photoBackup` on cards (same checks as `photo`); redundant venue-host Markdown links and raw URLs folded out of card replies.
- `telegram.ts`: backup photo tried once, only after a definite refusal of the first.
- `agent.ts`: visual wait cap 1.5 s -> 2.5 s.
- Tests: `tests/telegram-venue-photo-live.test.ts`, with a minimal inline page fixture (OG tags, one JSON-LD Restaurant with the dead image, nav links; no copied page text), padded to the measured byte sizes.
- `main` at `fb193f5` (Google dining checkout, reservation email verification) merged in before the fix was committed.

## Status

See the PR for final verification numbers.
