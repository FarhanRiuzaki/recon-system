ALTER TABLE "import_connections" DROP CONSTRAINT "import_connections_engine_check";--> statement-breakpoint
ALTER TABLE "import_feeds" DROP CONSTRAINT "import_feeds_kind_check";--> statement-breakpoint
ALTER TABLE "import_checks" ADD COLUMN "file_name" text;--> statement-breakpoint
ALTER TABLE "import_checks" ADD COLUMN "file_size" bigint;--> statement-breakpoint
ALTER TABLE "import_checks" ADD COLUMN "file_hash" text;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN "refused_file" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_connections" ADD CONSTRAINT "import_connections_engine_check" CHECK ("import_connections"."engine" in ('mssql', 'ftp', 'sftp'));--> statement-breakpoint
ALTER TABLE "import_feeds" ADD CONSTRAINT "import_feeds_kind_check" CHECK ("import_feeds"."kind" in ('db_host', 'file'));