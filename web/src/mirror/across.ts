import { Quaternion, Vector3 } from "three";

import type { PartPlace } from "@/format";
import { places, savedPlaces } from "@/model/open";
import { andThen, placingOf, pointIn, undone, wayIn, writtenOf } from "@/move/placing";
import { madePlanes, placedPlane } from "@/plane/bases";
import { ORIGIN_PLANES, type Plane, planeOf } from "@/sketch/plane";

import { faceCalled, solidsBefore } from "./look";

/* Where a mirror image of a part goes. `Part.mirrored_copy` in the Python API has the same rules. */

/** Something flat, where it was drawn, and the part that it is on. */
function flatAt(on: string): { plane: Plane; part?: string } | undefined {
  if (ORIGIN_PLANES[on]) return { plane: ORIGIN_PLANES[on] };
  const made = madePlanes(undefined, undefined, () => undefined).find((each) => each.on === on);
  if (made) return made;
  for (const { id } of solidsBefore()) {
    const plane = faceCalled(on, id)?.plane;
    if (plane) return { plane: planeOf(plane), part: id };
  }
  return undefined;
}

/** What a mirror goes across, where the view has it. The preview can have lost it, as the two halves
 * are one there. */
export function planeNow(on: string): Plane | undefined {
  const flat = flatAt(on);
  return flat && placedPlane(flat.plane, places()(flat.part));
}

const flipped = ({ at, out }: { at: Vector3; out: Vector3 }, spot: Vector3) =>
  spot.clone().addScaledVector(out, -2 * spot.clone().sub(at).dot(out));

/** What puts a mirror image of a part on the other side of something flat, as things are now. The
 * image itself is flipped where the part was drawn. */
export function placeAcross(part: string, on: string): PartPlace | undefined {
  const flat = flatAt(on);
  if (!flat) return undefined;
  const placeOf = savedPlaces();
  const own = placingOf(placeOf(part));
  const { at: point, out } = placedPlane(flat.plane, placeOf(flat.part));
  // The plane as the part sees it. To flip twice is to turn.
  const back = undone(own);
  const now = { at: pointIn(back, point), out: wayIn(back, out) };
  const { x, y, z } = flat.plane.out.clone().cross(now.out);
  const turn = new Quaternion(x, y, z, flat.plane.out.dot(now.out)).normalize();
  const moved = flipped(now, flipped(flat.plane, new Vector3()));
  return writtenOf(andThen({ turn, moved }, own));
}
