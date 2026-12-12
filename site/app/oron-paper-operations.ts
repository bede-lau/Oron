"use client";

import { useEffect, useRef, useState } from "react";
import { request } from "./oron-shared";

export type PaperMetadata = { url: string; title: string; authors: string[] };

export function usePaperOperations<Action>(disabled: boolean) {
  const [action, setAction] = useState<Action | null>(null);
  const inFlight = useRef(false);
  const lookupController = useRef<AbortController | null>(null);
  const busy = disabled || action !== null;
  useEffect(() => () => lookupController.current?.abort(), []);

  async function run(next: Action, work: () => Promise<void>, signal?: AbortSignal) {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    setAction(next);
    try {
      await work();
    } finally {
      if (!signal?.aborted) setAction(null);
      inFlight.current = false;
    }
  }

  async function lookup(next: Action, url: string, begin: () => void, receive: (paper: PaperMetadata) => void, fail: (message: string) => void) {
    const controller = new AbortController();
    await run(next, async () => {
      begin();
      lookupController.current = controller;
      try {
        const result = await request<{ paper: PaperMetadata }>("/api/wiki/papers/lookup", {
          method: "POST", body: JSON.stringify({ url }), signal: controller.signal,
        });
        if (!controller.signal.aborted) receive(result.paper);
      } catch (failure) {
        if (!controller.signal.aborted) fail(failure instanceof Error ? failure.message : "Could not load the paper title.");
      } finally {
        lookupController.current = null;
      }
    }, controller.signal);
  }

  return { action, busy, run, lookup };
}
