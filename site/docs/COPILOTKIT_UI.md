# CopilotKit chat components

Oron uses the MIT-licensed `@copilotkit/react-core` SDK, pinned to 1.79.0. The web chat composes its v2 `CopilotChatInput` and `CopilotChatSuggestionPill` with Oron's existing controls and visual tokens. No CopilotKit cloud account, key, provider or new agent runtime is configured by this integration.

## Boundaries

- `components/oron/copilot-composer.tsx` bridges the SDK's controlled input to the existing authenticated `/api/chat` request. It preserves keyboard/IME behavior, pasted files, text-only and file-only sends, busy guards, restored drafts after errors, and the application's textarea ref.
- `components/oron/copilot-sdk.ts` shares one browser-only SDK import. The public v2 package entry includes CSS, which cannot be evaluated by the local Vinext Node SSR loader. Native semantic controls render first; after hydration the real SDK components replace them with the same controlled value and restored focus/selection. If the SDK chunk fails to load, the existing controls remain usable.
- Prompt choices fill and focus the composer; they do not submit automatically. The SDK input submits to Oron's callback and does not own its conversation store or upload transport.
- Existing answer, source, attachment and context components still render typed application data. Citation URLs remain subject to the backend's evidence allowlist. Loading represents a pending answer, with no simulated tool trace or invented progress.
- Source shelves, action controls, prompt choices and the composer use the existing sage/cream and dark theme tokens, shared SVG icons and approved Oron avatar. Motion respects reduced-motion preferences.

Full Gmail history, private-source scope/revocation guards, conversation pagination, attachment storage, approvals and the Telegram webhook keep their existing backend. No private source context is registered with a second SDK agent. A future runtime or generative-action integration would need its own explicit transport and authorization design.

## Voice

The owner's supplied WhatsApp export informed aggregate writing-style guidance: short clear phrasing, natural contractions, practical directness and occasional understated humour. Raw exports, conversation excerpts, personal identifiers and third-party messages were not added to source control or uploaded to the Site. The same persona instructions apply to web and Telegram synthesis; humour never overrides factual grounding or appropriate handling of serious topics.

## Verification

Local browser checks confirmed the real SDK components load after hydration, prompt choices fill and focus without sending, Enter submits the controlled text, Shift+Enter keeps a newline, and failed requests restore the draft. File-only sends preserve the existing attachment transport. Live acceptance caught a separate provider parsing failure for plain-text file data: supported text, Markdown, CSV and JSON uploads now become explicit untrusted text evidence, capped at 24,000 Unicode code points per file with visible truncation metadata. Image, PDF and Office binary paths are unchanged. Strict source selection and answer refinement remain connected to the existing request path. The mobile conversation drawer closes with Escape and restores focus.

The focused agent-context, conversation, Gmail-history and model-attachment suites passed 35 cases. TypeScript passed. Desktop, 390px mobile, 706px compact and dark-theme views were inspected; a shrinking prompt-grid width was corrected and no horizontal overflow was observed. Independent reviewers checked the composer bridge and the final visual correction. Assistive-technology and forced-colors testing were not performed.

## References

- [CopilotKit 1.79.0 release](https://github.com/CopilotKit/CopilotKit/releases/tag/v1.79.0)
- [Tagged input implementation](https://github.com/CopilotKit/CopilotKit/blob/v1.79.0/packages/react-core/src/v2/components/chat/CopilotChatInput.tsx)
- [Tagged suggestion pill](https://github.com/CopilotKit/CopilotKit/blob/v1.79.0/packages/react-core/src/v2/components/chat/CopilotChatSuggestionPill.tsx)
- [SDK component reference](https://docs.copilotkit.ai/reference/v2/components/CopilotChatInput)
- [MIT license](https://github.com/CopilotKit/CopilotKit/blob/v1.79.0/LICENSE)
