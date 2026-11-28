begin;
insert into auth.users(id,email) values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','favorites@example.test');
insert into public.player_matches(user_id,match_id,entry)
select 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',n::text,
jsonb_build_object('role','survivor','characterName',case when n<=3 then 'Jake Park' else 'Meg Thomas' end,
  'characterImageUrl','https://example.test/portrait.png','playedAt','2026-11-28T00:0'||n||':00Z',
  'score',20000,'resultLabel','Escaped','privateField','must not be exposed',
  'participants','[]'::jsonb,
  'perkIconUrls',case when n=2 then '["d","c","b","a"]'::jsonb when n<=3 then '["a","b","c","d"]'::jsonb else '["a"]'::jsonb end,
  'perkIconLabels',case when n=2 then '["D","C","B","A"]'::jsonb else '["A","B","C","D"]'::jsonb end)
from generate_series(1,5) n;
insert into public.player_matches(user_id,match_id,entry,deleted) values
('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','deleted','{"role":"survivor","characterName":"Ignored","perkIconUrls":["x","x","x","x"]}',true),
('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','other-mode','{"role":"survivor","queueLabel":"2v8","characterName":"Other mode","perkIconUrls":["a","a","a","a"]}',false);
set local role authenticated;
select set_config('request.jwt.claim.sub','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',true);
do $$ declare p jsonb; begin
 select value into p from jsonb_array_elements(public.player_leaderboard()->'players') where value->>'user_id'=auth.uid()::text;
 assert p->'favorite_character'->>'name'='Jake Park';
 assert p->'favorite_character'->>'image'='https://example.test/portrait.png';
 assert p->'favorite_build'='[{"url":"a","label":"A"},{"url":"b","label":"B"},{"url":"c","label":"C"},{"url":"d","label":"D"}]'::jsonb, 'Reordered builds must be grouped together';
 assert not (p ? 'entry') and not (p ? 'privateField');
 select value into p from jsonb_array_elements(public.player_leaderboard('2v8-survivor')->'players') where value->>'user_id'=auth.uid()::text;
 assert p->'favorite_character'->>'name'='Other mode';
 assert p->'favorite_build'='null'::jsonb, 'Four duplicate perks do not form a full build';
end $$;
reset role;
update public.player_matches set entry=jsonb_set(entry,'{perkIconUrls}','["a","a","a","a"]') where user_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
set local role authenticated;
do $$ declare p jsonb; begin
 select value into p from jsonb_array_elements(public.player_leaderboard()->'players') where value->>'user_id'=auth.uid()::text;
 assert p->'favorite_build'='null'::jsonb;
end $$;
rollback;
