-- Run as database owner, then republish the frontend preceding v7 (commit before "Killer MMR: a disconnected survivor
-- no longer costs MMR"). Restores the v6 calculations saved by 202612120001_performance_mmr_v7.sql (a survivor whose
-- connection dropped is again an unknown result). Raw matches and administrator adjustments are never modified by v7.
-- public.mmr_survivor_result() stays defined but unused.
begin;
do $$ declare backup jsonb; definition text; begin
  select snapshot into strict backup from public.mmr_migration_backups where version='survivor-performance-v7+killer-performance-v2';
  for definition in select jsonb_array_elements_text(backup->'functions') loop execute definition; end loop;
end $$;
commit;
