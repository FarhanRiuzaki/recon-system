-- DEC-067: recon_category_used_by (0086) counted as its owner, but recon_configs forces row level security on its owner
-- too, and a production schema owner is neither superuser nor BYPASSRLS: there the count saw only the spaces of the
-- caller's scope (app.space_ids; none outside withSpace), so a category used only in other spaces read "not in use" and
-- its delete ran into the foreign key. Now the function opens every space (archived ones too, as the foreign key
-- counts them) for its own query and puts the caller's scope back before it ends; an error aborts the transaction, so
-- the wider scope never outlives it. It still answers only (category_id, recons) for `ids`: no recon, space or name.
create or replace function recon_category_used_by(ids uuid[]) returns table (category_id uuid, recons int)
language plpgsql volatile security definer set search_path from current as $$
#variable_conflict use_column
declare
  scope text := current_setting('app.space_ids', true);
begin
  perform set_config('app.space_ids', coalesce((select string_agg(s.id::text, ',') from spaces s), ''), true);
  return query
    select c.category_id, count(*)::int
    from recon_configs c
    where c.category_id = any (ids)
    group by c.category_id;
  perform set_config('app.space_ids', coalesce(scope, ''), true);
end
$$;
--> statement-breakpoint
revoke execute on function recon_category_used_by(uuid[]) from public;
