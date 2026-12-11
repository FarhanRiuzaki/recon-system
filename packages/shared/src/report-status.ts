// A report's status fields in words, zod-free; apart from reports.ts so only the designer loads the status lists.
import { ITEM_STATUSES, type ItemStatus } from "./recon";
import { RESULT_STATUS_LABEL, RESULT_STATUSES } from "./results";

/**
 * A status field of a report (the row's, an item's) as words: a column shows "Matched late" unless set to show the
 * code, a group and a header line always do; filters and formulas keep the code (`matched_late`). Owner, 11 Dec.
 */
const ITEM_STATUS_WORDS: Record<ItemStatus, string> = { open: "Open", matched: "Matched", suggested: "Suggested", break: "Unmatch", closed: "Closed", not_required: "Not required" };
const STATUS_WORDS: Record<string, Record<string, string>> = { "recon:status": RESULT_STATUS_LABEL, "recon:item_status": ITEM_STATUS_WORDS };
export const isStatusRef = (ref: string): boolean => ref in STATUS_WORDS;
/** `code` of status field `ref` in words; anything else (another field, a value that is no status) as it is. */
export const statusWords = (ref: string, code: string): string => STATUS_WORDS[ref]?.[code] ?? code;
/** The statuses of `ref` to pick from, in the order their lists give. */
export const statusChoices = (ref: string): { value: string; label: string }[] =>
  (ref === "recon:status" ? [...RESULT_STATUSES].reverse() : ref === "recon:item_status" ? ITEM_STATUSES : []).map((value) => ({ value, label: statusWords(ref, value) }));
/** Every status that counts as matched, for the filter's shortcut. */
export const MATCHED_STATUSES = ["matched", "matched_late", "matched_by_hand", "force_matched"] as const;
