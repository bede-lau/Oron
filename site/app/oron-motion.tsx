"use client";

import { useEffect, useSyncExternalStore, type RefObject } from "react";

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
