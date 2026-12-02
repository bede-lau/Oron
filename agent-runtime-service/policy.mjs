/** Host-neutral request policy: fixed destination, limits, allowed roles and the Terra model rule. */
export const apiEndpoint = "https://api.openai.com/v1/responses";
export const maxRequest = 512 * 1024;
export const maxResponse = 2 * 1024 * 1024;
export const interpretationTimeoutMs = 22_000;
export const relayTimeoutMs = 120_000;
const terra = /^gpt-6\.1-terra(?:-\d{4}-\d{2}-\d{2})?$/;
const roles = new Set(["turn_router", "action_classifier", "action_preparation", "form_field_draft",
  "form_private_evidence", "form_public_drafter", "form_revision", "dining_request", "workflow_planner",
  "behavior_classifier", "whatsapp_meeting_extraction", "email_invitation_booking",
  "email_commitment_extraction", "document_commitment_extraction", "shopping_intent"]);

export const object = (value) => value && typeof value === "object" && !Array.isArray(value);

/** The exact Responses body for an allowed interpretation, or null. Storage is always disabled. */
export function interpretationBody(input) {
  const { role, response } = input;
  if (!roles.has(role) || !object(response) || !terra.test(String(response.model)) ||
      response.stream || response.background || response.previous_response_id ||
      (response.tools !== undefined && (!Array.isArray(response.tools) ||
        response.tools.length > 32 || response.tools.some((tool) => !object(tool) || tool.type !== "function")))) {
    return null;
  }
  return JSON.stringify({ ...response, store: false });
}
