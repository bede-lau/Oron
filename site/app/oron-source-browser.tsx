"use client";
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Cascader, CascaderPanel, CascaderList, CascaderEmpty, CascaderStatus } from "@/components/reui/cascader/cascader";
import { CascaderNav, CascaderInput, CascaderBreadcrumb } from "@/components/reui/cascader/cascader-nav";
import { CascaderItems } from "@/components/reui/cascader/cascader-item";
import type { CascaderNode } from "@/components/reui/cascader/cascader-types";
export default function SourceBrowser({ sources }: { sources: { id: string; title: string; provider: string; status: string }[] }) {
  const [value, setValue] = useState("");
  const groups = new Map<string, CascaderNode[]>();
  sources.forEach((source) => {
    const group = groups.get(source.provider) || [];
    group.push({ value: source.id, label: source.title, description: source.status.replaceAll("_", " ") });
    groups.set(source.provider, group);
  });
  const providerNames: Record<string, string> = { note: "Notebook", github: "GitHub", notion: "Notion", gmail: "Gmail", drive: "Google Docs" };
  const items = [...groups].map(([provider, children]) => ({ value: `provider:${provider}`, label: providerNames[provider] || provider, children }));
  return <Cascader inline items={items} value={value} onValueChange={(next) => {
    setValue(next);
    const row = document.getElementById(`source-${next}`);
    row?.scrollIntoView({ block: "center", behavior: "instant" });
    row?.focus({ preventScroll: true });
  }}><Card><CascaderPanel><CascaderNav><CascaderInput aria-label="Find a connected source" placeholder="Find a source…" /></CascaderNav><CascaderBreadcrumb /><CascaderEmpty /><CascaderList maxHeight={220}><CascaderItems /></CascaderList><CascaderStatus /></CascaderPanel></Card></Cascader>;
}
