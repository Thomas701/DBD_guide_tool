/** Change report helpers of the map pipeline. */

/** Readable differences between two conversions of the same variant. */
export function diffScenes(before, after) {
  const changes = [];
  const counts = new Set([...Object.keys(before.stats?.counts ?? {}), ...Object.keys(after.stats?.counts ?? {})]);
  for (const id of counts) {
    const a = before.stats?.counts?.[id] ?? 0;
    const b = after.stats?.counts?.[id] ?? 0;
    if (a !== b) changes.push(`${id} : ${a} → ${b}`);
  }
  const compare = (label, a, b) => { if (a !== b) changes.push(`${label} : ${a ?? "—"} → ${b ?? "—"}`); };
  compare("périmètre (m)", before.stats?.dimensions?.perimeter, after.stats?.dimensions?.perimeter);
  compare("surface (m²)", before.stats?.dimensions?.area, after.stats?.dimensions?.area);
  compare("distance moyenne entre générateurs (m)", before.stats?.generators?.meanPairwise, after.stats?.generators?.meanPairwise);
  compare("niveaux", before.levels?.map((level) => level.id).join("+"), after.levels?.map((level) => level.id).join("+"));
  compare("instances", before.counts?.instances, after.counts?.instances);
  return changes;
}
