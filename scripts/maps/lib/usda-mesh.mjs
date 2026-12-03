/**
 * Readers for the per-asset USDA files written by CUE4Parse (static meshes, skeletal meshes in bind pose,
 * UsdPreviewSurface materials). Values are kept in the exporter's units (centimetres, Z up).
 */
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Parses the numbers of a USDA array literal ("[(1, 2, 3), ...]" or "[1, 2, 3]") into a Float64 list. */
export function parseNumberArray(text) {
  const values = [];
  let start = -1;
  for (let index = 0; index <= text.length; index += 1) {
    const code = index < text.length ? text.charCodeAt(index) : 32;
    const numeric = (code >= 48 && code <= 57) || code === 45 || code === 46 || code === 101 || code === 69 || code === 43;
    if (numeric) {
      if (start < 0) start = index;
    } else if (start >= 0) {
      values.push(Number(text.slice(start, index)));
      start = -1;
    }
  }
  return values;
}

function attributeArray(source, pattern) {
  const match = pattern.exec(source);
  if (!match) return null;
  const open = source.indexOf("[", match.index + match[0].length - 1);
  const close = source.indexOf("]", open);
  return parseNumberArray(source.slice(open + 1, close));
}

/**
 * @returns {Promise<{ positions: Float32Array, normals: Float32Array|null, uvs: Float32Array|null,
 *   sections: { name: string, material: string|null, indices: Uint32Array }[], triangles: number }>}
 */
export async function readUsdaMesh(file) {
  const source = await readFile(file, "utf8");
  const meshStart = source.search(/def Mesh "[^"]+"/);
  if (meshStart < 0) throw new Error(`No Mesh prim in ${file}`);
  const mesh = source.slice(meshStart);
  const points = attributeArray(mesh, /point3f\[\] points = /);
  const counts = attributeArray(mesh, /int\[\] faceVertexCounts = /);
  const faceIndices = attributeArray(mesh, /int\[\] faceVertexIndices = /);
  if (!points || !counts || !faceIndices) throw new Error(`Incomplete mesh in ${file}`);
  const normals = attributeArray(mesh, /normal3f\[\] normals = /);
  const uvs = attributeArray(mesh, /texCoord2f\[\] primvars:st = /);
  const vertexCount = points.length / 3;
  if (normals && normals.length !== points.length) throw new Error(`Unsupported normal interpolation in ${file}`);
  if (uvs && uvs.length / 2 !== vertexCount) throw new Error(`Unsupported UV interpolation in ${file}`);

  // Triangulate (the exporter writes triangles, but fans keep any polygon valid).
  const faceStarts = new Uint32Array(counts.length);
  const triangleIndices = [];
  const faceTriangles = [];
  for (let face = 0, cursor = 0; face < counts.length; face += 1) {
    faceStarts[face] = cursor;
    const list = [];
    for (let corner = 1; corner < counts[face] - 1; corner += 1) {
      list.push(triangleIndices.length / 3);
      triangleIndices.push(faceIndices[cursor], faceIndices[cursor + corner], faceIndices[cursor + corner + 1]);
    }
    faceTriangles.push(list);
    cursor += counts[face];
  }

  const materials = materialReferences(source, dirname(file));
  const sections = [];
  const subsetPattern = /def GeomSubset "([^"]+)"[\s\S]*?int\[\] indices = \[([^\]]*)\][\s\S]*?(?:rel material:binding = <([^>]+)>)?\s*\n\s*\}/g;
  for (const subset of mesh.matchAll(subsetPattern)) {
    const faces = parseNumberArray(subset[2]);
    const indices = [];
    for (const face of faces) for (const triangle of faceTriangles[face] ?? []) indices.push(triangleIndices[triangle * 3], triangleIndices[triangle * 3 + 1], triangleIndices[triangle * 3 + 2]);
    const binding = subset[3] ?? null;
    sections.push({ name: subset[1], material: binding ? materials.get(binding.split("/").pop()) ?? null : null, indices: Uint32Array.from(indices) });
  }
  if (!sections.length) sections.push({ name: "Section_0", material: [...materials.values()][0] ?? null, indices: Uint32Array.from(triangleIndices) });

  // The exporter stores V flipped relative to glTF/WebGL conventions.
  const uvArray = uvs ? Float32Array.from(uvs, (value, index) => (index % 2 ? 1 - value : value)) : null;
  return { positions: Float32Array.from(points), normals: normals ? Float32Array.from(normals) : null, uvs: uvArray, sections, triangles: triangleIndices.length / 3 };
}

/** Material prims declared in the asset ("Materials" scope) → absolute material file paths. */
function materialReferences(source, base) {
  const materials = new Map();
  for (const match of source.matchAll(/def Material "([^"]+)" \(\s*prepend references = @([^@]+)@/g)) materials.set(match[1], resolve(base, match[2]));
  return materials;
}

/**
 * @returns {Promise<{ name: string, baseColor: string|null, normal: string|null, orm: string|null, emissive: string|null,
 *   opacity: { texture: string|null, channel: string } | null, alphaTest: number|null, color: number[], emissiveColor: number[] }>}
 */
export async function readUsdaMaterial(file) {
  const source = await readFile(file, "utf8");
  const base = dirname(file);
  const name = /def Material "([^"]+)"/.exec(source)?.[1] ?? file;
  const textures = {};
  for (const shader of source.matchAll(/def Shader "([^"]+)"\s*\{([\s\S]*?)\n\s{4}\}/g)) {
    const asset = /asset inputs:file = @([^@]+)@/.exec(shader[2]);
    if (asset) textures[shader[1]] = resolve(base, asset[1]);
  }
  const surface = /def Shader "PBRShader"\s*\{([\s\S]*?)\n\s{4}\}/.exec(source)?.[1] ?? "";
  const opacityLink = /inputs:opacity\.connect = <[^>]*\/([^/>]+)\.outputs:([rgba])>/.exec(surface);
  const threshold = /inputs:opacityThreshold = ([\d.eE+-]+)/.exec(surface);
  const color = /color3f inputs:diffuseColor = \(([^)]*)\)/.exec(surface);
  const emissiveColor = /color3f inputs:emissiveColor = \(([^)]*)\)/.exec(surface);
  const emissiveLink = /inputs:emissiveColor\.connect = <[^>]*\/([^/>]+)\.outputs/.exec(surface);
  return {
    name,
    baseColor: textures.Diffuse ?? null,
    normal: textures.Normal ?? null,
    orm: textures.ORM ?? null,
    emissive: emissiveLink ? textures[emissiveLink[1]] ?? null : null,
    opacity: opacityLink ? { texture: textures[opacityLink[1]] ?? null, channel: opacityLink[2] } : null,
    alphaTest: threshold ? Number(threshold[1]) : null,
    color: color ? parseNumberArray(color[1]) : [1, 1, 1],
    emissiveColor: emissiveColor ? parseNumberArray(emissiveColor[1]) : [0, 0, 0],
  };
}
