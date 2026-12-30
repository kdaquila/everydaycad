import type { Face, Solid } from "@/server/shapes";

/** More turns than this on one face are too close together to tell apart. */
const MOST_TURNS = 500;

/**
 * The crests of a thread, as lines of two points each. They are where the engine's numbers for the
 * pattern are whole, so they show the real pitch, and which way it winds. There are none if the
 * turns are so fine that they would only fill the face, as drawing them all could take forever.
 */
export function crestsOf(solid: Solid, step: string) {
  const { turns, positions, triangles } = solid;
  const lines: number[] = [];
  if (!turns) return new Float32Array();
  for (const face of solid.faces) {
    if (!face.threads?.includes(step)) continue;
    if (turnsOn(solid, face) > MOST_TURNS) continue;
    for (let at = face.start * 3; at < (face.start + face.triangles) * 3; at += 3) {
      const corners = [triangles[at]!, triangles[at + 1]!, triangles[at + 2]!];
      const heights = corners.map((corner) => turns[corner * 2]!);
      const [low, high] = [Math.min(...heights), Math.max(...heights)];
      if (low < 1) continue; // No thread there.
      for (let turn = Math.ceil(low); turn < high; turn++) {
        const found = corners.flatMap((from, place) => {
          const next = (place + 1) % 3;
          const [a, b] = [heights[place]!, heights[next]!];
          if (a < turn === b < turn) return [];
          const [to, share] = [corners[next]!, (turn - a) / (b - a)];
          return [0, 1, 2].map((axis) => {
            const start = positions[from * 3 + axis]!;
            return start + (positions[to * 3 + axis]! - start) * share;
          });
        });
        if (found.length === 6) for (const value of found) lines.push(value);
      }
    }
  }
  return new Float32Array(lines);
}

/** How many turns there are from the lowest to the highest point of a face. */
function turnsOn({ turns, triangles }: Solid, { start, triangles: count }: Face) {
  let [low, high] = [Infinity, 0];
  for (let at = start * 3; at < (start + count) * 3; at++) {
    const turn = turns?.[triangles[at]! * 2] ?? 0;
    if (turn < 1) continue; // No thread there.
    low = Math.min(low, turn);
    high = Math.max(high, turn);
  }
  return high - low;
}
