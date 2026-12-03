/**
 * Map viewer preferences: rebindable controls, camera, quality, lighting and highlight colours.
 *
 * Keys are stored as physical key codes (KeyboardEvent.code): "KeyW" is the key labelled Z on an AZERTY keyboard
 * and W on a QWERTY one, so a binding follows the key the user pressed whatever the layout. The keyboard layout
 * setting only changes how keys are labelled. Mouse inputs use pseudo-codes ("WheelUp", "WheelDown", "Mouse1"…).
 */

export const MAP_VIEWER_STORAGE_KEY = "dbd-build-tool.map-viewer";

export type ViewerAction =
  | "forward" | "back" | "left" | "right" | "up" | "down" | "boost" | "slow"
  | "speedUp" | "speedDown" | "captureMouse" | "release" | "toggleView" | "resetCamera" | "toggleHighlights" | "toggleSettings";

export type KeyboardLayout = "azerty" | "qwerty";
export type QualityPreset = "auto" | "low" | "medium" | "high" | "ultra";
export type LightingMode = "ambient" | "bright" | "neutral" | "untextured";
export type CameraMode = "noclip" | "walk";
/**
 * Walk mode profile: collisions, eye height and speed of a survivor or of the killer (speeds from the « Constantes »
 * registry), or the free speed of the camera with the survivor's collisions.
 */
export type WalkProfile = "survivor-run" | "survivor-walk" | "survivor-crouch" | "killer" | "carrier" | "free";
export const WALK_PROFILE_LABELS: Record<WalkProfile, string> = {
  "survivor-run": "Survivant · course",
  "survivor-walk": "Survivant · marche",
  "survivor-crouch": "Survivant · accroupi",
  killer: "Tueur",
  carrier: "Tueur portant un survivant",
  free: "Vitesse libre (collisions survivant)",
};
/** markers: coloured dots; aura: the real shape of each object, glowing through walls. */
export type HighlightStyle = "markers" | "aura";

export interface ActionDefinition { id: ViewerAction; label: string; group: "Déplacement" | "Vitesse" | "Interface" }

export const ACTIONS: readonly ActionDefinition[] = [
  { id: "forward", label: "Avancer", group: "Déplacement" },
  { id: "back", label: "Reculer", group: "Déplacement" },
  { id: "left", label: "Aller à gauche", group: "Déplacement" },
  { id: "right", label: "Aller à droite", group: "Déplacement" },
  { id: "up", label: "Monter (vol) · Sauter / interagir (marche)", group: "Déplacement" },
  { id: "down", label: "Descendre", group: "Déplacement" },
  { id: "boost", label: "Accélérer (maintenir)", group: "Vitesse" },
  { id: "slow", label: "Ralentir (maintenir)", group: "Vitesse" },
  { id: "speedUp", label: "Augmenter la vitesse", group: "Vitesse" },
  { id: "speedDown", label: "Diminuer la vitesse", group: "Vitesse" },
  { id: "captureMouse", label: "Capturer / libérer la souris (masquer le curseur)", group: "Interface" },
  { id: "release", label: "Libérer la souris", group: "Interface" },
  { id: "toggleView", label: "Basculer 2D / 3D", group: "Interface" },
  { id: "resetCamera", label: "Revenir au départ", group: "Interface" },
  { id: "toggleHighlights", label: "Afficher / masquer la surbrillance", group: "Interface" },
  { id: "toggleSettings", label: "Ouvrir les paramètres", group: "Interface" },
];

export type Bindings = Record<ViewerAction, string[]>;

/** Same physical keys for both layouts, except "down": Ctrl + W closes the browser tab on QWERTY keyboards. */
export const DEFAULT_BINDINGS: Record<KeyboardLayout, Bindings> = {
  azerty: {
    forward: ["KeyW"], back: ["KeyS"], left: ["KeyA"], right: ["KeyD"], up: ["Space"], down: ["ControlLeft"],
    boost: ["ShiftLeft"], slow: ["AltLeft"], speedUp: ["WheelUp"], speedDown: ["WheelDown"], captureMouse: ["KeyE"], release: ["Escape"],
    toggleView: ["KeyV"], resetCamera: ["KeyR"], toggleHighlights: ["KeyH"], toggleSettings: ["KeyP"],
  },
  qwerty: {
    forward: ["KeyW"], back: ["KeyS"], left: ["KeyA"], right: ["KeyD"], up: ["Space"], down: ["KeyC"],
    boost: ["ShiftLeft"], slow: ["AltLeft"], speedUp: ["WheelUp"], speedDown: ["WheelDown"], captureMouse: ["KeyE"], release: ["Escape"],
    toggleView: ["KeyV"], resetCamera: ["KeyR"], toggleHighlights: ["KeyH"], toggleSettings: ["KeyP"],
  },
};

