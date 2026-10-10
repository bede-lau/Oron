# Oron UI/UX audit · 30 September 2026

Scope: all six live views at desktop and phone dimensions; complete app source including wiki and connection workflows. Inspection precedes implementation. Baseline source: 052cd53. Findings below refer to baseline line numbers.

## Direction

A calm, legible personal workspace: deep teal navigation, clearly separated white work surfaces, restrained accent colors, larger type and concise guidance. Keep existing capabilities and truthful private/connected/on-demand states. No decorative motion on routine navigation.

## Findings and implementation scope

| Severity | Location | Before | Planned improvement | Principle / user impact |
| --- | --- | --- | --- | --- |
| High | site/app/oron-app.css:2646 | All six phone navigation labels disappear below 420px | Keep concise visible labels through 320px | Recognition over recall; accessible navigation |
| High | site/app/oron-app.tsx:325,448 | Navigation is transient component state; Back and refresh lose location, page switching unmounts in-progress work | URL hash navigation, preserve visited page state, focus destination heading | Predictable navigation and continuity |
| Medium | site/app/oron-app.tsx:686 | Three generic text pills with little task hierarchy | Three readable task cards with clear categories and prompt previews | Strong starting points and visual hierarchy |
| Medium | site/app/oron-app.tsx:790 | Chat lacks an obvious path to add context; non-ready sources can be selected | Context links and ready-source-only selection | Prevent errors; disclose scope |
| Medium | site/app/oron-app.tsx:626 | Enter can submit during IME composition; pending request accepts a new draft that error handling can overwrite | Guard composition; preserve pending text and show busy state | Reliable input |
| Medium | site/app/oron-app.tsx:858 | Brief is a generic dashed empty box; scheduling limitation buried in paragraph | Focused brief panel, source context and explicit on-demand status | Set expectations before action |
| Medium | site/app/oron-app.tsx:1070 | Knowledge wiki follows memory as a second large empty block | Explicit Profile memory / Knowledge wiki subviews | Group related tasks and clarify their difference |
| Medium | site/app/oron-app.tsx:987,1177 | Duplicate primary empty-state/header calls to action | Context-sensitive action placement | One clear next action |
| Medium | site/app/oron-app.tsx:1197,1458 | Source/manual draft fields allow blank submission | Required inputs, disabled invalid submissions, helpful labels | Prevent avoidable errors |
| Medium | site/app/oron-connections.tsx:217 | Google imports enabled without a connection | Connection-aware guidance to Settings | Actionable setup instead of failed requests |
| Medium | site/app/oron-connections.tsx:131 | Google credentials cannot be edited after configuration | Change-credentials disclosure and reconnect label | Recoverability |
| Medium | site/app/oron-wiki.tsx:46,203 | Failed/loading wiki fetch looks like empty data | Separate loading, error with retry, and empty states | Truthful system status |
| Medium | site/app/oron-wiki.tsx:96,113,146 | Delete/export lack action locks or progress | Specific busy state and completion feedback | Prevent repeated operations |
| Medium | site/app/oron-app.tsx:431 | Error and success banners occupy identical fixed position | Stack feedback in one live notification region | Feedback remains readable |
| Medium | site/app/oron-app.css:430,599 | 13px controls, overly strong border treatment; unused width in forms | Readable controls, softer structural borders, larger comfortable surfaces | Legibility and visual rhythm |
| Medium | site/app/oron-app.tsx:1775 | Long Settings form hides save action below viewport | Sticky save region and section navigation | Keep completion reachable |
| Medium | site/app/oron-app.css:1280 | Historical messages animate again on every Chat mount | Remove repeated transcript entrances | Motion purpose and frequency |
| Medium | site/app/oron-app.css:2730 | Reduced motion removes transitions but leaves pressed transforms and spinner movement | Explicit static pressed state, text remains for pending actions | Reduced motion contract |
| Low | site/app/oron-app.css:316,464 | Icon stroke and press values vary from requested better-ui recipe | Regular 1.5px stroke; small-button 0.96 press; instant navigation | Consistent optical weight and tactile feedback |

## Scope boundaries

No new connectors, scheduler, model behavior, or external submission. Existing data, access controls and private audience are preserved. Full screen-reader testing, real connector authorization and delivery, physical-device keyboard behavior, and 10% DevTools animation playback are not yet verified. Final verification and any remaining findings will be recorded after implementation.

## Skills applied

- [Improve animations](https://www.ui-skills.com/skills/emilkowalski/improve-animations): motion recon, audit and precise implementation plan.
- [Better UI](https://www.ui-skills.com/skills/jakubkrehel/better-ui): hierarchy, surfaces, icon weight and interaction polish.
- [12 principles of animation](https://www.ui-skills.com/skills/raphaelsalaja/12-principles-of-animation): timing, staging, physical feedback and reduced motion review.

Conflicts are resolved for this productivity surface: small presses use Better UI's 0.96; frequent navigation remains immediate; no decorative stagger; reversible state changes use short transitions. No new animation library is needed.

## Implemented result and verification

The findings above are implemented. The audit also caught and repaired a browser Back trap and a Google credential Enter-key submission error during independent review. Pending operations now merge their changed data into the latest state, so switching pages during a request cannot replace unrelated work.

Verified in the browser: all six views, 1440px desktop, 390px phone, 320px narrow phone; light and dark modes; visible phone tab labels; no horizontal overflow on checked phone views; direct connection setup navigation; keyboard activation/focus; required/disabled draft inputs; unsaved draft retained when navigating away and using Back; blank credential Enter does not submit the parent form. Existing local populated records and live empty states were inspected separately. Private live data was not changed by testing.

Mechanical checks: TypeScript passes; 19 existing automated tests pass. Production build and publication are verified through the Sites publish workflow; see the final task response for publication status.

Not verified: real Google authorization/credential rotation, Telegram delivery, physical Obsidian folder permission/write, assistive screen-reader output, 200% browser text enlargement, reduced-motion browser emulation, and DevTools 10% playback. Reduced-motion and timing rules were reviewed in source. These limitations do not assert coverage of untested flows.

Approve for the inspected UI scope: no known High UI findings remain. Connector and accessibility checks listed as unverified remain explicitly outside this verdict.
