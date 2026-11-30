-- Signed-off dates can't run (spec 2026-11-30 §8, decision 30 Nov later): a feed's MIS date is refused when a recon of
-- any space that reads the feed's staging table has signed off a business date the date's rows carry. Recons, sources
-- and their sign-offs are space data under row level security, so this owner function answers it as booleans only.
--
-- recon_table_days_signed: of the pairs (p_columns[i], p_dates[i]) asked for `p_table` (a staging table name, lower
-- case), the ones signed off: some published database source of any space reads the table (recon_tables_read's rule,
-- drizzle/0088), a recon using that source (recon_source_uses) has that business date signed (recon_days.signed_at, as
-- recon_source_day_closed, drizzle/0078), and the pair is the source's business date: its mapping takes business_date
-- from that column, or from something the pairs name no column of (a CEL value, a derived field, a column without dates
-- asked), which counts every pair (the caller always adds ("", the MIS date)). Answers the pairs asked only: no recon,
-- source, space or spec leaves it. A table name that isn't a plain lower case identifier never matches (it is spliced
-- into the pattern).
--
-- Like recon_tables_read (drizzle/0090) it opens every space for its own query and puts the caller's scope back before
-- it ends (set_config local: an error aborts the transaction, so the wider scope never outlives it): a production schema
-- owner (kofisdb's kofisapp) is neither superuser nor BYPASSRLS, and these tables force row level security on it too.
-- Its search_path is the schema it was made in. EXECUTE is the owner's and, through db:migrate (migrateJobs), APP_DB_ROLE's.
create function recon_table_days_signed(p_table text, p_columns text[], p_dates date[]) returns table (col text, signed_date date)
language plpgsql volatile security definer set search_path from current as $$
declare
  scope text := current_setting('app.space_ids', true);
begin
  perform set_config('app.space_ids', coalesce((select string_agg(s.id::text, ',') from spaces s), ''), true);
  return query
    with readers as (
      select v.space_id, v.source_id, nullif(lower(btrim(v.spec #>> '{mapping,business_date,field}')), '') as field
      from source_versions v
      where p_table ~ '^[a-z0-9_]+$' and v.status = 'published' and v.spec #>> '{input,kind}' in ('db_watermark', 'db_snapshot')
        and (lower(btrim(regexp_replace(coalesce(v.spec #>> '{input,table}', ''), '^.*\.', ''), '"[] ')) = p_table
          or coalesce(v.spec #>> '{input,query}', '') ~* ('\m(from|join)\s+(\S+\.)?["\[]?' || p_table || '["\]]?(\s|$|;|\)|,)'))
    )
    select distinct p.c, p.d
    from unnest(p_columns, p_dates) as p(c, d)
    where exists (
      select 1 from readers r
      join recon_source_uses u on u.source_space_id = r.space_id and u.source_id = r.source_id
      join recon_days rd on rd.space_id = u.space_id and rd.config_id = u.config_id
      where rd.business_date = p.d and rd.signed_at is not null
        and (r.field is null or r.field = lower(p.c) or not (r.field = any (p_columns)))
    );
  perform set_config('app.space_ids', coalesce(scope, ''), true);
end
$$;
--> statement-breakpoint
revoke execute on function recon_table_days_signed(text, text[], date[]) from public;
