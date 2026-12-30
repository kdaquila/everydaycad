import type { Solid } from "@/server/shapes";

/**
 * The crests of a thread, as lines of two points each. They are where the engine's numbers for the
 * pattern are whole, so they show the real pitch, and which way it winds.
 */
export function crestsOf(solid: Solid, step: string) {
  const { turns, positions, triangles } = solid;
  const lines: number[] = [];
  if (!turns) return new Float32Array();
  for (const face of solid.faces) {
    if (!face.threads?.includes(step)) continue;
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
