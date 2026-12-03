/**
 * Movement profiles (survivor, killer, killer carrying a survivor) built from the « Constantes » registry.
 * No gameplay number is written here: every value comes from `gameConstant()` or from the registry document,
 * and each profile lists the constants it used and its assumptions.
 */
import { gameConstant, type GameConstant, type GameConstantId } from "../../data/game-constants.js";
import type { AgentShape } from "./nav-graph.js";
import type { Modifiers } from "./perk-modifiers.js";
import type { MovementCosts } from "./pathfinding.js";

export type NavLayerId = "survivor" | "killer";
export type ProfileKind = "survivor" | "killer" | "carrier";
export type VaultSpeed = "fast" | "medium" | "slow";

export interface InteractionCosts {
  /** Seconds to vault a window, or null when impossible for this profile. */
  windowVault: number | null;
  /** Seconds to vault a dropped pallet, or null. */
  palletVault: number | null;
  /** Seconds to break a dropped pallet, or null. */
  palletBreak: number | null;
  /** Seconds to break a breakable wall, or null. */
  wallBreak: number | null;
}

export interface MovementProfile {
  id: string;
  kind: ProfileKind;
  label: string;
  layer: NavLayerId;
  /** cm/s, after multipliers. */
  speed: number;
  agent: AgentShape;
  interactions: InteractionCosts;
  costs: MovementCosts;
  /** Constants read to build the profile. */
  constants: string[];
  assumptions: string[];
}

export interface ProfileOptions {
  /** Movement speed multiplier (Haste +x % → 1 + x/100, Hindered −x % → 1 − x/100). */
  speedMultiplier?: number;
  /** Survivor vault speed for windows and pallets. */
  vault?: VaultSpeed;
  /** Perk effects of the scenario (see perk-modifiers.ts). */
  modifiers?: Modifiers | null;
}

const cm = (id: GameConstantId) => gameConstant(id) * 100;

export function survivorAgent(): AgentShape {
  return { radius: cm("navigation.survivor_radius"), height: cm("navigation.survivor_half_height") * 2, stepHeight: cm("navigation.step_height") };
}

export function killerAgent(): AgentShape {
  return { radius: cm("navigation.killer_radius"), height: cm("navigation.killer_half_height") * 2, stepHeight: cm("navigation.step_height") };
}

export function walkableSlopeCos(): number {
  return Math.cos(gameConstant("navigation.walkable_floor_angle") * Math.PI / 180);
}

/**
 * Time lost by a survivor landing from `height` cm: the fall itself happens while running (momentum kept), so
 * only the landing stagger costs time: duration from the DropStaggerDuration curve (none below its first key,
 * linear up to the maximum), × the part of it lost according to OnDropStaggerMaxSpeed.
 */
export function survivorLandingCost(height: number): number {
  const minHeight = cm("survivor.fall_stagger_min_height");
  const maxHeight = cm("survivor.fall_stagger_max_height");
  if (height < minHeight) return 0;
  const t = Math.min(1, (height - minHeight) / (maxHeight - minHeight));
  const duration = gameConstant("survivor.fall_stagger_min") + t * (gameConstant("survivor.fall_stagger_max") - gameConstant("survivor.fall_stagger_min"));
  return duration * gameConstant("survivor.fall_stagger_time_lost") / 100;
}

export function survivorProfile(options: ProfileOptions = {}): MovementProfile {
  const multiplier = (options.speedMultiplier ?? 1) * (options.modifiers?.survivorSpeed ?? 1);
  const speed = cm("survivor.run_speed") * multiplier;
  const vault = options.vault ?? "fast";
  const windowVault = gameConstant(vault === "fast" ? "window.fast_vault" : vault === "medium" ? "window.medium_vault" : "window.slow_vault") / (options.modifiers?.survivorVaultSpeed ?? 1);
  const palletVault = gameConstant(vault === "slow" ? "pallet.slow_vault" : "pallet.fast_vault");
  const cellLanding = (height: number) => survivorLandingCost(height);
  return {
    id: `survivor:${vault}:${multiplier}`,
    kind: "survivor",
    label: "Survivant",
    layer: "survivor",
    speed,
    agent: survivorAgent(),
    interactions: { windowVault, palletVault, palletBreak: null, wallBreak: null },
    costs: { speed, dropCost: cellLanding },
    constants: ["survivor.run_speed", "navigation.survivor_radius", "navigation.survivor_half_height", "navigation.step_height", vault === "fast" ? "window.fast_vault" : vault === "medium" ? "window.medium_vault" : "window.slow_vault", vault === "slow" ? "pallet.slow_vault" : "pallet.fast_vault", "survivor.fall_stagger_min", "survivor.fall_stagger_max", "survivor.fall_stagger_time_lost"],
    assumptions: [
      "Course permanente à la vitesse de base (aucune accélération ni ralentissement de virage).",
      vault === "fast" ? "Sauts rapides (fenêtres 0,5 s, palettes 1,1 s : valeurs communautaires, fiabilité 5)." : "Vitesse de saut choisie par l'utilisateur (valeurs communautaires).",
    ],
  };
}

