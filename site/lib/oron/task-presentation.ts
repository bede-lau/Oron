type Outcome = { result: string; completion?: { status?: unknown } | null };
export type TaskPresentation = { status: "pending" | "completed" | "failed"; label: string; detail: string };

/** A saved reply and an executed action are different facts. */
export function taskPresentation(outcome: Outcome): TaskPresentation {
  if (outcome.result !== "answered" && outcome.result !== "success") return { status: "failed", label: "Failed", detail: "This request ended without a saved answer." };
  switch (outcome.completion?.status) {
    case "approval_required": return { status: "pending", label: "Approval required", detail: "An action draft is ready in Drafts. No external action has been performed." };
    case "needs_input": return { status: "pending", label: "Needs input", detail: "That response asked for more information. Open its chat to continue." };
    case "incomplete": return { status: "pending", label: "Evidence incomplete", detail: "An answer was saved, but required evidence was missing or partial." };
    case "action_unavailable": return { status: "pending", label: "Action unavailable", detail: "An answer was saved. No external action was performed." };
    default: return { status: "completed", label: "Answered", detail: "An answer was saved in its conversation." };
  }
}
