"use client";

import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar";
import type React from "react";
import { slotProps } from "./render-slot";

export function Avatar(props: AvatarPrimitive.Root.Props): React.ReactElement {
  return <AvatarPrimitive.Root {...slotProps({
    className: "relative isolate inline-flex size-8 shrink-0 select-none items-center justify-center overflow-hidden rounded-full bg-background align-middle font-medium text-xs",
    "data-slot": "avatar",
  }, props)} />;
}

export function AvatarImage(props: AvatarPrimitive.Image.Props): React.ReactElement {
  return <AvatarPrimitive.Image {...slotProps({
    className: "absolute inset-0 z-10 size-full object-cover data-error:invisible data-loading:invisible",
    "data-slot": "avatar-image",
  }, props)} />;
}

export function AvatarFallback(props: AvatarPrimitive.Fallback.Props): React.ReactElement {
  return <AvatarPrimitive.Fallback {...slotProps({
    className: "absolute inset-0 flex size-full items-center justify-center rounded-full bg-muted",
    "data-slot": "avatar-fallback",
  }, props)} />;
}

export { AvatarPrimitive };
