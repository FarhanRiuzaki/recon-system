ALTER TABLE "import_runs" ADD COLUMN "refused_staging" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN "refused_dwh" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "source_pulls" ADD COLUMN "refused" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "source_pulls" ADD COLUMN "target_host" text;--> statement-breakpoint
ALTER TABLE "source_pulls" ADD COLUMN "target_database" text;--> statement-breakpoint
CREATE INDEX "source_pulls_target_started" ON "source_pulls" USING btree ("target_database","started_at");