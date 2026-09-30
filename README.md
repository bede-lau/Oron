# Oron

The complete app source lives in [`site/`](site/). It is a Git checkout of the exact source commit used by the current private deployment. The top-level Oron repository records that checkout as a submodule alongside the research and planning documents.

- [Run and configure Oron](site/README.md)
- [Build plan and current status](AGENT_BUILD_PLAN.md)
- [QA notes](site/docs/QA.md)
- [UI implementation and references](site/docs/UI_RESEARCH.md)

Open a terminal in `site/` to install dependencies, run the local preview, or work on the app. Runtime secrets belong in its ignored `.dev.vars` file or in the private Sites environment settings; do not add credentials to this folder or commit history.
