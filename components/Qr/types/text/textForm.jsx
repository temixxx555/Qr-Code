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
    </Section>
  );
}
