# Connection setup runbook

Status recorded 11 October 2026. Canonical site: [Oron](https://oron-assistant-260929.bedelau59.chatgpt.site/).

## Google

- The existing **Oron Integrations / Oron Site** OAuth client is prepared. Its authorized origin and callback match the canonical Site deployment.
- Gmail and Drive APIs are enabled; Calendar API was enabled today.
- The owner Gmail account is added as a test user. Gmail, Drive, and Calendar read-only scope declarations are saved.
- Still pending: the client secret and the owner's OAuth authorization. The Google app is observed in **Testing** status; no longevity assumption is made.
- After credentials are entered in Oron Settings, complete Google authorization and verify all three services.

## Notion

- The workspace-specific internal **Oron** connection has been created and verified. Read content is enabled; Update content, Insert content, comment access and agent capabilities are disabled, with No user information selected. The Notion UI confirmed the update.
- Still pending: the owner must save its internal connection token in live Oron Settings and choose the intended page(s) to share. Page access and a successful import are not yet verified.
- Verify the token identity, then import one deliberately shared page and confirm the source is ready with `documentCount > 0`.
- Official guides: [Create integrations with the Notion API](https://www.notion.com/help/create-integrations-with-the-notion-api) and [Add and manage connections](https://www.notion.com/help/add-and-manage-connections-with-the-api).

## Telegram

- The existing `@Oron_bot` token is valid. Do not record the token here.
- The owner account was paired successfully on 11 October at 16:39 London time. The live Site checked the pending code automatically and displayed Linked; the bot acknowledged the link.
- Live health displayed Connected at 16:40. A real chat smoke test received “Oron connected.” from the bot. Scheduled brief delivery and recovery remain separate, unverified acceptance gates.
- Initial pairing now checks immediately and every five seconds while the Site is visible; expired links offer Get new link. Paired messages are checked while open. Closed-app replies depend on the existing hourly cloud schedule or a companion service, so continuous instant delivery is not established.
- Pairing codes expire after 10 minutes and remain one-use. Do not record codes here.

## Verification checklist

- [ ] Google health checks pass for Gmail, Drive, and Calendar; import an actual source successfully.
- [ ] Notion token identity is correct; import one deliberately shared page and confirm `ready` with `documentCount > 0`.
- [x] Telegram pairing state is linked and health is connected; completed an actual chat smoke test.
- [ ] Run verification against the canonical Site deployment. Local preview uses a separate development database; matching source code does not share settings or connection state.

Credential creation must be handed to the user under the browser's credential rules. Have the user enter secrets directly into the live Site's private Settings fields; keep them out of chat, source control, screenshots and this runbook. Retest after each completed manual step and update this status only from verified results.
