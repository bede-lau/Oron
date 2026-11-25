"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BookOpenText, Layers2, ShoppingBag, MessageSquareText, SlidersHorizontal, SquarePen, Sunrise } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent } from "@/components/ui/empty";
import { AlertDialog, AlertDialogPopup, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter } from "@/components/ui/alert-dialog";

export type IllustrationPage = "chat" | "brief" | "drafts" | "memory" | "sources" | "shopping" | "settings";
const pageIcons = { chat: MessageSquareText, brief: Sunrise, drafts: SquarePen, memory: BookOpenText, sources: Layers2, shopping: ShoppingBag, settings: SlidersHorizontal };
export function PageIllustration({ page, size = 56 }: { page: IllustrationPage; size?: number }) {
  const toneId = `page-tone-${useId().replaceAll(":", "")}`;
  const Icon = pageIcons[page];
  return <svg className="page-illustration" data-page-icon={page} width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true" focusable="false"><defs><linearGradient id={toneId} x1="8" y1="4" x2="54" y2="62" gradientUnits="userSpaceOnUse"><stop stopColor="var(--page-icon-light)" /><stop offset="1" stopColor="var(--page-icon-shade)" /></linearGradient></defs><rect x="1" y="1" width="62" height="62" rx="16" fill={`url(#${toneId})`} stroke="var(--border)" /><path d="M15 4H49" stroke="var(--page-icon-highlight)" strokeLinecap="round" /><Icon x={16} y={16} width={32} height={32} strokeWidth={1.5} className="page-icon-glyph" /></svg>;
}

export function EmptyState({ page, title, text, action }: { page: IllustrationPage; title: string; text: string; action?: ReactNode }) {
  return <Empty className="py-8 md:py-10"><EmptyHeader><EmptyMedia className="mb-4"><PageIllustration page={page} size={72} /></EmptyMedia><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{text}</EmptyDescription></EmptyHeader>{action && <EmptyContent>{action}</EmptyContent>}</Empty>;
}

type Confirm = (description: string) => Promise<boolean>;
const ConfirmContext = createContext<Confirm | null>(null);
export function useConfirm() {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("Confirmation needs its provider.");
  return confirm;
}
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [description, setDescription] = useState<string | null>(null);
  const resolve = useRef<((value: boolean) => void) | null>(null);
  const confirm = useCallback<Confirm>((text) => new Promise((done) => {
    resolve.current?.(false);
    resolve.current = done;
    setDescription(text);
  }), []);
  const settle = useCallback((value: boolean) => {
    resolve.current?.(value);
    resolve.current = null;
    setDescription(null);
  }, []);
  useEffect(() => () => resolve.current?.(false), []);
  return <ConfirmContext.Provider value={confirm}>{children}<AlertDialog open={description !== null} onOpenChange={(open) => { if (!open) settle(false); }}><AlertDialogPopup bottomStickOnMobile={false}><AlertDialogHeader><AlertDialogTitle>Confirm this change</AlertDialogTitle><AlertDialogDescription>{description}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><Button variant="outline" onClick={() => settle(false)} autoFocus>Cancel</Button><Button variant="destructive" onClick={() => settle(true)}>Confirm</Button></AlertDialogFooter></AlertDialogPopup></AlertDialog></ConfirmContext.Provider>;
}
