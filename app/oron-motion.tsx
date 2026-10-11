"use client";

import { useEffect, useRef, useSyncExternalStore, type RefObject } from "react";

const motionQuery = "(prefers-reduced-motion: reduce)";

function subscribeMotion(onChange: () => void) {
  const query = window.matchMedia(motionQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function useReducedMotion() {
  return useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia(motionQuery).matches,
    () => true,
  );
}

export function usePageMotion(
  container: RefObject<HTMLElement | null>,
  page: string,
  ready: boolean,
) {
  const reducedMotion = useReducedMotion();
  useEffect(() => {
    if (!ready || reducedMotion) return;
    const surface = container.current?.querySelector(".workspace-view:not([hidden])");
    if (!surface) return;
    let cancelled = false;
    let cleanup = () => {};

    void import("gsap").then(({ default: gsap }) => {
      if (cancelled) return;
      const milliseconds = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--d-enter")) || 220;
      const tween = gsap.fromTo(surface, { opacity: 0, y: 4 }, {
        opacity: 1,
        y: 0,
        duration: milliseconds / 1000,
        ease: "power2.out",
        clearProps: "opacity,transform",
      });
      cleanup = () => {
        tween.kill();
        gsap.set(surface, { clearProps: "opacity,transform" });
      };
    });

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [container, page, ready, reducedMotion]);
}

const hintPrompts = [
  "What deserves my attention today?",
  "Turn an idea into a practical plan…",
  "Help me write a thoughtful reply…",
  "Find the thread in my notes…",
  "Let’s think through a decision…",
];
const staticHint = "Ask Oron anything…";

export function PromptHint({ active }: { active: boolean }) {
  const text = useRef<HTMLSpanElement>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    const element = text.current;
    if (!element) return;
    element.textContent = staticHint;
    if (!active || reducedMotion) return;
    let cancelled = false;
    let cleanup = () => {};

    void import("gsap").then(({ default: gsap }) => {
      if (cancelled) return;
      /* Discrete character changes are ambient motion. Input, focus, navigation,
         a hidden tab, and reduced motion all stop the loop. */
      const timeline = gsap.timeline({ repeat: -1, repeatDelay: .35 });
      for (const phrase of hintPrompts) {
        const cursor = { count: 0 };
        const render = () => { element.textContent = phrase.slice(0, Math.round(cursor.count)); };
        timeline.call(() => { element.textContent = ""; })
          .to(cursor, { count: phrase.length, duration: phrase.length * .045, ease: "none", onUpdate: render })
          .to({}, { duration: 1.6 })
          .to(cursor, { count: 0, duration: phrase.length * .024, ease: "none", onUpdate: render })
          .to({}, { duration: .4 });
      }
      const syncVisibility = () => { timeline.paused(document.hidden); };
      syncVisibility();
      document.addEventListener("visibilitychange", syncVisibility);
      cleanup = () => {
        document.removeEventListener("visibilitychange", syncVisibility);
        timeline.kill();
        element.textContent = staticHint;
      };
    });

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [active, reducedMotion]);

  return (
    <span className="prompt-hint" data-animated={active && !reducedMotion} aria-hidden="true">
      <span ref={text}>{staticHint}</span><i />
    </span>
  );
}
