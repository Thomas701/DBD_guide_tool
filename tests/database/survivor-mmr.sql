begin;
do $$ declare m jsonb; p jsonb; k jsonb; begin
  m:='{"role":"survivor","resultLabel":"Sacrificed","score":40000,"emblemIconLabels":["Lightbringer - Iridescent","Benevolent - Iridescent","Evader - Iridescent","Unbroken - Iridescent"],"participants":[{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"}]}';
  p:=public.survivor_mmr_performance(m,600,0);
  assert (p->>'delta')::int=10;
  assert (p->'performance'->>'finalScore')::float8=80;
  assert p->'performance'->>'version'='survivor-performance-v7';
  -- v7: a teammate without a result and with 0 points lost the connection: not escaped (v6 left the team criterion unknown).
  assert public.mmr_survivor_result('{"role":"survivor","resultLabel":null,"score":0}','{"durationLabel":"13:04"}')='Disconnected';
  assert public.mmr_survivor_result('{"role":"survivor","score":0}','{}')='Disconnected';
  assert public.mmr_survivor_result('{"role":"survivor","score":0}','{"durationLabel":"0:00"}') is null,'Killer gone during loading';
  assert public.mmr_survivor_result('{"role":"survivor","score":12000}','{}') is null;
  assert public.mmr_survivor_result('{"role":"killer","score":0}','{}') is null;
  assert public.mmr_survivor_result('{"role":"survivor","resultLabel":"Escaped","score":0}','{}')='Escaped';
  assert (public.survivor_mmr_performance(jsonb_set(m,'{participants,2}','{"role":"survivor","resultLabel":null,"score":0}'),600,0)->>'delta')::int=8,'Disconnected teammate';
  assert (public.survivor_mmr_performance(jsonb_set(m,'{participants,2}','{"role":"survivor","resultLabel":null,"score":12000}'),600,0)->>'delta')::int=7,'Unknown teammate';
  -- v6: only a match lasting 0:00 (killer gone during loading) is void; a killer leaving later changes nothing.
  assert (public.survivor_mmr_performance(jsonb_set(m,'{durationLabel}','"0:00"'),600,0)->>'delta')::int=0,'Match lasting 0:00';
  assert public.survivor_mmr_performance(jsonb_set(m,'{durationLabel}','"0:00"'),600,0)->'performance'->'anomalies' ? 'Partie non jouée (0:00, tueur parti au chargement) : MMR inchangé';
  assert (public.survivor_mmr_performance(jsonb_set(jsonb_set(m,'{durationLabel}','"12:00"'),'{participants,3}','{"role":"killer","survivalTimeLabel":"0:00","resultLabel":"Brutal Killer"}'),600,0)->>'delta')::int=10,'Killer leaving mid-match: rated as recorded';
  assert (public.survivor_mmr_performance(jsonb_set(m,'{participants,3}','{"role":"killer","resultLabel":"Disconnected"}'),600,0)->>'delta')::int=10,'Killer disconnection label alone changes nothing';
  assert (public.survivor_mmr_performance(jsonb_set(jsonb_set(jsonb_set(m,'{durationLabel}','"0:00"'),'{resultLabel}','"Disconnected"'),'{emblemIconLabels}','[]'),600,0)->>'delta')::int=-11,'A disconnected survivor keeps the penalty';
  -- A disconnection is a death whose missing emblems count as "None" (v3 froze the rating).
  assert (public.survivor_mmr_performance(jsonb_set(jsonb_set(m,'{resultLabel}','"Disconnected"'),'{emblemIconLabels}','[]'),600,0)->>'delta')::int=-11,'Disconnection must cost MMR';
  assert public.survivor_mmr_performance(jsonb_set(jsonb_set(m,'{resultLabel}','"Disconnected"'),'{emblemIconLabels}','[]'),600,0)->'performance'->'emblems'->'Unbroken'->>'level'='0';
  assert (public.survivor_mmr_performance(jsonb_set(m,'{resultLabel}','"Disconnected"'),600,0)->>'delta')::int=(public.survivor_mmr_performance(m,600,0)->>'delta')::int,'Recorded emblems are kept';
  assert public.survivor_mmr_performance(m,600,-7)->>'delta'=p->>'delta','Loss streak must not change the evaluation';
  assert public.survivor_mmr_performance(jsonb_set(m,'{score}','0'),600,0)->>'delta'=p->>'delta','Bloodpoints must not change the evaluation';
  assert (public.survivor_mmr_performance(m,1400,0)->'performance'->>'expected')::float8>0.82,'Personal threshold must increase';
  assert public.survivor_mmr_performance('{}',600,7)->>'delta'='0';
  assert public.survivor_mmr_escape(null) is null;
  assert public.mmr_emblem_level('{"emblemIconLabels":["Benevolent - None"]}','Survivor','Benevolent')=0;
  assert public.mmr_emblem_level('{"emblemIconLabels":["Benevolent - Iridescent"]}','Survivor','Benevolent')=4;
  assert public.mmr_emblem_level('{}','Survivor','Benevolent') is null;
  assert public.mmr_emblem_level('{"emblemIconUrls":["https://assets.live.bhvraccount.com/emblems/Emblem_Killer_Devout_3.png"]}','Killer','Devout')=3;

  -- Killer: one result per survivor; disconnections count as eliminations; unknown results freeze the rating.
  k:='{"role":"killer","characterName":"The Nurse","participants":[{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Killed"},{"role":"survivor","resultLabel":"Disconnected"},{"role":"survivor","resultLabel":"Surrendered"}]}';
  assert (public.killer_mmr_performance(k,600,0)->>'delta')::int=8,'4 eliminations without emblems';
  assert (public.killer_mmr_performance(k,600,0)->'performance'->>'finalScore')::float8=75;
  assert (public.killer_mmr_performance(jsonb_set(k,'{participants,3,resultLabel}','"Escaped"'),600,0)->>'delta')::int=4,'3 eliminations';
  assert (public.killer_mmr_performance(jsonb_set(k,'{participants,3,resultLabel}','null'),600,0)->>'delta')::int=0,'Unknown result freezes the rating';
  assert (public.killer_mmr_performance(jsonb_set(k,'{participants,3}','{"role":"survivor","resultLabel":null,"score":12000}'),600,0)->>'delta')::int=0,'A survivor who scored keeps an unknown result';
  -- v2: a survivor without a result and with 0 points disconnected; a disconnection can no longer cost MMR.
  assert public.killer_mmr_performance(k,600,0)->'performance'->>'version'='killer-performance-v2';
  assert (public.killer_mmr_performance(jsonb_set(k,'{participants,3}','{"role":"survivor","resultLabel":null,"score":0}'),600,0)->>'delta')::int=8,'Connection lost at 0 points';
  assert (public.killer_mmr_performance(jsonb_set(jsonb_set(k,'{participants,3}','{"role":"survivor","resultLabel":null,"score":0}'),'{durationLabel}','"0:00"'),600,0)->>'delta')::int=0,'No free elimination in a 0:00 match';
  assert (public.killer_mmr_performance(jsonb_set(k,'{participants}','[{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Sacrificed"}]'),600,0)->>'delta')::int=-4,'1 elimination loses MMR';
  assert (public.killer_mmr_performance(jsonb_set(k,'{participants}','[{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Disconnected"}]'),600,0)->>'delta')::int=0,'Loss canceled by a disconnection';
  assert public.killer_mmr_performance(jsonb_set(k,'{participants}','[{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","score":0}]'),600,0)->'performance'->'anomalies' ? 'Déconnexion d’un survivant : perte annulée';
  assert (public.killer_mmr_performance(jsonb_set(k,'{participants}','[{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Surrendered"}]'),600,0)->>'delta')::int=-4,'A surrender does not cancel a loss';
  assert (public.killer_mmr_performance(jsonb_set(k,'{emblemIconUrls}','["Emblem_Killer_Gatekeeper_4.png","Emblem_Killer_Devout_4.png","Emblem_Killer_Malicious_4.png","Emblem_Killer_Chaser_4.png"]'),600,0)->>'delta')::int=16;
  assert (public.killer_mmr_performance(k,1400,0)->>'delta')::int<8,'Threshold rises with the rating';

  assert not has_function_privilege('authenticated','public.survivor_mmr_history(uuid,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.killer_mmr_history(uuid,text,text,jsonb)','EXECUTE');
  assert not has_function_privilege('authenticated','public.mmr_performance(jsonb,jsonb,jsonb,double precision,integer,boolean,jsonb,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.mmr_survivor_result(jsonb,jsonb)','EXECUTE');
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

