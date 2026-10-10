"use client";

import { Badge } from "@/components/reui/badge";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";
import { TrendingUpIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";

/** Ready for a future feature with real data; no demonstration revenue is shown in Oron. */
export function ChartBar({ title, description, data, seriesLabel, change, formatValue = value => Number(value).toLocaleString() }: {
  title: string;
  description: string;
  data: { label: string; value: number }[];
  seriesLabel: string;
  change?: string;
  formatValue?: (value: number) => string;
}) {
  const config = { value: { label: seriesLabel, color: "var(--chart-1)" } } satisfies ChartConfig;
  return <Card className="w-full max-w-md"><CardHeader><CardTitle className="flex items-center gap-2">{title}{change && <Badge variant="success-light"><TrendingUpIcon aria-hidden="true" />{change}</Badge>}</CardTitle><CardDescription>{description}</CardDescription></CardHeader><CardContent><ChartContainer config={config}><BarChart accessibilityLayer data={data}><CartesianGrid vertical={false} /><XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} /><ChartTooltip cursor={false} content={<ChartTooltipContent indicator="dot" className="min-w-40 gap-2.5" labelFormatter={label => <div className="border-border/50 mb-0.5 flex flex-col gap-0.5 border-b pb-2"><span className="text-xs font-medium">{label}</span></div>} formatter={value => <div className="flex w-full items-center justify-between gap-2"><div className="flex items-center gap-1.5"><div className="bg-chart-1 h-2.5 w-2.5 shrink-0 rounded-xs" /><span className="text-muted-foreground">{seriesLabel}</span></div><span className="text-foreground font-semibold">{formatValue(Number(value))}</span></div>} />} /><Bar dataKey="value" fill="var(--color-value)" radius={4} /></BarChart></ChartContainer></CardContent></Card>;
}
