/**
 * Perk effects used by the map analyses, read from the structured effects of the perk database
 * (src/data/generated/perks.json, survivor-perks.json). Only effects whose condition is always true in the analysed
 * situation are applied automatically; the others are listed as "not applied" so nothing is silently assumed.
 *
 * Calculation modes (as in src/data/global-mechanics.ts): action speed → duration ÷ multiplier, duration → × multiplier,
 * scalar → × multiplier.
 */

export interface PerkEffect {
  stat: string;
  operation: string;
  value?: number | boolean | string;
  condition?: { type?: string; operator?: string; conditions?: { type?: string }[] } | null;
  label?: string;
  detail?: string;
}

export interface PerkRecord {
  id: string;
  name: { fr?: string | null; en?: string | null };
  side: "killer" | "survivor";
  effects?: PerkEffect[];
}

export interface Modifiers {
  /** Killer carry speed × value. */
  carrySpeed: number;
  /** Time to wiggle free × value. */
  wiggleTime: number;
  /** Boil Over: +x % of the current progress when the carrier falls at least the given height. */
  dropProgressBonus: { percent: number; minHeight: number } | null;
  /** Action speeds (durations are divided). */
  palletBreakSpeed: number;
  wallBreakSpeed: number;
  killerVaultSpeed: number;
  survivorVaultSpeed: number;
  /** Movement speed × value (unconditional effects only). */
  killerSpeed: number;
  survivorSpeed: number;
  applied: string[];
  notApplied: string[];
}

export function neutralModifiers(): Modifiers {
  return { carrySpeed: 1, wiggleTime: 1, dropProgressBonus: null, palletBreakSpeed: 1, wallBreakSpeed: 1, killerVaultSpeed: 1, survivorVaultSpeed: 1, killerSpeed: 1, survivorSpeed: 1, applied: [], notApplied: [] };
}

function conditionTypes(condition: PerkEffect["condition"]): string[] {
  if (!condition) return [];
  if (condition.type) return [condition.type];
  return (condition.conditions ?? []).map((item) => item.type ?? "?");
}

/**
 * @param situation conditions considered true (e.g. "carrying_survivor" for transport analyses).
 */
export function resolveModifiers(perks: readonly PerkRecord[], situation: readonly string[] = []): Modifiers {
  const result = neutralModifiers();
  for (const perk of perks) {
    const name = perk.name.fr ?? perk.name.en ?? perk.id;
    for (const effect of perk.effects ?? []) {
      const types = conditionTypes(effect.condition);
      const active = types.every((type) => situation.includes(type));
      const value = typeof effect.value === "number" ? effect.value : null;
      const describe = `${name} : ${effect.label ?? effect.stat}${value !== null ? ` × ${value}` : ""}`;
      // Boil Over: progress bonus when the carrier drops (described as a mechanic, triggered by the perk itself).
      if (perk.id === "survivor-boil-over" && effect.stat === "survivor.mechanic") {
        const percent = Number(/\+(\d+)\s*%/.exec(effect.label ?? "")?.[1] ?? NaN);
        const height = Number((/(\d+(?:[.,]\d+)?)\s*m/.exec(effect.detail ?? "")?.[1] ?? "").replace(",", "."));
        if (Number.isFinite(percent) && Number.isFinite(height)) {
          result.dropProgressBonus = { percent, minHeight: height * 100 };
          result.applied.push(`${name} : +${percent} % de la progression à chaque chute du porteur ≥ ${height.toLocaleString("fr-FR")} m`);
        }
        continue;
      }
      if (value === null || effect.operation !== "multiply") continue;
      const target: keyof Modifiers | null = ({
        "killer.carry_speed": "carrySpeed",
        "hook.wiggle_time": "wiggleTime",
        "killer.pallet_break_time": "palletBreakSpeed",
        "killer.wall_break_time": "wallBreakSpeed",
        "killer.window_vault_time": "killerVaultSpeed",
        "survivor.window_vault_time": "survivorVaultSpeed",
        "killer.speed": "killerSpeed",
        "survivor.run_speed": "survivorSpeed",
      } as Record<string, keyof Modifiers>)[effect.stat] ?? null;
      if (!target) continue;
      if (!active) { result.notApplied.push(`${describe} (condition : ${types.join(" + ")})`); continue; }
      (result[target] as number) *= value;
      result.applied.push(describe);
    }
  }
  return result;
}

/** Perks of the scenario resolved against the databases (ids not found are reported). */
export function findPerks(ids: readonly string[], catalogue: readonly PerkRecord[]): { perks: PerkRecord[]; unknown: string[] } {
  const perks: PerkRecord[] = [];
  const unknown: string[] = [];
  const normalise = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
  for (const id of ids) {
    const key = normalise(id);
    const perk = catalogue.find((item) => item.id === id || normalise(item.name.fr ?? "") === key || normalise(item.name.en ?? "") === key || item.id === `survivor-${key.replace(/\s+/g, "-")}`);
    if (perk) perks.push(perk); else unknown.push(id);
  }
  return { perks, unknown };
}
