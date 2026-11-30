-- Import Monitoring (DEC-067, spec 2026-11-30 §6) is global (import.view), but sources and their pulls are space data
-- under row level security: two owner functions answer it what it needs across spaces as booleans and counts only.
-- Both run as the owner (security definer); their search_path is the schema they were made in. EXECUTE is the owner's
-- and, through db:migrate (migrateJobs), APP_DB_ROLE's.
--
-- recon_tables_read: which of `p_tables` (staging table names, lower case: stg_kai_host) a published database source of any
-- space reads, so a feed no recon of the caller reads is told apart from one no source reads at all ("Not in a recon
-- you can see" vs "No source reads it yet"). A source reads a table when its input's `table` names it (any schema,
-- quotes or brackets dropped, any case) or its `query` selects FROM or JOINs it; the same rule as readsTable in
-- modules/imports/rules.ts. Answers the names of `p_tables` only: no source, space or spec leaves it. A name that isn't a
-- plain lower case identifier never matches (it is spliced into the pattern).
create function recon_tables_read(p_tables text[]) returns table (table_name text)
language sql stable security definer set search_path from current as $$
  select t.name
  from unnest(p_tables) as t(name)
  where t.name ~ '^[a-z0-9_]+$' and exists (
    select 1 from source_versions v
    where v.status = 'published' and v.spec #>> '{input,kind}' in ('db_watermark', 'db_snapshot')
      and (lower(btrim(regexp_replace(coalesce(v.spec #>> '{input,table}', ''), '^.*\.', ''), '"[] ')) = t.name
        or coalesce(v.spec #>> '{input,query}', '') ~* ('\m(from|join)\s+(\S+\.)?["\[]?' || t.name || '["\]]?(\s|$|;|\)|,)'))
  )
$$;
--> statement-breakpoint
revoke execute on function recon_tables_read(text[]) from public;
--> statement-breakpoint
-- recon_pull_refusals: the source pulls of every space that connected to one database (source_pulls.target_host, any
-- case, and target_database), counted over the hour, day and week up to `p_at`: how many, how many connection attempts
-- the database refused before they got in, and when the latest pull that met a refusal started. Counts and an instant
-- only: no pull, source, space or row leaves it.
create function recon_pull_refusals(p_host text, p_db text, p_at timestamptz)
returns table (pulls_1h int, refused_1h int, pulls_24h int, refused_24h int, pulls_7d int, refused_7d int, last_refused_at timestamptz)
language sql stable security definer set search_path from current as $$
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
    and p.started_at > p_at - interval '7 days' and p.started_at <= p_at
$$;
--> statement-breakpoint
revoke execute on function recon_pull_refusals(text, text, timestamptz) from public;
