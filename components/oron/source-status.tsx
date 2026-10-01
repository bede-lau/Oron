import { Check, CircleAlert, Clock3, LockKeyhole, Minus, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";

const states = {
  ready: { label: "Ready", Icon: Check },
  connected: { label: "Connected", Icon: Check },
  syncing: { label: "Syncing", Icon: RefreshCw },
  error: { label: "Needs attention", Icon: CircleAlert },
  stale: { label: "Out of date", Icon: Clock3 },
  needs_auth: { label: "Reconnect", Icon: LockKeyhole },
  idle: { label: "Not connected", Icon: Minus },
};

export function SourceStatus({ status, label }: { status: string; label?: string }) {
  const state = states[status as keyof typeof states] || { label: status.replaceAll("_", " "), Icon: Minus };
  return <Badge variant="outline" className="source-state" data-status={status}><state.Icon className="source-state-icon" aria-hidden="true" /><span>{label || state.label}</span></Badge>;
}
