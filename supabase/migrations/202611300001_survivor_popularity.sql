begin;

-- Only aggregate counts leave the database; no history or account identifiers are exposed.
create or replace function public.survivor_popularity() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  return (
    with games as (
      select distinct on(coalesce(nullif(m.entry->>'sharedMatchId',''),m.match_id)) m.entry
      from public.player_matches m where not m.deleted
      order by coalesce(nullif(m.entry->>'sharedMatchId',''),m.match_id),
        jsonb_array_length(case when jsonb_typeof(m.entry->'participants')='array' then m.entry->'participants' else '[]'::jsonb end) desc,
        m.updated_at desc,m.user_id
    ), appearances as (
      select entry->>'characterName' as name from games where entry->>'role'='survivor'
      union all
      select p->>'name' from games cross join lateral jsonb_array_elements(
        case when jsonb_typeof(entry->'participants')='array' then entry->'participants' else '[]'::jsonb end) p
      where p->>'role'='survivor'
    ), counts as (
      select name,count(*) as games from appearances where coalesce(trim(name),'')<>'' group by name
    ) select coalesce(jsonb_agg(jsonb_build_object('name',name,'games',games) order by name),'[]'::jsonb) from counts
  );
end;
$$;
revoke all on function public.survivor_popularity() from public,anon;
grant execute on function public.survivor_popularity() to authenticated;

commit;
