-- A signed-off business date is locked at the source only (owner, 2 Dec): one feed's staging table may serve several
-- recons through their own sources, so a sign-off in one recon no longer stops the feed reading the date again for the
-- others. Each source keeps its own recons' signed-off dates final (recon_source_closed_days, drizzle/0096: a row of
-- such a date is quarantined, never stored) and recon intake leaves signed-off days alone. The feed-level check,
-- recon_table_days_signed (drizzle/0094), has no caller left: its EXECUTE goes, then the function (with the grant
-- db:migrate gave APP_DB_ROLE).
revoke execute on function recon_table_days_signed(text, text[], date[]) from public;
--> statement-breakpoint
drop function recon_table_days_signed(text, text[], date[]);
