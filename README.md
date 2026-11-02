<h1 align="center">Oron</h1>
<p align="center"><b>A single-owner assistant for grounded research and reviewed workflows.</b></p>

## ▍At a glance

```mermaid
flowchart LR
 A["Web app / paired Telegram"] --> B["Assistant"]
 C["Configured connected sources"] --> B
 D["Public web research"] --> B
 B --> E["Grounded answers + knowledge"]
 B --> F["Reviewable drafts"]
 B --> G["Briefs + scheduled delivery"]
```

Connected services require owner configuration. Shopping is research only, and unsupported external forms require manual handoff.

---

Oron is a private, single-owner personal assistant for grounded answers from connected sources, public web research, shopping research, reviewed form drafts, daily briefs, and a personal knowledge wiki. The web app supports text, image, and document attachments. Telegram can provide paired access to the same assistant.

The full application source is tracked directly in this repository under [`site/`](site/), making the GitHub repository self-contained. The canonical working copy is `~/Desktop/Oron`; in that checkout, `site/` is also connected to the ChatGPT Sites source repository used for deployment. Keep the Sites source, this repository's `site/` snapshot, and the published Site aligned. See [AGENTS.md](AGENTS.md) for the source and deployment workflow.

## App areas

The web app includes Chat, Agents, Morning brief, Drafts, Memory, Sources, and Settings. Connected sources include GitHub, Notion, Gmail, Google Drive, and Google Calendar, subject to owner configuration and the connected account's permissions. Shopping is research only; Oron has no purchase or payment tools. Form answers and proposed actions are reviewable drafts. Unsupported external forms require manual handoff.

Source evidence remains available in the web app. Telegram replies and briefs omit source lists; follow-up/watch notifications omit appended source URLs. Telegram requires bot setup and owner pairing. Incoming chat needs a configured relay/webhook or authorized poller; scheduled delivery requires a configured trigger and paired account.

## Start here

- [Product scope and production status](site/PRODUCT.md)
- [Application setup, configuration, and operations](site/README.md)
- [Build plan and current status](AGENT_BUILD_PLAN.md)
- [PRD compliance audit](PRD_AUDIT.md)
- [QA notes](site/docs/QA.md)
- [Chat redesign QA](CHAT_UI_QA_2026-10-11.md)
- [Live Telegram source-answer QA](TELEGRAM_GROUNDING_QA_2026-10-15.md)
- [Full Gmail history and voice QA](GMAIL_HISTORY_QA_2026-10-15.md)
- [CopilotKit chat and persona release QA](COPILOTKIT_UI_QA_2026-10-15.md)
- [Agent UI and Telegram verification report](AGENT_UI_QA_2026-10-16.md)
- [Agents component acceptance and real-task QA](AGENTS_ACCEPTANCE_QA_2026-10-16.md)
- [CopilotKit integration and references](site/docs/COPILOTKIT_UI.md)
- [UI implementation and references](site/docs/UI_RESEARCH.md)

Runtime secrets belong in the ignored `site/.dev.vars` file or in private Sites environment settings. Never add credentials to the repository or its commit history. This project does not currently declare a license.