-- Killer series with an administrator anchor set after match "kb": the next game starts from 800.
insert into public.player_matches(user_id,match_id,entry)
select '99999999-9999-4999-8999-999999999999',id,jsonb_build_object('id',id,'role','killer','characterName','The Nurse','playedAt','2026-02-01T00:00:00.000Z',
  'importedAt','2026-02-01T00:00:00.000Z','participants',participants)
from (values
  ('ka','[{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Escaped"}]'::jsonb),
  ('kb','[{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Escaped"}]'::jsonb),
  ('kc','[{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"},{"role":"survivor","resultLabel":"Escaped"}]'::jsonb)
) v(id,participants);
do $$ declare history jsonb; begin
  select jsonb_agg(jsonb_build_array(match_id,before_rating,delta,after_rating) order by match_id) into history
    from public.killer_mmr_history('99999999-9999-4999-8999-999999999999','1v4-killer','the nurse','{"matchId":"kb","at":"2026-02-01T00:00:00.000Z","rating":800}');
  assert history='[["ka",600,4,604],["kb",604,4,608],["kc",800,-7,793]]'::jsonb,history::text;
  select jsonb_agg(jsonb_build_array(match_id,before_rating,delta,after_rating) order by match_id) into history
    from public.killer_mmr_history('99999999-9999-4999-8999-999999999999','1v4-killer','The Nurse',null);
  assert history->2->>3='604','Without an anchor the series starts at 600: '||history::text;
