import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { loadCopilotUi } from "../copilot-sdk";

export type AgentPromptCard = {
  label: string;
  description: string;
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  onSelect: () => void;
};

export function AgentPromptCards({ items }: { items: AgentPromptCard[] }) {
  const [SdkPill, setSdkPill] = useState<typeof import("@copilotkit/react-core/v2").CopilotChatSuggestionPill | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    let active = true;
    void loadCopilotUi().then(ui => {
      if (!active) return;
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && listRef.current?.contains(focused)) pendingFocus.current = focused.dataset.promptKey || null;
      setSdkPill(() => ui.CopilotChatSuggestionPill);
    }).catch(() => { /* Existing prompt buttons stay available on a failed chunk load. */ });
    return () => { active = false; };
  }, []);
  useLayoutEffect(() => {
    if (!SdkPill || !pendingFocus.current) return;
    const target = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button") || []).find(node => node.dataset.promptKey === pendingFocus.current);
    target?.focus({ preventScroll: true });
    pendingFocus.current = null;
  }, [SdkPill]);
  if (items.length === 0) return null;

  return (
    <ul className="agent-prompt-cards" aria-label="Suggested prompts" ref={listRef}>
      {items.map(({ label, description, icon: Icon, onSelect }) => (
        <li className="agent-prompt-card" key={label}>
          {SdkPill ? <SdkPill
            className="agent-prompt-card__button"
            data-prompt-key={label}
            icon={<Icon className="agent-prompt-card__icon" aria-hidden={true} />}
            aria-label={`${label}: ${description}`}
            onClick={onSelect}
          >
            <span className="agent-prompt-card__copy">
              <span className="agent-prompt-card__label">{label}</span>
              <span className="agent-prompt-card__description">{description}</span>
            </span>
          </SdkPill> : <button className="agent-prompt-card__button" data-prompt-key={label} type="button" aria-label={`${label}: ${description}`} onClick={onSelect}>
            <Icon className="agent-prompt-card__icon" aria-hidden={true} />
            <span className="agent-prompt-card__copy"><span className="agent-prompt-card__label">{label}</span><span className="agent-prompt-card__description">{description}</span></span>
          </button>}
        </li>
      ))}
    </ul>
  );
}
