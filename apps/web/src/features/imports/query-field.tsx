"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import { Field } from "@starterkit/ui/ds";

// The SQL editor loads after the page, not with it (bundle budget, DEC-040), as the sources' query field does; its
// place keeps the editor's height meanwhile.
const SqlEditor = dynamic(() => import("@starterkit/ui/ds/sql-editor").then((m) => m.SqlEditor), {
  ssr: false, loading: () => <div aria-hidden="true" className="h-36 rounded-md border border-control-border bg-card" />,
});

/** The parameters a feed's queries may use, filled in per MIS date by a run (offered after a typed ":"). */
export const QUERY_PARAMS = [":julian_mis_date", ":mis_date"] as const;

/**
 * A feed's query or readiness query (one plain SELECT for one MIS date) in the SQL editor: colouring, the parameters
 * of QUERY_PARAMS and keywords as suggestions, `action` at its bottom right (a button about this query). The field's
 * label, note and error as any Field.
 */
export function QueryField({ id, label, note, value, onChange, rows = 8, error, required, action }: {
  id: string; label: string; note?: string; value: string; onChange: (query: string) => void; rows?: number;
  error?: string | null; required?: boolean; action?: ReactNode;
}) {
  return (
    <Field id={id} label={label} note={note} error={error} required={required}>
      <SqlEditor id={id} value={value} rows={rows} params={QUERY_PARAMS} onChange={(e) => onChange(e.target.value)} action={action} />
    </Field>
  );
}

/** A query as text, for a reader who can't change it (ui-standard §4: settings as text, never a disabled input). */
export function QueryText({ value, label }: { value: string; label: string }) {
  if (!value.trim()) return <span className="text-fg-3">Not written yet.</span>;
  return (
    <pre tabIndex={0} aria-label={label} className="scroll-quiet max-h-80 overflow-auto rounded-md border border-line bg-tray p-3 font-mono text-caption whitespace-pre text-fg">{value}</pre>
  );
}
