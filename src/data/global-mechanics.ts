import { gameConstant as c } from "./game-constants.js";

/**
 * Mechanics used by the build calculator and the perk effect models.
 * Every value comes from the constants registry (src/data/generated/game-constant-values.ts), built
 * from the game files by scripts/game-data/build-constants.mjs. Do not hard-code numbers here.
 */
export const GLOBAL_MECHANICS = {
  survivor: {
    runSpeed: c("survivor.run_speed"),
    walkSpeed: c("survivor.walk_speed"),
    crouchSpeed: c("survivor.crouch_speed"),
    crawlInitialSpeed: c("survivor.crawl_speed"),
    crawlFinalSpeed: c("survivor.crawl_final_speed"),
    postHitSprintSpeed: c("survivor.post_hit_sprint_speed"),
    postHitSprintDuration: c("survivor.post_hit_sprint_duration"),
    acceleration: c("survivor.acceleration"),
    staggerMinimum: c("survivor.fall_stagger_min"),
    staggerMaximum: c("survivor.fall_stagger_max")
  },
  killer: {
    carrySpeed: c("killer.carry_speed"),
    pickupTime: c("killer.pickup_time"),
    lungeRangeApproximate: c("killer.attack.lunge_range"),
    successfulAttackRecovery: c("killer.attack.success_cooldown"),
    missedAttackRecovery: c("killer.attack.miss_cooldown"),
    obstacleAttackRecovery: c("killer.attack.obstruct_cooldown"),
    bloodlust: [
      { after: c("killer.bloodlust.tier1"), bonus: c("killer.bloodlust.bonus_1") },
      { after: c("killer.bloodlust.tier2"), bonus: c("killer.bloodlust.bonus_2") },
      { after: c("killer.bloodlust.tier3"), bonus: c("killer.bloodlust.bonus_3") }
    ]
  },
  generator: {
    count: c("generator.count"),
    required: c("generator.required"),
    charges: c("generator.charges"),
    repairRate: c("generator.repair_rate"),
    soloRepairTime: c("generator.time_1"),
    repairTimes: { two: c("generator.time_2"), three: c("generator.time_3"), four: c("generator.time_4") },
    additionalSurvivorEfficiencyPenalty: -c("generator.coop_penalty_2"),
    damageTime: c("generator.kick_time"),
    damagePenaltyPercent: c("generator.kick_regression"),
    regressionRate: c("generator.passive_regression"),
    regressionEventLimit: c("generator.regression_event_limit"),
    skillCheck: {
      triggerChance: c("generator.skill_check.chance"),
      toolboxTriggerChance: c("generator.skill_check.toolbox_chance"),
      greatZone: c("generator.skill_check.great_zone"),
      goodZone: c("generator.skill_check.good_zone"),
      duration: c("generator.skill_check.duration"),
      greatProgressPercent: c("generator.skill_check.great_bonus"),
      failurePenaltyPercent: c("generator.skill_check.fail_penalty"),
      failureLockDuration: c("generator.skill_check.fail_lock")
    }
  },
  healing: {
    charges: c("healing.charges"),
    rate: c("healing.rate"),
    altruisticTime: c("healing.time"),
    medkitSelfCareTime: c("medkit.self_heal_time"),
    dyingRecoveryTime: c("healing.recover_time"),
    bleedoutTime: c("healing.bleedout"),
    selfMendTime: c("healing.mend_self"),
    altruisticMendTime: c("healing.mend_other"),
    deepWoundDuration: c("healing.deep_wound"),
    skillCheck: {
      altruisticChance: c("healing.skill_check.altruistic"),
      medkitSelfCareChance: c("healing.skill_check.medkit_self"),
      perkSelfCareChance: c("healing.skill_check.perk_self"),
      greatZone: c("healing.skill_check.great_zone"),
      goodZone: c("healing.skill_check.good_zone"),
      greatProgressPercent: c("healing.skill_check.great_bonus"),
      failurePenaltyPercent: c("healing.skill_check.fail_penalty"),
      failureLockDuration: c("healing.skill_check.fail_lock")
    }
  },
  statuses: {
    mangledHealingSpeedMultiplier: 1 + c("status.mangled") / 100,
    hemorrhageRegressionPercentPerSecond: c("status.haemorrhage_percent"),
    defaultHinderedSpeedMultiplier: 1 + c("status.hindered_default") / 100,
    unhookProtectionDuration: c("hook.unhook_endurance"),
    unhookHastePercent: c("hook.unhook_haste"),
    unhookEnduranceDuration: c("hook.unhook_endurance"),
    unhookElusiveDuration: c("hook.unhook_elusive")
  },
  hook: {
    carrySpeed: c("killer.carry_speed"),
    wiggleTime: c("hook.wiggle_time"),
    wiggleCharges: c("hook.wiggle_time"),
    dropWiggleProgressPercent: c("hook.drop_wiggle_bonus"),
    hookTime: c("hook.hook_time"),
    unhookTime: c("hook.unhook_time"),
    selfUnhookAttemptTime: c("hook.self_unhook_time"),
    selfUnhookChance: c("hook.self_unhook_chance"),
    phaseDuration: c("hook.phase_duration"),
    totalDuration: c("hook.sacrifice_time"),
    sabotageTime: c("hook.sabotage_time"),
    sabotageCharges: c("hook.sabotage_charges"),
    sabotagedRespawnTime: c("hook.sabotaged_respawn"),
    sacrificedRespawnTime: c("hook.sacrificed_respawn"),
    safeUnhookWindow: c("hook.safe_unhook_window")
  },
  chase: {
    survivorWindowVault: { fast: c("window.fast_vault"), medium: c("window.medium_vault"), slow: c("window.slow_vault") },
    survivorPalletVault: { fast: c("pallet.fast_vault"), slow: c("pallet.slow_vault") },
    killerWindowVaultTime: c("window.killer_vault"),
    palletBreakTime: c("pallet.break_time"),
    wallBreakTime: c("wall.break_time"),
    palletStunDuration: c("pallet.stun")
  },
  totem: {
    dullCleanseTime: c("totem.cleanse"),
    hexCleanseTime: c("totem.cleanse"),
    dullBlessTime: c("totem.bless"),
    hexBlessTime: c("totem.hex_bless"),
    boonSnuffTime: c("totem.snuff"),
    count: c("totem.count")
  },
  flashlight: {
    range: c("flashlight.range"),
    blindTime: c("flashlight.blind_time"),
    blindDuration: c("flashlight.blind_duration"),
    beamAngle: c("flashlight.angle"),
    standardCharges: c("flashlight.standard.charges"),
    utilityCharges: c("flashlight.utility.charges")
  },
  chest: { openTime: c("chest.open_time"), charges: c("chest.open_time"), count: c("chest.count"), soundRange: c("chest.noise_range") },
  item: { pickupTime: c("item.pickup"), dropTime: c("item.drop") },
  exit: {
    survivorGateOpenTime: c("exit.gate_open"),
    killerGateOpenTime: c("exit.killer_gate_open"),
    hatchKeyOpenTime: c("hatch.key_open"),
    collapseDuration: c("endgame.collapse"),
    slowedCollapseDuration: c("endgame.collapse_max")
  },
  tracking: {
    scratchMarkLifetime: c("tracking.scratch_marks"),
    scratchMarkPeakTime: c("tracking.scratch_peak"),
    scratchMarkPeakDuration: c("tracking.scratch_full"),
    scratchMarkFadeTime: c("tracking.scratch_fade"),
    crowReturnTime: c("tracking.crow_return"),
    bloodPoolLifetime: null
  },
  locker: { killerSearchTime: c("locker.killer_search") },
  medkits: {
    charges: c("medkit.charges"),
    allyHealingSpeedBonuses: { camping: c("medkit.camping.bonus"), firstAid: c("medkit.first_aid.bonus"), emergency: c("medkit.emergency.bonus"), ranger: c("medkit.ranger.bonus") },
    selfCareSpeedMultiplier: 1 + c("medkit.self_heal_penalty") / 100
  },
  toolboxes: {
    wornOut: { charges: c("toolbox.worn_out.charges"), repairBonus: c("toolbox.worn_out.repair"), sabotageBonus: 0 },
    toolbox: { charges: c("toolbox.toolbox.charges"), repairBonus: c("toolbox.toolbox.repair"), sabotageBonus: c("toolbox.toolbox.sabotage") },
    commodious: { charges: c("toolbox.commodious.charges"), repairBonus: c("toolbox.commodious.repair"), sabotageBonus: c("toolbox.commodious.sabotage") },
    mechanics: { charges: c("toolbox.mechanics.charges"), repairBonus: c("toolbox.mechanics.repair"), sabotageBonus: c("toolbox.mechanics.sabotage") },
    engineers: { charges: c("toolbox.engineers.charges"), repairBonus: c("toolbox.engineers.repair"), sabotageBonus: c("toolbox.engineers.sabotage") },
    alexs: { charges: c("toolbox.alexs.charges"), repairBonus: c("toolbox.alexs.repair"), sabotageBonus: c("toolbox.alexs.sabotage") }
  }
} as const;

