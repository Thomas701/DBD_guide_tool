begin;
lock table public.player_matches in share mode;
create temporary table survivor_mmr_integrity on commit drop as
  select count(*) as matches,md5(coalesce(string_agg(user_id::text || match_id || entry::text || deleted::text,'' order by user_id,match_id),'')) as digest from public.player_matches;

-- Private, durable recovery point. No user/collector can read or modify the backup.
create table if not exists public.mmr_migration_backups(version text primary key, created_at timestamptz not null default now(), snapshot jsonb not null);
alter table public.mmr_migration_backups enable row level security;
revoke all on public.mmr_migration_backups from public, anon, authenticated;
insert into public.mmr_migration_backups(version,snapshot) values ('@VERSION@',jsonb_build_object(
  'matches',(select coalesce(jsonb_agg(to_jsonb(m)),'[]') from public.player_matches m),
  'adjustments',(select coalesce(jsonb_agg(jsonb_build_object('user_id',s.user_id,'mmr_adjustments',s.mmr_adjustments)),'[]') from public.player_statistics s),
  'functions',(select jsonb_agg(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('player_leaderboard','survivor_mmr_performance','survivor_mmr_history','survivor_mmr_emblem','survivor_mmr_escape')),
  'leaderboard',(select pg_get_functiondef('public.player_leaderboard(text,text,integer)'::regprocedure)),
  'admin_mmr',(select pg_get_functiondef('public.admin_set_player_mmr(uuid,text,text,integer)'::regprocedure)),
  'public_entry',(select pg_get_functiondef('public.statistics_public_entry(jsonb)'::regprocedure))));
do $$ declare previous_identity text := current_setting('request.jwt.claim.sub',true); first_user text; mode text; results jsonb := '{}'; killers jsonb := '[]'; k record; begin
  select user_id::text into first_user from public.player_profiles order by user_id limit 1;
  if first_user is not null then
    perform set_config('request.jwt.claim.sub',first_user,true);
    foreach mode in array array['1v4-survivor','2v8-survivor','lights-out-survivor'] loop
      results:=results || jsonb_build_object(mode,public.player_leaderboard(mode));
    end loop;
    for k in select distinct public.match_mmr_mode(entry) as mode,entry->>'characterName' as name from public.player_matches
      where not deleted and entry->>'role'='killer' and public.match_mmr_mode(entry) like '%-killer' and coalesce(entry->>'characterName','')<>'' loop
      killers:=killers || jsonb_build_array(jsonb_build_object('mode',k.mode,'killer',k.name,'result',public.player_leaderboard(k.mode,k.name)));
    end loop;
    perform set_config('request.jwt.claim.sub',coalesce(previous_identity,''),true);
    update public.mmr_migration_backups set snapshot=snapshot || jsonb_build_object('legacy_leaderboards',results,'killer_leaderboards',killers) where version='@VERSION@';
  end if;
end $$;

create or replace function public.survivor_mmr_escape(label text) returns double precision
language sql immutable set search_path = '' as $$
  select case when label ~* 'escaped|évasion|échapp|hatch|trappe' then 1.0
    when label ~* 'dead|killed|sacrificed|mori|mort|sacrifi|disconnect|surrender|abandon' then 0.0 end;
$$;

create or replace function public.survivor_mmr_emblem(entry jsonb, emblem text) returns double precision
language sql immutable set search_path = '' as $$
  with levels as (
    select (regexp_match(url, '(?i)(?:^|/)Emblem_Survivor_' || emblem || '_([0-4])\.png(?:[?#].*)?$'))[1]::double precision / 4 as level
    from jsonb_array_elements_text(case when jsonb_typeof(entry->'emblemIconUrls')='array' then entry->'emblemIconUrls' else '[]' end) url
    union all
    select case lower((regexp_match(label,'(?i)^' || emblem || '\s*-\s*(None|No Emblem|Bronze|Silver|Gold|Iridescent)$'))[1])
      when 'none' then 0 when 'no emblem' then 0 when 'bronze' then 0.25 when 'silver' then 0.5 when 'gold' then 0.75 when 'iridescent' then 1 end
    from jsonb_array_elements_text(case when jsonb_typeof(entry->'emblemIconLabels')='array' then entry->'emblemIconLabels' else '[]' end) label
  ) select case when min(level)=max(level) then min(level) end from levels;
$$;

create or replace function public.survivor_mmr_performance(entry jsonb, rating double precision, streak_before integer) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  config constant jsonb := '@CONFIG@'::jsonb;
  vals jsonb; contributions jsonb := '{}'; anomalies jsonb := '[]';
  peer_count integer; known_count integer; escaped_count double precision; expected_peers integer;
  available_weight double precision := 0; total_weight double precision := 0; weighted_points double precision := 0;
  coverage double precision; key text; weight double precision; val double precision; action_count integer;
  score double precision; final_score double precision; bp double precision; bp_influence double precision := (config->>'bloodpointInfluence')::double precision;
  reference_rating double precision := (config->>'referenceRating')::double precision;
  performance_scale double precision := (config->>'performanceScale')::double precision;
  expected double precision; raw_delta double precision := 0;
  k double precision := (config->>'k')::double precision;
  delta integer := 0; after_rating double precision; reliable boolean;
begin
  expected := @EXPECTED@;
  expected_peers := case when entry->>'queueLabel'='2v8' then 7 else 3 end;
  select count(*),count(public.survivor_mmr_escape(p->>'resultLabel')),coalesce(sum(public.survivor_mmr_escape(p->>'resultLabel')),0)
    into peer_count,known_count,escaped_count
    from jsonb_array_elements(case when jsonb_typeof(entry->'participants')='array' then entry->'participants' else '[]' end) p where p->>'role'='survivor';
  vals := jsonb_build_object('escape',public.survivor_mmr_escape(entry->>'resultLabel'),
    'team',case when peer_count=expected_peers and known_count=expected_peers then escaped_count/expected_peers end,
    'objectives',public.survivor_mmr_emblem(entry,'Lightbringer'),'altruism',public.survivor_mmr_emblem(entry,'Benevolent'),
    'chase',public.survivor_mmr_emblem(entry,'Evader'),'survival',public.survivor_mmr_emblem(entry,'Unbroken'));
  if vals->>'team' is null then anomalies := anomalies || '"Résultats collectifs incomplets ou composition inattendue"'::jsonb; end if;
  for key,weight in select j.key,j.value::double precision from jsonb_each_text(config->'weights') j loop
    total_weight := total_weight+weight;
    val := (vals->>key)::double precision;
    if val is not null then available_weight:=available_weight+weight; weighted_points:=weighted_points+weight*val; end if;
  end loop;
  coverage := available_weight/total_weight;
  action_count := (case when vals->>'objectives' is not null then 1 else 0 end)+(case when vals->>'altruism' is not null then 1 else 0 end)+(case when vals->>'chase' is not null then 1 else 0 end);
  reliable := coverage >= (config->>'minimumCoverage')::double precision and action_count >= (config->>'minimumActionEmblems')::integer
    and not coalesce(entry->>'resultLabel' ~* 'cancelled|canceled|annul',false);
  if reliable then score := @SCORE@; end if;
  for key,weight in select j.key,j.value::double precision from jsonb_each_text(config->'weights') j loop
    contributions := contributions || jsonb_build_object(key,100*weight*(vals->>key)::double precision/nullif(available_weight,0));
  end loop;
  if not reliable then anomalies := anomalies || to_jsonb(case when coalesce(entry->>'resultLabel' ~* 'cancelled|canceled|annul',false) then 'Partie annulée' else 'Données insuffisantes : calcul suspendu' end::text); end if;
  if coverage<1 then anomalies := anomalies || '"Critères manquants : pondérations redistribuées et score ramené vers 50 selon la couverture"'::jsonb; end if;
  if jsonb_typeof(entry->'score')='number' and (entry->>'score')::numeric between 0 and (config->>'bloodpointCap')::numeric then
    bp := (entry->>'score')::double precision/(config->>'bloodpointCap')::double precision;
  else anomalies := anomalies || '"Bloodpoints absents, invalides ou au-dessus du plafond brut : ignorés"'::jsonb; end if;
  final_score := case when bp is null then score else @BLOODPOINTS@ end;
  if final_score is not null then
    raw_delta := @DELTA@;
    delta := sign(raw_delta)*floor(abs(raw_delta)+0.5);
    delta := greatest(-(config->>'maximumDelta')::integer,least((config->>'maximumDelta')::integer,delta));
  end if;
  after_rating:=greatest((config->>'minimumRating')::double precision,least((config->>'maximumRating')::double precision,rating+delta));
  delta := after_rating-rating;
  return jsonb_build_object('delta',delta,'performance',jsonb_build_object('version',config->>'version',
    'reliability',case when not reliable then 'insufficient' when coverage=1 then 'complete' else 'degraded' end,
    'coverage',coverage,'values',vals,'contributions',contributions,'score',score,'finalScore',final_score,
    'bloodpointContribution',100*bp_influence*bp,'expected',expected,'expectationSource','internal-reference',
    'streakBefore',streak_before,'streakMultiplier',1,'rawDelta',raw_delta,'anomalies',anomalies));
end;
$$;

-- A fresh replay reads one MVCC snapshot. Inserts, corrections and tombstones automatically rebuild all later events.
create or replace function public.survivor_mmr_history(target_user uuid, selected_mode text)
returns table(match_id text, before_rating integer, delta integer, after_rating integer, performance jsonb)
language plpgsql stable set search_path = '' as $$
declare
  config constant jsonb := '@CONFIG@'::jsonb;
  rating integer := (config->>'initialRating')::integer;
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
revoke all on function public.survivor_mmr_escape(text), public.survivor_mmr_emblem(jsonb,text), public.survivor_mmr_performance(jsonb,double precision,integer), public.survivor_mmr_history(uuid,text) from public,anon,authenticated;

-- Old survivor offsets belong to the retired model. Killer overrides are preserved.
update public.player_statistics s set mmr_adjustments=coalesce((select jsonb_object_agg(key,value) from jsonb_each(s.mmr_adjustments) where key not like '%-survivor'),'{}')
where exists(select 1 from jsonb_each(s.mmr_adjustments) where key like '%-survivor');

@LEADERBOARD@

@ADMIN@

@PUBLIC_ENTRY@

do $$ declare previous_identity text := current_setting('request.jwt.claim.sub',true); first_user text; k jsonb; begin
  assert (select matches from survivor_mmr_integrity)=(select count(*) from public.player_matches),'Raw match count changed';
  assert (select digest from survivor_mmr_integrity)=(select md5(coalesce(string_agg(user_id::text || match_id || entry::text || deleted::text,'' order by user_id,match_id),'')) from public.player_matches),'Raw history changed';
  select user_id::text into first_user from public.player_profiles order by user_id limit 1;
  if first_user is not null then
    perform set_config('request.jwt.claim.sub',first_user,true);
    for k in select value from public.mmr_migration_backups b,jsonb_array_elements(b.snapshot->'killer_leaderboards') where b.version='@VERSION@' loop
      assert jsonb_set(public.player_leaderboard(k->>'mode',k->>'killer'),'{players}',
        (select coalesce(jsonb_agg(value-'rated_matches'),'[]') from jsonb_array_elements(public.player_leaderboard(k->>'mode',k->>'killer')->'players')))=k->'result','Killer leaderboard changed';
    end loop;
    perform set_config('request.jwt.claim.sub',coalesce(previous_identity,''),true);
  end if;
end $$;

commit;
