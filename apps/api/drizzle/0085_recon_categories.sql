CREATE TABLE "recon_categories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "recon_configs" ADD COLUMN "category_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "recon_categories_name_key" ON "recon_categories" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "recon_categories_position" ON "recon_categories" USING btree ("position","id");--> statement-breakpoint
ALTER TABLE "recon_configs" ADD CONSTRAINT "recon_configs_category_fkey" FOREIGN KEY ("category_id") REFERENCES "recon_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recon_configs_category" ON "recon_configs" USING btree ("category_id");