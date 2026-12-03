/**
 * Measured statistics and vertical levels of one generated map variant. Inputs are in exporter units
 * (centimetres, Z up); every output distance is in metres. Nothing is estimated: a value that cannot be
 * computed from the data is null.
 */

const CM = 0.01;

/** Tile footprint in cells from the tile blueprint name ("BP_TL_St_32x32_CoalTower" → 2×2 with 16 m cells). */
export function tileFootprint(blueprint, cellSizeM) {
  const size = /_(\d+)x(\d+)/.exec(blueprint);
  if (!size) return [1, 1];
  return [Math.max(1, Math.round(Number(size[1]) / cellSizeM)), Math.max(1, Math.round(Number(size[2]) / cellSizeM))];
}

/**
 * Cell size (cm): the smallest tile size declared in the tile blueprint names ("BP_TL_Bd_16x16_…" → 16 m).
 * Tiles without a size in their name (escape tiles…) occupy one cell. Without any size, the smallest spacing
 * between tile origins is used.
 */
export function cellSizeCm(tiles) {
  const sizes = tiles.map((tile) => Number(/_(\d+)x\d+/.exec(tile.blueprint)?.[1])).filter((value) => Number.isFinite(value) && value > 0);
  if (sizes.length) return Math.min(...sizes) * 100;
  let best = Infinity;
  for (const axis of [12, 13]) {
    const values = [...new Set(tiles.map((tile) => Math.round(tile.matrix[axis])))].sort((a, b) => a - b);
    for (let index = 1; index < values.length; index += 1) best = Math.min(best, values[index] - values[index - 1]);
  }
  return Number.isFinite(best) ? best : null;
}

/**
 * Occupancy grid of the tile cells. Single-cell tiles are centred on their cell; multi-cell tiles are centred
 * on their footprint, so their covered cells are found from the tile centre.
 */
export function occupiedCells(tiles) {
  const cell = cellSizeCm(tiles);
  if (!cell) return { cell: null, cells: new Set() };
  const reference = tiles.find((tile) => tileFootprint(tile.blueprint, cell * CM).every((value) => value === 1)) ?? tiles[0];
  // Grid origin: X grows with the column index, Y decreases with the row index (as written by the exporter).
  const originX = reference.matrix[12] - reference.x * cell;
  const originY = reference.matrix[13] + reference.y * cell;
  const cells = new Set();
  for (const tile of tiles) {
    const [width, height] = tileFootprint(tile.blueprint, cell * CM);
    const left = Math.round((tile.matrix[12] - originX) / cell - (width - 1) / 2);
    const top = Math.round((originY - tile.matrix[13]) / cell - (height - 1) / 2);
    for (let dx = 0; dx < width; dx += 1) for (let dy = 0; dy < height; dy += 1) cells.add(`${left + dx},${top + dy}`);
  }
  return { cell, cells, originX, originY };
}

/** Perimeter (number of exposed cell edges × cell size) and area of the occupied cells. */
export function gridShape(tiles) {
  const { cell, cells, originX, originY } = occupiedCells(tiles);
  if (!cell) return null;
  let edges = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const key of cells) {
    const [x, y] = key.split(",").map(Number);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (!cells.has(`${x + dx},${y + dy}`)) edges += 1;
  }
  const size = cell * CM;
  return {
    cellSize: size,
    columns: maxX - minX + 1,
    rows: maxY - minY + 1,
    width: (maxX - minX + 1) * size,
    depth: (maxY - minY + 1) * size,
    area: cells.size * size * size,
    perimeter: edges * size,
    // World-space rectangle of the grid (cm) for the 2D view and the scale bar.
    bounds: { minX: originX + (minX - 0.5) * cell, maxX: originX + (maxX + 0.5) * cell, minY: originY - (maxY + 0.5) * cell, maxY: originY - (minY - 0.5) * cell },
  };
}

const distance2d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * CM;
const round = (value, digits = 1) => (value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 10 ** digits) / 10 ** digits);

/** Pairwise and nearest-neighbour distances of a set of positions (metres, horizontal plane). */
export function distanceStats(positions) {
  if (positions.length < 2) return null;
  const pairs = [];
  const nearest = positions.map(() => Infinity);
  for (let i = 0; i < positions.length; i += 1) {
    for (let j = i + 1; j < positions.length; j += 1) {
      const value = distance2d(positions[i], positions[j]);
      pairs.push(value);
      nearest[i] = Math.min(nearest[i], value);
      nearest[j] = Math.min(nearest[j], value);
    }
  }
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    pairs: pairs.length,
    meanPairwise: round(mean(pairs)),
    minPairwise: round(Math.min(...pairs)),
    maxPairwise: round(Math.max(...pairs)),
    meanNearest: round(mean(nearest)),
  };
}

