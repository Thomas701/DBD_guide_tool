begin;
do $$ declare m jsonb; p jsonb; begin
  m:='{"role":"survivor","resultLabel":"Sacrificed","score":40000,"emblemIconLabels":["Lightbringer - Iridescent","Benevolent - Iridescent","Evader - Iridescent","Unbroken - Iridescent"],"participants":[{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"}]}';
  p:=public.survivor_mmr_performance(m,600,0);
  assert (p->>'delta')::int=8;
  assert (p->'performance'->>'finalScore')::float8=76.25;
  assert public.survivor_mmr_performance(m,600,-7)->>'delta'=p->>'delta','Loss streak must not change the evaluation';
  assert (public.survivor_mmr_performance(m,1400,0)->'performance'->>'expected')::float8>0.82,'Personal threshold must increase';
  assert public.survivor_mmr_performance('{}',600,7)->>'delta'='0';
  assert public.survivor_mmr_escape(null) is null;
  assert public.survivor_mmr_emblem('{"emblemIconLabels":["Benevolent - None"]}','Benevolent')=0;
  assert public.survivor_mmr_emblem('{}','Benevolent') is null;
  assert not has_function_privilege('authenticated','public.survivor_mmr_history(uuid,text)','EXECUTE');
  assert not has_table_privilege('authenticated','public.mmr_migration_backups','SELECT');
  assert not has_table_privilege('anon','public.mmr_migration_backups','SELECT');
end $$;
insert into auth.users(id) values('99999999-9999-4999-8999-999999999999');
insert into public.player_matches(user_id,match_id,entry)
select '99999999-9999-4999-8999-999999999999',n::text,jsonb_build_object('id',n::text,'role','survivor','playedAt','2026-01-01T00:00:00.000Z',
 'resultLabel','Escaped','score',40000,'emblemIconLabels','["Lightbringer - Iridescent","Benevolent - Iridescent","Evader - Iridescent","Unbroken - Iridescent"]'::jsonb,
 'participants','[{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"}]'::jsonb)
from generate_series(1,5) n;
do $$ declare r record; snapshot jsonb; begin
 select jsonb_agg(to_jsonb(h) order by match_id) into snapshot from public.survivor_mmr_history('99999999-9999-4999-8999-999999999999','1v4-survivor') h;
 assert (snapshot->4->>'after_rating')::int=678;
 assert (snapshot->3->>'delta')::int=15;
 assert snapshot=(select jsonb_agg(to_jsonb(h) order by match_id) from public.survivor_mmr_history('99999999-9999-4999-8999-999999999999','1v4-survivor') h),'Replay must be idempotent';
 update public.player_matches set deleted=true where user_id='99999999-9999-4999-8999-999999999999' and match_id='1';
 select * into strict r from public.survivor_mmr_history('99999999-9999-4999-8999-999999999999','1v4-survivor') where match_id='5';
 assert r.after_rating=663,'Tombstone must replay later games';
 update public.player_matches set entry=jsonb_set(entry,'{emblemIconLabels}','[]') where user_id='99999999-9999-4999-8999-999999999999' and match_id='2';
 select * into strict r from public.survivor_mmr_history('99999999-9999-4999-8999-999999999999','1v4-survivor') where match_id='5';
 assert r.after_rating=648,'Correction must replay later games';
end $$;
insert into auth.users(id) values('88888888-8888-4888-8888-888888888888'),('77777777-7777-4777-8777-777777777777');
insert into public.player_matches(user_id,match_id,entry) values
('88888888-8888-4888-8888-888888888888','poor','{"role":"survivor","score":0,"resultLabel":"Sacrificed","emblemIconLabels":["Lightbringer - None","Benevolent - None","Evader - None","Unbroken - None"],"participants":[{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Sacrificed"}]}'),
('77777777-7777-4777-8777-777777777777','unknown','{"role":"survivor","participants":[]}');
select set_config('request.jwt.claim.sub','99999999-9999-4999-8999-999999999999',true);
do $$ declare board jsonb; rated jsonb; unknown_player jsonb; begin
  board:=public.player_leaderboard();
  select value into strict rated from jsonb_array_elements(board->'players') where value->>'user_id'='88888888-8888-4888-8888-888888888888';
  select value into strict unknown_player from jsonb_array_elements(board->'players') where value->>'user_id'='77777777-7777-4777-8777-777777777777';
  assert (rated->>'mmr')::int=584;
  assert (unknown_player->>'rated_matches')::int=0;
  assert (rated->>'rank')::int<(unknown_player->>'rank')::int,'Unevaluated players must not outrank evaluated players';
end $$;
rollback;
