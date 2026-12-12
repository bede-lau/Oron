import { createElement, type JSX, type ReactElement } from "react";
import { cn } from "@/lib/utils";

type SlotDefaults = { className: string; "data-slot": string };

export function renderSlot<Props extends { className?: string }, Defaults extends SlotDefaults>(
  tag: keyof JSX.IntrinsicElements,
  defaults: Defaults,
  { className, ...props }: Props,
): ReactElement {
  return createElement(tag, { ...defaults, className: cn(defaults.className, className), ...props });
}
