-- Run as database owner, then republish the frontend preceding v6 (commit before "Only 0:00 matches are void").
-- Restores the v5 calculations saved by 202612100002_performance_mmr_v6.sql (every match the killer left is then
-- void again, free escapes included). Raw matches and administrator adjustments are never modified by v6.
begin;
do $$ declare backup jsonb; definition text; begin
  select snapshot into strict backup from public.mmr_migration_backups where version='survivor-performance-v6+killer-performance-v1';
  for definition in select jsonb_array_elements_text(backup->'functions') loop execute definition; end loop;
end $$;
commit;
