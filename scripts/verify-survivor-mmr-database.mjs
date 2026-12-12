// Parity check between the TypeScript MMR (site) and the PostgreSQL MMR (leaderboard), survivors and killers.
//   node scripts/verify-survivor-mmr-database.mjs [production-export.json]
// Needs an isolated database "dbd_survivor_mmr_test" with the migrations applied (PGPORT, default 55448).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { calculateMmrHistory } from "../dist/src/services/statistics-mmr.js";
import { performanceMatch } from "../dist/tests/fixtures/survivor-mmr.js";

const file = process.argv[2];
const backup = file ? JSON.parse(await readFile(file, "utf8")).result[0].backup : null;
const syntheticUser = "99999999-9999-4999-8999-999999999999";
const profiles = [...(backup?.profiles ?? []), { user_id: syntheticUser }];
const killerMatch = (id, results, emblemLevel = null, at = "2026-02-01T00:00:00.000Z") => ({
  ...performanceMatch(id), role: "killer", characterName: "The Nurse", playedAt: at, importedAt: at, resultLabel: null,
  emblemIconUrls: emblemLevel === null ? [] : ["Gatekeeper", "Devout", "Malicious", "Chaser"].map(name => `https://assets.live.bhvraccount.com/emblems/Emblem_Killer_${name}_${emblemLevel}.png`),
  participants: results.map((resultLabel, index) => ({ name: `S${index}`, role: "survivor", score: 10_000, imageUrl: null, valueLabel: null, survivalTimeLabel: null, resultLabel })),
});
const opponent = (survivalTimeLabel, resultLabel = "The Entity Hungers...") => ({ name: "The Unknown", role: "killer", score: 0, imageUrl: null, valueLabel: null, survivalTimeLabel, resultLabel });
const connectionLost = { name: "S3", role: "survivor", score: 0, imageUrl: null, valueLabel: null, survivalTimeLabel: "0:00", resultLabel: null };
const withKiller = (id, survivalTimeLabel, ...args) => ({ ...performanceMatch(id, ...args), durationLabel: "8:37", participants: [...performanceMatch().participants, opponent(survivalTimeLabel)] });
const cases = [performanceMatch("a", 4, false), performanceMatch("b", 0, true, false), ...Array.from({ length: 10 }, (_, i) => performanceMatch(`c${i}`)),
  { ...performanceMatch("killer-left-at-load"), resultLabel: null, score: 0, durationLabel: "0:00", emblemIconUrls: [],
    emblemIconLabels: ["Lightbringer - Silver", "Benevolent - Silver", "Evader - Bronze", "Unbroken - Silver"], participants: [opponent("0:00")] },
  withKiller("killer-left", "0:00", 3), withKiller("killer-present", "8:37", 3),
  { ...withKiller("killer-disconnected", null, 3), participants: [opponent(null, "Disconnected")] },
  { ...withKiller("left-before-killer", "0:00", 0, false), resultLabel: "Disconnected", score: 0, emblemIconUrls: [] },
  { ...performanceMatch("two-killers", 3), queueLabel: "2v8", durationLabel: "12:09", participants: [...Array.from({ length: 7 }, (_, i) => ({ ...performanceMatch().participants[0], name: `S${i}` })), opponent("0:00"), opponent("12:09")] },
  { ...performanceMatch("missing"), emblemIconUrls: [], resultLabel: null, participants: [] },
  { ...performanceMatch("partial"), participants: [], resultLabel: null },
  { ...performanceMatch("bp"), score: 100_000 },
  { ...performanceMatch("contradiction"), emblemIconLabels: ["Benevolent - Bronze"] },
  { ...performanceMatch("cancelled"), resultLabel: "Cancelled" },
  { ...performanceMatch("disconnected", 0, false), resultLabel: "Disconnected", score: 0, emblemIconUrls: [] },
  { ...performanceMatch("disconnected-alone", 0, false), resultLabel: "Disconnected", score: 0, emblemIconUrls: [], participants: [] },
  { ...performanceMatch("shared-a"), sharedMatchId: "a".repeat(64) },
  { ...performanceMatch("shared-b"), sharedMatchId: "a".repeat(64) },
  killerMatch("k1", ["Sacrificed", "Sacrificed", "Disconnected", "Escaped"], 3),
  killerMatch("k2", ["Escaped", "Escaped", "Escaped", "Escaped"], 0),
  killerMatch("k3", ["Sacrificed", "Killed", "Surrendered", "Sacrificed"], 4),
  killerMatch("k4", ["Sacrificed", null, "Escaped", "Escaped"], 2),
  killerMatch("k5", ["Sacrificed", "Escaped"]),
  killerMatch("k6", ["Sacrificed", "Sacrificed", "Escaped", "Escaped"]),
  // A survivor whose connection dropped: no result and 0 points (counted as disconnected unless the match lasted 0:00).
  { ...killerMatch("k7", ["Sacrificed", "Sacrificed", "Sacrificed", null], 2), durationLabel: "13:04", participants: [...killerMatch("x", ["Sacrificed", "Sacrificed", "Sacrificed"]).participants, connectionLost] },
  { ...killerMatch("k8", ["Sacrificed", "Escaped", "Escaped", null], 0), durationLabel: "0:00", participants: [...killerMatch("x", ["Sacrificed", "Escaped", "Escaped"]).participants, connectionLost] },
  killerMatch("k9", ["Escaped", "Escaped", "Escaped", "Disconnected"], 0),
  { ...killerMatch("k10", ["Escaped", "Escaped", "Escaped", null], 1), participants: [...killerMatch("x", ["Escaped", "Escaped", "Escaped"]).participants, connectionLost] },
  { ...performanceMatch("teammate-connection-lost", 2, false), participants: [...performanceMatch().participants.slice(0, 2), connectionLost] },
  { ...performanceMatch("teammate-unknown", 2, false), participants: [...performanceMatch().participants.slice(0, 2), { ...connectionLost, score: 12_000 }] },
];
const rows = [...(backup?.matches ?? []).filter(m => !m.deleted), ...cases.map(entry => ({ user_id: syntheticUser, match_id: entry.id, entry, deleted: false }))];
const adjustments = new Map((backup?.statistics ?? []).map(s => [s.user_id, s.mmr_adjustments ?? {}]));
const expected = profiles.flatMap(p => calculateMmrHistory(rows.filter(m => m.user_id === p.user_id).map(m => m.entry), adjustments.get(p.user_id) ?? {})
  .map(e => ({ user_id: p.user_id, ...e })));
