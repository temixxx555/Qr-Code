"use client";

import { Field, Section } from "../controls";

export default function TextForm({ value = {}, onChange }) {
  return (
    <Section title="Text content">
      <Field
        label="Title *"
        value={value.title || ""}
        onChange={(title) => onChange({ ...value, title })}
        placeholder="Add a title"
        maxLength={120}
      />
      <Field
        label="Text *"
        type="textarea"
        value={value.text || ""}
        onChange={(text) => onChange({ ...value, text })}
        placeholder="Type the message you want people to read"
      />
      <Field
        label="Label under QR code (optional)"
        value={value.label || ""}
        onChange={(label) => onChange({ ...value, label })}
        placeholder="e.g. Dami Curry Spice"
        maxLength={60}
      />
      <p className="text-xs leading-6 text-slate-500">
        Shown as a small caption underneath the QR code on downloads and
        previews. Leave blank for no label.
      </p>
    </Section>
  );
}
