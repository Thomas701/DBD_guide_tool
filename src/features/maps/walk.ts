/**
 * Walk mode parameters from the « Constantes » registry: speed, eye height and capsule of the chosen profile,
 * vault / break durations, landing stagger, and the interactions offered by the objects in their scenario state.
 */
import type { WalkInteraction, LandingStagger } from "../../services/map-analysis/walker.js";
import { gameConstant } from "../../data/game-constants.js";
import type { NavLayerId } from "../../services/map-analysis/profiles.js";
import { effectiveState, type NavMeta, type Scenario } from "../../services/map-analysis/scenario.js";
import type { WalkProfile } from "../../services/map-viewer-settings.js";

export interface WalkParameters {
  layer: NavLayerId;
  /** cm/s, null = free camera speed. */
  speed: number | null;
  /** Eye height above the feet (cm). */
  eyeHeight: number;
  /** Survivor vault speed used for windows and pallets. */
  vault: "fast" | "medium" | "slow";
  label: string;
  /** Profile notes shown in the interface. */
  notes: string[];
}

/** First-person eye: a little below the top of the role's capsule (the game's third-person camera is not used). */
const EYE_BELOW_TOP = 12;

export function walkParameters(profile: WalkProfile, killer: { label: string; speed: number }): WalkParameters {
  const survivorTop = gameConstant("navigation.survivor_half_height") * 200;
  const killerTop = gameConstant("navigation.killer_half_height") * 200;
  const ms = (value: number) => `${value.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} m/s`;
  switch (profile) {
    case "survivor-walk":
      return { layer: "survivor", speed: gameConstant("survivor.walk_speed") * 100, eyeHeight: survivorTop - EYE_BELOW_TOP, vault: "medium", label: `Survivant qui marche · ${ms(gameConstant("survivor.walk_speed"))}`, notes: ["Sauts moyens (fenêtres) et lents (palettes)."] };
    case "survivor-crouch":
      return { layer: "survivor", speed: gameConstant("survivor.crouch_speed") * 100, eyeHeight: survivorTop * 0.55, vault: "slow", label: `Survivant accroupi · ${ms(gameConstant("survivor.crouch_speed"))}`, notes: ["Hauteur des yeux accroupi estimée (55 % de la capsule).", "Sauts lents."] };
    case "killer":
      return { layer: "killer", speed: killer.speed * 100, eyeHeight: killerTop - EYE_BELOW_TOP, vault: "fast", label: `${killer.label} · ${ms(killer.speed)}`, notes: ["Capsule de base des tueurs ; pouvoir non utilisé."] };
    case "carrier":
      return { layer: "killer", speed: gameConstant("killer.carry_speed") * 100, eyeHeight: killerTop - EYE_BELOW_TOP, vault: "fast", label: `Tueur portant un survivant · ${ms(gameConstant("killer.carry_speed"))}`, notes: ["Pas de franchissement de fenêtre en portant un survivant."] };
    case "free":
      return { layer: "survivor", speed: null, eyeHeight: survivorTop - EYE_BELOW_TOP, vault: "fast", label: "Vitesse libre (molette)", notes: ["Collisions et sauts d'un survivant, vitesse de la caméra."] };
    default:
      return { layer: "survivor", speed: gameConstant("survivor.run_speed") * 100, eyeHeight: survivorTop - EYE_BELOW_TOP, vault: "fast", label: `Survivant qui court · ${ms(gameConstant("survivor.run_speed"))}`, notes: ["Sauts rapides (en course)."] };
  }
}

/** Survivor landing stagger (DropStaggerDuration / OnDropStaggerMaxSpeed curves of the registry); none for killers. */
export function landingStagger(layer: NavLayerId): (height: number) => LandingStagger | null {
  if (layer !== "survivor") return () => null;
  return (height) => {
    const minHeight = gameConstant("survivor.fall_stagger_min_height") * 100;
    const maxHeight = gameConstant("survivor.fall_stagger_max_height") * 100;
    if (height < minHeight) return null;
    const t = Math.min(1, (height - minHeight) / (maxHeight - minHeight));
    const duration = gameConstant("survivor.fall_stagger_min") + t * (gameConstant("survivor.fall_stagger_max") - gameConstant("survivor.fall_stagger_min"));
    return { duration, stopFraction: gameConstant("survivor.fall_stagger_stop_fraction") / 100, timeLost: gameConstant("survivor.fall_stagger_time_lost") / 100 };
  };
}

/** Interactions of the layer's links for the current object states. */
export function walkInteractions(meta: NavMeta, profile: WalkProfile, parameters: WalkParameters, scenario: Scenario): WalkInteraction[] {
  const result: WalkInteraction[] = [];
  const seen = new Set<string>();
  const categories = new Map(meta.dynamicObjects.map((object) => [object.objectId ?? object.id, object.category]));
  for (const link of meta.links) {
    if (link.layer !== parameters.layer) continue;
    const key = `${link.objectId}:${Math.min(link.from, link.to)}:${Math.max(link.from, link.to)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const category = (categories.get(link.objectId) ?? link.category) as WalkInteraction["category"];
    const state = effectiveState(scenario, { id: link.objectId, category });
    const base = { objectId: link.objectId, category, from: link.from, to: link.to };
    if (category === "vault") {
      if (state === "blocked" || profile === "carrier") continue;
      const duration = parameters.layer === "killer" ? gameConstant("window.killer_vault") : gameConstant(parameters.vault === "fast" ? "window.fast_vault" : parameters.vault === "medium" ? "window.medium_vault" : "window.slow_vault");
      result.push({ ...base, kind: "vault", label: parameters.layer === "killer" ? "Franchir la fenêtre" : "Sauter par la fenêtre", duration, result: null });
    } else if (category === "pallet") {
      if (state === "dropped") {
        if (parameters.layer === "survivor") result.push({ ...base, kind: "vault", label: "Sauter la palette", duration: gameConstant(parameters.vault === "fast" ? "pallet.fast_vault" : "pallet.slow_vault"), result: null });
        else if (profile !== "carrier") result.push({ ...base, kind: "break", label: "Détruire la palette", duration: gameConstant("pallet.break_time"), result: "destroyed" });
      } else if (state === "available" && parameters.layer === "survivor") {
        // Dropping is instantaneous for the movement: the pallet then blocks the passage.
        result.push({ ...base, kind: "drop", label: "Faire tomber la palette", duration: 0.3, result: "dropped" });
      }
    } else if (category === "breakable") {
      if (state === "intact" && parameters.layer === "killer" && profile !== "carrier") result.push({ ...base, kind: "break", label: "Détruire le mur", duration: gameConstant("wall.break_time"), result: "destroyed" });
    }
  }
  return result;
}
