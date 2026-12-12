begin;
lock table public.player_matches in share mode;
create temporary table performance_mmr_integrity on commit drop as
  select count(*) as matches,md5(coalesce(string_agg(user_id::text || match_id || entry::text || deleted::text,'' order by user_id,match_id),'')) as digest from public.player_matches;

-- Private, durable recovery point (see supabase/rollback-performance-mmr-v*.sql). Raw matches are never modified.
create table if not exists public.mmr_migration_backups(version text primary key, created_at timestamptz not null default now(), snapshot jsonb not null);
alter table public.mmr_migration_backups enable row level security;
revoke all on public.mmr_migration_backups from public, anon, authenticated;
insert into public.mmr_migration_backups(version,snapshot) values ('@VERSION@',jsonb_build_object(
  'matches',(select coalesce(jsonb_agg(to_jsonb(m)),'[]') from public.player_matches m),
  'adjustments',(select coalesce(jsonb_agg(jsonb_build_object('user_id',s.user_id,'mmr_adjustments',s.mmr_adjustments)),'[]') from public.player_statistics s),
  'functions',(select jsonb_agg(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('player_leaderboard','survivor_mmr_performance','survivor_mmr_history','survivor_mmr_emblem','survivor_mmr_escape',
    'mmr_emblem_level','mmr_performance','killer_mmr_performance','killer_mmr_history','mmr_survivor_result'))));

-- Emblem quality 0 (None) … 4 (Iridescent) from the archived icons or labels; null when absent or contradictory.
create or replace function public.mmr_emblem_level(entry jsonb, camp text, emblem text) returns integer
language sql immutable set search_path = '' as $$
  with levels as (
    select (regexp_match(url, '(?i)(?:^|/)Emblem_' || camp || '_' || emblem || '_([0-4])\.png(?:[?#].*)?$'))[1]::integer as level
    from jsonb_array_elements_text(case when jsonb_typeof(entry->'emblemIconUrls')='array' then entry->'emblemIconUrls' else '[]' end) url
    union all
    select case lower((regexp_match(label,'(?i)^' || emblem || '\s*-\s*(None|No Emblem|Bronze|Silver|Gold|Iridescent)$'))[1])
      when 'none' then 0 when 'no emblem' then 0 when 'bronze' then 1 when 'silver' then 2 when 'gold' then 3 when 'iridescent' then 4 end
    from jsonb_array_elements_text(case when jsonb_typeof(entry->'emblemIconLabels')='array' then entry->'emblemIconLabels' else '[]' end) label
  ) select case when min(level)=max(level) then min(level) end from levels;
$$;

-- Same arithmetic as evaluatePerformance() in src/services/performance-mmr.ts (criteria are summed in config order).
create or replace function public.mmr_performance(config jsonb, vals jsonb, levels jsonb, rating double precision, streak_before integer,
  reliable_extra boolean, anomalies jsonb, insufficient_reason text) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  win_values constant jsonb := '@WIN_VALUES@'::jsonb;
  emblem_name text; scale text; lvl integer; win integer; table_values jsonb;
  emblem_sum double precision := 0; emblem_min double precision := 0; emblem_max double precision := 0; known integer := 0; emblem_count integer := 0;
  emblems jsonb := '{}'; criterion text; weight double precision; eff double precision; val double precision;
  total_weight double precision := 0; available_weight double precision := 0; weighted_points double precision := 0;
  coverage double precision; reliable boolean; contributions jsonb := '{}'; score double precision;
  reference_rating double precision := (config->>'referenceRating')::double precision;
  performance_scale double precision := (config->>'performanceScale')::double precision;
  k double precision := (config->>'k')::double precision;
  expected double precision; raw_delta double precision := 0; final_score double precision;
  delta integer := 0; after_rating double precision;
begin
  for emblem_name,scale in select e.key,e.value from jsonb_each_text(config->'emblems') e loop
    emblem_count := emblem_count+1;
    lvl := (levels->>emblem_name)::integer;
    table_values := win_values->scale;
    win := case when lvl is null then null else (table_values->>lvl)::integer end;
    emblems := emblems || jsonb_build_object(emblem_name,jsonb_build_object('level',lvl,'winValue',win));
    if win is not null then
      known := known+1; emblem_sum := emblem_sum+win;
      emblem_min := emblem_min+(table_values->>0)::double precision; emblem_max := emblem_max+(table_values->>4)::double precision;
    end if;
  end loop;
  vals := vals || jsonb_build_object('emblems',case when known=0 then null else (emblem_sum-emblem_min)/(emblem_max-emblem_min) end);
  for criterion in select c.value from jsonb_array_elements_text(config->'criteria') with ordinality c(value,position) order by c.position loop
    weight := (config->'weights'->>criterion)::double precision;
    total_weight := total_weight+weight;
    val := (vals->>criterion)::double precision;
    if val is not null then
      eff := case when criterion='emblems' then weight*known/emblem_count else weight end;
      available_weight := available_weight+eff; weighted_points := weighted_points+eff*val;
    end if;
  end loop;
  coverage := available_weight/total_weight;
  reliable := reliable_extra and coverage >= (config->>'minimumCoverage')::double precision;
  if not reliable then anomalies := anomalies || to_jsonb(insufficient_reason); end if;
  if coverage<1 then anomalies := anomalies || '"Critères manquants : pondérations redistribuées et score ramené vers 50 selon la couverture"'::jsonb; end if;
  for criterion in select c.value from jsonb_array_elements_text(config->'criteria') with ordinality c(value,position) order by c.position loop
    weight := (config->'weights'->>criterion)::double precision;
    eff := case when criterion='emblems' then weight*known/emblem_count else weight end;
    val := (vals->>criterion)::double precision;
    contributions := contributions || jsonb_build_object(criterion,case when val is null or available_weight=0 then null else 100*eff*val/available_weight end);
  end loop;
  if reliable then score := @SCORE@; end if;
  final_score := score;
  expected := @EXPECTED@;
  if final_score is not null then
    raw_delta := @DELTA@;
    delta := sign(raw_delta)*floor(abs(raw_delta)+0.5);
    delta := greatest(-(config->>'maximumDelta')::integer,least((config->>'maximumDelta')::integer,delta));
  end if;
  after_rating := greatest((config->>'minimumRating')::double precision,least((config->>'maximumRating')::double precision,rating+delta));
  delta := after_rating-rating;
  return jsonb_build_object('delta',delta,'performance',jsonb_build_object('version',config->>'version','side',config->>'side',
    'reliability',case when not reliable then 'insufficient' when coverage=1 then 'complete' else 'degraded' end,
    'coverage',coverage,'values',vals,'emblems',emblems,'contributions',contributions,'score',score,'finalScore',final_score,
    'expected',expected,'expectationSource','internal-reference','streakBefore',streak_before,'streakMultiplier',1,'rawDelta',raw_delta,'anomalies',anomalies));
end;
$$;

-- Same rule as survivorResultLabel() in src/services/statistics-analysis.ts: Behaviour gives no result for a survivor
-- whose connection dropped (VE_Disconnected, imported as "Disconnected" only since 12 December 2026). Older matches keep
-- that survivor without a result and with 0 points; a survivor who played always scores, so that one left the match.
-- A match lasting 0:00 is excluded: a killer leaving during loading leaves every survivor at 0 points, unrated.
create or replace function public.mmr_survivor_result(player jsonb, entry jsonb) returns text
language sql immutable set search_path = '' as $$
  select coalesce(player->>'resultLabel',
    case when player->>'role'='survivor' and jsonb_typeof(player->'score')='number' and (player->>'score')::numeric=0
      and not coalesce(entry->>'durationLabel' ~ '^\s*0+:0+(:0+)?\s*$',false) then 'Disconnected' end);
$$;

create or replace function public.survivor_mmr_escape(label text) returns double precision
language sql immutable set search_path = '' as $$
  select case when label ~* 'escaped|évasion|échapp|hatch|trappe' then 1.0
    when label ~* 'dead|killed|sacrificed|mori|mort|sacrifi|disconnect|surrender|abandon' then 0.0 end;
$$;

create or replace function public.survivor_mmr_performance(entry jsonb, rating double precision, streak_before integer) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  config constant jsonb := '@SURVIVOR_CONFIG@'::jsonb;
  peer_count integer; known_count integer; escaped_count double precision; expected_peers integer;
  levels jsonb := '{}'; emblem_name text; action_count integer; canceled boolean; anomalies jsonb := '[]'; vals jsonb;
  -- Same rule as survivorDisconnected(): leaving is rated as a death whose missing emblems count as "None".
  disconnected boolean := coalesce(entry->>'resultLabel' ~* 'disconnect|déconnect',false);
  -- Same rule as matchNotPlayed(): a match lasting 0:00 (killer gone during loading) does not count, unless the
  -- survivor disconnected. A killer who leaves later changes nothing: the match is rated as Behaviour records it.
  not_played boolean := not disconnected and coalesce(entry->>'durationLabel' ~ '^\s*0+:0+(:0+)?\s*$',false);
begin
  expected_peers := case when entry->>'queueLabel'='2v8' then 7 else 3 end;
  select count(*),count(public.survivor_mmr_escape(public.mmr_survivor_result(p,entry))),coalesce(sum(public.survivor_mmr_escape(public.mmr_survivor_result(p,entry))),0)
    into peer_count,known_count,escaped_count
    from jsonb_array_elements(case when jsonb_typeof(entry->'participants')='array' then entry->'participants' else '[]' end) p where p->>'role'='survivor';
  vals := jsonb_build_object('escape',public.survivor_mmr_escape(entry->>'resultLabel'),
    'team',case when peer_count=expected_peers and known_count=expected_peers then escaped_count/expected_peers end);
  if vals->>'team' is null then anomalies := anomalies || '"Résultats collectifs incomplets ou composition inattendue"'::jsonb; end if;
  if disconnected then anomalies := anomalies || '"Déconnexion : comptée comme une mort, emblèmes manquants notés « Aucun »"'::jsonb; end if;
  for emblem_name in select e.key from jsonb_each(config->'emblems') e loop
    levels := levels || jsonb_build_object(emblem_name,coalesce(public.mmr_emblem_level(entry,'Survivor',emblem_name),case when disconnected then 0 end));
  end loop;
  action_count := (case when levels->>'Lightbringer' is not null then 1 else 0 end)+(case when levels->>'Benevolent' is not null then 1 else 0 end)+(case when levels->>'Evader' is not null then 1 else 0 end);
  canceled := coalesce(entry->>'resultLabel' ~* 'cancelled|canceled|annul',false);
  return public.mmr_performance(config,vals,levels,rating,streak_before,
    action_count >= (config->>'minimumActionEmblems')::integer and not canceled and not not_played,anomalies,
    case when canceled then 'Partie annulée' when not_played then 'Partie non jouée (0:00, tueur parti au chargement) : MMR inchangé' else 'Données insuffisantes : calcul suspendu' end);
end;
$$;

create or replace function public.killer_mmr_performance(entry jsonb, rating double precision, streak_before integer) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  config constant jsonb := '@KILLER_CONFIG@'::jsonb;
  expected_count integer := case when entry->>'queueLabel'='2v8' then 8 else 4 end;
  survivor_count integer; eliminated integer; escaped integer; disconnected integer; result double precision;
  levels jsonb := '{}'; emblem_name text; canceled boolean; anomalies jsonb := '[]'; calculation jsonb;
begin
  select count(*),
    count(*) filter(where r.label ~* 'dead|killed|sacrificed|mori|disconnected|surrendered'),
    count(*) filter(where not coalesce(r.label ~* 'dead|killed|sacrificed|mori|disconnected|surrendered',false) and coalesce(r.label ~* 'escaped|évasion|échapp',false)),
    count(*) filter(where r.label ~* 'disconnect')
    into survivor_count,eliminated,escaped,disconnected
    from jsonb_array_elements(case when jsonb_typeof(entry->'participants')='array' then entry->'participants' else '[]' end) p
    cross join lateral (select public.mmr_survivor_result(p,entry) as label) r where p->>'role'='survivor';
  if survivor_count=expected_count and eliminated+escaped=expected_count then result := eliminated::double precision/expected_count;
  else anomalies := anomalies || '"Résultats survivants incomplets"'::jsonb; end if;
  for emblem_name in select e.key from jsonb_each(config->'emblems') e loop
    levels := levels || jsonb_build_object(emblem_name,public.mmr_emblem_level(entry,'Killer',emblem_name));
  end loop;
  canceled := coalesce(entry->>'resultLabel' ~* 'cancelled|canceled|annul',false);
  calculation := public.mmr_performance(config,jsonb_build_object('result',result),levels,rating,streak_before,
    result is not null and not canceled,anomalies,case when canceled then 'Partie annulée' else 'Données insuffisantes : MMR inchangé' end);
  -- Same rule as calculateKillerMmr(): a match where a survivor disconnected can no longer cost MMR (one survivor
  -- fewer to hook, chase and sacrifice lowers the killer's emblems through no fault of theirs).
  if disconnected>0 and (calculation->>'delta')::integer<0 then
    calculation := jsonb_set(jsonb_set(calculation,'{delta}','0'),'{performance,anomalies}',
      (calculation->'performance'->'anomalies') || to_jsonb('Déconnexion d’un survivant : perte annulée'::text));
  end if;
  return calculation;
end;
$$;

-- A fresh replay reads one MVCC snapshot. Inserts, corrections and tombstones automatically rebuild all later events.
create or replace function public.survivor_mmr_history(target_user uuid, selected_mode text)
returns table(match_id text, before_rating integer, delta integer, after_rating integer, performance jsonb)
language plpgsql stable set search_path = '' as $$
declare
  rating integer := @SURVIVOR_INITIAL@;
  streak integer := 0; m record; calculation jsonb;
begin
  for m in select deduplicated.match_id,deduplicated.entry from (
    select distinct on(coalesce('shared:' || nullif(pm.entry->>'sharedMatchId',''),'id:' || pm.match_id)) pm.match_id,pm.entry
    from public.player_matches pm
    where pm.user_id=target_user and not pm.deleted and public.match_mmr_mode(pm.entry)=selected_mode and selected_mode like '%-survivor'
    order by coalesce('shared:' || nullif(pm.entry->>'sharedMatchId',''),'id:' || pm.match_id),
      coalesce(nullif(pm.entry->>'playedAt',''),pm.entry->>'importedAt','') collate pg_catalog."C",pm.match_id collate pg_catalog."C"
    ) deduplicated order by coalesce(nullif(deduplicated.entry->>'playedAt',''),deduplicated.entry->>'importedAt','') collate pg_catalog."C",deduplicated.match_id collate pg_catalog."C"
  loop
    calculation:=public.survivor_mmr_performance(m.entry,rating,streak);
    match_id:=m.match_id; before_rating:=rating; delta:=(calculation->>'delta')::integer;
    rating:=rating+delta; after_rating:=rating; performance:=calculation->'performance';
    streak:=case when delta=0 then 0 when sign(delta)=sign(streak) then streak+sign(delta)::integer else sign(delta)::integer end;
    return next;
  end loop;
end;
$$;

-- One series per mode and killer. An administrator anchor sets the rating right after its match:
-- the following games start from that value (identical to calculateMmrHistory in statistics-mmr.ts).
create or replace function public.killer_mmr_history(target_user uuid, selected_mode text, selected_killer text, anchor jsonb)
returns table(match_id text, before_rating integer, delta integer, after_rating integer, performance jsonb)
language plpgsql stable set search_path = '' as $$
declare
  rating integer := @KILLER_INITIAL@;
  streak integer := 0; anchored boolean := false; m record; calculation jsonb;
begin
  for m in select pm.match_id,pm.entry,coalesce(nullif(pm.entry->>'playedAt',''),pm.entry->>'importedAt','') as played_at
    from public.player_matches pm
    where pm.user_id=target_user and not pm.deleted and public.match_mmr_mode(pm.entry)=selected_mode and selected_mode like '%-killer'
      and pm.entry->>'role'='killer' and lower(pm.entry->>'characterName')=lower(selected_killer)
    order by coalesce(nullif(pm.entry->>'playedAt',''),pm.entry->>'importedAt','') collate pg_catalog."C",pm.match_id collate pg_catalog."C"
  loop
    if anchor is not null and not anchored and (m.played_at collate pg_catalog."C" > (anchor->>'at') collate pg_catalog."C"
      or (m.played_at=anchor->>'at' and m.match_id collate pg_catalog."C" > (anchor->>'matchId') collate pg_catalog."C")) then
      rating:=(anchor->>'rating')::integer; anchored:=true;
    end if;
    calculation:=public.killer_mmr_performance(m.entry,rating,streak);
    match_id:=m.match_id; before_rating:=rating; delta:=(calculation->>'delta')::integer;
    rating:=rating+delta; after_rating:=rating; performance:=calculation->'performance';
    streak:=case when delta=0 then 0 when sign(delta)=sign(streak) then streak+sign(delta)::integer else sign(delta)::integer end;
    return next;
  end loop;
end;
$$;
drop function if exists public.survivor_mmr_emblem(jsonb,text);
revoke all on function public.mmr_emblem_level(jsonb,text,text), public.mmr_performance(jsonb,jsonb,jsonb,double precision,integer,boolean,jsonb,text),
  public.mmr_survivor_result(jsonb,jsonb), public.survivor_mmr_escape(text), public.survivor_mmr_performance(jsonb,double precision,integer), public.killer_mmr_performance(jsonb,double precision,integer),
  public.survivor_mmr_history(uuid,text), public.killer_mmr_history(uuid,text,text,jsonb) from public,anon,authenticated;

create or replace function public.player_leaderboard(selected_mode text default '1v4-survivor', selected_killer text default '', page_index integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if selected_mode is null or selected_mode <> all(array['1v4-survivor','2v8-survivor','lights-out-survivor','1v4-killer','2v8-killer','lights-out-killer'])
    or selected_killer is null or length(selected_killer) > 160 or page_index is null or page_index < 0 or page_index > 100000 then raise exception 'Invalid filters' using errcode = '22023'; end if;
  return (
    with eligible as materialized (
      select distinct on(m.user_id, case when selected_mode like '%-survivor' then coalesce('shared:' || nullif(m.entry->>'sharedMatchId',''),'id:' || m.match_id) else m.match_id end) m.user_id, m.match_id, m.entry, coalesce(nullif(m.entry->>'playedAt', ''), m.entry->>'importedAt', '') as played_at
      from public.player_matches m where not m.deleted and public.match_mmr_mode(m.entry) = selected_mode
        and (selected_mode not like '%-killer' or (selected_killer <> '' and lower(m.entry->>'characterName') = lower(selected_killer)))
      order by m.user_id,case when selected_mode like '%-survivor' then coalesce('shared:' || nullif(m.entry->>'sharedMatchId',''),'id:' || m.match_id) else m.match_id end, coalesce(nullif(m.entry->>'playedAt', ''), m.entry->>'importedAt', '') collate pg_catalog."C",m.match_id collate pg_catalog."C"
    ), anchors as materialized (
      select users.user_id, case when selected_mode like '%-killer' then ps.mmr_adjustments->(selected_mode || ':' || lower(selected_killer)) end as anchor
      from (select distinct user_id from eligible) users left join public.player_statistics ps using(user_id)
    ), events as materialized (
      select a.user_id, h.* from anchors a
      cross join lateral public.survivor_mmr_history(a.user_id, selected_mode) h where selected_mode like '%-survivor'
      union all
      select a.user_id, h.* from anchors a
      cross join lateral public.killer_mmr_history(a.user_id, selected_mode, selected_killer, a.anchor) h where selected_mode like '%-killer'
    ), scored as (
      select e.*, counts.*, h.performance, coalesce(h.delta, 0) as delta, h.after_rating
      from eligible e left join events h using(user_id,match_id)
      cross join lateral (
        select count(*) filter(where p->>'role' = 'survivor' and public.mmr_survivor_result(p,e.entry) ~* 'dead|killed|sacrificed|mori|disconnected|surrendered') as deaths,
          count(*) filter(where p->>'role' = 'survivor') - count(*) filter(where p->>'role' = 'survivor' and p->>'resultLabel' ~* 'escaped|évasion|échapp') as possible_eliminations
        from jsonb_array_elements(case when jsonb_typeof(e.entry->'participants') = 'array' then e.entry->'participants' else '[]' end) p
      ) counts
    ), outcomes as (
      select s.*, case when selected_mode like '%-killer' then
          case when deaths >= 3 then 1 when possible_eliminations < 2 then -1 else 0 end
        when s.entry->>'resultLabel' ~* 'escaped|évasion|échapp' then 1
        when s.entry->>'resultLabel' ~* 'dead|killed|sacrificed|mori|mort|sacrifi|disconnect|surrendered' then -1 else 0 end as outcome
      from scored s
    ), latest as (
      select o.*, first_value(sign(delta)) over recent as latest_mmr,
        first_value(outcome) over recent as latest_outcome
      from outcomes o
      window recent as (partition by user_id order by played_at collate pg_catalog."C" desc, match_id collate pg_catalog."C" desc)
    ), runs as (
      select l.*, sum(case when delta = 0 or sign(delta) <> latest_mmr then 1 else 0 end) over recent as mmr_breaks,
        sum(case when outcome = 0 or outcome <> latest_outcome then 1 else 0 end) over recent as win_breaks
      from latest l
      window recent as (partition by user_id order by played_at collate pg_catalog."C" desc, match_id collate pg_catalog."C" desc rows unbounded preceding)
    ), streaks as (
      select user_id, coalesce(sum(delta) filter(where mmr_breaks = 0), 0) as mmr_streak,
        coalesce(sum(outcome) filter(where win_breaks = 0), 0) as win_streak
      from runs group by user_id
    ), character_counts as (
      select user_id, entry->>'characterName' as name, count(*) as games, max(played_at) as recent,
        (array_agg(entry->>'characterImageUrl' order by played_at desc, match_id desc))[1] as image
      from scored where coalesce(entry->>'characterName','') <> '' group by user_id, entry->>'characterName'
    ), favorite_characters as (
      select distinct on(user_id) user_id, jsonb_build_object('name',name,'image',image) as favorite_character
      from character_counts order by user_id, games desc, recent desc, name collate pg_catalog."C"
    ), loadouts as (
      select s.user_id, s.played_at, s.match_id, icons.* from scored s cross join lateral (
        select jsonb_agg(icon order by icon) as build_key,
          jsonb_agg(jsonb_build_object('url',icon,'label',s.entry->'perkIconLabels'->(idx::int-1)) order by icon) as icons,
          count(*) as size, count(distinct icon) as distinct_size
        from jsonb_array_elements(case when jsonb_typeof(s.entry->'perkIconUrls')='array' then s.entry->'perkIconUrls' else '[]'::jsonb end) with ordinality p(icon,idx)
        where jsonb_typeof(icon)='string' and icon <> '""'::jsonb
      ) icons where icons.size=4 and icons.distinct_size=4
    ), build_counts as (
      select user_id, build_key, count(*) as games, max(played_at) as recent,
        (jsonb_agg(icons order by played_at desc, match_id desc)->0) as icons
      from loadouts group by user_id,build_key
    ), favorite_builds as (
      select distinct on(user_id) user_id, icons as favorite_build
      from build_counts order by user_id,games desc,recent desc,build_key
    ), standings as (
      -- The last replayed rating; an anchor that no later game follows is the current rating itself.
      select s.user_id, p.nickname, coalesce(
        (array_agg(s.after_rating order by s.played_at collate pg_catalog."C" desc, s.match_id collate pg_catalog."C" desc) filter(where
          a.anchor is null or (s.played_at collate pg_catalog."C", s.match_id collate pg_catalog."C") >
          (a.anchor->>'at' collate pg_catalog."C", a.anchor->>'matchId' collate pg_catalog."C")))[1],
        (a.anchor->>'rating')::integer,
        (array_agg(s.after_rating order by s.played_at collate pg_catalog."C" desc, s.match_id collate pg_catalog."C" desc))[1],
        case when selected_mode like '%-survivor' then @SURVIVOR_INITIAL@ else @KILLER_INITIAL@ end) as mmr,
        count(*) filter(where s.performance->>'finalScore' is not null) as rated_matches,
        count(*) filter(where case when selected_mode like '%-killer' then deaths >= 3 else s.entry->>'resultLabel' ~* 'escaped|évasion|échapp' end) as wins,
        count(*) filter(where case when selected_mode like '%-killer' then possible_eliminations < 2 else s.entry->>'resultLabel' ~* 'dead|killed|sacrificed|mori|mort|sacrifi|disconnect|surrendered' end) as losses
      from scored s join public.player_profiles p using(user_id) join anchors a using(user_id)
      group by s.user_id, p.nickname, a.anchor
    ), ranked as (
      select row_number() over(order by (rated_matches > 0) desc, mmr desc, wins desc, losses, user_id) as rank, user_id, nickname, mmr, rated_matches, mmr_streak, win_streak, wins, losses, favorite_character, favorite_build from standings join streaks using(user_id) left join favorite_characters using(user_id) left join favorite_builds using(user_id)
    ) select jsonb_build_object('total', (select count(*) from ranked), 'players', (select coalesce(jsonb_agg(to_jsonb(page) order by rank), '[]') from (select * from ranked order by rank limit 50 offset page_index * 50) page),
      'killers', (select coalesce(jsonb_agg(name order by name), '[]') from (select distinct m.entry->>'characterName' as name from public.player_matches m
        where selected_mode like '%-killer' and not m.deleted and public.match_mmr_mode(m.entry) = selected_mode and coalesce(m.entry->>'characterName', '') <> '') names))
  );
end;
$$;

do $$ begin
  assert (select matches from performance_mmr_integrity)=(select count(*) from public.player_matches),'Raw match count changed';
  assert (select digest from performance_mmr_integrity)=(select md5(coalesce(string_agg(user_id::text || match_id || entry::text || deleted::text,'' order by user_id,match_id),'')) from public.player_matches),'Raw history changed';
end $$;

commit;