function nearestDistance(from, targets) {
  if (!from || !targets.length) return null;
  return round(Math.min(...targets.map((target) => distance2d(from, target))));
}

/**
 * Vertical levels from the data of this map:
 *  - the basement level = objects inside the basement actor's vertical range (if a basement exists);
 *  - other levels = clusters of interactive object heights separated by more than `gapCm`.
 * The thresholds come from each variant: no universal height is assumed.
 */
export function detectLevels(objects, { gapCm = 220, basementRange = null } = {}) {
  const levels = [];
  const above = [];
  for (const object of objects) {
    const z = object.position[2];
    if (object.category === "basement") continue;
    if (basementRange && z >= basementRange[0] - 50 && z <= basementRange[1] + 50) continue;
    above.push(z);
  }
  above.sort((a, b) => a - b);
  const clusters = [];
  for (const z of above) {
    const last = clusters.at(-1);
    if (last && z - last.max <= gapCm) { last.max = z; last.values.push(z); } else clusters.push({ min: z, max: z, values: [z] });
  }
  // Tiny clusters (one or two objects on a raised or sunken spot) join the neighbouring level.
  const merged = [];
  let pending = null;
  for (const cluster of clusters) {
    if (pending) { cluster.min = pending.min; cluster.values.unshift(...pending.values); pending = null; }
    if (cluster.values.length >= 3) merged.push(cluster);
    else if (merged.length) { merged.at(-1).max = cluster.max; merged.at(-1).values.push(...cluster.values); }
    else pending = cluster;
  }
  if (pending) merged.push(pending);
  if (basementRange) levels.push({ id: "basement", label: "Sous-sol", minZ: basementRange[0] - 100, maxZ: basementRange[1] + 20 });
  const names = ["Rez-de-chaussée", "Premier étage", "Deuxième étage", "Troisième étage"];
  merged.forEach((cluster, index) => {
    const next = merged[index + 1];
    levels.push({
      id: index === 0 ? "ground" : `floor-${index}`,
      label: names[index] ?? `Étage ${index}`,
      minZ: index === 0 ? (basementRange ? basementRange[1] + 20 : -Infinity) : (merged[index - 1].max + cluster.min) / 2,
      maxZ: next ? (cluster.max + next.min) / 2 : Infinity,
    });
  });
  return levels.map((level) => ({ ...level, minZ: Number.isFinite(level.minZ) ? Math.round(level.minZ) : null, maxZ: Number.isFinite(level.maxZ) ? Math.round(level.maxZ) : null }));
}

export function levelOf(z, levels) {
  for (const level of levels) if ((level.minZ === null || z >= level.minZ) && (level.maxZ === null || z < level.maxZ)) return level.id;
  return levels.at(-1)?.id ?? null;
}

/** Full statistics block of a variant. */
export function variantStats({ tiles, objects, levels }) {
  const byCategory = (category) => objects.filter((object) => object.category === category);
  const counts = {};
  for (const object of objects) counts[object.category] = (counts[object.category] ?? 0) + 1;
  const generators = byCategory("generator").map((object) => object.position);
  const shape = gridShape(tiles);
  const center = shape ? [(shape.bounds.minX + shape.bounds.maxX) / 2, (shape.bounds.minY + shape.bounds.maxY) / 2] : null;
  const hatch = byCategory("hatch")[0]?.position ?? null;
  const basement = byCategory("basement")[0]?.position ?? null;
  const exits = byCategory("exitGate").map((object) => object.position);
  return {
    counts,
    grid: shape && { columns: shape.columns, rows: shape.rows, cellSize: shape.cellSize, tiles: tiles.length },
    dimensions: shape && { width: round(shape.width), depth: round(shape.depth), area: round(shape.area, 0), perimeter: round(shape.perimeter) },
    generators: {
      ...distanceStats(generators),
      meanDistanceToCenter: center && generators.length ? round(generators.reduce((sum, position) => sum + distance2d(position, center), 0) / generators.length) : null,
    },
    distances: {
      hatchToNearestGenerator: nearestDistance(hatch, generators),
      basementToNearestGenerator: nearestDistance(basement, generators),
      betweenExitGates: exits.length === 2 ? round(distance2d(exits[0], exits[1])) : null,
      pallets: distanceStats(byCategory("pallet").map((object) => object.position)),
    },
    levels: levels.map((level) => ({ id: level.id, label: level.label, objects: objects.filter((object) => object.level === level.id).length })),
  };
}
