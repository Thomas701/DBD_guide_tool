begin;
insert into auth.users(id,email) values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','streak@example.test');
insert into public.player_matches(user_id,match_id,entry)
select 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', n::text,
  jsonb_build_object('role','survivor','characterName','Jake Park','playedAt','2026-11-28T00:0' || n || ':00Z',
    'resultLabel',case when n=1 then 'Escaped' else 'Sacrificed' end,'score',20000,
    'emblemIconLabels','["Lightbringer - Iridescent","Benevolent - Iridescent","Evader - Iridescent","Unbroken - Iridescent"]'::jsonb,
    'participants','[{"role":"survivor","score":10000},{"role":"survivor","score":10000},{"role":"survivor","score":10000}]'::jsonb)
from generate_series(1,3) n;
set local role authenticated;
select set_config('request.jwt.claim.sub','dddddddd-dddd-4ddd-8ddd-dddddddddddd',true);
do $$ declare p jsonb; begin
  select value into p from jsonb_array_elements(public.player_leaderboard()->'players') where value->>'user_id'=auth.uid()::text;
  assert (p->>'mmr_streak')::int=28;
  assert (p->>'win_streak')::int=-2, 'MMR and wins must be independent';
end $$;
reset role;
insert into public.player_matches(user_id,match_id,entry)
select 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',n::text,
  jsonb_build_object('role','survivor','characterName','Jake Park','playedAt','2026-11-28T00:0' || n || ':00Z',
    'resultLabel','Escaped','score',0,'participants','[{"role":"survivor","score":10000}]'::jsonb,
    'emblemIconLabels','["Lightbringer - None","Benevolent - None","Evader - None","Unbroken - None"]'::jsonb)
from generate_series(4,5) n;
set local role authenticated;
do $$ declare p jsonb; begin
  select value into p from jsonb_array_elements(public.player_leaderboard()->'players') where value->>'user_id'=auth.uid()::text;
  assert (p->>'mmr_streak')::int=-16;
  assert (p->>'win_streak')::int=2, 'The reversal match starts the new streak';
end $$;
reset role;
insert into public.player_matches(user_id,match_id,entry) values
('dddddddd-dddd-4ddd-8ddd-dddddddddddd','6','{"role":"survivor","characterName":"Jake Park","playedAt":"2026-11-28T00:06:00Z","score":10000,"participants":[{"role":"survivor","score":10000}]}');
set local role authenticated;
do $$ declare p jsonb; begin
  select value into p from jsonb_array_elements(public.player_leaderboard()->'players') where value->>'user_id'=auth.uid()::text;
  assert (p->>'mmr_streak')::int=0;
  assert (p->>'win_streak')::int=0, 'Neutral and unknown results break their streak';
end $$;
reset role;
update public.player_matches set deleted=true where user_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd' and match_id in ('5','6');
set local role authenticated;
do $$ declare p jsonb; begin
  select value into p from jsonb_array_elements(public.player_leaderboard()->'players') where value->>'user_id'=auth.uid()::text;
  assert (p->>'mmr_streak')::int=-8;
  assert (p->>'win_streak')::int=1, 'Deleted games must not affect streaks';
end $$;
rollback;
