"use client";

import { Autocomplete } from "@base-ui/react/autocomplete";
import { SearchIcon } from "lucide-react";
import type * as React from "react";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { renderSlot } from "./render-slot";

export function Command({
  autoHighlight = "always",
  keepHighlight = true,
  ...props
}: React.ComponentProps<typeof Autocomplete.Root>): React.ReactElement {
  return (
    <Autocomplete.Root
      autoHighlight={autoHighlight}
      inline
      keepHighlight={keepHighlight}
      open
      {...props}
    />
  );
}

export function CommandInput({
  className,
  placeholder,
  ...props
}: Omit<Autocomplete.Input.Props, "size">): React.ReactElement {
  return (
    <div className="px-2.5 py-1.5">
      <Autocomplete.InputGroup
        className="relative not-has-[>*.w-full]:w-fit w-full text-foreground has-disabled:opacity-64"
        data-slot="autocomplete-input-group"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 start-px z-10 flex items-center ps-[calc(--spacing(3)-1px)] opacity-80 has-[+[data-size=sm]]:ps-[calc(--spacing(2.5)-1px)] [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:-mx-0.5"
          data-slot="autocomplete-start-addon"
        >
          <SearchIcon />
        </div>
        <Autocomplete.Input
          className={cn(
            "data-[size=sm]:*:data-[slot=autocomplete-input]:ps-[calc(--spacing(7.5)-1px)] *:data-[slot=autocomplete-input]:ps-[calc(--spacing(8.5)-1px)] sm:data-[size=sm]:*:data-[slot=autocomplete-input]:ps-[calc(--spacing(7)-1px)] sm:*:data-[slot=autocomplete-input]:ps-[calc(--spacing(8)-1px)]",
            "has-[+[data-slot=autocomplete-trigger],+[data-slot=autocomplete-clear]]:*:data-[slot=autocomplete-input]:pe-7",
            cn("border-transparent! bg-transparent! shadow-none before:hidden has-focus-visible:ring-0", className),
          )}
          data-slot="autocomplete-input"
          render={<Input nativeInput size="lg" />}
          autoFocus
          placeholder={placeholder}
          {...props}
        />
      </Autocomplete.InputGroup>
    </div>
  );
}

export function CommandList({
  className,
  ...props
}: Autocomplete.List.Props): React.ReactElement {
  return (
    <ScrollArea overscrollContain scrollbarGutter scrollFade>
      <Autocomplete.List
        className={cn("not-empty:scroll-py-1 not-empty:p-1 in-data-has-overflow-y:pe-3", cn("not-empty:scroll-py-2 not-empty:p-2", className))}
        data-slot="command-list"
        {...props}
      />
    </ScrollArea>
  );
}

export function CommandEmpty({
  className,
  ...props
}: Autocomplete.Empty.Props): React.ReactElement {
  return (
    <Autocomplete.Empty
      className={cn("not-empty:p-2 text-center text-base text-muted-foreground sm:text-sm", cn("not-empty:py-6", className))}
      data-slot="command-empty"
      {...props}
    />
  );
}

export function CommandItem({
  className,
  children,
  ...props
}: Autocomplete.Item.Props): React.ReactElement {
  return (
    <Autocomplete.Item
      className={cn(
        "flex min-h-8 cursor-default select-none items-center rounded-sm px-2 py-1 text-base outline-none data-disabled:pointer-events-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-64 sm:min-h-7 sm:text-sm",
        cn("py-1.5", className),
      )}
      data-slot="command-item"
      {...props}
    >
      {children}
    </Autocomplete.Item>
  );
}

export function CommandShortcut(props: React.ComponentProps<"kbd">): React.ReactElement {
  return renderSlot("kbd", {
    className: "ms-auto font-medium font-sans text-muted-foreground/72 text-xs tracking-widest",
    "data-slot": "command-shortcut",
  }, props);
}

export function CommandFooter(props: React.ComponentProps<"div">): React.ReactElement {
  return renderSlot("div", {
    className: "flex items-center justify-between gap-2 rounded-b-[calc(var(--radius-2xl)-1px)] border-t px-5 py-3 text-muted-foreground text-xs",
    "data-slot": "command-footer",
  }, props);
}
