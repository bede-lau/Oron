import type { ClassValue } from "clsx";
import { createElement, type JSX, type ReactElement } from "react";
import { cn } from "@/lib/utils";

type SlotDefaults = { className: string; "data-slot": string };

// Keep the caller's props last, including explicit slot and accessibility overrides.
export function slotProps<Props extends { className?: ClassValue }, Defaults extends SlotDefaults>(
  defaults: Defaults,
  { className, ...props }: Props,
) {
  return { ...defaults, className: cn(defaults.className, className), ...props };
}

export function renderSlot<Props extends { className?: string }, Defaults extends SlotDefaults>(
  tag: keyof JSX.IntrinsicElements,
  defaults: Defaults,
  props: Props,
): ReactElement {
  return createElement(tag, slotProps(defaults, props));
}
