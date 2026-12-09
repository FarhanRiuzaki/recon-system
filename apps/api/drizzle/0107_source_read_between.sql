-- When to read is typed as a recon's schedule (owner, 9 Dec): any number of minutes, between two HH:MM times, both ends
-- included. Every stored spec's whole `input.when.hours: { from, to }` (read on a cron aligned to the hour, `to` left
-- out) becomes `between: { from: "HH:00", to: <its last slot before to> }`, so each source reads at the same times as
-- before (betweenOfHours in packages/shared/src/sources.ts, which the contract applies to any other stored copy).
-- spec_hash is left as it was: the reads are the same, and the activity log names the hash it was approved under.
-- Every space is in scope: the table forces row level security (as 0066).
select set_config('app.space_ids', coalesce((select string_agg(id::text, ',') from spaces), ''), true);
--> statement-breakpoint
with w as (
  select id,
    ((spec -> 'input' -> 'when' -> 'hours' ->> 'from')::int) * 60 as f,
    ((((spec -> 'input' -> 'when' -> 'hours' ->> 'to')::int - (spec -> 'input' -> 'when' -> 'hours' ->> 'from')::int + 24) % 24 + 23) % 24 + 1) * 60 - 1 as span,
    greatest(coalesce((spec -> 'input' -> 'when' ->> 'every_minutes')::int, 1), 1) as e
  from source_versions
  where spec -> 'input' -> 'when' ? 'hours'
)
update source_versions v set spec = jsonb_set(v.spec #- '{input,when,hours}', '{input,when,between}', jsonb_build_object(
  'from', lpad((w.f / 60 % 24)::text, 2, '0') || ':00',
  'to', lpad((((w.f + w.span / w.e * w.e) / 60) % 24)::text, 2, '0') || ':' || lpad(((w.f + w.span / w.e * w.e) % 60)::text, 2, '0')))
from w where v.id = w.id;