export const ANALYSIS_THEMES = [
  "Déplacement",
  "Poursuite",
  "Générateurs",
  "Soins",
  "Hook / Transport",
  "Totems",
  "Traque",
  "Portes",
  "Effets de statut"
] as const;

export type AnalysisTheme = (typeof ANALYSIS_THEMES)[number];
export type StatCalculationMode = "action_speed" | "scalar" | "duration" | "points";

export interface AnalyzableStatDefinition {
  label: string;
  theme: AnalysisTheme;
  base: number | null;
  baseFromKiller?: "speed" | "terrorRadius";
  unit: string;
  mode: StatCalculationMode;
  benefit: "higher" | "lower" | "neutral";
  approximate?: boolean;
  unknownReason?: string;
}

export const ANALYZABLE_STATS = {
  "killer.speed": dynamicStat("Vitesse du tueur", "Déplacement", "speed", "m/s", "scalar", "higher"),
  "killer.terror_radius": dynamicStat("Rayon de terreur", "Traque", "terrorRadius", "m", "scalar", "neutral"),
  "killer.carry_speed": fixedStat("Vitesse de transport", "Hook / Transport", GLOBAL_MECHANICS.killer.carrySpeed, "m/s", "scalar", "higher"),
  "survivor.run_speed": fixedStat("Vitesse de course des survivants", "Déplacement", GLOBAL_MECHANICS.survivor.runSpeed, "m/s", "scalar", "lower"),
  "killer.lunge_range": { ...fixedStat("Portée de la fente", "Poursuite", GLOBAL_MECHANICS.killer.lungeRangeApproximate, "m", "scalar", "higher"), approximate: true },
  "killer.missed_attack_recovery_time": fixedStat("Récupération après attaque ratée", "Poursuite", GLOBAL_MECHANICS.killer.missedAttackRecovery, "s", "duration", "lower"),
  "killer.successful_attack_recovery_time": fixedStat("Récupération après attaque réussie", "Poursuite", GLOBAL_MECHANICS.killer.successfulAttackRecovery, "s", "duration", "lower"),
  "killer.pallet_stun_duration": fixedStat("Étourdissement par palette", "Poursuite", GLOBAL_MECHANICS.chase.palletStunDuration, "s", "duration", "lower"),
  "killer.window_vault_time": fixedStat("Franchissement d’une fenêtre", "Poursuite", GLOBAL_MECHANICS.chase.killerWindowVaultTime, "s", "action_speed", "lower"),
  "killer.pallet_break_time": fixedStat("Destruction d’une palette", "Poursuite", GLOBAL_MECHANICS.chase.palletBreakTime, "s", "action_speed", "lower"),
  "killer.wall_break_time": fixedStat("Destruction d’un mur cassable", "Poursuite", GLOBAL_MECHANICS.chase.wallBreakTime, "s", "action_speed", "lower"),
  "generator.damage_time": fixedStat("Endommagement d’un générateur", "Générateurs", GLOBAL_MECHANICS.generator.damageTime, "s", "action_speed", "lower"),
  "generator.repair_time": fixedStat("Réparation d’un générateur (1 survivant)", "Générateurs", GLOBAL_MECHANICS.generator.soloRepairTime, "s", "action_speed", "higher"),
  "generator.regression_rate": fixedStat("Régression passive d’un générateur", "Générateurs", GLOBAL_MECHANICS.generator.regressionRate, "charges/s", "scalar", "higher"),
  "generator.damage_penalty": fixedStat("Régression immédiate après kick", "Générateurs", GLOBAL_MECHANICS.generator.damagePenaltyPercent, "%", "points", "higher"),
  "generator.progress": fixedStat("Progression ciblée (référence complète)", "Générateurs", GLOBAL_MECHANICS.generator.charges, "charges", "scalar", "lower"),
  "generator.skill_check_chance": fixedStat("Probabilité de test sur générateur", "Générateurs", GLOBAL_MECHANICS.generator.skillCheck.triggerChance, "%/s", "points", "neutral"),
  "generator.skill_check_failure_penalty": fixedStat("Pénalité d’échec sur générateur", "Générateurs", GLOBAL_MECHANICS.generator.skillCheck.failurePenaltyPercent, "% de progression", "points", "higher"),
  "healing.skill_check_failure_penalty": fixedStat("Pénalité d’échec pendant un soin", "Soins", GLOBAL_MECHANICS.healing.skillCheck.failurePenaltyPercent, "% de progression", "points", "higher"),
  "skill_check.warning_delay": fixedStat("Délai relatif de l’avertissement sonore", "Traque", 100, "%", "duration", "lower"),
  "generator.skill_check_good_zone": fixedStat("Zone Bon sur générateur", "Générateurs", GLOBAL_MECHANICS.generator.skillCheck.goodZone, "% du cadran", "scalar", "lower"),
  "healing.skill_check_good_zone": fixedStat("Zone Bon pendant un soin", "Soins", GLOBAL_MECHANICS.healing.skillCheck.goodZone, "% du cadran", "scalar", "lower"),
  "healing.skill_check_pointer_speed": fixedStat("Vitesse relative du pointeur de soin", "Soins", 100, "%", "scalar", "higher"),
  "healing.time": fixedStat("Soin d’un survivant", "Soins", GLOBAL_MECHANICS.healing.altruisticTime, "s", "action_speed", "higher"),
  "hook.wiggle_time": fixedStat("Temps pour se libérer", "Hook / Transport", GLOBAL_MECHANICS.hook.wiggleTime, "s", "duration", "higher"),
  "hook.wiggle_strength": fixedStat("Intensité du gigotement", "Hook / Transport", 100, "%", "scalar", "lower"),
  "hook.hook_time": fixedStat("Accrochage d’un survivant", "Hook / Transport", GLOBAL_MECHANICS.hook.hookTime, "s", "action_speed", "lower"),
  "hook.sabotage_time": fixedStat("Sabotage d’un crochet", "Hook / Transport", GLOBAL_MECHANICS.hook.sabotageTime, "s", "action_speed", "higher"),
  "hook.phase_duration": fixedStat("Durée d’une phase de crochet", "Hook / Transport", GLOBAL_MECHANICS.hook.phaseDuration, "s", "action_speed", "lower"),
  "locker.search_time": fixedStat("Fouille d’un casier vide", "Traque", GLOBAL_MECHANICS.locker.killerSearchTime, "s", "action_speed", "lower"),
  "sound.grunt_volume": fixedStat("Volume relatif des gémissements", "Traque", 100, "%", "scalar", "higher"),
  "sound.breathing_volume": fixedStat("Volume relatif de la respiration", "Traque", 100, "%", "scalar", "higher"),
  "exit_gate.open_time": fixedStat("Ouverture d’une porte de sortie", "Portes", GLOBAL_MECHANICS.exit.survivorGateOpenTime, "s", "duration", "higher"),
  "exit_gate.regression_rate": fixedStat("Régression relative d’une porte", "Portes", 0, "% vitesse d’ouverture", "scalar", "higher"),
  "totem.dull_cleanse_time": fixedStat("Purification d’un totem passif", "Totems", GLOBAL_MECHANICS.totem.dullCleanseTime, "s", "action_speed", "higher"),
  "totem.hex_cleanse_time": fixedStat("Purification d’un totem ensorcelé", "Totems", GLOBAL_MECHANICS.totem.hexCleanseTime, "s", "action_speed", "higher"),
  "totem.dull_bless_time": fixedStat("Bénédiction d’un totem passif", "Totems", GLOBAL_MECHANICS.totem.dullBlessTime, "s", "action_speed", "higher"),
  "totem.hex_bless_time": fixedStat("Bénédiction d’un totem ensorcelé", "Totems", GLOBAL_MECHANICS.totem.hexBlessTime, "s", "action_speed", "higher"),
  "tracking.scratch_mark_lifetime": fixedStat("Durée des marques de griffures", "Traque", GLOBAL_MECHANICS.tracking.scratchMarkLifetime, "s", "duration", "higher"),
  "tracking.blood_pool_lifetime": { ...fixedStat("Durée estimée des flaques de sang", "Traque", 4, "s", "duration", "higher"), approximate: true },
  "killer.obstructed_attack_recovery_time": fixedStat("Récupération après attaque contre un obstacle", "Poursuite", GLOBAL_MECHANICS.killer.obstacleAttackRecovery, "s", "duration", "lower"),
  "killer.blind_duration": fixedStat("Durée d’aveuglement par lampe", "Poursuite", GLOBAL_MECHANICS.flashlight.blindDuration, "s", "duration", "lower"),
  "healing.skill_check_chance": fixedStat("Probabilité de test pendant un soin altruiste", "Soins", GLOBAL_MECHANICS.healing.skillCheck.altruisticChance, "%/s", "points", "neutral"),
  "healing.regression_rate": fixedStat("Régression du soin incomplet sous Hémorragie", "Soins", GLOBAL_MECHANICS.statuses.hemorrhageRegressionPercentPerSecond, "%/s", "scalar", "higher"),
  "generator.instant_regression": fixedStat("Charges retirées instantanément au générateur", "Générateurs", 0, "charges", "scalar", "higher"),
  "hook.pickup_time": fixedStat("Ramassage d’un survivant", "Hook / Transport", GLOBAL_MECHANICS.killer.pickupTime, "s", "action_speed", "lower"),
  "hook.drop_time": { ...fixedStat("Lâcher d’un survivant (estimé)", "Hook / Transport", 1, "s", "action_speed", "lower"), approximate: true },
  "hook.unhook_time": fixedStat("Décrochage d’un survivant", "Hook / Transport", GLOBAL_MECHANICS.hook.unhookTime, "s", "action_speed", "higher"),
  "chest.count": fixedStat("Coffres présents", "Traque", GLOBAL_MECHANICS.chest.count, "coffres", "scalar", "higher"),
  "survivor.window_vault_time": fixedStat("Saut rapide de fenêtre du survivant", "Poursuite", GLOBAL_MECHANICS.chase.survivorWindowVault.fast, "s", "action_speed", "higher"),
  "survivor.medium_vault_time": fixedStat("Saut moyen de fenêtre", "Poursuite", GLOBAL_MECHANICS.chase.survivorWindowVault.medium, "s", "action_speed", "higher"),
  "survivor.slow_vault_time": fixedStat("Saut lent de fenêtre", "Poursuite", GLOBAL_MECHANICS.chase.survivorWindowVault.slow, "s", "action_speed", "higher"),
  "survivor.pallet_vault_time": fixedStat("Saut rapide de palette", "Poursuite", GLOBAL_MECHANICS.chase.survivorPalletVault.fast, "s", "action_speed", "higher"),
  "survivor.walk_speed": fixedStat("Vitesse de marche", "Déplacement", GLOBAL_MECHANICS.survivor.walkSpeed, "m/s", "scalar", "lower"),
  "survivor.crouch_speed": fixedStat("Vitesse accroupie", "Déplacement", GLOBAL_MECHANICS.survivor.crouchSpeed, "m/s", "scalar", "lower"),
  "survivor.crawl_speed": fixedStat("Rampement initial", "Déplacement", GLOBAL_MECHANICS.survivor.crawlInitialSpeed, "m/s", "scalar", "lower"),
  "survivor.crawl_final_speed": fixedStat("Rampement après accélération", "Déplacement", GLOBAL_MECHANICS.survivor.crawlFinalSpeed, "m/s", "scalar", "lower"),
  "survivor.post_hit_sprint_time": fixedStat("Sprint après une blessure", "Déplacement", GLOBAL_MECHANICS.survivor.postHitSprintDuration, "s", "duration", "lower"),
  "survivor.stagger_time": { ...fixedStat("Titubement après une chute (estimation haute)", "Poursuite", GLOBAL_MECHANICS.survivor.staggerMaximum, "s", "duration", "higher"), approximate: true },
  "survivor.pallet_drop_recovery": { ...fixedStat("Reprise après une palette (estimée)", "Poursuite", 1, "s", "duration", "higher"), approximate: true },
  "survivor.flashlight_move_speed": fixedStat("Déplacement avec lampe allumée", "Déplacement", GLOBAL_MECHANICS.survivor.walkSpeed, "m/s", "scalar", "lower"),
  "survivor.recovery_time": fixedStat("Récupération en état critique", "Soins", GLOBAL_MECHANICS.healing.dyingRecoveryTime, "s", "action_speed", "higher"),
  "survivor.self_heal_time": fixedStat("Auto-soin sans trousse (référence 100 %)", "Soins", GLOBAL_MECHANICS.healing.altruisticTime, "s", "action_speed", "higher"),
  "survivor.healing_progress": fixedStat("Progression de soin accordée", "Soins", 0, "%", "points", "lower"),
  "survivor.exhaustion_recovery_time": { ...fixedStat("Récupération d’Épuisement (référence 40 s)", "Effets de statut", 40, "s", "action_speed", "higher"), approximate: true },
  "survivor.endurance_after_unhook": fixedStat("Endurance après décrochage", "Effets de statut", GLOBAL_MECHANICS.statuses.unhookEnduranceDuration, "s", "duration", "lower"),
  "survivor.haste_after_unhook": fixedStat("Rapidité après décrochage", "Effets de statut", GLOBAL_MECHANICS.statuses.unhookProtectionDuration, "s", "duration", "lower"),
  "survivor.self_unhook_chance": fixedStat("Chance d’auto-décrochage (si disponible)", "Hook / Transport", GLOBAL_MECHANICS.hook.selfUnhookChance, "%", "points", "lower"),
  "survivor.luck": fixedStat("Bonus de chance", "Hook / Transport", 0, "%", "points", "lower"),
  "generator.permanent_progress": fixedStat("Progression permanente du générateur", "Générateurs", 0, "charges", "scalar", "lower"),
  "generator.progress_granted": fixedStat("Progression du générateur accordée", "Générateurs", 0, "charges", "scalar", "lower"),
  "generator.required_charges": fixedStat("Charges nécessaires au générateur", "Générateurs", GLOBAL_MECHANICS.generator.charges, "charges", "scalar", "higher"),
  "generator.coop_repair_time": fixedStat("Réparation à 2 survivants (tous deux bénéficiaires)", "Générateurs", GLOBAL_MECHANICS.generator.charges / (2 * GLOBAL_MECHANICS.generator.repairRate * (1 - GLOBAL_MECHANICS.generator.additionalSurvivorEfficiencyPenalty / 100)), "s", "action_speed", "higher"),
  "generator.personal_coop_rate": fixedStat("Votre contribution à 2 réparateurs", "Générateurs", GLOBAL_MECHANICS.generator.repairRate * (1 - GLOBAL_MECHANICS.generator.additionalSurvivorEfficiencyPenalty / 100), "charges/s", "scalar", "lower"),
  "generator.great_skill_check_progress": fixedStat("Progression d’un excellent test de réparation", "Générateurs", GLOBAL_MECHANICS.generator.skillCheck.greatProgressPercent, "%", "points", "lower"),
  "generator.skill_check_pointer_speed": fixedStat("Vitesse relative du pointeur de réparation", "Générateurs", 100, "%", "scalar", "higher"),
  "healing.great_skill_check_progress": fixedStat("Progression d’un excellent test de soin", "Soins", GLOBAL_MECHANICS.healing.skillCheck.greatProgressPercent, "%", "points", "lower"),
  "chest.open_time": fixedStat("Déverrouillage d’un coffre", "Traque", GLOBAL_MECHANICS.chest.openTime, "s", "action_speed", "higher"),
  "chest.noise_range": fixedStat("Portée sonore de l’ouverture d’un coffre", "Traque", GLOBAL_MECHANICS.chest.soundRange, "m", "scalar", "higher"),
  "ally.run_speed": fixedStat("Vitesse de course du bénéficiaire allié", "Déplacement", GLOBAL_MECHANICS.survivor.runSpeed, "m/s", "scalar", "lower"),
  "ally.healing_time": fixedStat("Soin effectué par l’allié bénéficiaire", "Soins", GLOBAL_MECHANICS.healing.altruisticTime, "s", "action_speed", "higher"),
  "ally.repair_time": fixedStat("Réparation solo par l’allié bénéficiaire", "Générateurs", GLOBAL_MECHANICS.generator.soloRepairTime, "s", "action_speed", "higher"),
  "ally.unhook_time": fixedStat("Décrochage effectué par l’allié", "Hook / Transport", GLOBAL_MECHANICS.hook.unhookTime, "s", "action_speed", "higher"),
  "ally.gate_open_time": fixedStat("Ouverture de porte par l’allié", "Portes", GLOBAL_MECHANICS.exit.survivorGateOpenTime, "s", "action_speed", "higher"),
  "ally.sabotage_time": fixedStat("Sabotage par l’allié", "Hook / Transport", GLOBAL_MECHANICS.hook.sabotageTime, "s", "action_speed", "higher"),
  "ally.chest_open_time": fixedStat("Déverrouillage d’un coffre par l’allié", "Traque", GLOBAL_MECHANICS.chest.openTime, "s", "action_speed", "higher"),
  "ally.totem_cleanse_time": fixedStat("Purification d’un totem par l’allié", "Totems", GLOBAL_MECHANICS.totem.dullCleanseTime, "s", "action_speed", "higher"),
  "ally.totem_bless_time": fixedStat("Bénédiction passive par l’allié", "Totems", GLOBAL_MECHANICS.totem.dullBlessTime, "s", "action_speed", "higher"),
  "ally.healing_progress_charges": fixedStat("Charges de soin permanentes pour l’allié", "Soins", 0, "charges", "scalar", "lower"),
  "opponent.speed": { ...fixedStat("Vitesse du tueur adverse (base supposée 4,6)", "Poursuite", 4.6, "m/s", "scalar", "higher"), approximate: true },
} as const satisfies Record<string, AnalyzableStatDefinition>;

export type AnalyzableStatKey = keyof typeof ANALYZABLE_STATS;

function fixedStat(
  label: string,
  theme: AnalysisTheme,
  base: number | null,
  unit: string,
  mode: StatCalculationMode,
  benefit: AnalyzableStatDefinition["benefit"]
): AnalyzableStatDefinition {
  return { label, theme, base, unit, mode, benefit };
}

function dynamicStat(
  label: string,
  theme: AnalysisTheme,
  baseFromKiller: "speed" | "terrorRadius",
  unit: string,
  mode: StatCalculationMode,
  benefit: AnalyzableStatDefinition["benefit"]
): AnalyzableStatDefinition {
  return { label, theme, base: null, baseFromKiller, unit, mode, benefit };
}
