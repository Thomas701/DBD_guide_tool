-- Run as the database owner, then republish the previous frontend revision.
-- Raw matches and changes made since deployment are retained.
begin;
do $$ declare backup jsonb; begin
  select snapshot into strict backup from public.mmr_migration_backups where version='survivor-performance-v1';
  execute backup->>'leaderboard';
  execute backup->>'admin_mmr';
  execute backup->>'public_entry';
  update public.player_statistics current_stats set mmr_adjustments=
    coalesce((select jsonb_object_agg(key,value) from jsonb_each(current_stats.mmr_adjustments) where key not like '%-survivor'),'{}') ||
    coalesce((select jsonb_object_agg(key,value) from jsonb_each(old_stats->'mmr_adjustments') where key like '%-survivor'),'{}')
    from jsonb_array_elements(backup->'adjustments') old_stats where current_stats.user_id=(old_stats->>'user_id')::uuid;
end $$;
commit;
