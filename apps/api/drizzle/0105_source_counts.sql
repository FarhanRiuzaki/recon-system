CREATE TABLE "source_counts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"status" text NOT NULL,
	"spec" jsonb NOT NULL,
	"business_date" date,
	"rows_done" integer DEFAULT 0 NOT NULL,
	"rows_total" integer,
	"funnel" jsonb,
	"error" text,
	"started_by" uuid,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_counts_status_check" CHECK ("source_counts"."status" in ('queued', 'running', 'done', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "source_counts" ADD CONSTRAINT "source_counts_source_fkey" FOREIGN KEY ("space_id","source_id") REFERENCES "sources"("space_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_counts" ADD CONSTRAINT "source_counts_version_fkey" FOREIGN KEY ("version_id") REFERENCES "source_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "source_counts_running_key" ON "source_counts" USING btree ("space_id","version_id") WHERE "source_counts"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "source_counts_version" ON "source_counts" USING btree ("space_id","version_id","created_at");--> statement-breakpoint
CREATE INDEX "source_counts_created" ON "source_counts" USING btree ("created_at");--> statement-breakpoint
-- source_counts is space-owned (space_id): forced row level security with the one space policy (AGENTS.md §12 Data).
select recon_enable_space_rls('source_counts');
