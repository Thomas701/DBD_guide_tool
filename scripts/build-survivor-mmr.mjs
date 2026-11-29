import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { SURVIVOR_MMR_CONFIG as config, MMR_FORMULAS, mmrFormulaSql } from "../dist/src/services/survivor-mmr.js";

const source = (await readFile(new URL("../supabase/templates/survivor-mmr.sql", import.meta.url), "utf8")).replaceAll("\r\n", "\n");
let sql = source.replaceAll("@CONFIG@", JSON.stringify(config)).replaceAll("@VERSION@", config.version);
for (const [key, expression] of Object.entries(MMR_FORMULAS)) sql = sql.replaceAll(`@${key.toUpperCase()}@`, mmrFormulaSql(expression));
const previous = (await readFile(new URL("../supabase/migrations/202611280002_leaderboard_favorites.sql", import.meta.url), "utf8")).replaceAll("\r\n", "\n");
let leaderboard = previous.slice(previous.indexOf("create or replace function"), previous.lastIndexOf("commit;"));
leaderboard = leaderboard.replace("select m.user_id, m.match_id, m.entry,", "select distinct on(m.user_id, case when selected_mode like '%-survivor' then coalesce('shared:' || nullif(m.entry->>'sharedMatchId',''),'id:' || m.match_id) else m.match_id end) m.user_id, m.match_id, m.entry,")
  .replace("public.match_mmr_mode(m.entry) = selected_mode\n", "public.match_mmr_mode(m.entry) = selected_mode\n      order by m.user_id,case when selected_mode like '%-survivor' then coalesce('shared:' || nullif(m.entry->>'sharedMatchId',''),'id:' || m.match_id) else m.match_id end, coalesce(nullif(m.entry->>'playedAt', ''), m.entry->>'importedAt', '') collate pg_catalog.\"C\",m.match_id collate pg_catalog.\"C\"\n");
const start = leaderboard.indexOf("    ), scored as (");
const end = leaderboard.indexOf("    ), outcomes as (", start);
leaderboard = leaderboard.slice(0, start) + `    ), survivor_events as materialized (
      select users.user_id, h.* from (select distinct user_id from eligible where selected_mode like '%-survivor') users
      cross join lateral public.survivor_mmr_history(users.user_id, selected_mode) h
    ), scored as (
      select e.*, counts.*, h.performance, case when selected_mode like '%-killer'
        then case when deaths >= 3 then 9 when possible_eliminations < 2 then -9 else 0 end
        else coalesce(h.delta, 0) end as delta
      from eligible e left join survivor_events h using(user_id,match_id)
      cross join lateral (
        select count(*) filter(where p->>'role' = 'survivor' and p->>'resultLabel' ~* 'dead|killed|sacrificed|mori|disconnected|surrendered') as deaths,
          count(*) filter(where p->>'role' = 'survivor') - count(*) filter(where p->>'role' = 'survivor' and p->>'resultLabel' ~* 'escaped|évasion|échapp') as possible_eliminations
        from jsonb_array_elements(case when jsonb_typeof(e.entry->'participants') = 'array' then e.entry->'participants' else '[]' end) p
      ) counts
      where selected_mode not like '%-killer' or (selected_killer <> '' and lower(e.entry->>'characterName') = lower(selected_killer))
` + leaderboard.slice(end);
leaderboard = leaderboard.replace("select ps.mmr_adjustments->(selected_mode ||", "select case when selected_mode like '%-killer' then ps.mmr_adjustments->(selected_mode ||")
  .replace("else '' end) as anchor", "else '' end) end as anchor");
assert.ok(leaderboard.includes('order by m.user_id,case'), "Le choix des doublons doit être déterministe.");
leaderboard = leaderboard.replace("600 + sum(delta)", `(case when selected_mode like '%-survivor' then ${config.initialRating} else 600 end) + sum(delta)`);
leaderboard = leaderboard.replace("as mmr,\n        count(*)", "as mmr,\n        count(*) filter(where selected_mode like '%-killer' or s.performance->>'finalScore' is not null) as rated_matches,\n        count(*)")
  .replace("nickname, mmr, mmr_streak", "nickname, mmr, rated_matches, mmr_streak")
  .replace("row_number() over(order by mmr desc", "row_number() over(order by (rated_matches > 0) desc, mmr desc");
const adminSource = (await readFile(new URL("../supabase/migrations/202611240001_admin_mmr.sql", import.meta.url), "utf8")).replaceAll("\r\n", "\n");
const admin = adminSource.slice(adminSource.indexOf("create function public.admin_set_player_mmr"), adminSource.indexOf("revoke all on function public.admin_set_player_mmr"))
  .replace("create function", "create or replace function")
  .replace("  if target_user is null", "  if selected_mode like '%-survivor' then raise exception 'Le MMR survivant est reconstruit depuis les performances ; un ancien réglage ne peut pas servir de point de départ.' using errcode = '22023'; end if;\n  if target_user is null");
const publicSource = (await readFile(new URL("../supabase/migrations/202611230001_community_profiles_and_consultants.sql", import.meta.url), "utf8")).replaceAll("\r\n", "\n");
const publicEntry = publicSource.slice(publicSource.indexOf("create function public.statistics_public_entry"), publicSource.indexOf("revoke all on function public.statistics_public_entry"))
  .replace("create function", "create or replace function").replace("'id','role'", "'id','sharedMatchId','role'");
sql = "-- Generated by npm run build:mmr. Edit src/services/survivor-mmr.ts and supabase/templates/survivor-mmr.sql.\n" + sql.replace("@LEADERBOARD@", () => leaderboard).replace("@ADMIN@", () => admin).replace("@PUBLIC_ENTRY@", () => publicEntry);
const destination = new URL("../supabase/migrations/202611290002_survivor_stability_and_ranks.sql", import.meta.url);
if (process.argv.includes("--check")) {
  if ((await readFile(destination, "utf8")).replaceAll("\r\n", "\n") !== sql) throw Error("Migration MMR désynchronisée : lancer npm run build:mmr.");
} else await writeFile(destination, sql);
console.log("Migration MMR générée à partir de la configuration et des formules communes.");
