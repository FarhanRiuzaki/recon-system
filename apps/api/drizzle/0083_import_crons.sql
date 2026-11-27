-- A feed's schedule is its crons now (owner 27 Nov: "pakai cron"): the HH:MM run times of a feed become one cron per
-- minute value, its hours listed ("06:30", "08:30" → "30 6,8 * * *"). The worker re-keys pg-boss's schedules at start
-- (imports/actions.ts syncAllSchedules).
update import_feeds f
set spec = jsonb_set(f.spec #- '{schedule,times}', '{schedule,crons}', (
  select jsonb_agg(y.cron order by y.mm)
  from (
    select x.mm, format('%s %s * * *', x.mm, string_agg(x.hh::text, ',' order by x.hh)) as cron
    from (
      select split_part(t, ':', 2)::int as mm, split_part(t, ':', 1)::int as hh
      from jsonb_array_elements_text(f.spec -> 'schedule' -> 'times') as t
    ) x
    group by x.mm
  ) y
))
where f.spec -> 'schedule' ? 'times';
