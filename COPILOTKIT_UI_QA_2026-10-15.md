# CopilotKit chat and persona — 15 October 2026

Oron's chat now uses the public CopilotKit SDK for its controlled composer and prompt choices, with a quieter transcript, compact source shelf, factual pending indicator, SVG controls and responsive sage/cream and dark surfaces. Existing authenticated chat, citations, uploads, source selection and Telegram transport remain in place. No CopilotKit cloud account, key, provider or replacement agent runtime was added.

## Persona and privacy

The owner-supplied WhatsApp export was read locally to derive aggregate writing-style guidance: short practical phrasing, natural contractions, relaxed directness and occasional dry humour, with sparse slang/emojis. Only that guidance entered the shared web/Telegram persona. No raw export, personal excerpts, third-party quotes or participant identifiers were added to source control or uploaded to the Site. This completes the sample-analysis work previously marked pending in the historical Gmail-history release report.

## Verification

- TypeScript and the final production build passed. The agent-context, conversation, Gmail-history and model-attachment suites passed all 35 focused cases, covering owner/source isolation, revocation, current and historical uploads, UTF-8 handling and binary-format preservation.
- Browser interaction checks confirmed actual SDK activation, prompt insertion/focus without automatic submission, Enter send, Shift+Enter newline, disabled empty sends, busy guards, restored drafts after errors, selected-source controls and answer-refinement insertion. The mobile inbox closes with Escape and restores focus.
- Desktop, 390px mobile, 706px compact and dark-theme screenshots were reviewed. An independent UI/UX reviewer identified a shrinking prompt-grid width; the correction filled the available column and passed the bounded final review. No horizontal overflow was observed. A separate reviewer found no correctness blockers in the SDK bridge or attachment fix.
- The public v2 SDK entry imports CSS, so it is loaded only after browser hydration. Semantic native controls remain usable before loading or if the SDK chunk fails; draft value and focus/selection survive the switch. A stale local Vite dependency cache was refreshed reversibly to restore the unchanged Settings page.

## Live acceptance

The production SDK composer was confirmed active. An archived Gmail question returned the independently verified dates, hours and venue level with the exact original email link, in under the requested 55 words. Its source row exposed the correct destination, descriptive title and a touch target above 44px. A one-line persona exercise returned a practical, lightly humorous response with no unrelated citations.

Live file-only testing on version 44 found that the existing binary text-file path stored the upload but did not give the model readable contents. Version 45 fixes supported text, Markdown, CSV and JSON files by supplying bounded, explicitly untrusted text evidence. Each file is capped at 24,000 Unicode code points with a truncation notice; image, PDF and Office paths remain unchanged. Decoding uses replacement characters for malformed UTF-8, retaining the previous upload acceptance policy.

After version 45 deployed, a fresh file-only upload with no selected private sources correctly identified the synthetic note's project. With ordinary conversation context restored, a follow-up recovered its exact newly generated fictional test marker. The expected marker was never supplied in the question. The original private WhatsApp archive was not used as an upload test.

No new Google/Notion/GitHub scopes, source imports, paid transactions, external forms or schedules were changed. The immediate Telegram webhook remains unchanged. A new native Telegram smoke test could not run because the Mac was locked; the earlier version-43 live Telegram acceptance remains historical evidence, not a new version-45 transport test. Assistive-technology, forced-colors and live binary-document content testing were not performed.

Private source contents, exact Gmail identifiers, screenshots and runtime credentials are excluded from this repository.

## Release

- Owner-private Site version 45, source `1d562a1608896073963f398ec8a68f847f330105`, tree `8624f38d7d06075d871edcc8ffb1b73552e13d57`.
- Deployment `appgdep_6ad148a1f47081918cf23fac99f16c75` succeeded at 21:42:17.302 UTC on 15 October 2026, environment revision 6.
- The approved public Telegram relay remains version 2, source `05e04daa33d20ae6a6e7a7902d5200df1ba00f74`.
- The Desktop source is the deployed source. The outer GitHub repository includes its full `site/` snapshot.

See [integration boundaries and official references](site/docs/COPILOTKIT_UI.md) and [design documentation](site/DESIGN.md).
