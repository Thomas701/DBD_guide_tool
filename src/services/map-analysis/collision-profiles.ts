/**
 * Collision profiles and channels of the game, read from Engine/Config/BaseEngine.ini and
 * DeadByDaylight/Config/DefaultEngine.ini ([/Script/Engine.CollisionProfile]).
 *
 * Unreal rules reproduced here:
 * - a profile's response to a channel is its CustomResponses entry (Response omitted = Block), otherwise the
 *   channel's default response (engine channels: Block; custom channels: DefaultResponse of DefaultChannelResponses);
 * - a component using a named profile takes the profile's enabled state, object type and responses; with the
 *   "Custom" profile it keeps its own (BodyInstance fields), on top of the channel defaults;
 * - a moving capsule is blocked by a component when the component's response to the capsule's object type is
 *   Block, the capsule's response to the component's object type is Block, and both have queries enabled
 *   (character movement uses sweeps, which are queries).
 */

export type CollisionResponse = "Block" | "Overlap" | "Ignore";
export type CollisionEnabled = "NoCollision" | "QueryOnly" | "PhysicsOnly" | "QueryAndPhysics" | "ProbeOnly" | "QueryAndProbe";

export interface CollisionChannel {
  /** ECC_* identifier (ECC_Pawn, ECC_GameTraceChannel3…). */
  id: string;
  /** Display name used in profiles ("Pawn", "Slasher"…). */
  name: string;
  defaultResponse: CollisionResponse;
  traceType: boolean;
}

export interface CollisionProfile {
  name: string;
  enabled: CollisionEnabled;
  objectType: string;
  responses: Record<string, CollisionResponse>;
  help: string | null;
}

export interface CollisionConfig {
  channels: CollisionChannel[];
  profiles: Map<string, CollisionProfile>;
  redirects: Map<string, string>;
}

/** Collision settings of a component, as written by `dbd-extractor export-collision`. */
export interface ComponentCollisionSettings {
  profile: string | null;
  origin?: string;
  enabled?: string;
  objectType?: string;
  responses?: Record<string, string>;
}

export interface ResolvedCollision {
  enabled: CollisionEnabled;
  objectType: string;
  response(channel: string): CollisionResponse;
}

const ENGINE_CHANNELS: CollisionChannel[] = [
  { id: "ECC_WorldStatic", name: "WorldStatic", defaultResponse: "Block", traceType: false },
  { id: "ECC_WorldDynamic", name: "WorldDynamic", defaultResponse: "Block", traceType: false },
  { id: "ECC_Pawn", name: "Pawn", defaultResponse: "Block", traceType: false },
  { id: "ECC_Visibility", name: "Visibility", defaultResponse: "Block", traceType: true },
  { id: "ECC_Camera", name: "Camera", defaultResponse: "Block", traceType: true },
  { id: "ECC_PhysicsBody", name: "PhysicsBody", defaultResponse: "Block", traceType: false },
  { id: "ECC_Vehicle", name: "Vehicle", defaultResponse: "Block", traceType: false },
  { id: "ECC_Destructible", name: "Destructible", defaultResponse: "Block", traceType: false },
];

/** Parses an Unreal config struct literal: (Key=Value,Key=(…),…) → object; nested lists → arrays. */
export function parseUnrealStruct(text: string): unknown {
  let index = 0;
  const skipSpaces = () => { while (index < text.length && /\s/.test(text[index]!)) index += 1; };
  const readValue = (): unknown => {
    skipSpaces();
    if (text[index] === "(") {
      index += 1;
      const entries: [string | null, unknown][] = [];
      skipSpaces();
      while (index < text.length && text[index] !== ")") {
        // key=value, or a bare value inside a list "((…),(…))"
        skipSpaces();
        let key: string | null = null;
        const start = index;
        if (text[index] !== "(" && text[index] !== "\"") {
          while (index < text.length && !"=,)".includes(text[index]!)) index += 1;
          if (text[index] === "=") { key = text.slice(start, index).trim(); index += 1; }
          else { index = start; }
        }
        const value = text[index] === "," || text[index] === ")" ? "" : readValue();
        entries.push([key, value]);
        skipSpaces();
        if (text[index] === ",") index += 1;
        skipSpaces();
      }
      index += 1;
      if (entries.every(([key]) => key === null)) return entries.map(([, value]) => value);
      return Object.fromEntries(entries.map(([key, value], position) => [key ?? String(position), value]));
    }
    if (text[index] === "\"") {
      index += 1;
      let value = "";
      while (index < text.length && text[index] !== "\"") {
        if (text[index] === "\\" && index + 1 < text.length) { value += text[index + 1]; index += 2; continue; }
        value += text[index];
        index += 1;
      }
      index += 1;
      return value;
    }
    const start = index;
    while (index < text.length && !",)".includes(text[index]!)) index += 1;
    return text.slice(start, index).trim();
  };
  return readValue();
}

function response(value: unknown): CollisionResponse {
  const text = String(value ?? "");
  if (/Ignore/.test(text)) return "Ignore";
  if (/Overlap/.test(text)) return "Overlap";
  return "Block";
}

function enabledValue(value: unknown): CollisionEnabled {
  const text = String(value ?? "").replace(/^ECollisionEnabled::/, "");
  const known: CollisionEnabled[] = ["NoCollision", "QueryOnly", "PhysicsOnly", "QueryAndPhysics", "ProbeOnly", "QueryAndProbe"];
  return known.find((item) => item === text) ?? "QueryAndPhysics";
}

