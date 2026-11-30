-- REC-FUT-16 at the source (owner, 30 Nov): a business date signed off in any recon reading a source is final: a
-- watermark pull or a file never adds, replaces or voids a record of it, as snapshots, manual runs and rollbacks
-- already refuse it. ingest asks which business dates of the source are signed off once per transaction, and a row of
-- such a date is quarantined instead of written.
--
-- recon_source_closed_days: the business dates of source `source` (of space `source_space`) that a recon of any space
-- using it (recon_source_uses) has signed off (recon_days.signed_at), from `since` on (null: every one). The recons
-- using it are taken once each before their days are read (recon_source_uses has a row per field). Dates only: no
-- recon, space or spec leaves it.
--
-- recon_source_day_closed (drizzle/0042, 0078) is rebuilt the same way (create or replace: its grants stay): it read recon_source_uses and recon_days under
-- the caller's scope, so under a production schema owner (neither superuser nor BYPASSRLS; these tables force row level
-- security on it too) it missed a sign-off in another space than the caller's.
--
-- Both open every space for their own query and put the caller's scope back before they end, as recon_tables_read
-- (drizzle/0090): set_config local, so an error aborts the transaction and the wider scope never outlives it. Their
-- search_path is the schema they were made in. EXECUTE is the owner's and, through db:migrate (migrateJobs), APP_DB_ROLE's.
create function recon_source_closed_days(source_space uuid, source uuid, since date) returns table (d date)
language plpgsql volatile security definer set search_path from current as $$
declare
  scope text := current_setting('app.space_ids', true);
begin
  perform set_config('app.space_ids', coalesce((select string_agg(s.id::text, ',') from spaces s), ''), true);
  return query
    select distinct rd.business_date
    from (select distinct u.space_id, u.config_id from recon_source_uses u where u.source_space_id = source_space and u.source_id = source) c
    join recon_days rd on rd.space_id = c.space_id and rd.config_id = c.config_id
    where rd.signed_at is not null and (since is null or rd.business_date >= since);
  perform set_config('app.space_ids', coalesce(scope, ''), true);
end
$$;
--> statement-breakpoint
revoke execute on function recon_source_closed_days(uuid, uuid, date) from public;
--> statement-breakpoint
create or replace function recon_source_day_closed(source_space uuid, source uuid, d date) returns boolean
language plpgsql volatile security definer set search_path from current as $$
declare
  scope text := current_setting('app.space_ids', true);
  closed boolean;
begin
  perform set_config('app.space_ids', coalesce((select string_agg(s.id::text, ',') from spaces s), ''), true);
  closed := exists (select 1 from recon_source_uses u
    join recon_days rd on rd.space_id = u.space_id and rd.config_id = u.config_id
    where u.source_space_id = source_space and u.source_id = source and rd.business_date = d and rd.signed_at is not null);
  perform set_config('app.space_ids', coalesce(scope, ''), true);
  return closed;
end
$$;
