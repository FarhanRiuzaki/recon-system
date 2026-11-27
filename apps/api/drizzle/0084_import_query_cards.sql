-- A feed holds query cards now (owner 27 Nov): its one query and mapping become its first card, q1 "Query 1"
-- (`spec.queries`), and the old keys go. A spec without a query gets no cards (a mapping alone had nothing to map, and
-- the contract has no place for it). A one-card feed reads, maps and hashes exactly as before (imports/hash.ts).
update import_feeds
set spec = case
  when jsonb_typeof(spec -> 'query') = 'string' then (spec - 'query' - 'mapping') || jsonb_build_object('queries', jsonb_build_array(
    jsonb_build_object('id', 'q1', 'name', 'Query 1', 'query', spec -> 'query')
      || case when jsonb_typeof(spec -> 'mapping') = 'array' then jsonb_build_object('mapping', spec -> 'mapping') else '{}'::jsonb end
  ))
  else spec - 'query' - 'mapping'
end
where spec ? 'query' or spec ? 'mapping';
