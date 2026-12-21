"use client";
import { useEffect, useRef, useState } from "react";

/**
 * A text field that saves itself: shortly after you stop typing, and when you leave it. While
 * you're in it, a change from elsewhere never replaces what you're typing.
 */
export function Field({ label, hint, value, onSave, multiline, required, autoFocus }: {
  label: string; hint?: string; value: string; onSave: (v: string) => void; multiline?: boolean; required?: boolean; autoFocus?: boolean;
}) {
  const [text, setText] = useState(value);
  const saved = useRef(value);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ text, onSave });
  latest.current = { text, onSave };

  useEffect(() => { if (!focused.current) { setText(value); saved.current = value; } }, [value]);
  const flush = useRef(() => {
    clearTimeout(timer.current);
    const { text: t, onSave: save } = latest.current;
    if (t === saved.current || (required && !t.trim())) return;
    saved.current = t;
    save(t);
  });
  // Picking another card unmounts the field: keep what was typed.
  useEffect(() => { const f = flush.current; return () => f(); }, []);

  const props = {
    value: text, autoFocus,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setText(e.target.value);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => flush.current(), 900);
    },
    onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { focused.current = true; if (autoFocus) e.target.select(); },
    onBlur: () => { focused.current = false; flush.current(); if (required && !latest.current.text.trim()) setText(saved.current); },
  };
  return (
    <label className="map-field">
      <span>{label}{hint && <small> · {hint}</small>}</span>
      {multiline ? <textarea rows={4} {...props} /> : <input {...props} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />}
    </label>
  );
}
