"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";

type Resolution = void | boolean | Promise<void | boolean>;
type QuestionHandler = (value: string) => Resolution;
type DismissHandler = () => Resolution;

/** One supplied approval-card question, bound to a parent-owned answer or dismissal. */
export function ExactQuestion({ question, onAnswer, onDismiss, disabled = false, options, primaryLabel = "Continue" }: { question: string; onAnswer: QuestionHandler; onDismiss?: DismissHandler; disabled?: boolean; options?: string[]; primaryLabel?: string }) {
  const [value, setValue] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [pending, setPending] = useState(false);
  const [pendingAction, setPendingAction] = useState<"answer" | "dismiss" | null>(null);
  const [error, setError] = useState("");
  const id = useId();
  const answer = selected ?? value.trim();
  const unavailable = disabled || pending;

  const visible = (element: HTMLElement) => element.getClientRects().length > 0;
  const captureFallbackFocus = () => {
    const composer = Array.from(document.querySelectorAll<HTMLElement>('[aria-label="Message Oron"]')).find(visible);
    if (composer) return composer;
    const heading = Array.from(document.querySelectorAll<HTMLElement>(".workspace-view:not([hidden]) h1, h1")).find(visible);
    if (heading) heading.tabIndex = -1;
    return heading;
  };
  const restoreFallbackFocus = (target: HTMLElement | undefined) => {
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement && active.isConnected) return;
      if (target?.isConnected && visible(target)) target.focus({ preventScroll: true });
    });
  };
  const completeDismissal = (target: HTMLElement | undefined) => {
    setDismissed(true);
    restoreFallbackFocus(target);
  };

  const resolve = async (handler: () => Resolution, action: "answer" | "dismiss") => {
    if (unavailable) return;
    const fallbackFocus = captureFallbackFocus();
    setPending(true);
    setPendingAction(action);
    setError("");
    try {
      const result = await handler();
      if (result === false) {
        setError(action === "answer" ? "Couldn’t continue. Try again or open the original chat." : "Couldn’t dismiss this question. Try again.");
        return;
      }
      completeDismissal(fallbackFocus);
    } catch {
      setError(action === "answer" ? "Couldn’t continue. Try again or open the original chat." : "Couldn’t dismiss this question. Try again.");
    } finally {
      setPending(false);
      setPendingAction(null);
    }
  };
  const submit = () => { if (answer) void resolve(() => onAnswer(answer), "answer"); };
  const dismiss = () => { if (onDismiss) void resolve(onDismiss, "dismiss"); else completeDismissal(captureFallbackFocus()); };
  const onEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  if (dismissed) return null;
  return <section className="exact-question" aria-label="Question for you" aria-busy={pending || undefined}>
    <button type="button" className="exact-question__dismiss" disabled={unavailable} onClick={dismiss} aria-label="Dismiss question"><X size={14} /></button>
    <div className="exact-question__pad"><p>{question}</p>
      {options?.length ? <fieldset className="exact-question__choices" disabled={unavailable}><legend className="sr-only">Choose an answer</legend>{options.map((option) => <label key={option}><input type="radio" name={id} value={option} checked={selected === option} onChange={() => { setSelected(option); setValue(""); }} /><span aria-hidden="true" />{option}</label>)}</fieldset> : null}
      <label className="exact-question__input" htmlFor={id}><span className="sr-only">Your answer</span><input id={id} maxLength={12000} value={value} disabled={unavailable} onChange={(event) => { setValue(event.target.value); if (event.target.value) setSelected(null); }} onKeyDown={onEnter} placeholder={options?.length ? "Or type your own answer…" : "Type your answer…"} /></label>
      {error && <p className="exact-question__error" role="alert">{error}</p>}
    </div>
    <footer className="exact-question__footer"><span><button type="button" disabled={unavailable} onClick={() => { if (onDismiss) void resolve(onDismiss, "dismiss"); else void resolve(() => onAnswer(""), "dismiss"); }}>{pendingAction === "dismiss" ? "Dismissing…" : "Skip"}</button><button type="button" disabled={unavailable || !answer} onClick={submit}>{pendingAction === "answer" ? "Continuing…" : <>{primaryLabel} <span aria-hidden="true">↵</span></>}</button></span></footer>
  </section>;
}
