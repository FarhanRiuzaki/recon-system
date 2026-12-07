// Duplicate source (owner, 7 Dec): the dialog's values, checks and body, as values. Pure: no React.
import { SOURCE_CODE, SOURCE_NAME_MAX } from "@starterkit/shared/sources";
import { rules, type Schema } from "@starterkit/ui/lib/validate";

export type DuplicateValues = { code: string; name: string };

const CODE_MAX = 64;
const CODE_SUFFIX = "-copy";
const NAME_SUFFIX = " (copy)";

/** The copy's proposed code and name: the source's own with "-copy" / " (copy)", cut to fit (64 and 100 characters). */
export function duplicateInitial(s: { code: string; name: string }): DuplicateValues {
  return {
    code: s.code.slice(0, CODE_MAX - CODE_SUFFIX.length) + CODE_SUFFIX,
    name: s.name.slice(0, SOURCE_NAME_MAX - NAME_SUFFIX.length).trimEnd() + NAME_SUFFIX,
  };
}

/** The same checks as the new source wizard's (steps/model.ts) and the API's DuplicateSourceBody. */
export const DUPLICATE_SCHEMA: Schema<DuplicateValues> = {
  name: [rules.required("Enter a name for the source."), rules.maxLength(SOURCE_NAME_MAX)],
  code: [rules.required("Enter a code for the source."), (v) => (SOURCE_CODE.test(String(v).trim().toLowerCase()) ? null : "Use 2 to 64 letters, digits, - or _, starting with a letter or digit.")],
};

/** What the dialog sends: the code in lower case, both trimmed (the API reads them the same way). */
export const duplicateBody = (v: DuplicateValues): DuplicateValues => ({ code: v.code.trim().toLowerCase(), name: v.name.trim() });

/** Which settings the copy starts from: the approved version's, else the open draft's (as the API picks them). */
export function copiedText(s: { publishedVersion: number | null; draft: { version: number } | null }): string {
  if (s.publishedVersion !== null) return `the settings of version ${s.publishedVersion}, the approved one`;
  return s.draft ? `the settings of draft version ${s.draft.version}` : "no settings yet";
}
