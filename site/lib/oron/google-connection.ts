export type GoogleLiveStatus = "connected" | "needs_attention" | "unverified" | "not_connected";

/** Saved token presence and the last live check are different facts. */
export function googleConnectionView(tokenSaved: boolean, live: unknown): { status: GoogleLiveStatus; badge: "connected" | "error" | "stale" | "idle"; detail: string } {
  const record = live && typeof live === "object" ? live as { status?: unknown; detail?: unknown } : null;
  const checked = record?.status === "connected" || record?.status === "needs_attention" ? record.status : null;
  if (!tokenSaved) return { status: "not_connected", badge: "idle", detail: "Connect Gmail, Drive and Calendar with read-only access." };
  if (checked === "needs_attention") {
    const detail = typeof record?.detail === "string" && record.detail.trim() ? record.detail.trim().slice(0, 240) : "Google sign-in is saved, but live access failed. Reconnect Google.";
    return { status: "needs_attention", badge: "error", detail };
  }
  if (checked === "connected") return { status: "connected", badge: "connected", detail: "Gmail, Drive and Calendar read access worked on the last live check. Manage action permissions in Drafts." };
  return { status: "unverified", badge: "stale", detail: "Google sign-in is saved. Check all connections to verify Gmail, Drive and Calendar access." };
}
