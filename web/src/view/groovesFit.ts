import { Box3, Vector3 } from "three";

import type { Solid } from "@/server/shapes";

import type { RoundThread } from "./threadGrooves";

const boxes = new WeakMap<Solid, Box3[]>();

/** The box around each face. */
function boxesOf(solid: Solid) {
  const known = boxes.get(solid);
  if (known) return known;
  const point = new Vector3();
  const made = solid.faces.map(({ start, triangles }) => {
    const box = new Box3();
    for (let at = start * 3; at < (start + triangles) * 3; at++)
      box.expandByPoint(point.fromArray(solid.positions, solid.triangles[at]! * 3));
    return box;
  });
  boxes.set(solid, made);
  return made;
}

/** What of a flat shape is above a height, or below it if `side` is -1. */
function clipped(shape: Vector3[], height: number, side: 1 | -1) {
  return shape.flatMap((here, at) => {
    const next = shape[(at + 1) % shape.length]!;
    const [a, b] = [(here.z - height) * side, (next.z - height) * side];
    return [
      ...(a >= 0 ? [here] : []),
      ...(a * b < 0 ? [here.clone().lerp(next, a / (a - b))] : []),
    ];
  });
}

/** How far a flat shape is from the z axis, where it is nearest. */
function nearest(shape: Vector3[]) {
  let least = Infinity;
  let [left, right] = [false, false];
  shape.forEach((from, at) => {
    const to = shape[(at + 1) % shape.length]!;
    const [x, y] = [to.x - from.x, to.y - from.y];
    const size = x * x + y * y;
    const along = size ? Math.min(Math.max(-(from.x * x + from.y * y) / size, 0), 1) : 0;
    least = Math.min(least, Math.hypot(from.x + along * x, from.y + along * y));
    const turn = from.x * to.y - from.y * to.x;
    left ||= turn > 0;
    right ||= turn < 0;
  });
  return left && right ? least : 0;
}

/** Whether the part is thick enough behind a thread, or its grooves would come out on the other side of a wall. */
export function groovesFit(solid: Solid, thread: RoundThread, depth: number) {
  const { matrix, radius, length, pitch, isHole } = thread;
  const [inner, outer] = isHole ? [radius, radius + depth] : [radius - depth, radius];
  // What only touches an end of the thread is not behind it.
  const edge = Math.min(0.01 * pitch, length / 4);
  const toThread = matrix.clone().invert();
  const own = new Box3();
  return solid.faces.every((face, index) => {
    if (index === thread.face) return true;
    own.copy(boxesOf(solid)[index]!).applyMatrix4(toThread);
    const isAway =
      own.max.z <= edge ||
      own.min.z >= length - edge ||
      Math.max(own.min.x, -own.max.x, own.min.y, -own.max.y) >= outer;
    if (isAway) return true;
    for (let at = face.start * 3; at < (face.start + face.triangles) * 3; at += 3) {
      const corners = [0, 1, 2].map((corner) =>
        new Vector3()
          .fromArray(solid.positions, solid.triangles[at + corner]! * 3)
          .applyMatrix4(toThread),
      );
      const shape = clipped(clipped(corners, edge, 1), length - edge, -1);
      if (!shape.length) continue;
      const farthest = Math.max(...shape.map(({ x, y }) => Math.hypot(x, y)));
      if (farthest > inner && nearest(shape) < outer) return false;
    }
    return true;
  });
}
