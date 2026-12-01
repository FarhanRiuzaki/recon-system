ALTER TABLE "raw_rows" ADD COLUMN "void_reason" text;--> statement-breakpoint
ALTER TABLE "source_files" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "source_files" ADD COLUMN "retry_at" timestamp with time zone;