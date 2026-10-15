type CopilotUi = typeof import("@copilotkit/react-core/v2");
let loading: Promise<CopilotUi> | undefined;

/** The public SDK entry includes CSS, so load it in the browser, after SSR. */
export function loadCopilotUi() {
  return loading ??= import("@copilotkit/react-core/v2");
}
