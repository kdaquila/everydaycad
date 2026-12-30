import { ShapeUtils, Vector2, Vector3 } from "three";

import type { Edge, Face, Solid } from "@/server/shapes";

/* Cuts what is drawn of a part along a plane. The part itself, and its measurements, stay whole. */

/** Everything on the side that `out` points to goes. */
export interface Cut {
  at: Vector3;
  out: Vector3;
}

export interface Opened {
  solid: Solid;
  /** The lines around what the cut made. */
  outline: Float32Array[];
}

/** For parts that aren't cut. It is always the same one, so that they aren't drawn again. */
export const NO_OUTLINE: Float32Array[] = [];

/** The face that a cut made. The engine doesn't know it, so it has no name. */
const MADE = "";
export const isMadeByCut = ({ name }: Pick<Face, "name">) => name === MADE;

/** Closer to the plane than this, for how far from 0 the part reaches, is on it. */
const ON_PLANE = 1e-6;

const farthest = (positions: Float32Array) =>
  positions.reduce((most, value) => Math.max(most, Math.abs(value)), 0);

/** Which side of the plane every point is on. Those that are on it are at exactly 0. */
function heightsOf(positions: Float32Array | number[], { at, out }: Cut, far: number) {
  const heights = new Float64Array(positions.length / 3);
  const base = at.dot(out);
  for (let i = 0; i < heights.length; i++) {
    const [x, y, z] = [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
    const height = x * out.x + y * out.y + z * out.z - base;
    heights[i] = Math.abs(height) <= ON_PLANE * far ? 0 : height;
  }
  return heights;
}

/**
 * What is left of a part, or nothing if all of it goes. A part that isn't cut is given back as it is.
 *
 * What is left has a hole where it was cut. The edges around that are the ones along the plane that
 * have a triangle on one side only. So a face that was there already and lies along the plane isn't
 * covered, and what only starts at the plane goes completely.
 */
export function cutSolid(solid: Solid, cut: Cut): Opened | null {
  const far = farthest(solid.positions);
  const heights = heightsOf(solid.positions, cut, far);
  if (heights.every((height) => height <= 0)) return { solid, outline: NO_OUTLINE };
  if (heights.every((height) => height >= 0)) return null;

  const { positions, normals, uvs, turns } = solid;
  const added = {
    positions: new Array<number>(),
    normals: new Array<number>(),
    uvs: new Array<number>(),
    turns: new Array<number>(),
  };
  const triangles: number[] = [];
  const rim = new Rim();
  const keyOf = (corner: number) =>
    `${positions[corner * 3]} ${positions[corner * 3 + 1]} ${positions[corner * 3 + 2]}`;

  /** The point where the line between a corner that stays and one that goes meets the plane. */
  function crossing(low: number, high: number) {
    const part = heights[low]! / (heights[low]! - heights[high]!);
    for (let axis = 0; axis < 3; axis++) {
      const [a, b] = [low * 3 + axis, high * 3 + axis];
      added.positions.push(positions[a]! + (positions[b]! - positions[a]!) * part);
      added.normals.push(normals[a]! + (normals[b]! - normals[a]!) * part);
    }
    for (const [a, b] of [
      [low * 2, high * 2],
      [low * 2 + 1, high * 2 + 1],
    ] as const) {
      added.uvs.push(uvs[a]! + (uvs[b]! - uvs[a]!) * part);
      if (turns) added.turns.push(turns[a]! + (turns[b]! - turns[a]!) * part);
    }
    // The triangle on the other side of this line comes to the same words.
    return {
      index: positions.length / 3 + added.positions.length / 3 - 1,
      key: `${keyOf(low)} to ${keyOf(high)}`,
    };
  }

  /** Whether a triangle that lies along the plane has the part behind it. */
  function facesOut(a: number, b: number, c: number) {
    const [from, one, two] = [a, b, c].map((corner) =>
      new Vector3().fromArray(positions, corner * 3),
    );
    return one!.sub(from!).cross(two!.sub(from!)).dot(cut.out) > 0;
  }

  const faces = solid.faces.map((face): Face => {
    const start = triangles.length / 3;
    for (let i = face.start * 3; i < (face.start + face.triangles) * 3; i += 3) {
      const [a, b, c] = [solid.triangles[i]!, solid.triangles[i + 1]!, solid.triangles[i + 2]!];
      const [p, q, r] = [heights[a]!, heights[b]!, heights[c]!];
      if (p >= 0 && q >= 0 && r >= 0 && (p > 0 || q > 0 || r > 0 || !facesOut(a, b, c))) continue;
      if (p < 0 && q < 0 && r < 0) {
        triangles.push(a, b, c);
        continue;
      }
      // What is left of it, going round the same way: three or four corners.
      const left: { index: number; key?: string }[] = [];
      const corners = [a, b, c];
      corners.forEach((corner, at) => {
        const next = corners[(at + 1) % 3]!;
        const [here, there] = [heights[corner]!, heights[next]!];
        if (here <= 0) left.push({ index: corner, ...(here === 0 && { key: keyOf(corner) }) });
        if (here < 0 && there > 0) left.push(crossing(corner, next));
        if (here > 0 && there < 0) left.push(crossing(next, corner));
      });
      for (let at = 2; at < left.length; at++)
        triangles.push(left[0]!.index, left[at - 1]!.index, left[at]!.index);
      left.forEach(({ index, key }, at) => {
        const next = left[(at + 1) % left.length]!;
        if (key !== undefined && next.key !== undefined)
          rim.add({ key, index }, { key: next.key, index: next.index });
      });
    }
    return { ...face, start, triangles: triangles.length / 3 - start };
  });

  const points = joined(positions, added.positions);
  // A mesh with gaps has no inside, so there is nothing to fill.
  const loops = (solid.mesh?.closed === false ? [] : rim.loops()).map((loop) =>
    loop.map((at) => new Vector3().fromArray(points, at * 3)),
  );
  const made = fill(loops, cut.out);
  const first = points.length / 3;
  const madeFace: Face = {
    name: MADE,
    names: [],
    area: 0,
    beside: [],
    start: triangles.length / 3,
    triangles: made.triangles.length / 3,
  };
  for (const corner of made.triangles) triangles.push(first + corner);

  /** What lies along the plane stays if something beside it does. */
  const isHeld = (beside: number[]) => beside.some((face) => faces[face]!.triangles > 0);
  return {
    solid: {
      ...solid,
      ...(solid.mesh && {
        mesh: { ...solid.mesh, lines: cutLines(solid.mesh.lines, cut, far) },
      }),
      positions: joined(
        points,
        made.points.flatMap((point) => point.toArray()),
      ),
      normals: joined(
        joined(normals, added.normals),
        made.points.flatMap(() => cut.out.toArray()),
      ),
      // What the cut made has stripes, and lies flat at real size.
      uvs: joined(
        joined(uvs, added.uvs),
        made.points.flatMap((point) => [point.dot(made.x), -point.dot(made.y)]),
      ),
      ...(turns && {
        turns: joined(
          joined(turns, added.turns),
          made.points.flatMap(() => [0, 0]),
        ),
      }),
      triangles: new Uint32Array(triangles),
      faces: [...faces, madeFace],
      edges: solid.edges.flatMap((edge) => cutEdge(edge, cut, far, isHeld(edge.faces))),
      corners: solid.corners.filter((corner) => {
        const [height] = heightsOf(corner.at, cut, far);
        return height! < 0 || (height === 0 && isHeld(corner.faces));
      }),
    },
    outline: loops.map(
      (loop) => new Float32Array([...loop, loop[0]!].flatMap((point) => point.toArray())),
    ),
  };
}

function joined(first: Float32Array, more: number[]) {
  const all = new Float32Array(first.length + more.length);
  all.set(first);
  all.set(more, first.length);
  return all;
}

/** What stays of lines that are two points each. */
function cutLines(lines: Float32Array, cut: Cut, far: number) {
  const heights = heightsOf(lines, cut, far);
  const left: number[] = [];
  for (let i = 0; i < heights.length; i += 2) {
    const [low, high] = heights[i]! <= heights[i + 1]! ? [i, i + 1] : [i + 1, i];
    if (heights[low]! >= 0) continue;
    const part = heights[high]! > 0 ? heights[low]! / (heights[low]! - heights[high]!) : 1;
    for (let axis = 0; axis < 3; axis++) left.push(lines[low * 3 + axis]!);
    for (let axis = 0; axis < 3; axis++) {
      const from = lines[low * 3 + axis]!;
      left.push(from + (lines[high * 3 + axis]! - from) * part);
    }
  }
  return new Float32Array(left);
}

/** The pieces of an edge that stay. Each has the name of the whole edge. */
function cutEdge(edge: Edge, cut: Cut, far: number, isHeld: boolean): Edge[] {
  const { line } = edge;
  const heights = heightsOf(line, cut, far);
  if (heights.every((height) => height < 0)) return [edge];
  if (heights.every((height) => height === 0)) return isHeld ? [edge] : [];
  const pieces: number[][] = [];
  let piece: number[] = [];
  const point = (index: number) => [...line.subarray(index * 3, index * 3 + 3)];
  heights.forEach((height, index) => {
    if (index > 0) {
      const before = heights[index - 1]!;
      if ((before < 0 && height > 0) || (before > 0 && height < 0)) {
        const part = before / (before - height);
        const [a, b] = [point(index - 1), point(index)];
        piece.push(...a.map((value, axis) => value + (b[axis]! - value) * part));
      }
    }
    if (height <= 0) piece.push(...point(index));
    else {
      pieces.push(piece);
      piece = [];
    }
  });
  pieces.push(piece);
  return pieces
    .filter(({ length }) => length > 3)
    .map((each) => ({ ...edge, points: each.length / 3, line: new Float32Array(each) }));
}

interface End {
  /** The same for every triangle that has this point. */
  key: string;
  index: number;
}

/** Collects the edges of triangles along the plane, and finds the ones with nothing beside them. */
class Rim {
  private readonly edges = new Map<string, [End, End][]>();

  add(from: End, to: End) {
    if (from.key === to.key) return;
    const other = this.edges.get(`${to.key} | ${from.key}`);
    // The triangle on the other side goes along it the other way.
    if (other?.length) other.pop();
    else {
      const name = `${from.key} | ${to.key}`;
      const same = this.edges.get(name);
      if (same) same.push([from, to]);
      else this.edges.set(name, [[from, to]]);
    }
  }

  /** Closed rows of points. What the cut made is on their left, seen from where the rest was. */
  loops(): number[][] {
    const nexts = new Map<string, End[]>();
    const touching = new Set<string>();
    for (const [from, to] of [...this.edges.values()].flat()) {
      // The other way round, as this is for what fills the hole.
      const known = nexts.get(to.key);
      if (known) {
        known.push(from);
        touching.add(to.key);
      } else nexts.set(to.key, [from]);
    }
    const loops: number[][] = [];
    for (const [first] of nexts) {
      let row: End[] = [];
      let at = first;
      for (let next = nexts.get(at)?.pop(); next; next = nexts.get(at)?.pop()) {
        row.push(next);
        at = next.key;
        // Where two loops touch in a point, each is one of its own.
        if (!touching.has(at)) continue;
        const again = row.findIndex(({ key }, place) => key === at && place < row.length - 1);
        if (again >= 0) {
          loops.push(row.slice(again + 1).map(({ index }) => index));
          row = row.slice(0, again + 1);
        }
      }
      // If the triangles didn't quite meet, it is closed with a straight line.
      if (row.length > 2) loops.push(row.map(({ index }) => index));
    }
    return loops;
  }
}

/** Triangles for everything inside these loops. Those that go round the other way are holes. */
function fill(loops: Vector3[][], out: Vector3) {
  const points: Vector3[] = [];
  const triangles: number[] = [];
  const x = new Vector3(1, 0, 0);
  if (Math.abs(out.x) > 0.9) x.set(0, 1, 0);
  x.cross(out).normalize();
  const y = out.clone().cross(x);
  const rows = loops.map((loop) => {
    const flat = loop.map((point) => new Vector2(point.dot(x), point.dot(y)));
    return { loop, flat, area: ShapeUtils.area(flat) };
  });
  const outsides = rows
    .filter(({ area }) => area > 0)
    .toSorted((a, b) => a.area - b.area)
    .map((row) => ({ ...row, holes: [] as typeof rows }));
  for (const hole of rows.filter(({ area }) => area < 0)) {
    // The smallest one around it.
    const around = outsides.find(
      ({ flat, area }) => area > -hole.area && isAround(flat, hole.flat),
    );
    around?.holes.push(hole);
  }
  for (const { loop, flat, holes } of outsides) {
    const first = points.length;
    points.push(...loop, ...holes.flatMap((hole) => hole.loop));
    const all = [...flat, ...holes.flatMap((hole) => hole.flat)];
    const found = ShapeUtils.triangulateShape(
      flat,
      holes.map((hole) => hole.flat),
    );
    for (const [a, b, c] of found) {
      const isRound = ShapeUtils.isClockWise([all[a!]!, all[b!]!, all[c!]!]);
      const turned = isRound ? [a!, c!, b!] : [a!, b!, c!];
      triangles.push(...turned.map((corner) => first + corner));
    }
  }
  return { points, triangles, x, y };
}

/** Whether most of a hole's points are inside a loop. A few can be right on it. */
function isAround(loop: Vector2[], hole: Vector2[]) {
  return hole.filter((point) => isInside(loop, point)).length * 2 > hole.length;
}

function isInside(loop: Vector2[], { x, y }: Vector2) {
  let inside = false;
  loop.forEach((a, index) => {
    const b = loop[(index + 1) % loop.length]!;
    if (a.y > y !== b.y > y && x < a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)) inside = !inside;
  });
  return inside;
}
