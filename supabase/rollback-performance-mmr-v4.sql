-- Run as database owner, then republish the frontend preceding v4 (commit before "Survivor disconnects count as deaths").
-- Restores the v3 calculations saved by 202612060001_performance_mmr_v4.sql (a survivor disconnection without
-- emblems then freezes the rating again). Raw matches and administrator adjustments are never modified by v4.
begin;
do $$ declare backup jsonb; definition text; begin
  select snapshot into strict backup from public.mmr_migration_backups where version='survivor-performance-v4+killer-performance-v1';
  for definition in select jsonb_array_elements_text(backup->'functions') loop execute definition; end loop;
end $$;
commit;
