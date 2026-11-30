ALTER TABLE "source_files" ADD COLUMN "rows_deleted" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "source_pulls" ADD COLUMN "deleted" integer DEFAULT 0 NOT NULL;