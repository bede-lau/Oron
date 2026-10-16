"use client";

import { useId, useState } from "react";
import { Check, X } from "lucide-react";

/** One supplied approval-card question, bound to the parent answer handler. */
export function ExactQuestion({ question, onAnswer, disabled = false, options }: { question: string; onAnswer: (value: string) => void; disabled?: boolean; options?: string[] }) {
  const [value, setValue] = useState(""); const [selected, setSelected] = useState<string | null>(null); const [dismissed, setDismissed] = useState(false); const id = useId();
  const answer = selected ?? value.trim();
  const submit = () => { if (answer && !disabled) { onAnswer(answer); setDismissed(true); } };
  if (dismissed) return null;
  return <section className="exact-question" aria-label="Question for you">
    <button type="button" className="exact-question__dismiss" onClick={() => setDismissed(true)} aria-label="Dismiss question"><X size={14} /></button>
    <div className="exact-question__pad"><p>{question}</p>
      {options?.length ? <div className="exact-question__choices" role="radiogroup" aria-label={question}>{options.map((option) => <button key={option} type="button" role="radio" aria-checked={selected === option} disabled={disabled} onClick={() => setSelected(option)}><span>{selected === option && <Check size={12} />}</span>{option}</button>)}</div> : <label className="exact-question__input" htmlFor={id}><span className="sr-only">Your answer</span><input id={id} maxLength={12000} value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") submit(); }} placeholder="Something else…" /></label>}
    </div>
    <footer className="exact-question__footer"><span><button type="button" disabled={disabled} onClick={() => { onAnswer(""); setDismissed(true); }}>Skip</button><button type="button" disabled={disabled || !answer} onClick={submit}>Continue <span aria-hidden="true">↵</span></button></span></footer>
  </section>;
}
