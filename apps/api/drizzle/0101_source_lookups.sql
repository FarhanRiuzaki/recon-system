CREATE TABLE "lookup_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"engine" text NOT NULL,
	"secret_enc" text NOT NULL,
	"options" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lookup_connections_space_id_id_key" UNIQUE("space_id","id"),
	CONSTRAINT "lookup_connections_engine_check" CHECK ("lookup_connections"."engine" in ('postgres', 'mssql'))
);
--> statement-breakpoint
ALTER TABLE "raw_rows" ADD COLUMN "lookups" jsonb;--> statement-breakpoint
ALTER TABLE "source_files" ADD COLUMN "lookup_skipped" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "source_pulls" ADD COLUMN "lookup_skipped" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "lookup_connections" ADD CONSTRAINT "lookup_connections_source_fkey" FOREIGN KEY ("space_id","source_id") REFERENCES "sources"("space_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lookup_connections_source" ON "lookup_connections" USING btree ("space_id","source_id");--> statement-breakpoint
-- lookup_connections is space-owned (space_id): forced row level security with the one space policy (AGENTS.md §12 Data).
select recon_enable_space_rls('lookup_connections');
