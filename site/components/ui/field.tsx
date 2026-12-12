"use client";

import { Field as FieldPrimitive } from "@base-ui/react/field";
import type React from "react";
import { slotProps } from "./render-slot";

export function Field(props: FieldPrimitive.Root.Props): React.ReactElement {
  return <FieldPrimitive.Root {...slotProps({
    className: "flex flex-col items-start gap-2",
    "data-slot": "field",
  }, props)} />;
}

export function FieldLabel(props: FieldPrimitive.Label.Props): React.ReactElement {
  return <FieldPrimitive.Label {...slotProps({
    className: "inline-flex items-center gap-2 font-medium text-base/4.5 text-foreground data-disabled:opacity-64 sm:text-sm/4",
    "data-slot": "field-label",
  }, props)} />;
}
