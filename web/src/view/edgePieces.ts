import { Box3, Vector3 } from "three";

import type { Solid } from "@/server/shapes";

const LONGEST_PIECE = 1 / 100; // of the part's size

/**
 * These lines along a part as separate pieces, which can all be drawn in one go. Long ones are cut
 * up, as rounding would put a line behind its faces when an end is far behind the camera.
 */
export function edgePieces({ positions, mesh }: Solid, lines: Float32Array[]) {
  const { min, max } = new Box3().setFromArray(positions);
  const longest = min.distanceTo(max) * LONGEST_PIECE;
  const pieces: number[] = [];
  const [from, to, at] = [new Vector3(), new Vector3(), new Vector3()];
  /** `step` is 6 for lines of two points each, that don't go on from one to the next. */
  const add = (line: Float32Array, step = 3) => {
    for (let i = 3; i < line.length; i += step) {
      from.fromArray(line, i - 3);
      to.fromArray(line, i);
      const count = Math.ceil(from.distanceTo(to) / longest) || 1;
      for (let piece = 0; piece < count; piece++) {
        pieces.push(...at.lerpVectors(from, to, piece / count));
        pieces.push(...at.lerpVectors(from, to, (piece + 1) / count));
      }
    }
  };
  lines.forEach((line) => add(line));
  if (mesh) add(mesh.lines, 6);
  return new Float32Array(pieces);
}
