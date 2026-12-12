"use client";

// Adapted from the REUI Cascader, copyright Keenthemes Inc, under the MIT
// license in ../licenses/REUI-LICENSE.txt.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { useDirection } from "@base-ui/react/direction-provider";
import type { BaseUIEvent } from "@base-ui/react/types";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";

type Source = { id: string; title: string; provider: string; status: string };
type SourceRow = { value: string; label: string; description: string; provider: string };
type ProviderRow = { value: string; label: string; provider: string; children: SourceRow[] };
type Row = SourceRow | ProviderRow;

const providerLabels = new Map([
  ["note", "Notebook"], ["github", "GitHub"], ["notion", "Notion"], ["gmail", "Gmail"], ["drive", "Google Docs"],
]);
const noRows: Row[] = [];
const rowClass = "data-highlighted:bg-accent data-highlighted:text-accent-foreground not-data-[variant=destructive]:data-highlighted:**:text-accent-foreground [&_svg:not([class*='size-'])]:size-4 rounded-md py-1 relative flex w-full cursor-default items-center outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [--cascader-row-inset:6px] gap-2 text-sm";
const viewportClass = "size-full min-h-0 **:data-[slot=scroll-area-viewport]:h-full **:data-[slot=scroll-area-viewport]:overscroll-contain **:data-[slot=scroll-area-viewport]:scroll-py-[max(var(--cascader-list-pad,4px),4px)]";

function providersFor(sources: Source[]) {
  const groups = new Map<string, ProviderRow>();
  for (const { id, title, provider, status } of sources) {
    let group = groups.get(provider);
    if (!group) {
      group = { value: `provider:${provider}`, label: providerLabels.get(provider) ?? provider, provider, children: [] };
      groups.set(provider, group);
    }
    group.children.push({ value: id, label: title, description: status.replaceAll("_", " "), provider });
  }
  return groups;
}

function itemCount(count: number) {
  return `${count} ${count === 1 ? "item" : "items"}`;
}

function isRtl(element: Element, direction: string) {
  if (direction === "rtl") return true;
  const explicit = element.closest("[dir]")?.getAttribute("dir")?.toLowerCase();
  return (explicit === "rtl" || explicit === "ltr" ? explicit : getComputedStyle(element).direction) === "rtl";
}

function PickerOption({ row, index, size, navigate }: { row: Row; index: number; size: number; navigate: (provider: string) => void }) {
  const branch = "children" in row;
  return (
    <Combobox.Item
      data-slot="cascader-item"
      data-depth={0}
      data-branch={branch || undefined}
      value={row}
      aria-setsize={size}
      aria-posinset={index + 1}
      {...(branch ? { "aria-haspopup": "listbox" as const } : {})}
      className={cn(rowClass, "ps-[var(--cascader-row-inset,8px)]!", branch
        ? "pe-[var(--cascader-row-inset,8px)]!"
        : "pe-[calc(var(--cascader-row-inset,8px)*2_+_16px)]!")}
      onClick={event => {
        if (!branch) return;
        event.preventBaseUIHandler();
        navigate(row.provider);
      }}
      onMouseUp={event => {
        if (branch) event.preventBaseUIHandler();
      }}
    >
      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="w-full truncate text-start">{row.label}</span>
        {!branch && row.description && <span data-slot="cascader-item-description" className="text-muted-foreground w-full truncate text-start text-xs">{row.description}</span>}
      </span>
      {branch ? (
        <>
          <span data-slot="cascader-item-details" className="sr-only">, {itemCount(row.children.length)}, submenu</span>
          <span data-slot="cascader-item-trailing" aria-hidden="true" className="text-muted-foreground ms-auto flex shrink-0 items-center gap-1 text-xs tabular-nums">
            <span data-slot="cascader-item-count">{row.children.length}</span>
            <span data-slot="cascader-item-chevron" data-state="idle" className="-me-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm">
              <ChevronRightIcon aria-hidden="true" className="size-4 rtl:-scale-x-100" />
            </span>
          </span>
        </>
      ) : (
        <Combobox.ItemIndicator render={<span data-slot="cascader-item-indicator" className="pointer-events-none absolute flex items-center justify-center size-4 end-[var(--cascader-row-inset,8px)]! rtl:right-auto!" />}>
          <CheckIcon aria-hidden="true" data-slot="cascader-item-check" className="pointer-events-none text-foreground! **:text-foreground!" />
        </Combobox.ItemIndicator>
      )}
    </Combobox.Item>
  );
}

