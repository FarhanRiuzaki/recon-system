"use client";

import { Notice } from "@starterkit/ui/ds";
import { formatTime } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";

/** A new feed's wizard brought back from the tab's kept copy (wizard-draft.ts): when it was kept, what to do, Start over. */
export function RestoredNotice({ at, extra, onStartOver }: { at: number; extra?: string; onStartOver: () => void }) {
  return (
    <Notice live>
      Restored the feed you were setting up, as it was at {formatTime(at)}.{extra ? ` ${extra}` : ""}{" "}
      <Button type="button" variant="link" size="sm" onClick={onStartOver}>Start over</Button>
    </Notice>
  );
}
