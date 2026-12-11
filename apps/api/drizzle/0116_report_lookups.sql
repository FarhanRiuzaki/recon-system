CREATE TABLE "report_databases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"engine" text NOT NULL,
	"options" jsonb NOT NULL,
	"secret_enc" text NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_databases_space_id_key" UNIQUE("space_id","id"),
	CONSTRAINT "report_databases_name_key" UNIQUE("space_id","name"),
	CONSTRAINT "report_databases_engine_check" CHECK ("report_databases"."engine" in ('postgres', 'mssql'))
);
--> statement-breakpoint
-- Added by hand before the first apply (DEC-072 stage 4): row level security for the new space table (as 0115).
select recon_enable_space_rls('report_databases');