export interface KillerChoice {
  /** Registry code ("k01"). */
  code: string;
  label: string;
  /** m/s. */
  speed: number;
}

/** Killers listed in the registry (id killer.<code>.speed). */
export function killerChoices(constants: readonly GameConstant[]): KillerChoice[] {
  const result: KillerChoice[] = [];
  for (const constant of constants) {
    const match = /^killer\.(k\d+)\.speed$/.exec(constant.id);
    if (!match || typeof constant.value !== "number") continue;
    result.push({ code: match[1]!, label: constant.label, speed: constant.value });
  }
  return result.sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
}

export function killerProfile(killer: KillerChoice, options: ProfileOptions = {}): MovementProfile {
  const modifiers = options.modifiers;
  const multiplier = (options.speedMultiplier ?? 1) * (modifiers?.killerSpeed ?? 1);
  const speed = killer.speed * 100 * multiplier;
  return {
    id: `killer:${killer.code}:${multiplier}:${modifiers?.killerVaultSpeed ?? 1}:${modifiers?.palletBreakSpeed ?? 1}`,
    kind: "killer",
    label: killer.label,
    layer: "killer",
    speed,
    agent: killerAgent(),
    interactions: { windowVault: gameConstant("window.killer_vault") / (modifiers?.killerVaultSpeed ?? 1), palletVault: null, palletBreak: gameConstant("pallet.break_time") / (modifiers?.palletBreakSpeed ?? 1), wallBreak: gameConstant("wall.break_time") / (modifiers?.wallBreakSpeed ?? 1) },
    // The killer's landing slowdown is not in the registry: falls cost no extra time.
    costs: { speed, dropCost: () => 0 },
    constants: [`killer.${killer.code}.speed`, "navigation.killer_radius", "navigation.killer_half_height", "navigation.step_height", "window.killer_vault", "pallet.break_time", "wall.break_time"],
    assumptions: [
      "Capsule de la classe de base des tueurs (un tueur peut la surcharger).",
      "Pouvoir non utilisé : déplacement à la vitesse de base du tueur.",
      "Ralentissement à la réception d'une chute non modélisé (absent des données).",
    ],
  };
}

export function carrierProfile(killer: KillerChoice, options: ProfileOptions & { canBreakPallets?: boolean } = {}): MovementProfile {
  const multiplier = (options.speedMultiplier ?? 1) * (options.modifiers?.carrySpeed ?? 1);
  const speed = cm("killer.carry_speed") * multiplier;
  const canBreak = options.canBreakPallets ?? false;
  return {
    id: `carrier:${killer.code}:${multiplier}:${canBreak}`,
    kind: "carrier",
    label: `${killer.label} (transport)`,
    layer: "killer",
    speed,
    agent: killerAgent(),
    interactions: { windowVault: null, palletVault: null, palletBreak: canBreak ? gameConstant("pallet.break_time") / (options.modifiers?.palletBreakSpeed ?? 1) : null, wallBreak: canBreak ? gameConstant("wall.break_time") / (options.modifiers?.wallBreakSpeed ?? 1) : null },
    costs: { speed, dropCost: () => 0 },
    constants: ["killer.carry_speed", "navigation.killer_radius", "navigation.killer_half_height", "navigation.step_height"],
    assumptions: [
      "Vitesse de transport commune à tous les tueurs (certains appliquent un pourcentage propre, voir Constantes).",
      "Le tueur ne franchit pas de fenêtre en portant un survivant.",
      canBreak ? "Hypothèse : destruction des palettes possible pendant le transport." : "Hypothèse prudente : pas de destruction de palette ni de mur pendant le transport.",
      "Capsule du tueur seul (le survivant porté ne change pas la collision).",
    ],
  };
}

/** Speed multiplier from status effects given in percent (Haste +, Hindered −). */
export function statusMultiplier(hastePercent: number, hinderedPercent: number): number {
  return Math.max(0.05, 1 + hastePercent / 100 - Math.abs(hinderedPercent) / 100);
}
