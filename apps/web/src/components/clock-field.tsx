"use client";

import { useEffect, useState } from "react";
import { Field } from "@starterkit/ui/ds";
import { Input } from "@starterkit/ui/ui/input";
import { clockOf, clockProblem, clockWhileTyping } from "@/lib/shared/clock";

// A typed time of day: a recon's run window (inspector) and a source's When to read (owner, 9 Dec).

/**
 * A time of day as text, always shown 23:00 (the browser's time input shows "23.00" in some locales): what is typed
 * stays on screen and reaches the spec once it reads as a time without doubt (`clockWhileTyping`: "230" waits, it may
 * become "2300"), else on leaving the field or Enter; a value it can't read says so on leaving, and holds the step
 * meanwhile through `onProblem` (the builder's step reason and leave question).
 */
export function ClockField({ id, setting, label, value, error, onChange, onProblem, required = true, disabled, ariaLabel }: {
  id: string; setting: string; label: string; value: string; error?: string | null; onChange: (v: string) => void; onProblem?: (id: string, problem: string | null) => void;
  required?: boolean; disabled?: boolean; ariaLabel?: string;
}) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  const [bad, setBad] = useState(false);
  // a value set from outside (undo, a reload) replaces what is typed
  if (value !== seen) { setSeen(value); if (clockOf(text) !== value) setText(value); }
  const problem = disabled ? null : clockProblem(setting, text);
  useEffect(() => { onProblem?.(id, problem); }, [id, problem, onProblem]);
  useEffect(() => () => onProblem?.(id, null), [id, onProblem]);
  const commit = () => { const c = clockOf(text); if (!c) { setBad(true); return; } setText(c); if (c !== value) onChange(c); };
  return (
    <Field id={id} label={label} required={required} error={error ?? (bad ? "Enter a time as HH:MM, such as 23:00." : null)}>
      <Input id={id} value={text} disabled={disabled} aria-label={ariaLabel} inputMode="numeric" autoComplete="off" maxLength={5} placeholder="23:00" className="max-w-40 font-mono tabular"
        onChange={(e) => { setText(e.target.value); setBad(false); const c = clockWhileTyping(e.target.value); if (c && c !== value) onChange(c); }}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); }} onBlur={commit} />
    </Field>
  );
}
