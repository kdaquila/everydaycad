import type { Sketch } from "@/format";
import { straightAt } from "@/plane/bases";
import { placeOf } from "@/sketch/built";

/** What the engine takes to be in a plane is closer. This only has to be good enough to look. */
const CLOSE = 1e-3;

/** Whether something straight lies in the plane of a sketch, as far as the view knows. */
export function liesIn(sketch: Sketch | undefined, on: string) {
  const plane = sketch && placeOf(sketch)?.plane;
  const line = straightAt(on);
  if (!plane || !line) return true;
  const off = line.at.clone().sub(plane.at).dot(plane.out);
  return Math.abs(line.way.dot(plane.out)) < CLOSE && Math.abs(off) < CLOSE;
}