export const CATEGORY_DEFAULT_COLORS: Record<string, string> = {
  generator: "#ffd23f", locker: "#3d8bff", chest: "#ff8c1a", hatch: "#a35cff", pallet: "#ff3b3b", vault: "#22e3ff",
  basement: "#ff3bd5", hook: "#d9d9d9", totem: "#8bdc5a", exitGate: "#4cffa1", breakable: "#c08457",
  survivorSpawn: "#39ff14", killerSpawn: "#ff2a6d",
};

export interface ViewerSettings {
  version: 1;
  layout: KeyboardLayout;
  bindings: Bindings;
  sensitivity: number;
  invertY: boolean;
  fov: number;
  speed: number;
  minSpeed: number;
  maxSpeed: number;
  boostMultiplier: number;
  acceleration: number;
  quality: QualityPreset;
  lighting: LightingMode;
  cameraMode: CameraMode;
  walkProfile: WalkProfile;
  collisions: boolean;
  seeThrough: boolean;
  highlightStyle: HighlightStyle;
  auraIntensity: number;
  showFps: boolean;
  colors: Record<string, string>;
}

export const DEFAULT_VIEWER_SETTINGS: ViewerSettings = {
  version: 1,
  layout: "azerty",
  bindings: DEFAULT_BINDINGS.azerty,
  sensitivity: 1,
  invertY: false,
  fov: 75,
  speed: 6,
  minSpeed: 0.5,
  maxSpeed: 60,
  boostMultiplier: 3,
  acceleration: 12,
  quality: "auto",
  lighting: "ambient",
  cameraMode: "noclip",
  walkProfile: "survivor-run",
  collisions: false,
  seeThrough: true,
  highlightStyle: "markers",
  auraIntensity: 1,
  showFps: false,
  colors: CATEGORY_DEFAULT_COLORS,
};

export const SETTING_LIMITS = {
  sensitivity: [0.1, 5],
  fov: [40, 110],
  speed: [0.1, 200],
  minSpeed: [0.1, 50],
  maxSpeed: [1, 200],
  boostMultiplier: [1, 10],
  acceleration: [1, 40],
  auraIntensity: [0.2, 2],
} as const satisfies Partial<Record<keyof ViewerSettings, readonly [number, number]>>;

const clamp = (value: number, [min, max]: readonly [number, number]) => Math.min(max, Math.max(min, value));
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const ACTION_IDS = new Set<string>(ACTIONS.map((action) => action.id));
const CODE = /^(Key[A-Z]|Digit\d|Numpad\w+|F\d{1,2}|Arrow(Up|Down|Left|Right)|Space|Tab|Enter|Escape|Backspace|Backquote|Minus|Equal|Bracket(Left|Right)|Backslash|Semicolon|Quote|Comma|Period|Slash|IntlBackslash|(Shift|Control|Alt|Meta)(Left|Right)|CapsLock|Insert|Delete|Home|End|PageUp|PageDown|Wheel(Up|Down)|Mouse[0-4])$/;

export function isValidCode(code: string): boolean {
  return CODE.test(code);
}

