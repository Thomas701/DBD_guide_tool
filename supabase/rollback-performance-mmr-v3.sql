-- Run as database owner, then republish the frontend preceding v3 (commit before "Performance MMR v3").
-- Restores the survivor v2 / killer ±9 calculations saved by 202612010001_performance_mmr_v3.sql.
-- Raw matches and administrator adjustments are never modified by v3, so nothing else needs restoring.
begin;
do $$ declare backup jsonb; definition text; begin
  select snapshot into strict backup from public.mmr_migration_backups where version='survivor-performance-v3+killer-performance-v1';
  for definition in select jsonb_array_elements_text(backup->'functions') loop execute definition; end loop;
end $$;
drop function if exists public.killer_mmr_history(uuid,text,text,jsonb);
drop function if exists public.killer_mmr_performance(jsonb,double precision,integer);
drop function if exists public.mmr_performance(jsonb,jsonb,jsonb,double precision,integer,boolean,jsonb,text);
drop function if exists public.mmr_emblem_level(jsonb,text,text);
commit;
