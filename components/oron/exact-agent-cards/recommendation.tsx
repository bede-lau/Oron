"use client";

import { useState } from "react";

export type ExactRecommendationOption = { id: string; title: string; detail: string };
/** Supplied recommendation drawer; status remains parent-owned after a primary action. */
export function ExactRecommendation({ title, body, options = [], onChoose, onPrimary, primaryLabel = "Accept" }: { title: string; body: string; options?: ExactRecommendationOption[]; onChoose?: (id: string) => void; onPrimary?: () => void; primaryLabel?: string }) {
  const [open, setOpen] = useState(false);
  return <section className="exact-recommendation"><div className="exact-recommendation__pad"><h3>{title}</h3><p>{body}</p></div>
    <div className={`exact-expand ${open ? "exact-expand--open" : ""}`}><div className="exact-recommendation__options" aria-hidden={!open} inert={!open}><small>Other options</small>{options.map((option) => <button type="button" key={option.id} onClick={() => { onChoose?.(option.id); setOpen(false); }}><span><strong>{option.title}</strong><small>{option.detail}</small></span></button>)}</div></div>
    <footer className="exact-recommendation__footer"><span>Recommendation</span><span><button type="button" disabled={!options.length} aria-expanded={open} onClick={() => setOpen(!open)}>Alternatives</button><button type="button" onClick={onPrimary}>{primaryLabel}</button></span></footer>
  </section>;
}
