-- Run as database owner, then republish the frontend preceding v5 (commit before "Killer disconnects void survivor MMR").
-- Restores the v4 calculations saved by 202612100001_performance_mmr_v5.sql (a match whose killer left is then rated
-- again from the emblems shown by Behaviour). Raw matches and administrator adjustments are never modified by v5.
begin;
do $$ declare backup jsonb; definition text; begin
  select snapshot into strict backup from public.mmr_migration_backups where version='survivor-performance-v5+killer-performance-v1';
  for definition in select jsonb_array_elements_text(backup->'functions') loop execute definition; end loop;
end $$;
commit;
