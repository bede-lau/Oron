# Agents acceptance — 16 October 2026

This pass tests the Agents view against real model runs and saved tasks. It supplements the earlier release report. Private evidence, credentials and screenshots are deliberately excluded from the repository.

## Fixed behavior

- Current activity and historical task selection remain separate. Completion refreshes outcomes without changing an explicitly selected older task.
- Each selected task loads its own saved answer, concise sections, exact sources, original conversation and actual recorded milestones. Legacy outcomes do not acquire invented stages.
- Questions return to the original chat and restore its known source selection. Strict zero-source mode remains zero-source; public research stays disabled there. The composer receives focus, and nothing is sent automatically.
- Conflicting drafts and uploads block replacement. Another chat's unsent draft survives navigation.
- Skip and dismiss persist on the selected question. Already-answered questions stay in history without becoming pending again.
- Failed tasks show safe failure details and open the original conversation. Interrupted browser attempts require checking that conversation before retrying.
- Flow steps support pointer selection, full detail inspection, separate mouse/keyboard movement handles, bounds and reset. Charts expose category values to assistive technology and allow vertical scrolling.
- Skill search has a clear empty state. Availability, recommendation selection/navigation, carousel controls and partial refresh errors use current application data.

## Recorded checks

- Backend suite: 264 tests passed, zero failures/skips. New coverage includes owner-scoped task evidence, source revision/revocation, deleted records, pending-question lifecycle, durable dismissal, exact stages/source selection and malformed provider responses.
- Local browser: real focus-session, zero-source clarification and source-backed scrolling-library tasks completed through the hydrated CopilotKit runtime. Live pending milestones, collapse, terminal refresh, historical selection, recorded-stage disclosure, exact citation URLs and full answer sections were verified.
- Question continuation was exercised from another conversation with a saved strict empty scope. Its source mode and disabled web setting were restored; the other chat's unsent draft was retained. A conflicting target draft blocked replacement with an actionable message.
- Skip survived a reload; dismissal survived refresh; the original conversation retained readable question history without the interactive card.
- Pointer drag, keyboard movement, layout reset, skill staging/search, unavailable skill labels, recommendation navigation and insight category values were exercised.
- Responsive checks: desktop 1280px, mobile 390px and dark tablet 706px. No page-level horizontal overflow or duplicate IDs in the inspected view. Physical touchscreen gestures were not exercised; pointer and keyboard paths were tested.
- Independent visual review found four issues, all fixed and confirmed in one final pass: the selected question now follows its answer before detailed activity; flow cards retain non-overlapping vertical lanes while moving horizontally; narrow source titles wrap; insights use one announcement path. A real diagonal drag changed the horizontal position while retaining the exact vertical position. Dismissal returned focus to the Agents heading.
- TypeScript and the production build passed after merging the concurrent sidebar cleanup. The local source and remote Site histories were reconciled without force-pushing or dropping either change.
- Production acceptance caught a native-fallback refresh gap. The workspace now tracks every request independently of SDK readiness. A real synthetic text-file request verified the native waiting state, disabled skills, automatic terminal refresh, accurate file answer and recorded stages after completion. No streaming milestones are fabricated for the native path.

## Publication

- Private Site version: 50.
- Exact source commit: `312a90831480914a3d4ac2bc70c5e1f21f74f522`.
- Source tree: `0c8e70d673257d2221c710297402ca0da0f2d821`.
- Saved version: `appgprj_6abb1e9652448191a536aaedd345ff00~appgver_b8d64f1bee20819188751f4a53fcc88c`.
- Deployment: `appgdep_6ad260a954ec8191b0b48a9d4f462358`, succeeded at 17:37:09 UTC, environment revision 6, MCP enabled.
- Live app: https://oron-assistant-260929.bedelau59.chatgpt.site/

The preceding v49 acceptance verified an accurate historical mailbox answer under its 55-word limit, its exact email citation, and recorded execution stages. That live pass also identified the native refresh gap fixed in v50.

## Final production acceptance

- v50 combined Notion/Drive task: two concise, accurate bullets under 90 words, with both exact original page/document links. The setup command, local address, four target universities and daily metrics matched the known source evidence.
- v50 public research task: concise official-repository explanation, exact official repository citation, one clarification question, and all five actual recorded stages including public research. Continuing staged the answer in its original chat, retained its web setting, focused the composer and sent nothing automatically.
- v50 native attachment task: the synthetic note's project and fictional marker were returned correctly in one sentence without unrelated sources. Agents showed its truthful waiting state and refreshed to its saved result automatically, with recorded stages available after completion.
- Final live browser error log: no errors. The inspected Site remained owner-private. The Telegram relay was unchanged.

The outer repository commit records the exact Site source tree above alongside this report. Temporary preview servers were stopped and viewport overrides reset. Screenshots remain outside the public repository.
