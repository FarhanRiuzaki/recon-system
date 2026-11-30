-- DEC-067: a Recon category is global, the recons that use it live in every space. Row level security shows a caller
-- only the recons of their own spaces, but a category used anywhere can't be deleted (recon_configs.category_id, on
-- delete restrict), so the catalog says whether each category is in use and the delete refusal says by how many recons.
-- This answers only (category_id, recons) for `ids`: no recon, space or name leaves it. Every space counts, archived
-- ones too (the foreign key does). Runs as the owner (security definer); its search_path is the schema it was made in.
-- EXECUTE is the owner's and, through db:migrate (migrateJobs), APP_DB_ROLE's.
create function recon_category_used_by(ids uuid[]) returns table (category_id uuid, recons int)
language sql stable security definer set search_path from current as $$
  select c.category_id, count(*)::int
  from recon_configs c
  where c.category_id = any (ids)
  group by c.category_id
$$;
--> statement-breakpoint
revoke execute on function recon_category_used_by(uuid[]) from public;
