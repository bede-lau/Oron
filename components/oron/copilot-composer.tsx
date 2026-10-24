"use client";

import { ArrowUp, LoaderCircle } from "lucide-react";
import { createContext, forwardRef, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ClipboardEventHandler, type ReactNode, type RefObject, type TextareaHTMLAttributes } from "react";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import { InputGroup } from "@/components/ui/input-group";
import { Textarea } from "@/components/ui/textarea";
import { loadCopilotUi } from "./copilot-sdk";

type ComposerBridge = {
  value: string;
  busy: boolean;
  hasAttachments: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSend: (text: string) => void | Promise<void>;
  onPaste: ClipboardEventHandler<HTMLTextAreaElement>;
};

const BridgeContext = createContext<ComposerBridge | null>(null);
function useBridge() {
  const value = useContext(BridgeContext);
  if (!value) throw new Error("Oron composer controls need their input bridge.");
  return value;
}

// Stable slots preserve the SDK's input ref, sizing and IME handling while
// retaining Oron's authenticated transport and existing file-only sends.
const ComposerTextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function ComposerTextArea({ onKeyDown, ...props }, sdkRef) {
  const { textareaRef: appRef, hasAttachments, busy, onPaste, value, onSend } = useBridge();
  const setRef = useCallback((node: HTMLTextAreaElement | null) => {
    appRef.current = node;
    if (typeof sdkRef === "function") sdkRef(node);
    else if (sdkRef) sdkRef.current = node;
  }, [appRef, sdkRef]);

  return <Textarea {...props} unstyled ref={setRef} rows={1}
    className="oron-copilot-textarea" aria-label="Message Oron" aria-describedby="composer-help"
    placeholder={hasAttachments ? "Ask about these files…" : "Message Oron…"}
    readOnly={busy} onPaste={onPaste}
    onKeyDown={event => {
      const composing = event.nativeEvent.isComposing || event.keyCode === 229;
      if (busy) {
        if (event.key === "Enter" && !event.shiftKey && !composing) event.preventDefault();
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !composing && !value.trim() && hasAttachments) {
        event.preventDefault();
        void onSend("");
        return;
      }
      onKeyDown?.(event);
    }} />;
});

function ComposerSendButton({ onClick, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const bridge = useBridge();
  const { disabled: sdkDisabled, children: sdkChildren, ...buttonProps } = props;
  void sdkDisabled; void sdkChildren;
  const label = "Send message";
  return <Button {...buttonProps} type="button" variant="default" className="send-button"
    aria-label={label} title={bridge.busy ? "Please wait" : label}
    disabled={bridge.busy || (!bridge.value.trim() && !bridge.hasAttachments)}
    onClick={event => {
      if (bridge.busy) return;
      if (!bridge.value.trim() && bridge.hasAttachments) void bridge.onSend("");
      else onClick?.(event);
    }}>
    {bridge.busy ? <LoaderCircle className="composer-send-spinner" size={18} aria-hidden="true" /> : <ArrowUp size={20} aria-hidden="true" />}
  </Button>;
}

export function OronCopilotComposer({ value, onChange, onSend, onPaste, textareaRef, busy, hasAttachments, addControl, footerControl }: ComposerBridge & {
  onChange: (text: string) => void;
  addControl: ReactNode;
  /** Live skills/model controls render in the PromptBar command row. */
  footerControl?: ReactNode;
}) {
  const [SdkInput, setSdkInput] = useState<typeof import("@copilotkit/react-core/v2").CopilotChatInput | null>(null);
  const pendingFocus = useRef<{ start: number; end: number } | null>(null);
  // The SDK clears its controlled value (onChange("")) right after onSubmitMessage,
  // whatever the submit outcome. Only the owning parent may clear the draft, and it
  // does so after durable acceptance, so that one synthetic clear is swallowed; any
  // other change (typing, a real clear, IME) passes through untouched.
  const swallowSdkClear = useRef(false);
  const submitFromSdk = (text: string) => {
    swallowSdkClear.current = true;
    if (!busy) void onSend(text);
  };
  const changeFromSdk = (text: string) => {
    if (swallowSdkClear.current) {
      swallowSdkClear.current = false;
      if (text === "") return;
    }
    onChange(text);
  };
  useEffect(() => {
    let active = true;
    void loadCopilotUi().then(ui => {
      if (!active) return;
      const node = textareaRef.current;
      if (node && document.activeElement === node) pendingFocus.current = { start: node.selectionStart, end: node.selectionEnd };
      setSdkInput(() => ui.CopilotChatInput);
    }).catch(() => { /* The same controlled form remains usable if the SDK chunk cannot load. */ });
    return () => { active = false; };
  }, [textareaRef]);
  useLayoutEffect(() => {
    if (!SdkInput || !pendingFocus.current || !textareaRef.current) return;
    const { start, end } = pendingFocus.current;
    textareaRef.current.focus({ preventScroll: true });
    textareaRef.current.setSelectionRange(start, end);
    pendingFocus.current = null;
  }, [SdkInput, textareaRef]);

  const controls = (textArea: ReactNode, sendButton: ReactNode, sdk: boolean) => <Form aria-busy={busy} onSubmit={event => { event.preventDefault(); if (!busy) void onSend(value.trim()); }}>
    <InputGroup className="composer" data-composer={sdk ? "copilotkit" : "native"}>
      <div className="composer-field">{textArea}</div>
      <div className="composer-commandbar">
        <div className="composer-commandbar__tools">
          <span className="composer-commandbar__add">{addControl}</span>
          {footerControl ? <span className="composer-commandbar__footer">{footerControl}</span> : null}
        </div>
        <div className="composer-actions">{sendButton}</div>
      </div>
    </InputGroup>
  </Form>;

  return <BridgeContext.Provider value={{ value, busy, hasAttachments, textareaRef, onSend, onPaste }}>
    {SdkInput ? <SdkInput value={value} onChange={changeFromSdk} onSubmitMessage={submitFromSdk}
      autoFocus={false} showDisclaimer={false} textArea={ComposerTextArea} sendButton={ComposerSendButton}>
      {({ textArea, sendButton }) => controls(textArea, sendButton, true)}
    </SdkInput> : controls(
      <ComposerTextArea value={value} onChange={event => onChange(event.currentTarget.value)} onKeyDown={event => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          void onSend(value.trim());
        }
      }} />,
      <ComposerSendButton onClick={() => { if (!busy) void onSend(value.trim()); }} />,
      false,
    )}
  </BridgeContext.Provider>;
}
