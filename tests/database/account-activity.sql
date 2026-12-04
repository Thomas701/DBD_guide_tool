begin;
insert into auth.users(id, email, created_at, last_sign_in_at) values
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'activity-admin@example.test', '2020-01-01', '2026-11-29 17:29:06+00'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'activity-player@example.test', '2020-01-02', null);
insert into public.app_administrators(user_id) values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd');

do $$ begin
  perform public.touch_account_activity(); raise exception 'Anonymous visits must fail';
exception when insufficient_privilege then null; end $$;

select set_config('request.jwt.claim.sub', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', true);
set local role authenticated;
select public.touch_account_activity();
do $$ begin
  perform 1 from public.account_activity; raise exception 'The activity table must stay private';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.admin_users(); raise exception 'Players must not list accounts';
exception when insufficient_privilege then null; end $$;
reset role;

-- A visit is kept at most once per minute, and a later visit replaces an older one.
update public.account_activity set last_seen_at = now() - interval '30 seconds' where user_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
select set_config('request.jwt.claim.sub', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', true);
select public.touch_account_activity();
do $$ begin
  assert (select last_seen_at from public.account_activity where user_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') < now() - interval '20 seconds';
end $$;
update public.account_activity set last_seen_at = '2026-01-01' where user_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
select public.touch_account_activity();
do $$ begin
  assert (select last_seen_at from public.account_activity where user_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') = now();
end $$;

-- The administrator kept their session since 2026-11-29: the list shows today's visit, not the old sign-in.
select set_config('request.jwt.claim.sub', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', true);
select public.touch_account_activity();
do $$ declare result jsonb; admin jsonb; player jsonb; begin
  result := public.admin_users();
  select item into admin from jsonb_array_elements(result->'users') item where item->>'id' = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  select item into player from jsonb_array_elements(result->'users') item where item->>'id' = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  assert (admin->>'last_sign_in_at')::timestamptz = '2026-11-29 17:29:06+00';
  assert (admin->>'last_seen_at')::timestamptz = now();
  assert (player->>'last_seen_at')::timestamptz = now();
end $$;
rollback;