end $$;
update public.player_statistics set mmr_adjustments='{"1v4-killer:the nurse":{"matchId":"kb","at":"2026-02-01T00:00:00.000Z","rating":800}}' where user_id='99999999-9999-4999-8999-999999999999';
insert into public.player_statistics(user_id,updated_at,mmr_adjustments) select '99999999-9999-4999-8999-999999999999',now(),'{"1v4-killer:the nurse":{"matchId":"kb","at":"2026-02-01T00:00:00.000Z","rating":800}}'
  where not exists(select 1 from public.player_statistics where user_id='99999999-9999-4999-8999-999999999999');

insert into auth.users(id) values('88888888-8888-4888-8888-888888888888'),('77777777-7777-4777-8777-777777777777');
insert into public.player_matches(user_id,match_id,entry) values
('88888888-8888-4888-8888-888888888888','poor','{"role":"survivor","score":0,"resultLabel":"Sacrificed","emblemIconLabels":["Lightbringer - None","Benevolent - None","Evader - None","Unbroken - None"],"participants":[{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Sacrificed"},{"role":"survivor","resultLabel":"Sacrificed"}]}'),
('77777777-7777-4777-8777-777777777777','unknown','{"role":"survivor","participants":[]}');
select set_config('request.jwt.claim.sub','99999999-9999-4999-8999-999999999999',true);
do $$ declare board jsonb; rated jsonb; unknown_player jsonb; killer jsonb; begin
  board:=public.player_leaderboard();
  select value into strict rated from jsonb_array_elements(board->'players') where value->>'user_id'='88888888-8888-4888-8888-888888888888';
  select value into strict unknown_player from jsonb_array_elements(board->'players') where value->>'user_id'='77777777-7777-4777-8777-777777777777';
  assert (rated->>'mmr')::int=584;
  assert (unknown_player->>'rated_matches')::int=0;
  assert (rated->>'rank')::int<(unknown_player->>'rank')::int,'Unevaluated players must not outrank evaluated players';
  board:=public.player_leaderboard('1v4-killer','The Nurse');
  select value into strict killer from jsonb_array_elements(board->'players') where value->>'user_id'='99999999-9999-4999-8999-999999999999';
  assert (killer->>'mmr')::int=793,'Killer leaderboard must follow the anchored replay: '||killer::text;
  assert (killer->>'rated_matches')::int=3;
  assert (killer->>'wins')::int=2 and (killer->>'losses')::int=1;
  assert board->'killers'='["The Nurse"]'::jsonb;
end $$;
rollback;
