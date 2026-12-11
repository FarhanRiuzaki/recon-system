-- Reports become rows a person adds (owner 11 Dec 2026, DEC-072): a report is a design put to use under a name, and
-- report files are its history (report_id). Added by hand before the first apply:
--   * every report design, version and report file that exists is deleted, in every space (owner 11 Dec: "hapus aja
--     yg existing"; the ones in use were drafts). The files left on disk have no row then: the janitor sweeps them.
--   * row level security for the new table (as 0074).
-- Also here: a Text (fixed width) file was refused by report_files_format_check, which never listed `txt`.
select set_config('app.space_ids', coalesce((select string_agg(id::text, ',') from spaces), ''), true);
--> statement-breakpoint
delete from report_templates;
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_space_id_key" UNIQUE("space_id","id")
);
--> statement-breakpoint
select recon_enable_space_rls('reports');
--> statement-breakpoint
ALTER TABLE "report_files" DROP CONSTRAINT "report_files_format_check";--> statement-breakpoint
DROP INDEX "report_files_template_idx";--> statement-breakpoint
ALTER TABLE "report_files" ADD COLUMN "report_id" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_template_fkey" FOREIGN KEY ("space_id","template_id") REFERENCES "report_templates"("space_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_template_idx" ON "reports" USING btree ("space_id","template_id");--> statement-breakpoint
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_report_fkey" FOREIGN KEY ("space_id","report_id") REFERENCES "reports"("space_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_files_report_idx" ON "report_files" USING btree ("space_id","report_id","from_date","to_date");--> statement-breakpoint
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_report_check" CHECK ("report_files"."sample" or "report_files"."report_id" is not null);--> statement-breakpoint
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_format_check" CHECK ("report_files"."format" in ('csv', 'xlsx', 'txt', 'pdf'));