CREATE TABLE "import_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"feed_id" uuid,
	"engine" text NOT NULL,
	"options" jsonb NOT NULL,
	"secret_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "import_connections_scope_check" CHECK (("import_connections"."scope" = 'host' and "import_connections"."feed_id" is null) or ("import_connections"."scope" = 'feed' and "import_connections"."feed_id" is not null)),
	CONSTRAINT "import_connections_engine_check" CHECK ("import_connections"."engine" in ('mssql'))
);
--> statement-breakpoint
ALTER TABLE "import_connections" ADD CONSTRAINT "import_connections_feed_id_import_feeds_id_fk" FOREIGN KEY ("feed_id") REFERENCES "import_feeds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_connections_host_key" ON "import_connections" USING btree ("scope") WHERE "import_connections"."scope" = 'host';--> statement-breakpoint
CREATE UNIQUE INDEX "import_connections_feed_key" ON "import_connections" USING btree ("feed_id");