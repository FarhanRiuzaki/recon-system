-- Owner, 10 Dec 2026: a member sees Import monitoring for the feeds their spaces' recons read. The permission joins the
-- catalog after the others; the seven built-in space roles and the locked Superadmin hold it.
INSERT INTO "permissions" ("name", "position")
  SELECT 'monitoring.view', coalesce(max("position"), -1) + 1 FROM "permissions"
  ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission")
  SELECT r."id", 'monitoring.view' FROM "roles" r
  WHERE r."locked" OR r."key" IN ('space_admin', 'source_admin', 'config_maker', 'config_checker', 'operator', 'reviewer', 'viewer')
  ON CONFLICT DO NOTHING;