export default function SourceBrowser({ sources }: { sources: Source[] }) {
  const groups = useMemo(() => providersFor(sources), [sources]);
  const [provider, setProvider] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [announcementSequence, setAnnouncementSequence] = useState(0);
  const highlighted = useRef<Row | null>(null);
  const group = provider === null ? undefined : groups.get(provider);
  const selectedSource = sources.find(source => source.id === selectedId);
  const selected = selectedSource ? groups.get(selectedSource.provider)?.children.find(row => row.value === selectedId) ?? null : null;
  const listId = `${useId()}-column-0`, hintId = `${listId}-hint`;
  const direction = useDirection();
  const hintRef = useRef<HTMLSpanElement>(null);
  const [rightToLeft, setRightToLeft] = useState(false);
  useLayoutEffect(() => {
    if (hintRef.current) setRightToLeft(isRtl(hintRef.current, direction));
  }, [direction]);

  const filter = query.trim().toLocaleLowerCase();
  const rows = useMemo(() => {
    const level = provider === null ? [...groups.values()] : group?.children ?? noRows;
    return filter ? level.filter(row => row.label.toLocaleLowerCase().includes(filter)) : level;
  }, [groups, provider, group, filter]);

  // One empty list frame resets the previous level's virtual focus in Base UI.
  const [swap, setSwap] = useState({ provider, active: false });
  if (swap.provider !== provider) setSwap({ provider, active: true });
  useLayoutEffect(() => {
    // Let Base UI clear its index, then refill before the browser paints.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (swap.active) setSwap({ provider: swap.provider, active: false });
  }, [swap]);

  const levelLabel = group?.label ?? "Top level";
  const message = filter
    ? (rows.length === 0 ? "No results found." : `${rows.length} ${rows.length === 1 ? "result" : "results"}`)
    : `${levelLabel}${group ? ", level 2" : ""}, ${itemCount(rows.length)}`;
  const target = message + "\u2060".repeat(announcementSequence % 2);
  const [announcement, setAnnouncement] = useState(target);
  if (!filter && announcement !== target) setAnnouncement(target);
  useEffect(() => {
    if (!filter) return;
    const timer = setTimeout(() => setAnnouncement(target), 150);
    return () => clearTimeout(timer);
  }, [filter, query, target]);

  function navigate(next: string | null) {
    setProvider(next);
    setQuery("");
    setAnnouncementSequence(sequence => sequence + 1);
  }

  function handleLevelKey(event: BaseUIEvent<KeyboardEvent<HTMLInputElement>>) {
    if (event.defaultPrevented) return;
    const field = event.currentTarget;
    const active = highlighted.current;
    if (event.key === "Enter") {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        event.preventBaseUIHandler();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !active || "children" in active) return;

      // Use the actual option so keyboard activation shares Base UI's pointer selection path.
      const rowId = field.getAttribute("aria-activedescendant");
      const row = rowId ? field.ownerDocument.getElementById(rowId) : null;
      const list = field.ownerDocument.getElementById(listId);
      if (row && list?.contains(row) && row.matches('[role="option"][data-slot="cascader-item"]:not([data-branch])')) {
        event.preventBaseUIHandler();
        event.preventDefault();
        event.stopPropagation();
        row.click();
      }
      return;
    }

    const rtl = isRtl(field, direction);
    const forward = rtl ? "ArrowLeft" : "ArrowRight";
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    const atEnd = field.selectionStart === query.length && field.selectionEnd === query.length;
    const atStart = field.selectionStart === 0 && field.selectionEnd === 0;
    if (event.key === forward && atEnd && active && "children" in active) {
      event.preventDefault();
      navigate(active.provider);
    } else if (provider !== null && ((event.key === back && atStart) || (event.key === "Backspace" && !query))) {
      event.preventDefault();
      navigate(null);
    }
  }

  return (
    <Combobox.Root<Row>
      inline
      items={rows}
      filteredItems={swap.active ? noRows : rows}
      filter={null}
      value={selected}
      itemToStringLabel={row => row?.label ?? ""}
      itemToStringValue={row => row?.value ?? ""}
      isItemEqualToValue={(row, value) => row?.value === value?.value}
      onValueChange={(next, details) => {
        if (!next) return;
        if ("children" in next) {
          details.cancel();
          navigate(next.provider);
          return;
        }
        if (next.value !== selectedId) {
          setSelectedId(next.value);
          const article = document.getElementById(`source-${next.value}`);
          article?.scrollIntoView({ block: "center", behavior: "instant" });
          article?.focus({ preventScroll: true });
        }
        setOpen(false);
      }}
      open={open}
      onOpenChange={(next, details) => {
        if (details.isCanceled) return;
        setOpen(next);
        // Base UI has already applied the edit to the visible level's query.
        if (next && details.reason === "input-change") return;
        setQuery("");
        if (next) setProvider(selected?.provider ?? null);
      }}
      inputValue={query}
      onInputValueChange={setQuery}
      onItemHighlighted={row => { highlighted.current = row ?? null; }}
    >
      <Card>
        <div data-slot="cascader-panel" data-mode="drill" className="flex max-h-full min-h-0 w-full flex-col">
          <div data-slot="cascader-nav" className="border-border/60 flex shrink-0 flex-col gap-1 border-b px-1.5 py-1">
            <div data-slot="cascader-input-row" className="flex shrink-0 items-center gap-1 h-8">
              {provider !== null && <button type="button" data-slot="cascader-back" aria-label="Back" onClick={() => navigate(null)} className="text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring/50 flex shrink-0 items-center justify-center rounded-md outline-hidden transition-colors focus-visible:ring-2 size-6">
                <ChevronLeftIcon aria-hidden="true" className="size-4 rtl:-scale-x-100" />
              </button>}
              <Combobox.Input data-slot="cascader-input" aria-label="Find a connected source" aria-describedby={hintId} aria-expanded aria-controls={listId} placeholder="Find a source…" onKeyDown={handleLevelKey} className={cn("placeholder:text-muted-foreground h-full w-full min-w-0 flex-1 bg-transparent px-1.5 text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50", provider !== null && "ps-0")} />
              <span id={hintId} ref={hintRef} className="sr-only">
                Use the {rightToLeft ? "Left" : "Right"} Arrow key to open a branch and the {rightToLeft ? "Right" : "Left"} Arrow key to go back.
              </span>
            </div>
          </div>
          {group && <nav data-slot="cascader-breadcrumb" aria-label="Breadcrumb" className="text-muted-foreground flex min-w-0 shrink-0 items-center gap-0.5 pt-1.5 pb-0.5 text-xs px-2.5">
            <span data-slot="cascader-breadcrumb-item" aria-current="page" className="max-w-32 truncate text-foreground font-medium">{group.label}</span>
          </nav>}
          <Combobox.Empty data-slot="cascader-empty" data-state="empty" role={undefined} aria-live={undefined} aria-atomic={undefined} className="text-muted-foreground hidden w-full justify-center py-2 text-center group-data-empty/combobox-content:flex text-sm">No results found.</Combobox.Empty>
          <div data-slot="cascader-list-shell" style={{ "--cascader-max-height": "220px" } as CSSProperties} className="relative flex max-h-full min-h-0 [--cascader-list-pad:4px]">
            <div data-slot="cascader-list-bounds" className="flex w-full min-w-0 flex-col overscroll-contain max-h-[min(var(--available-height,100vh),var(--cascader-max-height,24rem))]">
              <ScrollArea className={viewportClass}>
                <Combobox.List data-slot="cascader-list" aria-label={levelLabel} id={listId} className="p-(--cascader-list-pad,4px) data-empty:p-0">
                  {rows.map((row, index) => <PickerOption key={row.value} row={row} index={index} size={rows.length} navigate={navigate} />)}
                </Combobox.List>
              </ScrollArea>
            </div>
          </div>
          <Combobox.Status data-slot="cascader-status" className="sr-only">{announcement}</Combobox.Status>
        </div>
      </Card>
    </Combobox.Root>
  );
}
