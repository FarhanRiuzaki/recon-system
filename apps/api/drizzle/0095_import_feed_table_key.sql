-- One feed per staging table (spec 2026-11-30 §8: a table has one writer, so its updated_at stamps never go back); a feed
-- without a table yet has none to clash on (NULLs are distinct).
CREATE UNIQUE INDEX "import_feeds_table_key" ON "import_feeds" USING btree (("spec" #>> '{table,name}'));