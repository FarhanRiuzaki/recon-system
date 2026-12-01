"use client";

// What a new feed reads (spec 2026-12-01 §11): the DWH through the host connection, or a file from its own FTP / SFTP
// server. The first choice of the New feed wizard, kept in the URL (?kind=file), so a link opens the right wizard.
import { usePathname, useRouter } from "next/navigation";
import { FormSection, RadioGroup } from "@starterkit/ui/ds";
import type { FeedKind } from "@starterkit/shared/import-files";

export function FeedKindPick({ kind }: { kind: FeedKind }) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <FormSection title="Kind" description="What the feed reads. Everything after the rows of a date works the same: the table, history, Run and Monitoring.">
      <RadioGroup legend="The feed reads" name="feed-kind" variant="cards" value={kind}
        onChange={(v) => router.replace(v === "file" ? `${pathname}?kind=file` : pathname, { scroll: false })}
        options={[
          { value: "db_host", label: "Database", description: "The DWH, through the host connection every host feed shares: a SELECT per MIS date." },
          { value: "file", label: "File", description: "A file per MIS date on an FTP or SFTP server of this feed's own, such as a biller's daily file." },
        ]} />
    </FormSection>
  );
}
