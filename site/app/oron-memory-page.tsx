"use client";
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { Archive, BookOpen, FilePenLine, Plus, Trash2, X } from "lucide-react";
import { FormEvent, lazy, Suspense, useState } from "react";
import Wiki from "./oron-wiki";
import { PageIllustration, useConfirm } from "./oron-ui";
import { type StateUpdater, type Memory as MemoryRecord, type State, request, Spinner, Empty } from "./oron-shared";

const RubberSegment = lazy(() => import("@/components/react-bits/RubberSegment"));

export default function Memory({
  state,
  onState,
  onError,
  onNotice,
}: {
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
}) {
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<"profile" | "wiki">("profile");

  const openNew = () => {
    setEditingId(undefined);
    setTitle("");
    setContent("");
    setAdding(true);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    try {
      const memory = await request<MemoryRecord>("/api/memory", {
        method: "POST",
        body: JSON.stringify({ id: editingId, title, content }),
      });
      onState((current) => ({
        ...current,
        memories: [memory, ...current.memories.filter((m) => m.id !== memory.id)],
      }));
      setTitle("");
      setContent("");
      setAdding(false);
      setEditingId(undefined);
      onNotice("Memory saved.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Memory could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  const remove = async (id: string, label: string) => {
    if (!(await confirm(`Remove “${label}” from Oron's memory?`))) return;
    try {
      await request(`/api/memory/${id}`, { method: "DELETE" });
      onState((current) => ({
        ...current,
        memories: current.memories.filter((memory) => memory.id !== id),
      }));
      onNotice("Memory removed.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Memory could not be removed.");
    }
  };
  return (
    <section className="page memory-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Reviewed context</p>
          <h1>Memory</h1>
          <p>Your preferences and knowledge, ready for the next conversation.</p>
        </div>
        {view === "profile" && state.memories.length > 0 && !adding && <Button variant="default" size="default" className="primary-button" onClick={openNew}>
          <Plus size={16} aria-hidden="true" /> Add memory
        </Button>}
      <PageIllustration page="memory" /></header>
      <Suspense fallback={<div className="h-9" aria-hidden="true" />}><RubberSegment aria-label="Memory view" className="memory-rubber" items={[{value:"profile",label:"Profile memory",icon:<BookOpen size={15} aria-hidden="true" />},{value:"wiki",label:"Knowledge wiki",icon:<Archive size={15} aria-hidden="true" />}]} value={view} onChange={value => setView(value as "profile" | "wiki")} trackColor="var(--muted)" thumbColor="var(--card)" textColor="var(--muted-foreground)" activeTextColor="var(--foreground)" size="md" radius={10} inset={3} equalSlots stretch={35} squash={2} speed={2} glide={25} draggable /></Suspense>
      <div className="memory-profile" hidden={view !== "profile"}>
      <div className="memory-notes">
      {adding && (
        <Card className="p-5 gap-4"><Form className=" flex flex-col gap-4" onSubmit={save}>
          <div className="form-head">
            <h2>{editingId ? "Edit memory" : "New memory"}</h2>
            <Button variant="ghost" size="icon"
              type="button"
              className="icon-button"
              onClick={() => setAdding(false)}
              aria-label="Close"
            >
              <X size={17} aria-hidden="true" />
            </Button>
          </div>
          <Field>
<FieldLabel>Title</FieldLabel>
<Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="For example, travel preferences"
              required
              autoFocus
            />
          </Field>
          <Field>
<FieldLabel>Details</FieldLabel>
<Textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="What should Oron remember?"
              rows={4}
              required
            />
          </Field>
          <Button variant="default" size="default"
            className={`primary-button${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || !title.trim() || !content.trim()}
          >
            {saving && <Spinner />} Save memory
          </Button>
        </Form></Card>
      )}
      <div className="memory-list">
        {state.memories.length === 0 && !adding ? (
          <Empty
            icon={BookOpen}
            title="A little context goes a long way"
            text="Your preferred writing style, travel preferences, or what you’re working on. Save it once and Oron can use it in future chats."
            action={
              <Button variant="default" size="default" className="primary-button" onClick={openNew}>
                <Plus size={16} aria-hidden="true" /> Add memory
              </Button>
            }
          />
        ) : (
          state.memories.map((memory) => (
            <Card render={<article />} className="memory-card" key={memory.id}>
              <div>
                <h2>{memory.title}</h2>
                <p>{memory.content}</p>
              </div>
              <div className="row-actions">
                <Button variant="ghost" size="icon"
                  className="icon-button"
                  aria-label={`Edit ${memory.title}`}
                  onClick={() => {
                    setEditingId(memory.id);
                    setTitle(memory.title);
                    setContent(memory.content);
                    setAdding(true);
                  }}
                >
                  <FilePenLine size={16} aria-hidden="true" />
                </Button>
                <Button variant="destructive-outline" size="icon"
                  className="icon-button destructive"
                  onClick={() => void remove(memory.id, memory.title)}
                  aria-label={`Remove ${memory.title}`}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              </div>
            </Card>
          ))
        )}
      </div>
      </div>
      </div>
      <div hidden={view !== "wiki"}><Wiki sourceCount={state.sources.filter((source) => source.status === "ready" || source.status === "stale").length} /></div>
    </section>
  );
}