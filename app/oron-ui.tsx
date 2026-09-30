"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent } from "@/components/ui/empty";
import { AlertDialog, AlertDialogPopup, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter } from "@/components/ui/alert-dialog";

export type IllustrationPage = "chat" | "brief" | "drafts" | "memory" | "sources" | "settings";
export function PageIllustration({ page, size = 80 }: { page: IllustrationPage; size?: number }) {
  return <img src={`/illustrations/${page === "brief" ? "morning-brief" : page}.png`} width={size} height={size} className="page-illustration" alt="" aria-hidden="true" loading="lazy" decoding="async" />;
}

export function EmptyState({ page, title, text, action }: { page: IllustrationPage; title: string; text: string; action?: ReactNode }) {
  return <Empty className="py-8 md:py-10"><EmptyHeader><EmptyMedia className="mb-4"><PageIllustration page={page} size={112} /></EmptyMedia><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{text}</EmptyDescription></EmptyHeader>{action && <EmptyContent>{action}</EmptyContent>}</Empty>;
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

