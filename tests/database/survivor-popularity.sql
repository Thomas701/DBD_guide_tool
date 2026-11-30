begin;
insert into auth.users(id) values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'),('ffffffff-ffff-4fff-8fff-ffffffffffff');
insert into public.player_matches(user_id,match_id,entry,deleted) values
('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','popularity-a','{"sharedMatchId":"popularity-shared","role":"survivor","characterName":"Jake Park","participants":[{"role":"survivor","name":"Meg Thomas"},{"role":"killer","name":"The Trapper"}]}',false),
('ffffffff-ffff-4fff-8fff-ffffffffffff','popularity-b','{"sharedMatchId":"popularity-shared","role":"survivor","characterName":"Meg Thomas","participants":[{"role":"survivor","name":"Jake Park"},{"role":"killer","name":"The Trapper"}]}',false),
('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','popularity-c','{"role":"killer","characterName":"The Trapper","participants":[{"role":"survivor","name":"Meg Thomas"},{"role":"survivor","name":"Meg Thomas"}]}',false),
('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','popularity-deleted','{"role":"survivor","characterName":"Deleted"}',true);
select set_config('request.jwt.claim.sub','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',true);
set local role authenticated;
do $$ declare counts jsonb; begin
  counts:=public.survivor_popularity();
  assert (select (p->>'games')::int from jsonb_array_elements(counts) p where p->>'name'='Jake Park')=1,'Shared games counted twice';
  assert (select (p->>'games')::int from jsonb_array_elements(counts) p where p->>'name'='Meg Thomas')=3,'All survivor slots must be counted';
  assert jsonb_array_length(counts)=2,'Deleted entries or killers included';
  assert not has_function_privilege('anon','public.survivor_popularity()','EXECUTE'),'Anonymous access enabled';
  assert not exists(select 1 from jsonb_array_elements(counts) p where p ? 'user_id' or p ? 'entry'),'Personal data exposed';
end $$;
reset role;
rollback;
