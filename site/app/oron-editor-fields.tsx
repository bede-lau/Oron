"use client";

import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input, type InputProps } from "@/components/ui/input";
import { Textarea, type TextareaProps } from "@/components/ui/textarea";

type FieldCopy = { label: ReactNode; hint?: string };

type EditorProps<T> = FieldCopy & Omit<T, "children" | "value" | "defaultValue" | "onChange" | "onValueChange"> & {
  value: string;
  onValue: (value: string) => void;
};

function LabeledField({ id, label, hint, children }: FieldCopy & { id?: string; children: ReactNode }) {
  return (
    <Field>
      <FieldLabel {...(id ? { htmlFor: id } : {})}>{label}</FieldLabel>
      {children}
      {hint && <small className="field-hint">{hint}</small>}
    </Field>
  );
}

export function EditorInput({ label, hint, onValue, ...input }: EditorProps<InputProps>) {
  return (
    <LabeledField id={input.id} label={label} hint={hint}>
      <Input {...input} onChange={event => onValue(event.target.value)} />
    </LabeledField>
  );
}

export function EditorTextarea({ label, hint, onValue, ...textarea }: EditorProps<TextareaProps>) {
  return (
    <LabeledField id={textarea.id} label={label} hint={hint}>
      <Textarea {...textarea} onChange={event => onValue(event.target.value)} />
    </LabeledField>
  );
}

export function EditorHeading({ id, title, closeLabel = "Close", onClose, disabled }: {
  id?: string;
  title: string;
  closeLabel?: string;
  onClose: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="form-head">
      <h2 id={id}>{title}</h2>
      <Button variant="ghost" size="icon" type="button" className="icon-button"
        onClick={onClose} disabled={disabled} aria-label={closeLabel}>
        <X size={17} aria-hidden="true" />
      </Button>
    </div>
  );
}
