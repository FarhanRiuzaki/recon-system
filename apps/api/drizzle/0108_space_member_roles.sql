-- DEC-071 (owner, 10 Dec 2026): what a member may do in a space is set on the Roles page only. The seven fixed space
-- roles become roles (roles.key = their slug) that hold space permissions, with the rights each had; a member's role
-- (space_members.role) is now any role's key. A role made on the Roles page has its id as its key.
ALTER TABLE "space_members" DROP CONSTRAINT "space_members_role_check";--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "key" text;--> statement-breakpoint
UPDATE "roles" SET "key" = "id"::text;--> statement-breakpoint
-- a role that already has a built-in's name becomes that built-in (it keeps what it holds and gains the built-in's rights)
UPDATE "roles" r SET "key" = v.key
  FROM (VALUES ('space_admin', 'Space admin'), ('source_admin', 'Source admin'), ('config_maker', 'Config maker'), ('config_checker', 'Config checker'), ('operator', 'Operator'), ('reviewer', 'Reviewer'), ('viewer', 'Viewer')) AS v(key, name)
  WHERE lower(r."name") = lower(v.name) AND NOT r."locked";--> statement-breakpoint
INSERT INTO "roles" ("id", "name", "key", "locked")
  SELECT uuidv7(), v.name, v.key, false
  FROM (VALUES ('space_admin', 'Space admin'), ('source_admin', 'Source admin'), ('config_maker', 'Config maker'), ('config_checker', 'Config checker'), ('operator', 'Operator'), ('reviewer', 'Reviewer'), ('viewer', 'Viewer')) AS v(key, name)
  WHERE NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."key" = v.key);--> statement-breakpoint
ALTER TABLE "roles" ALTER COLUMN "key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_key_key" UNIQUE("key");--> statement-breakpoint
-- the space permissions join the catalog after the app's own (the positions of PERMISSIONS)
INSERT INTO "permissions" ("name", "position") VALUES
  ('unmatch.work', 25),
  ('unmatch.assign', 26),
  ('unmatch.posting_payload', 27),
  ('recon.edit', 28),
  ('recon.simulate', 29),
  ('recon.delete', 30),
  ('recon.run', 31),
  ('recon.rollback', 32),
  ('recon.columns', 33),
  ('recon.sign_off', 34),
  ('recon.preview_posting', 35),
  ('version.approve', 36),
  ('source.edit', 37),
  ('source.preview', 38),
  ('source.connect', 39),
  ('source.share', 40),
  ('source.lookup_servers', 41),
  ('inbox.view', 42),
  ('inbox.upload', 43),
  ('inbox.manage', 44),
  ('report.view', 45),
  ('report.edit', 46),
  ('report.generate', 47),
  ('report.download_full', 48),
  ('member.manage', 49),
  ('approval_rule.manage', 50)
  ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
-- each built-in role holds what the fixed role of that name could do (BUILT_IN_ROLE_ACTIONS as of this migration)
INSERT INTO "role_permissions" ("role_id", "permission")
  SELECT r."id", v.permission FROM (VALUES
  ('space_admin', 'unmatch.work'),
  ('space_admin', 'unmatch.assign'),
  ('space_admin', 'unmatch.posting_payload'),
  ('space_admin', 'recon.delete'),
  ('space_admin', 'recon.run'),
  ('space_admin', 'recon.rollback'),
  ('space_admin', 'recon.columns'),
  ('space_admin', 'recon.sign_off'),
  ('space_admin', 'recon.preview_posting'),
  ('space_admin', 'source.share'),
  ('space_admin', 'inbox.view'),
  ('space_admin', 'report.view'),
  ('space_admin', 'report.generate'),
  ('space_admin', 'report.download_full'),
  ('space_admin', 'member.manage'),
  ('space_admin', 'approval_rule.manage'),
  ('source_admin', 'source.edit'),
  ('source_admin', 'source.preview'),
  ('source_admin', 'source.connect'),
  ('source_admin', 'source.lookup_servers'),
  ('source_admin', 'inbox.view'),
  ('source_admin', 'inbox.upload'),
  ('source_admin', 'inbox.manage'),
  ('source_admin', 'report.view'),
  ('config_maker', 'recon.edit'),
  ('config_maker', 'recon.simulate'),
  ('config_maker', 'recon.delete'),
  ('config_maker', 'recon.run'),
  ('config_maker', 'recon.columns'),
  ('config_maker', 'recon.preview_posting'),
  ('config_maker', 'source.edit'),
  ('config_maker', 'source.preview'),
  ('config_maker', 'inbox.view'),
  ('config_maker', 'report.view'),
  ('config_maker', 'report.edit'),
  ('config_maker', 'report.generate'),
  ('config_checker', 'recon.preview_posting'),
  ('config_checker', 'version.approve'),
  ('config_checker', 'source.preview'),
  ('config_checker', 'source.lookup_servers'),
  ('config_checker', 'inbox.view'),
  ('config_checker', 'report.view'),
  ('config_checker', 'report.download_full'),
  ('operator', 'unmatch.work'),
  ('operator', 'recon.run'),
  ('operator', 'inbox.view'),
  ('operator', 'inbox.upload'),
  ('operator', 'report.view'),
  ('operator', 'report.generate'),
  ('reviewer', 'unmatch.work'),
  ('reviewer', 'unmatch.assign'),
  ('reviewer', 'recon.sign_off'),
  ('reviewer', 'inbox.view'),
  ('reviewer', 'report.view'),
  ('reviewer', 'report.generate'),
  ('reviewer', 'report.download_full'),
  ('viewer', 'inbox.view'),
  ('viewer', 'report.view')
  ) AS v(key, permission) JOIN "roles" r ON r."key" = v.key
  ON CONFLICT DO NOTHING;--> statement-breakpoint
-- the locked Superadmin holds every permission of the catalog
INSERT INTO "role_permissions" ("role_id", "permission")
  SELECT r."id", p."name" FROM "roles" r CROSS JOIN "permissions" p WHERE r."locked"
  ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "space_members" ADD CONSTRAINT "space_members_role_fkey" FOREIGN KEY ("role") REFERENCES "roles"("key") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "space_members_role" ON "space_members" USING btree ("role");
