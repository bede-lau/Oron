import type { ComponentType } from "react";

export type AgentPromptCard = {
  label: string;
  description: string;
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  onSelect: () => void;
};

export function AgentPromptCards({ items }: { items: AgentPromptCard[] }) {
  if (items.length === 0) return null;

  return (
    <ul className="agent-prompt-cards" aria-label="Suggested prompts">
      {items.map(({ label, description, icon: Icon, onSelect }) => (
        <li className="agent-prompt-card" key={label}>
          <button className="agent-prompt-card__button" type="button" onClick={onSelect}>
            <Icon className="agent-prompt-card__icon" aria-hidden={true} />
            <span className="agent-prompt-card__copy">
              <span className="agent-prompt-card__label">{label}</span>
              <span className="agent-prompt-card__description">{description}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