/** Reads stored settings, keeping defaults for every missing or invalid value. */
export function readViewerSettings(raw: string | null): ViewerSettings {
  const defaults = structuredClone(DEFAULT_VIEWER_SETTINGS);
  if (!raw) return defaults;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return defaults; }
  if (!isRecord(value)) return defaults;
  const layout: KeyboardLayout = value.layout === "qwerty" ? "qwerty" : "azerty";
  const bindings = structuredClone(DEFAULT_BINDINGS[layout]);
  if (isRecord(value.bindings)) {
    for (const [action, codes] of Object.entries(value.bindings)) {
      if (ACTION_IDS.has(action) && Array.isArray(codes)) bindings[action as ViewerAction] = codes.filter((code): code is string => typeof code === "string" && isValidCode(code)).slice(0, 2);
    }
  }
  const number = (key: keyof typeof SETTING_LIMITS) => typeof value[key] === "number" && Number.isFinite(value[key]) ? clamp(value[key] as number, SETTING_LIMITS[key]) : defaults[key];
  const minSpeed = number("minSpeed");
  const maxSpeed = Math.max(minSpeed, number("maxSpeed"));
  const colors = { ...defaults.colors };
  if (isRecord(value.colors)) for (const [id, color] of Object.entries(value.colors)) if (id in colors && typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) colors[id] = color.toLowerCase();
  const oneOf = <T extends string>(candidate: unknown, options: readonly T[], fallback: T): T => options.includes(candidate as T) ? candidate as T : fallback;
  return {
    version: 1,
    layout,
    bindings,
    sensitivity: number("sensitivity"),
    invertY: value.invertY === true,
    fov: number("fov"),
    speed: Math.min(maxSpeed, Math.max(minSpeed, number("speed"))),
    minSpeed,
    maxSpeed,
    boostMultiplier: number("boostMultiplier"),
    acceleration: number("acceleration"),
    quality: oneOf(value.quality, ["auto", "low", "medium", "high", "ultra"] as const, defaults.quality),
    lighting: oneOf(value.lighting, ["ambient", "bright", "neutral", "untextured"] as const, defaults.lighting),
    cameraMode: oneOf(value.cameraMode, ["noclip", "walk"] as const, defaults.cameraMode),
    walkProfile: oneOf(value.walkProfile, Object.keys(WALK_PROFILE_LABELS) as WalkProfile[], defaults.walkProfile),
    collisions: value.collisions === true,
    seeThrough: value.seeThrough !== false,
    highlightStyle: oneOf(value.highlightStyle, ["markers", "aura"] as const, defaults.highlightStyle),
    auraIntensity: number("auraIntensity"),
    showFps: value.showFps === true,
    colors,
  };
}

/** Codes bound to more than one action, with the actions that use them. */
export function bindingConflicts(bindings: Bindings): Map<string, ViewerAction[]> {
  const usage = new Map<string, ViewerAction[]>();
  for (const action of ACTIONS) for (const code of bindings[action.id]) usage.set(code, [...(usage.get(code) ?? []), action.id]);
  return new Map([...usage].filter(([, actions]) => actions.length > 1));
}

/** Assigns a code to one slot of an action. A code already used elsewhere is kept: the conflict is reported, not hidden. */
export function assignBinding(bindings: Bindings, action: ViewerAction, slot: number, code: string | null): Bindings {
  const next = structuredClone(bindings);
  const codes = [...next[action]];
  if (code === null) codes.splice(slot, 1);
  else codes[Math.min(slot, codes.length)] = code;
  next[action] = [...new Set(codes)].slice(0, 2);
  return next;
}

/** Combinations the browser handles before the page (they cannot be prevented outside fullscreen keyboard lock). */
export function browserShortcutWarnings(bindings: Bindings, layout: KeyboardLayout): string[] {
  const warnings: string[] = [];
  const held = new Set([...bindings.forward, ...bindings.back, ...bindings.left, ...bindings.right, ...bindings.up, ...bindings.down, ...bindings.boost]);
  const ctrl = [...held].some((code) => code.startsWith("Control"));
  // Chrome / Firefox / Edge shortcuts follow the character of the key: W is KeyW on QWERTY and KeyZ on AZERTY.
  const closeKey = layout === "azerty" ? "KeyZ" : "KeyW";
  if (ctrl && held.has(closeKey)) warnings.push(`Ctrl + ${keyLabel(closeKey, layout)} ferme l'onglet du navigateur : choisissez une autre touche pour « Descendre » ou utilisez le plein écran.`);
  if (ctrl && held.has("KeyN")) warnings.push("Ctrl + N ouvre une nouvelle fenêtre du navigateur.");
  if (ctrl && held.has("KeyT")) warnings.push("Ctrl + T ouvre un nouvel onglet du navigateur.");
  return warnings;
}

const AZERTY_LABELS: Record<string, string> = {
  KeyQ: "A", KeyW: "Z", KeyA: "Q", KeyZ: "W", KeyM: ",", Semicolon: "M", Comma: ";", Period: ":", Slash: "!",
  Digit1: "&", Digit2: "é", Digit3: "\"", Digit4: "'", Digit5: "(", Digit6: "-", Digit7: "è", Digit8: "_", Digit9: "ç", Digit0: "à",
  Minus: ")", Equal: "=", BracketLeft: "^", BracketRight: "$", Quote: "ù", Backslash: "*", Backquote: "²", IntlBackslash: "<",
};

const SPECIAL_LABELS: Record<string, string> = {
  Space: "Espace", ControlLeft: "Ctrl gauche", ControlRight: "Ctrl droit", ShiftLeft: "Maj gauche", ShiftRight: "Maj droite",
  AltLeft: "Alt", AltRight: "Alt Gr", MetaLeft: "Windows", MetaRight: "Windows droite", Escape: "Échap", Tab: "Tab", Enter: "Entrée",
  Backspace: "Retour arrière", CapsLock: "Verr. maj", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  WheelUp: "Molette haut", WheelDown: "Molette bas", Mouse0: "Clic gauche", Mouse1: "Clic molette", Mouse2: "Clic droit",
  Mouse3: "Souris 4", Mouse4: "Souris 5", Delete: "Suppr", Insert: "Inser", Home: "Début", End: "Fin", PageUp: "Page préc.", PageDown: "Page suiv.",
};

