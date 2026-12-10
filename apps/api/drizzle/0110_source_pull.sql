-- Pull now is its own space permission (owner, 10 Dec): every role that could pull (source.connect) keeps it.
INSERT INTO "permissions" ("name", "position")
  SELECT 'source.pull', coalesce(max("position"), -1) + 1 FROM "permissions"
  ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission")
  SELECT r."id", 'source.pull' FROM "roles" r
  WHERE r."locked" OR EXISTS (SELECT 1 FROM "role_permissions" p WHERE p."role_id" = r."id" AND p."permission" = 'source.connect')
  ON CONFLICT DO NOTHING;
