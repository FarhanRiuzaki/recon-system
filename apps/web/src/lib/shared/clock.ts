// A time of day typed as text (HH:MM, 24 hours): a recon's run window and a source's When to read (owner, 9 Dec).

/**
 * A typed time as the spec keeps it (HH:MM, 24 hours), or null: a colon, a dot or no separator, one or two hour digits
 * ("9.05" → "09:05"). The schedules' times are text fields, not the browser's time input, which shows "23.00" in some
 * locales.
 */
export function clockOf(text: string): string | null {
  const m = /^(\d{1,2})[:.]?(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h < 24 && min < 60 ? `${String(h).padStart(2, "0")}:${m[2]}` : null;
}
/** `clockOf` while the field is being typed in: three digits without a separator wait ("230" may become "2300"). */
export const clockWhileTyping = (text: string): string | null => (/^\d{3}$/.test(text.trim()) ? null : clockOf(text));
/** Why a typed time holds its step ("Close time: …"), or null once it reads as a time (on leaving the field at the latest). */
export const clockProblem = (setting: string, text: string): string | null => (clockOf(text) ? null : `${setting}: Enter a time as HH:MM, such as 23:00.`);
