/**
 * Which game packages the pipeline reads. Keep this list explicit: it documents every resource the
 * site depends on and keeps the export small (a few thousand packages out of ~190 000).
 */

/** Packages exported by tools/dbd-extractor (regex on the package path). */
export const EXPORT_FILTER = [
  "^DeadByDaylight/Config/",
  "^DeadByDaylight/Content/Data/",
  "^DeadByDaylight/Content/Blueprints/(Tunables|GameplayElements|Perks|ItemAddons|Curves|Score|StatusViews|GameModes|InteractionProficiencies)/",
  "^DeadByDaylight/Content/Characters/(Campers|Slashers)/Blueprints/",
  "^DeadByDaylight/Plugins/.*/(Data|Config)/",
  "Tunable",
].join("|");

/**
 * Assets that are not TunableValue tables but hold numbers the catalog binds to.
 * Every numeric property is flattened to "Export.path.to.value" rows (see flattenNumericProperties).
 */
export const PROPERTY_ASSETS = [
  /\/Content\/Blueprints\/Tunables\/DA_[^/]+$/,
  /\/Content\/Characters\/Campers\/Blueprints\/(BP_Camper_Character|DropStaggerDuration|OnDropStaggerMaxSpeed|Interactions\/Pickup)$/,
  /\/Content\/Characters\/Slashers\/Blueprints\/(BP_Slasher_Character|Curves\/BloodlustSpeedCurve|Interactions\/GenericStun)$/,
  /\/Content\/Blueprints\/Perks\/StatusEffects\/(BP_HinderedEffect|OnHitSprintEffect)$/,
  /\/Content\/Blueprints\/GameplayElements\/Interactable\/(Bookshelf\/DestroyPulldownDefinition|Breakable\/BP_DestroyBreakableDefinition|Closet\/Interactions\/Search(Empty|Player)|Generator\/Interactions\/GeneratorDamage|Window\/SlasherVaultDefinition)$/,
  /\/Content\/Blueprints\/GameplayElements\/Item\/(Medkit\/BP_Medkit_00\d|Toolbox\/BP_Toolbox_00\d|FlashLight\/BP_Flashlight_00\d|Common\/BP_Map)$/,
  /^DeadByDaylight\/Content\/Data\/(ScoreCategoriesDB|ScoreDB|ProceduralMaps|InGameChestsDB)$/,
];
