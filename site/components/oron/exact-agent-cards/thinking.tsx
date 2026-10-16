"use client";

import { useId, useState } from "react";
import { Check, ChevronDown, CircleAlert, LoaderCircle, Sparkles } from "lucide-react";

export type ExactThinkingStep = { id: string; label: string; status: "pending" | "complete" | "error" };

/** A live-data version of the supplied expandable agent trace. */
export function ExactThinking({ busy, label, steps = [], traceKey }: { busy: boolean; label: string; steps?: ExactThinkingStep[]; traceKey?: string }) {
  const [manualOpen, setManualOpen] = useState<{ key?: string; value: boolean } | null>(null);
  const traceId = useId();
  const manualForTrace = manualOpen?.key === traceKey ? manualOpen : null;
  const open = manualForTrace ? manualForTrace.value : busy;

  return <section className="exact-thinking" aria-label="Agent activity">
    <button type="button" className="exact-thinking__header" aria-label={label} aria-expanded={open} aria-controls={traceId} onClick={() => setManualOpen({ key: traceKey, value: !open })}>
      <Sparkles size={16} aria-hidden="true" />
      <span role="status" className={busy ? "exact-thinking__busy" : ""}>{label}</span>
      <ChevronDown size={14} aria-hidden="true" className={open ? "exact-rotate" : ""} />
    </button>
    <div className={`exact-expand ${open ? "exact-expand--open" : ""}`}>
      <div id={traceId} aria-hidden={!open} inert={!open}>
        <ol className="exact-thinking__trace">
          {steps.map((step, index) => <li key={step.id} className={`exact-thinking__row exact-thinking__row--${step.status}`}>
            {step.status === "complete" ? <Check size={14} aria-label="Complete" /> : step.status === "error" ? <CircleAlert size={14} aria-label="Error" /> : <LoaderCircle size={14} aria-label="Pending" className={busy && index === steps.length - 1 ? "exact-spinner" : ""} />}
            <span>{step.label}</span>
          </li>)}
          {!steps.length && <li className="exact-thinking__empty">No step details are available.</li>}
        </ol>
      </div>
    </div>
  </section>;
}
