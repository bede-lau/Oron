# CopilotKit UI and Oron runtime

Oron uses the MIT-licensed `@copilotkit/react-core` SDK, pinned to 1.79.0. The web UI composes its v2 `CopilotChatInput` with Oron's controlled composer and, after browser hydration, adds a `CopilotKitProvider` for one public agent: `oron`. The provider is browser-only and connects to Oron's authenticated same-origin `/api/copilotkit` endpoint. It does not use a Copilot Cloud account, key, dependency, conversation store, or private-source registration.

## UI boundary

- `components/oron/copilot-composer.tsx` keeps Oron's controlled text value, keyboard and IME behavior, pasted-file handling, busy guards, and focus restoration. The native semantic composer renders first and remains usable if the SDK chunk fails.
- `components/oron/agent-runtime.tsx` keeps workspace state outside the dynamically loaded runtime. Loading or failing the SDK provider cannot remount a draft, attachment picker, or appearance setting.
- `components/oron/agent-runtime-loader.tsx` loads the public SDK in the browser and uses its public `useAgent` and `runAgent` APIs. A runtime run starts with the current persisted conversation ID and exactly one current user message.
- The exact PromptBar exposes skills and automatic routing as user-operated controls. A skill fills the composer or opens its relevant workspace view; it never sends a request by itself.
- Exact thinking cards show only execution milestones that the backend has actually entered. They are not tool traces, model thoughts, hidden reasoning, timers, or completion estimates.

## Runtime transport

`/api/copilotkit` is a same-origin, Worker-compatible AG-UI SSE gateway. It authenticates through Oron's existing owner check and delegates to the existing authorized `ask` pipeline. The gateway accepts only the `oron` agent, validates the run ID, persisted conversation ID, selected source IDs, and public-research switch, and ignores untrusted client assistant/system history. It admits only the final client user message.

The gateway emits a small, factual state contract: request validation, authorized-context gathering, optional public research, synthesis, and validation/persistence. A receipt is emitted only after the usual answer persistence gate succeeds. Each attempt is claimed durably before model work and bound to its owner, conversation, prompt and selected scope. Concurrent or uncertain retries reuse that attempt; successful replay reconstructs a receipt from current owner-scoped records and rechecks source eligibility and revisions. Ambiguous persistence remains pending, with no second model run. Known failures can be retried as a new attempt. The additive record kind needs no schema migration.

Text-only sends use the agent runtime when it is ready. Native multipart attachment sends stay on `POST /api/chat`, preserving the established authenticated upload limits, attachment storage, and file-only send behavior. The SDK does not own uploads or the canonical conversation record.

## Agents view

The Agents page is composed from current workspace, learning, metrics, and follow-up records. It shows available skills, recorded outcomes, source/model readiness, measured request data, and saved decisions. Recommendations only navigate or prefill a user request. Approved reply templates retain their explicit approval label. The page has no sample activity, fabricated insight, demo timer, or exposed chain-of-thought.

## Verification status

The backend suite passes 255 tests, including concurrent attempts, aborted streams, replay after success/failure, revocation, owner boundaries and uncertain post-append marker writes. TypeScript and browser interaction checks pass. Independent visual review confirmed the fixes from its initial desktop/mobile/dark batch. Publication details and source alignment are recorded in the dated outer QA report.

The Telegram check recorded four of four tests on 16 October 2026, 17:06–17:08 Europe/London: a historical Gmail invitation, a Notion technical note, and a Drive growth SOP were answered accurately within 55-, 70-, and 80-word limits; the persona response was a one-line witty, actionable reply with no sources. Exact citation URLs were verified in saved conversation replies. Native labels were observed and were not clicked. This report intentionally omits private URLs, quotations, names, credentials, tokens, and screenshots.

## References

- [CopilotKit 1.79.0 release](https://github.com/CopilotKit/CopilotKit/releases/tag/v1.79.0)
- [Tagged input implementation](https://github.com/CopilotKit/CopilotKit/blob/v1.79.0/packages/react-core/src/v2/components/chat/CopilotChatInput.tsx)
- [SDK component reference](https://docs.copilotkit.ai/reference/v2/components/CopilotChatInput)
- [MIT license](https://github.com/CopilotKit/CopilotKit/blob/v1.79.0/LICENSE)

Final live validation found an identical summary/follow-up question. The web card now renders it once, and the Telegram formatter suppresses the duplicate while retaining the structured question. A regression covers whitespace/case-equivalent text. The provider response schema requires a non-empty summary, matching the existing reply validator.