/**
 * Reads the collision section of the given ini files, in order (BaseEngine.ini first, then DefaultEngine.ini).
 * Array operators: "+" adds (replacing a profile of the same name), "-" removes, "!" clears.
 */
export function parseCollisionConfig(iniTexts: readonly string[]): CollisionConfig {
  const customChannels = new Map<string, CollisionChannel>();
  const profiles = new Map<string, CollisionProfile>();
  const redirects = new Map<string, string>();
  for (const text of iniTexts) {
    let inSection = false;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("[")) { inSection = /^\[\/Script\/Engine\.CollisionProfile\]$/.test(line); continue; }
      if (!inSection || !line) continue;
      const match = /^([+\-!.]?)(\w+)=(.*)$/.exec(line);
      if (!match) continue;
      const [, operator, key, body] = match as unknown as [string, string, string, string];
      if (operator === "!") {
        if (key === "Profiles") profiles.clear();
        continue;
      }
      const value = parseUnrealStruct(body) as Record<string, unknown>;
      if (key === "Profiles") {
        const name = String(value.Name ?? "");
        if (!name) continue;
        if (operator === "-") { profiles.delete(name); continue; }
        const responses: Record<string, CollisionResponse> = {};
        const custom = value.CustomResponses;
        for (const entry of Array.isArray(custom) ? custom : []) {
          const item = entry as Record<string, unknown>;
          if (item.Channel) responses[String(item.Channel)] = response(item.Response);
        }
        profiles.set(name, { name, enabled: enabledValue(value.CollisionEnabled), objectType: String(value.ObjectTypeName ?? "WorldStatic") || "WorldStatic", responses, help: value.HelpMessage ? String(value.HelpMessage) : null });
      } else if (key === "DefaultChannelResponses" && operator !== "-") {
        const id = String(value.Channel ?? "");
        const name = String(value.Name ?? id);
        customChannels.set(id, { id, name, defaultResponse: response(value.DefaultResponse), traceType: /true/i.test(String(value.bTraceType ?? "")) });
      } else if (key === "ProfileRedirects" && operator !== "-") {
        redirects.set(String(value.OldName ?? ""), String(value.NewName ?? ""));
      }
    }
  }
  return { channels: [...ENGINE_CHANNELS, ...customChannels.values()], profiles, redirects };
}

/** Channel display name of an ECC_* identifier ("ECollisionChannel::ECC_GameTraceChannel3" → "Slasher"). */
export function channelName(config: CollisionConfig, value: string): string {
  const id = value.replace(/^ECollisionChannel::/, "");
  return config.channels.find((channel) => channel.id === id)?.name ?? id.replace(/^ECC_/, "");
}

function channelDefault(config: CollisionConfig, name: string): CollisionResponse {
  return config.channels.find((channel) => channel.name === name)?.defaultResponse ?? "Block";
}

export function findProfile(config: CollisionConfig, name: string): CollisionProfile | undefined {
  return config.profiles.get(name) ?? config.profiles.get(config.redirects.get(name) ?? "");
}

/** Effective collision of a component, or null when its profile is unknown. */
export function resolveCollision(config: CollisionConfig, settings: ComponentCollisionSettings): ResolvedCollision | null {
  if (!settings.profile) return null;
  if (settings.profile === "Custom") {
    const own: Record<string, CollisionResponse> = {};
    for (const [channel, value] of Object.entries(settings.responses ?? {})) own[channel] = response(value);
    return {
      enabled: enabledValue(settings.enabled ?? "QueryAndPhysics"),
      objectType: settings.objectType ? channelName(config, settings.objectType) : "WorldStatic",
      response: (channel) => own[channel] ?? channelDefault(config, channel),
    };
  }
  const profile = findProfile(config, settings.profile);
  if (!profile) return null;
  return {
    enabled: profile.enabled,
    objectType: profile.objectType,
    response: (channel) => profile.responses[channel] ?? channelDefault(config, channel),
  };
}

export function hasQueries(enabled: CollisionEnabled): boolean {
  return enabled === "QueryOnly" || enabled === "QueryAndPhysics" || enabled === "QueryAndProbe";
}

/** True when `component` blocks the capsule using profile `pawnProfile` (e.g. SurvivorPawn, KillerPawn). */
export function blocksPawn(config: CollisionConfig, component: ResolvedCollision, pawnProfile: string): boolean {
  const pawn = resolveCollision(config, { profile: pawnProfile });
  if (!pawn) throw new Error(`Profil de collision inconnu : ${pawnProfile}`);
  if (!hasQueries(component.enabled) || !hasQueries(pawn.enabled)) return false;
  return component.response(pawn.objectType) === "Block" && pawn.response(component.objectType) === "Block";
}

/**
 * True when the component's surface can be stood on: Dead by Daylight's custom trace channel "Walkable" is
 * blocked by Ground / BlockAll / WalkableStructure and ignored by Structure ("non walkable structure").
 * Inferred from the profiles and their descriptions; the slope limit is checked separately.
 */
export function isWalkableSurface(config: CollisionConfig, component: ResolvedCollision): boolean {
  if (!config.channels.some((channel) => channel.name === "Walkable")) return true;
  return component.response("Walkable") === "Block";
}

/** True when a trace on `channel` (e.g. Visibility) is stopped by the component. */
export function blocksTrace(component: ResolvedCollision, channel: string): boolean {
  return hasQueries(component.enabled) && component.response(channel) === "Block";
}
