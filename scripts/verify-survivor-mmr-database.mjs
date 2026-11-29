import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { calculateMmrHistory } from "../dist/src/services/statistics-mmr.js";
import { performanceMatch } from "../dist/tests/fixtures/survivor-mmr.js";

const file = process.argv[2];
const backup = file ? JSON.parse(await readFile(file, "utf8")).result[0].backup : null;
const syntheticUser = "99999999-9999-4999-8999-999999999999";
const profiles = [...(backup?.profiles ?? []), { user_id: syntheticUser }];
const cases = [performanceMatch("a", 4, false), performanceMatch("b", 0, true, false), ...Array.from({ length: 10 }, (_, i) => performanceMatch(`c${i}`)),
  { ...performanceMatch("missing"), emblemIconUrls: [], resultLabel: null, participants: [] },
  { ...performanceMatch("partial"), participants: [], resultLabel: null },
  { ...performanceMatch("bp"), score: 100_000 },
  { ...performanceMatch("contradiction"), emblemIconLabels: ["Benevolent - Bronze"] },
  { ...performanceMatch("cancelled"), resultLabel: "Cancelled" },
  { ...performanceMatch("shared-a"), sharedMatchId: "a".repeat(64) },
  { ...performanceMatch("shared-b"), sharedMatchId: "a".repeat(64) },
];
const rows = [...(backup?.matches ?? []).filter(m => !m.deleted), ...cases.map(entry => ({ user_id: syntheticUser, match_id: entry.id, entry, deleted: false }))];
const expected = profiles.flatMap(p => calculateMmrHistory(rows.filter(m => m.user_id === p.user_id).map(m => m.entry)).filter(e => e.performance).map(e => ({ user_id: p.user_id, ...e })));
const quoteJson = value => "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
const sql = `begin;
do $$ begin assert current_database()='dbd_survivor_mmr_test','Isolated test database required'; end $$;
insert into auth.users(id) select (p->>'user_id')::uuid from jsonb_array_elements(${quoteJson(profiles)}) p on conflict do nothing;
insert into public.player_matches(user_id,match_id,entry,deleted)
select (m->>'user_id')::uuid,m->>'match_id',m->'entry',false from jsonb_array_elements(${quoteJson(rows)}) m;
create temp table expected_events as select e from jsonb_array_elements(${quoteJson(expected)}) e;
create temp table actual_events as
select u.user_id,h.* from (select distinct (e->>'user_id')::uuid as user_id,e->>'mode' as mode from expected_events) u
cross join lateral public.survivor_mmr_history(u.user_id,u.mode) h;
do $$ declare e jsonb; a record; begin
  assert (select count(*) from actual_events)=(select count(*) from expected_events),'History size differs';
  for e in select expected_events.e from expected_events loop
    select * into strict a from actual_events where user_id=(e->>'user_id')::uuid and match_id=e->>'matchId';
    assert a.delta=(e->>'delta')::int and a.before_rating=(e->>'before')::int and a.after_rating=(e->>'after')::int,'Rating mismatch';
    assert a.performance->>'reliability'=e->'performance'->>'reliability','Reliability mismatch';
    assert abs(coalesce((a.performance->>'finalScore')::float8,0)-coalesce((e->'performance'->>'finalScore')::float8,0))<1e-9,'Score mismatch';
    assert abs((a.performance->>'streakMultiplier')::float8-(e->'performance'->>'streakMultiplier')::float8)<1e-9,'Streak mismatch';
    assert a.performance->'values'=e->'performance'->'values','Criterion mismatch';
    assert abs((a.performance->>'expected')::float8-(e->'performance'->>'expected')::float8)<1e-12,'Personal threshold mismatch';
    assert a.performance->>'expectationSource'='internal-reference','Unexpected opponent dependency';
  end loop;
end $$;
select set_config('request.jwt.claim.sub','${syntheticUser}',true);
set local role authenticated;
do $$ declare result jsonb; begin
  assert not has_table_privilege('authenticated','public.mmr_migration_backups','SELECT');
  assert not has_function_privilege('authenticated','public.survivor_mmr_history(uuid,text)','EXECUTE');
  result:=public.player_leaderboard();
  assert jsonb_array_length(result->'players')>0,'Leaderboard failed';
end $$;
reset role;
do $$ declare p record; result jsonb; player jsonb; expected_rating int; begin
  for p in select distinct user_id,e->>'mode' as mode from expected_events cross join lateral (select (e->>'user_id')::uuid as user_id) u loop
    result:=public.player_leaderboard(p.mode);
    select value into strict player from jsonb_array_elements(result->'players') where value->>'user_id'=p.user_id::text;
    select after_rating into strict expected_rating from actual_events a join expected_events x on x.e->>'matchId'=a.match_id and x.e->>'user_id'=a.user_id::text
      where a.user_id=p.user_id and x.e->>'mode'=p.mode order by x.e->>'at' collate "C" desc,a.match_id collate "C" desc limit 1;
    assert (player->>'mmr')::int=expected_rating,format('Leaderboard and history differ: mode=%s expected=%s actual=%s',p.mode,expected_rating,player->>'mmr');
    assert (player->>'rated_matches')::int=(select count(*) from expected_events where e->>'user_id'=p.user_id::text and e->>'mode'=p.mode and e->'performance'->>'finalScore' is not null),'Rated game count mismatch';
  end loop;
end $$;
rollback;
`;
const result = spawnSync(process.env.PSQL ?? "psql", ["-h", "127.0.0.1", "-p", process.env.PGPORT ?? "55448", "-U", "dbd_test", "-d", "dbd_survivor_mmr_test", "-v", "ON_ERROR_STOP=1"], { input: sql, encoding: "utf8", windowsHide: true, maxBuffer: 4_000_000, env: { ...process.env, PGCLIENTENCODING: "UTF8" } });
if (result.error) throw result.error;
assert.equal(result.status, 0, result.stderr + result.stdout);
console.log(`${expected.length} variations : parité TypeScript/PostgreSQL, classement et permissions vérifiés.`);
