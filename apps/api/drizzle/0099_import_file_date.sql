-- Rollback (by hand, after stopping the worker; stage 1's code needs the key back):
--   UPDATE "import_feeds" SET "spec" = jsonb_set("spec" #- '{due,days}', '{location,offsetDays}', '0'::jsonb)
--   WHERE "kind" = 'file' AND "spec" ? 'location';
--   ALTER TABLE "import_checks" DROP COLUMN "report_date";
ALTER TABLE "import_checks" ADD COLUMN "report_date" date;--> statement-breakpoint
-- A file feed's batch is keyed by its File date, the date in its file name (owner, 1 Dec): the location's offset from
-- another date is gone, and a File date is due `due.days` days after it (default 1, the billers' arrival on D + 1, as
-- their due was before). A feed whose offset isn't 0 would read other files under the new rule: the migration refuses,
-- naming it, so its path is changed to its File date first. Every other file feed's stored spec follows, so strict
-- parsing keeps working; host feeds are untouched.
DO $$
DECLARE
  shifted text;
BEGIN
  SELECT string_agg(format('%s (%s days)', "name", "spec" -> 'location' ->> 'offsetDays'), ', ' ORDER BY "name") INTO shifted
  FROM "import_feeds"
  WHERE "kind" = 'file' AND coalesce(("spec" -> 'location' ->> 'offsetDays')::numeric, 0) <> 0;
  IF shifted IS NOT NULL THEN
    RAISE EXCEPTION 'File feeds with a file date offset other than 0: %. A file feed is now keyed by the date in its file name: change their path and dates first, then migrate again.', shifted;
  END IF;
END $$;--> statement-breakpoint
UPDATE "import_feeds"
SET "spec" = jsonb_set("spec" #- '{location,offsetDays}', '{due,days}', coalesce("spec" -> 'due' -> 'days', '1'::jsonb))
WHERE "kind" = 'file' AND "spec" ? 'due';
