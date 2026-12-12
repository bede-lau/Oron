import { renderSlot } from "./render-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type React from "react";
import { cn } from "@/lib/utils";

const emptyMediaVariants = cva(
  "flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: {
      variant: "default",
    },
    variants: {
      variant: {
        default: "bg-transparent",
        icon: "relative flex size-9 shrink-0 items-center justify-center rounded-md border bg-card not-dark:bg-clip-padding text-foreground shadow-sm/5 before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-md)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)] [&_svg:not([class*='size-'])]:size-4.5",
      },
    },
  },
);

export function Empty(props: React.ComponentProps<"div">): React.ReactElement {
  return renderSlot("div", {
    className: "flex min-w-0 flex-1 flex-col items-center justify-center gap-6 text-balance px-6 py-12 text-center md:py-20",
    "data-slot": "empty",
  }, props);
}

export function EmptyHeader(props: React.ComponentProps<"div">): React.ReactElement {
  return renderSlot("div", {
    className: "flex max-w-sm flex-col items-center text-center",
    "data-slot": "empty-header",
  }, props);
}

export function EmptyMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof emptyMediaVariants>): React.ReactElement {
  return (
    <div
      className={cn("relative mb-6", className)}
      data-slot="empty-media"
      data-variant={variant}
      {...props}
    >
      {variant === "icon" && (
        <>
          <div
            aria-hidden="true"
            className={cn(
              emptyMediaVariants({ className, variant }),
              "pointer-events-none absolute bottom-px origin-bottom-left -translate-x-0.5 -rotate-10 scale-84 shadow-none",
            )}
          />
          <div
            aria-hidden="true"
            className={cn(
              emptyMediaVariants({ className, variant }),
              "pointer-events-none absolute bottom-px origin-bottom-right translate-x-0.5 rotate-10 scale-84 shadow-none",
            )}
          />
        </>
      )}
      <div
        className={cn(emptyMediaVariants({ className, variant }))}
        {...props}
      />
    </div>
  );
}

export function EmptyTitle(props: React.ComponentProps<"div">): React.ReactElement {
  return renderSlot("div", { className: "font-heading font-semibold text-xl", "data-slot": "empty-title" }, props);
}

export function EmptyDescription(props: React.ComponentProps<"p">): React.ReactElement {
  return renderSlot("div", {
    className: "text-muted-foreground text-sm [&>a:hover]:text-primary [&>a]:underline [&>a]:underline-offset-4 [[data-slot=empty-title]+&]:mt-1",
    "data-slot": "empty-description",
  }, props);
}

export function EmptyContent(props: React.ComponentProps<"div">): React.ReactElement {
  return renderSlot("div", {
    className: "flex w-full min-w-0 max-w-sm flex-col items-center gap-4 text-balance text-sm",
    "data-slot": "empty-content",
  }, props);
}
