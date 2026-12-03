/** Colour scales of the analysis overlays (values per navigation node → RGBA). */

export interface ScaleStop {
  value: number;
  color: [number, number, number];
  label: string;
}

/** Sequential scale (short = favourable to the killer… depends on the tool: stops carry their own labels). */
export function colorize(values: Float32Array, stops: readonly ScaleStop[], alpha = 200): Uint8Array {
  const colors = new Uint8Array(values.length * 4);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    if (Number.isNaN(value)) continue;
    let color = stops[stops.length - 1]!.color;
    if (value <= stops[0]!.value) color = stops[0]!.color;
    else {
      for (let stop = 1; stop < stops.length; stop += 1) {
        const upper = stops[stop]!;
        if (value <= upper.value) {
          const lower = stops[stop - 1]!;
          const t = (value - lower.value) / Math.max(1e-9, upper.value - lower.value);
          color = [lower.color[0] + (upper.color[0] - lower.color[0]) * t, lower.color[1] + (upper.color[1] - lower.color[1]) * t, lower.color[2] + (upper.color[2] - lower.color[2]) * t];
          break;
        }
      }
    }
    colors[index * 4] = color[0];
    colors[index * 4 + 1] = color[1];
    colors[index * 4 + 2] = color[2];
    colors[index * 4 + 3] = alpha;
  }
  return colors;
}

/** Categorical values (integers) → colours. */
export function categorical(values: Float32Array, palette: Record<number, [number, number, number, number]>): Uint8Array {
  const colors = new Uint8Array(values.length * 4);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    if (Number.isNaN(value)) continue;
    const color = palette[Math.round(value)];
    if (!color) continue;
    colors.set(color, index * 4);
  }
  return colors;
}

/** Keeps only the points that have a colour (alpha > 0): smaller GPU buffers. */
export function compactField(positions: Float32Array, colors: Uint8Array): { positions: Float32Array; colors: Uint8Array } {
  let count = 0;
  for (let index = 3; index < colors.length; index += 4) if (colors[index]! > 0) count += 1;
  const outPositions = new Float32Array(count * 3);
  const outColors = new Uint8Array(count * 4);
  let cursor = 0;
  for (let node = 0; node < colors.length / 4; node += 1) {
    if (!colors[node * 4 + 3]) continue;
    outPositions.set(positions.subarray(node * 3, node * 3 + 3), cursor * 3);
    outColors.set(colors.subarray(node * 4, node * 4 + 4), cursor * 4);
    cursor += 1;
  }
  return { positions: outPositions, colors: outColors };
}

export const RANGE_STOPS: ScaleStop[] = [
  { value: 0, color: [80, 220, 255], label: "centre" },
  { value: 1, color: [140, 90, 255], label: "limite" },
];

export const formatMetres = (cm: number) => `${(cm / 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m`;
export const formatSeconds = (seconds: number | null) => (seconds === null || !Number.isFinite(seconds) ? "—" : `${seconds.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s`);
