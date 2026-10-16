# Oron

Oron is a personal assistant for research, knowledge, and reviewed tasks. The complete application source is in [`site/`](site/) and is tracked directly in this repository.

- [Run and configure Oron](site/README.md)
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

In the Desktop working copy, `site/` is also connected to the ChatGPT Sites source repository used for deployment. Keep that source, this repository's `site/` snapshot, and the live Site aligned. See [AGENTS.md](AGENTS.md) for the project workflow.

Runtime secrets belong in the ignored `site/.dev.vars` file or in the private Sites environment settings. Do not add credentials to the repository or its commit history.
