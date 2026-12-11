-- Report delivery (DEC-072 stage 3, owner 11 Dec 2026): a space's FTP / SFTP connections, a report's mode (Manual /
-- Automatic: a file of each date made and sent at its sign-off), and the sends with their tries.
CREATE TABLE "report_destinations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"engine" text NOT NULL,
	"options" jsonb NOT NULL,
	"secret_enc" text NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_destinations_space_id_key" UNIQUE("space_id","id"),
	CONSTRAINT "report_destinations_name_key" UNIQUE("space_id","name"),
	CONSTRAINT "report_destinations_engine_check" CHECK ("report_destinations"."engine" in ('ftp', 'sftp'))
);
--> statement-breakpoint
CREATE TABLE "report_sends" (
	"id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"destination_id" uuid,
	"destination_name" text NOT NULL,
	"path" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"next_try_at" timestamp with time zone,
	"asked_by" uuid,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_sends_status_check" CHECK ("report_sends"."status" in ('queued', 'sending', 'sent', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "report_files" ADD COLUMN "auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "mode" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "destination_id" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "folder" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "report_sends" ADD CONSTRAINT "report_sends_destination_id_report_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "report_destinations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_sends" ADD CONSTRAINT "report_sends_report_fkey" FOREIGN KEY ("space_id","report_id") REFERENCES "reports"("space_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_sends" ADD CONSTRAINT "report_sends_file_fkey" FOREIGN KEY ("file_id") REFERENCES "report_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_sends_report_idx" ON "report_sends" USING btree ("space_id","report_id","created_at");--> statement-breakpoint
CREATE INDEX "report_sends_file_idx" ON "report_sends" USING btree ("space_id","file_id","created_at");--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_destination_fkey" FOREIGN KEY ("space_id","destination_id") REFERENCES "report_destinations"("space_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "report_files_auto_key" ON "report_files" USING btree ("space_id","report_id","from_date") WHERE "report_files"."auto";--> statement-breakpoint
CREATE INDEX "reports_destination_idx" ON "reports" USING btree ("space_id","destination_id");--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_mode_check" CHECK ("reports"."mode" in ('manual', 'automatic') and ("reports"."mode" = 'manual' or "reports"."destination_id" is not null));--> statement-breakpoint
-- Added by hand before the first apply (DEC-072 stage 3):
--   * row level security for the two new space tables (as 0113);
--   * the new space permission report.deliver, for the roles that hold every permission and for Space admin (owner
--     11 Dec: a permission of its own, in the Reports group). Other roles get it on the Roles page.
select recon_enable_space_rls('report_destinations');
--> statement-breakpoint
select recon_enable_space_rls('report_sends');
--> statement-breakpoint
INSERT INTO "permissions" ("name", "position")
  SELECT 'report.deliver', coalesce(max("position"), -1) + 1 FROM "permissions"
  ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission")
  SELECT r."id", 'report.deliver' FROM "roles" r
  WHERE r."locked" OR r."key" = 'space_admin'
  ON CONFLICT DO NOTHING;
