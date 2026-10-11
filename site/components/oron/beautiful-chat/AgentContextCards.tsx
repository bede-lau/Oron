import { FileText } from "lucide-react";

export type AgentContextItem = {
  id: string;
  title: string;
  meta: string;
  status: string;
  selected: boolean;
  disabled?: boolean;
};

export type AgentContextCardsProps = {
  items: AgentContextItem[];
  onToggle: (id: string) => void;
  onSelectAvailable: () => void;
  onClear: () => void;
};

/** Explicit source scope controls for the active agent conversation. */
export function AgentContextCards({ items, onToggle, onSelectAvailable, onClear }: AgentContextCardsProps) {
  return (
    <section className="agent-context-cards" aria-label="Conversation sources">
      <div className="agent-context-cards__header">
        <h3 className="agent-context-cards__title">Source selection</h3>
        <div className="agent-context-cards__actions">
          <button className="agent-context-cards__action" type="button" onClick={onSelectAvailable}>
            Select available
          </button>
          <button className="agent-context-cards__action" type="button" onClick={onClear}>
            Clear
          </button>
        </div>
      </div>
      <ul className="agent-context-cards__list">
        {items.map((item) => (
          <li className="agent-context-card" key={item.id}>
            <div className="agent-context-card__bar">
              <label className="agent-context-card__heading">
                <input
                  className="agent-context-card__checkbox"
                  type="checkbox"
                  checked={item.selected}
                  disabled={item.disabled}
                  onChange={() => onToggle(item.id)}
                />
                <FileText className="agent-context-card__icon" aria-hidden="true" />
                <span className="agent-context-card__name">{item.title}</span>
              </label>
            </div>
            <p className="agent-context-card__body">{item.meta}</p>
            <div className="agent-context-card__footer">
              <span className="agent-context-card__source-chip">{item.status}</span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
