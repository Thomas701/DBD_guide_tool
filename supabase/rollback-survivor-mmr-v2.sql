-- Run as database owner, then republish the frontend preceding v2.
-- Restores v1's calculations, retaining all raw matches and killer adjustments.
begin;
do $$ declare backup jsonb; definition text; begin
  select snapshot into strict backup from public.mmr_migration_backups where version='survivor-performance-v2';
  for definition in select jsonb_array_elements_text(backup->'functions') loop execute definition; end loop;
end $$;
commit;