/** Human label of a code. `layoutMap` (navigator.keyboard.getLayoutMap) wins when the browser provides it. */
export function keyLabel(code: string, layout: KeyboardLayout, layoutMap?: ReadonlyMap<string, string> | null): string {
  if (SPECIAL_LABELS[code]) return SPECIAL_LABELS[code];
  const fromBrowser = layoutMap?.get(code);
  if (fromBrowser) return fromBrowser.toUpperCase();
  if (layout === "azerty" && AZERTY_LABELS[code]) return AZERTY_LABELS[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad/.test(code)) return `Pavé ${code.slice(6)}`;
  return code;
}

/** Changes the keyboard layout: unchanged bindings follow the defaults of the new layout, custom ones are kept. */
export function switchLayout(settings: ViewerSettings, layout: KeyboardLayout): ViewerSettings {
  const previous = DEFAULT_BINDINGS[settings.layout];
  const bindings = structuredClone(settings.bindings);
  for (const action of ACTIONS) {
    if (JSON.stringify(bindings[action.id]) === JSON.stringify(previous[action.id])) bindings[action.id] = [...DEFAULT_BINDINGS[layout][action.id]];
  }
  return { ...settings, layout, bindings };
}

/** Speed after one wheel notch (geometric steps feel uniform from 0.5 to 60 m/s). */
export function stepSpeed(speed: number, direction: 1 | -1, settings: Pick<ViewerSettings, "minSpeed" | "maxSpeed">): number {
  const next = speed * (direction > 0 ? 1.2 : 1 / 1.2);
  return Math.round(Math.min(settings.maxSpeed, Math.max(settings.minSpeed, next)) * 100) / 100;
}

/**
 * Frame-rate independent smoothing of the velocity towards its target: the same distance is covered whatever the
 * frame rate (exponential approach with a rate in 1/s).
 */
export function approach(current: number, target: number, rate: number, deltaSeconds: number): number {
  return target + (current - target) * Math.exp(-rate * deltaSeconds);
}

export interface QualityProfile {
  pixelRatio: number;
  /** Size of the colour textures (normal / ORM maps always use the 512 px version). */
  textureSize: 512 | 1024;
  /** Normal and roughness / metalness / occlusion maps. */
  detailMaps: boolean;
  lodDistance: number;
  foliageDistance: number;
  foliageDensity: number;
  drawDistance: number;
  anisotropy: number;
}

export const QUALITY_PROFILES: Record<Exclude<QualityPreset, "auto">, QualityProfile> = {
  low: { pixelRatio: 0.75, textureSize: 512, detailMaps: false, lodDistance: 15, foliageDistance: 20, foliageDensity: 0.25, drawDistance: 120, anisotropy: 1 },
  medium: { pixelRatio: 1, textureSize: 512, detailMaps: true, lodDistance: 30, foliageDistance: 40, foliageDensity: 0.5, drawDistance: 200, anisotropy: 4 },
  high: { pixelRatio: 1.5, textureSize: 1024, detailMaps: true, lodDistance: 50, foliageDistance: 70, foliageDensity: 0.8, drawDistance: 400, anisotropy: 8 },
  ultra: { pixelRatio: 2, textureSize: 1024, detailMaps: true, lodDistance: 100, foliageDistance: 140, foliageDensity: 1, drawDistance: 1000, anisotropy: 16 },
};

export const QUALITY_LABELS: Record<QualityPreset, string> = { auto: "Auto", low: "Faible", medium: "Moyen", high: "Élevé", ultra: "Ultra" };
export const LIGHTING_LABELS: Record<LightingMode, string> = { ambient: "Ambiance", bright: "Lumineux", neutral: "Neutre", untextured: "Sans textures" };

/** Auto quality: one step down below 45 FPS, one step up above 58 FPS (measured over a few seconds). */
export function nextAutoQuality(current: Exclude<QualityPreset, "auto">, fps: number): Exclude<QualityPreset, "auto"> {
  const order = ["low", "medium", "high", "ultra"] as const;
  const index = order.indexOf(current);
  if (fps < 45 && index > 0) return order[index - 1]!;
  if (fps > 58 && index < order.length - 1) return order[index + 1]!;
  return current;
}
