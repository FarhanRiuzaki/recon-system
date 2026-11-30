ALTER TABLE "import_checks" ADD COLUMN "updated" integer;--> statement-breakpoint
ALTER TABLE "import_checks" ADD COLUMN "deleted" integer;--> statement-breakpoint
ALTER TABLE "import_checks" ADD COLUMN "unchanged" integer;