// Display shifts before an administrator anchor are a site-only presentation; compare raw deltas and final ratings.
const quoteJson = value => "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
const sql = `begin;
do $$ begin assert current_database()='dbd_survivor_mmr_test','Isolated test database required'; end $$;
insert into auth.users(id) select (p->>'user_id')::uuid from jsonb_array_elements(${quoteJson(profiles)}) p on conflict do nothing;
insert into public.player_matches(user_id,match_id,entry,deleted)
select (m->>'user_id')::uuid,m->>'match_id',m->'entry',false from jsonb_array_elements(${quoteJson(rows)}) m;
insert into public.player_statistics(user_id,updated_at,mmr_adjustments)
select (s->>'user_id')::uuid,now(),coalesce(s->'mmr_adjustments','{}') from jsonb_array_elements(${quoteJson(backup?.statistics ?? [])}) s
on conflict(user_id) do update set mmr_adjustments=excluded.mmr_adjustments;
create temp table expected_events as select e from jsonb_array_elements(${quoteJson(expected)}) e;
create temp table actual_events as
select u.user_id,u.mode,u.killer,h.* from (select distinct (e->>'user_id')::uuid as user_id,e->>'mode' as mode,coalesce(lower(e->>'killerName'),'') as killer from expected_events) u
left join public.player_statistics ps using(user_id)
cross join lateral (
  select * from public.survivor_mmr_history(u.user_id,u.mode) where u.mode like '%-survivor'
  union all
  select * from public.killer_mmr_history(u.user_id,u.mode,u.killer,ps.mmr_adjustments->(u.mode || ':' || u.killer)) where u.mode like '%-killer'
) h;
do $$ declare e jsonb; a record; begin
  assert (select count(*) from actual_events)=(select count(*) from expected_events),format('History size differs: %s vs %s',(select count(*) from actual_events),(select count(*) from expected_events));
  for e in select expected_events.e from expected_events loop
    select * into strict a from actual_events where user_id=(e->>'user_id')::uuid and match_id=e->>'matchId';
    assert a.delta=(e->>'delta')::int,format('Delta mismatch %s: %s vs %s',e->>'matchId',a.delta,e->>'delta');
    assert a.performance->>'reliability'=e->'performance'->>'reliability','Reliability mismatch';
    assert abs(coalesce((a.performance->>'finalScore')::float8,0)-coalesce((e->'performance'->>'finalScore')::float8,0))<1e-9,'Score mismatch '||(e->>'matchId');
    assert abs((a.performance->>'coverage')::float8-(e->'performance'->>'coverage')::float8)<1e-12,'Coverage mismatch';
    assert abs((a.performance->>'expected')::float8-(e->'performance'->>'expected')::float8)<1e-12,'Personal threshold mismatch';
    assert a.performance->'emblems'=e->'performance'->'emblems','Emblem mismatch '||(e->>'matchId');
    assert a.performance->>'expectationSource'='internal-reference','Unexpected opponent dependency';
  end loop;
end $$;
select set_config('request.jwt.claim.sub','${syntheticUser}',true);
set local role authenticated;
do $$ declare result jsonb; begin
  assert not has_table_privilege('authenticated','public.mmr_migration_backups','SELECT');
  assert not has_function_privilege('authenticated','public.survivor_mmr_history(uuid,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.killer_mmr_history(uuid,text,text,jsonb)','EXECUTE');
  result:=public.player_leaderboard();
  assert jsonb_array_length(result->'players')>0,'Leaderboard failed';
end $$;
reset role;
create temp table expected_final as
select distinct on(e->>'user_id',e->>'mode',coalesce(lower(e->>'killerName'),'')) (e->>'user_id')::uuid as user_id,e->>'mode' as mode,e->>'killerName' as killer,
  (e->>'after')::int as rating,count(*) filter(where e->'performance'->>'finalScore' is not null) over(partition by e->>'user_id',e->>'mode',coalesce(lower(e->>'killerName'),'')) as rated
from expected_events order by e->>'user_id',e->>'mode',coalesce(lower(e->>'killerName'),''),e->>'at' collate "C" desc,e->>'matchId' collate "C" desc;
do $$ declare f record; result jsonb; player jsonb; page integer; begin
  for f in select * from expected_final loop
    page:=0; player:=null;
    loop
      result:=public.player_leaderboard(f.mode,coalesce(f.killer,''),page);
      select value into player from jsonb_array_elements(result->'players') where value->>'user_id'=f.user_id::text;
      exit when player is not null or jsonb_array_length(result->'players')<50;
      page:=page+1;
    end loop;
    assert player is not null,format('Player missing from leaderboard %s %s',f.mode,f.killer);
    assert (player->>'mmr')::int=f.rating,format('Leaderboard and site differ: mode=%s killer=%s site=%s leaderboard=%s',f.mode,f.killer,f.rating,player->>'mmr');
    assert (player->>'rated_matches')::int=f.rated,format('Rated game count mismatch %s %s',f.mode,f.killer);
  end loop;
end $$;
rollback;
`;
const result = spawnSync(process.env.PSQL ?? "psql", ["-h", "127.0.0.1", "-p", process.env.PGPORT ?? "55448", "-U", "dbd_test", "-d", "dbd_survivor_mmr_test", "-v", "ON_ERROR_STOP=1"], { input: sql, encoding: "utf8", windowsHide: true, maxBuffer: 16_000_000, env: { ...process.env, PGCLIENTENCODING: "UTF8" } });
if (result.error) throw result.error;
assert.equal(result.status, 0, result.stderr + result.stdout);
const killers = expected.filter(e => e.mode.endsWith("killer")).length;
console.log(`${expected.length} événements (${expected.length - killers} survivant, ${killers} tueur) : parité TypeScript/PostgreSQL, classement et permissions vérifiés.`);
