-- "Dernière connexion" of the administration: the last visit to the site, not the last Supabase sign-in.
-- auth.users.last_sign_in_at only changes on a real sign-in (Google, password), never when a kept session is reused
-- or refreshed, so a player who stays signed in keeps an old date. The site now records each visit (on load, when
-- the tab becomes visible again and every few minutes while it is open) through touch_account_activity().
begin;

create table public.account_activity (
  user_id uuid primary key references auth.users(id) on delete cascade,
  last_seen_at timestamptz not null default now()
);
alter table public.account_activity enable row level security;
revoke all on public.account_activity from public, anon, authenticated;

-- One write per minute at most for each account; records only the caller's own account.
create function public.touch_account_activity() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  insert into public.account_activity(user_id, last_seen_at) values (auth.uid(), now())
  on conflict (user_id) do update set last_seen_at = excluded.last_seen_at
    where public.account_activity.last_seen_at < excluded.last_seen_at - interval '1 minute';
end;
$$;
revoke all on function public.touch_account_activity() from public, anon;
grant execute on function public.touch_account_activity() to authenticated;

-- Same list as 202611230001, plus last_seen_at: the latest of the last visit and the last sign-in.
create or replace function public.admin_users(page_index integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Administrator permission required' using errcode = '42501'; end if;
  if page_index is null or page_index < 0 or page_index > 100000 then raise exception 'Invalid page' using errcode = '22023'; end if;
  return jsonb_build_object('total', (select count(*) from auth.users), 'users', (
    select coalesce(jsonb_agg(to_jsonb(list)), '[]') from (
      select u.id, u.email, u.created_at, u.last_sign_in_at,
        greatest(u.last_sign_in_at, v.last_seen_at) as last_seen_at,
        coalesce(a.role = 'administrator', false) as administrator,
        coalesce(a.role = 'consultant', false) as consultant,
        exists(select 1 from public.remote_statistics_sessions r join public.statistics_collectors c using(user_id) where r.user_id = u.id and c.state <> 'waiting_for_login') as behaviour_synced
      from auth.users u left join public.app_administrators a on a.user_id = u.id
        left join public.account_activity v on v.user_id = u.id
      order by u.created_at, u.id limit 50 offset page_index * 50
    ) list
  ));
end;
$$;

commit;
