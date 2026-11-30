-- DEC-067: recon_tables_read and recon_pull_refusals (0088) read source_versions and source_pulls as their owner, but
-- those tables force row level security on their owner too, and a production schema owner (kofisdb's kofisapp) is
-- neither superuser nor BYPASSRLS: there they saw only the spaces of the caller's scope (app.space_ids; none outside
-- withSpace), so a feed read by a recon the caller can't see read "no source reads it yet" and the Connections panel
-- missed the refusals of other spaces' pulls. As recon_category_used_by (0089): each now opens every space for its own
-- query and puts the caller's scope back before it ends (set_config local: an error aborts the transaction, so the wider
-- scope never outlives it). The answers are unchanged: table names of `p_tables`, and counts and an instant.
create or replace function recon_tables_read(p_tables text[]) returns table (table_name text)
language plpgsql volatile security definer set search_path from current as $$
#variable_conflict use_column
declare
  scope text := current_setting('app.space_ids', true);
begin
  perform set_config('app.space_ids', coalesce((select string_agg(s.id::text, ',') from spaces s), ''), true);
  return query
    select t.name
    from unnest(p_tables) as t(name)
    where t.name ~ '^[a-z0-9_]+$' and exists (
      select 1 from source_versions v
      where v.status = 'published' and v.spec #>> '{input,kind}' in ('db_watermark', 'db_snapshot')
        and (lower(btrim(regexp_replace(coalesce(v.spec #>> '{input,table}', ''), '^.*\.', ''), '"[] ')) = t.name
          or coalesce(v.spec #>> '{input,query}', '') ~* ('\m(from|join)\s+(\S+\.)?["\[]?' || t.name || '["\]]?(\s|$|;|\)|,)'))
    );
  perform set_config('app.space_ids', coalesce(scope, ''), true);
end
$$;
--> statement-breakpoint
revoke execute on function recon_tables_read(text[]) from public;
--> statement-breakpoint
create or replace function recon_pull_refusals(p_host text, p_db text, p_at timestamptz)
returns table (pulls_1h int, refused_1h int, pulls_24h int, refused_24h int, pulls_7d int, refused_7d int, last_refused_at timestamptz)
language plpgsql volatile security definer set search_path from current as $$
declare
  scope text := current_setting('app.space_ids', true);
begin
  perform set_config('app.space_ids', coalesce((select string_agg(s.id::text, ',') from spaces s), ''), true);
  return query
    select
      (count(*) filter (where p.started_at > p_at - interval '1 hour'))::int,
      coalesce(sum(p.refused) filter (where p.started_at > p_at - interval '1 hour'), 0)::int,
      (count(*) filter (where p.started_at > p_at - interval '24 hours'))::int,
      coalesce(sum(p.refused) filter (where p.started_at > p_at - interval '24 hours'), 0)::int,
      count(*)::int,
      coalesce(sum(p.refused), 0)::int,
      max(p.started_at) filter (where p.refused > 0)
    from source_pulls p
    where p.target_database = p_db and lower(p.target_host) = lower(p_host)
      and p.started_at > p_at - interval '7 days' and p.started_at <= p_at;
  perform set_config('app.space_ids', coalesce(scope, ''), true);
end
$$;
--> statement-breakpoint
revoke execute on function recon_pull_refusals(text, text, timestamptz) from public;
