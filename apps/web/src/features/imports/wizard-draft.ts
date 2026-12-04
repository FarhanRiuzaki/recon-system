"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A new feed's wizard kept in the tab while it is filled (owner, 4 Dec: Back pressed by mistake must not lose it; the
 * leave guard can't hold Back/Forward). Kept in the browser's localStorage as a new source's wizard keeps its draft
 * (sources/wizard.tsx), never a secret: the caller leaves passwords and keys out. Cleared once the feed is created, by
 * Start over, or by Leave page.
 */
export type KeptDraft<T> = { v: number; at: number; data: T };

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The draft kept under `key` in this shape's version `v`, or null (none, another version, unreadable). */
export function loadDraft<T>(store: Store, key: string, v: number): KeptDraft<T> | null {
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<KeptDraft<T>>;
    return d && d.v === v && typeof d.at === "number" && d.data && typeof d.data === "object" ? (d as KeptDraft<T>) : null;
  } catch {
    return null;
  }
}

/** Keeps `data` under `key` (null removes it); a full or refused store keeps nothing and says nothing. */
export function keepDraft<T>(store: Store, key: string, v: number, data: T | null, now: number): void {
  try {
    if (data === null) store.removeItem(key);
    else store.setItem(key, JSON.stringify({ v, at: now, data } satisfies KeptDraft<T>));
  } catch {
    // private mode or a full store: the wizard works as before, without the kept copy
  }
}

const store = (): Store | null => (typeof window === "undefined" ? null : window.localStorage);

/**
 * Restores the kept draft once on mount (`restore`, then `restoredAt` is when it was kept), then keeps `data` on every
 * change while it isn't null (null = nothing worth keeping: an empty or created wizard, whose kept copy is removed).
 * `forget()` removes it for good (Start over, Leave page).
 */
export function useWizardDraft<T>(key: string, v: number, data: T | null, restore: (d: T) => void): { restoredAt: number | null; forget: () => void } {
  const [ready, setReady] = useState(false);
  const [restoredAt, setRestoredAt] = useState<number | null>(null);
  const forgotten = useRef(false);
  // the first render's: it runs once, on mount, and calls only state setters
  const [restoreOnce] = useState(() => restore);
  useEffect(() => {
    const s = store();
    const kept = s ? loadDraft<T>(s, key, v) : null;
    if (kept) {
      restoreOnce(kept.data);
      setRestoredAt(kept.at); // eslint-disable-line react-hooks/set-state-in-effect -- browser storage is read after mount, so the server render matches
    }
    setReady(true);
  }, [key, v, restoreOnce]);
  const json = data === null ? null : JSON.stringify(data);
  useEffect(() => {
    const s = store();
    if (!ready || !s || forgotten.current) return;
    keepDraft(s, key, v, json === null ? null : (JSON.parse(json) as T), Date.now());
  }, [ready, key, v, json]);
  return {
    restoredAt,
    forget: () => {
      forgotten.current = true;
      const s = store();
      if (s) keepDraft(s, key, v, null, Date.now());
    },
  };
}
