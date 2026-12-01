// A file source's sample (the file reader, DEC-058): which saved folder an existing source reads its sample from.
// "How the file is read" itself is shared with the Import file feeds: components/file-read.

/**
 * The saved folder whose newest file an existing file source reads as its sample when it is opened (whoever edits it:
 * a config maker reads the sample's rows too; once per visit): without it, editing showed no sample and step 2 had no examples.
 */
export function storedSampleRead(input: { kind: string; path?: string; pattern?: string }, o: { created: boolean; already: boolean }): { path: string; pattern: string } | null {
  if (input.kind !== "file_inbox" || !o.created || o.already || !input.path?.trim()) return null;
  return { path: input.path.trim(), pattern: input.pattern?.trim() || "*" };
}
