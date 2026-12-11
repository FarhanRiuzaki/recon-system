-- Report designs have no approval (owner, 11 Dec 2026): a version sent is active at once, and full customer data no
-- longer needs an "official" report. The status `waiting` goes: a version that was waiting for a checker is a draft
-- again (its maker activates it), and every stored v2 design loses its `official` flag (the contract is strict; a v1
-- design keeps its own shape and is converted on read). Added by hand before the first apply: the two updates.
-- Every space is in scope: the table forces row level security (as 0107).
select set_config('app.space_ids', coalesce((select string_agg(id::text, ',') from spaces), ''), true);
--> statement-breakpoint
ALTER TABLE "report_template_versions" DROP CONSTRAINT "report_template_versions_status_check";--> statement-breakpoint
update report_template_versions set status = 'draft', updated_at = now() where status = 'waiting';
--> statement-breakpoint
update report_template_versions set spec = spec - 'official' where jsonb_typeof(spec) = 'object' and spec ->> 'v' = '2' and spec ? 'official';
--> statement-breakpoint
DROP INDEX "report_template_versions_open_key";--> statement-breakpoint
CREATE UNIQUE INDEX "report_template_versions_open_key" ON "report_template_versions" USING btree ("space_id","template_id") WHERE "report_template_versions"."status" = 'draft';--> statement-breakpoint
ALTER TABLE "report_template_versions" ADD CONSTRAINT "report_template_versions_status_check" CHECK ("report_template_versions"."status" in ('draft', 'active', 'superseded'));