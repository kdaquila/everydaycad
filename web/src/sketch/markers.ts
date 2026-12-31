import { Vector3 } from "three";

import type { Position } from "@/format";
import type { OutsideShape } from "@/server/messages";
import { useServer } from "@/server/store";

import { type Plane, planeOf } from "./plane";

/*
 * What the planes, axes, points and coordinate systems that steps made are to a sketch: lines that go
 * on forever, and points. `seen_as_plane` and `seen_as_axis` in the engine have it in the same way.
 */

/** How much something may rise, for its length, and still lie flat. As in the engine. */
const LEVEL = 1e-6;
/** Something endless is seen as a line this far to both sides, in millimeters. */
const FAR = 50;

export const LIES_FLAT =
  "That plane lies the same way as this sketch, so it isn't a line here. Pick one that stands straight up from it.";
export const LEANS =
  "That plane leans, as seen from this sketch. Only one that stands straight up from the sketch is a line here.";

const WORDS = {
  plane: "plane",
  axis: "axis",
  point: "point",
  ucs: "coordinate system",
} as const;
type Kind = keyof typeof WORDS;

const isKind = (text: string | undefined): text is Kind =>
  text !== undefined && Object.hasOwn(WORDS, text);

/** The step and kind in a name such as wall/plane, if it is one of those. */
export function readMarker(name: string): { id: string; kind: Kind } | undefined {
  const [id, kind, ...more] = name.split("/");
  return id && isKind(kind) && !more.length ? { id, kind } : undefined;
}

/** What to call it, such as "plane Wall". */
export const markerInWords = (kind: Kind, name: string) => `${WORDS[kind]} ${name}`;

/** Whether this is a line without ends, if it is a line at all. An axis can also be a point. */
export const isEndlessLine = (name: string, { points }: Pick<OutsideShape, "points">) =>
  points.length === 2 && readMarker(name) !== undefined;

const spotOn = (plane: Plane, at: Vector3): Position => {
  const way = at.clone().sub(plane.at);
  return [way.dot(plane.x), way.dot(plane.y)];
};

function endless(plane: Plane, at: Vector3, way: Vector3): OutsideShape {
  const along = way.clone().normalize();
  const [a, b] = [-FAR, FAR].map((far) => spotOn(plane, at.clone().addScaledVector(along, far)));
  const [across, up] = [b![0] - a![0], b![1] - a![1]];
  // To the right, or straight up, as an angle needs to know which way it goes.
  const isUpright = Math.abs(across) <= LEVEL * Math.abs(up);
  return { points: (isUpright ? up : across) < 0 ? [b!, a!] : [a!, b!] };
}

/** The line that a plane is if it stands straight up from this one, or why it isn't one. */
export function seenAsPlane(plane: Plane, other: Plane): OutsideShape | string {
  if (Math.abs(other.out.dot(plane.out)) > LEVEL)
    return plane.out.clone().cross(other.out).length() <= LEVEL ? LIES_FLAT : LEANS;
  return endless(plane, other.at, plane.out.clone().cross(other.out));
}

/** The line that an axis is if it runs along this plane, and else the point where it goes through. */
export function seenAsAxis(plane: Plane, at: Vector3, way: Vector3): OutsideShape {
  const rise = way.dot(plane.out);
  if (Math.abs(rise) <= LEVEL) return endless(plane, at, way);
  const height = at.clone().sub(plane.at).dot(plane.out);
  return { points: [spotOn(plane, at.clone().addScaledVector(way, -height / rise))] };
}

/** What this is to a sketch on this plane, why it is nothing to it, or undefined if it isn't there. */
export function seenAsMarker(plane: Plane, name: string): OutsideShape | string | undefined {
  const { id, kind } = readMarker(name) ?? {};
  const { solids } = useServer.getState();
  const isIt = (each: { id: string }) => each.id === id;
  if (kind === "plane") {
    const found = solids?.planes?.find(isIt);
    return found && seenAsPlane(plane, planeOf(found.plane));
  }
  if (kind === "axis") {
    const found = solids?.axes?.find(isIt);
    return found && seenAsAxis(plane, new Vector3(...found.at), new Vector3(...found.way));
  }
  const at =
    kind === "point"
      ? solids?.points?.find(isIt)?.at
      : kind === "ucs"
        ? solids?.ucs?.find(isIt)?.plane.at
        : undefined;
  return at && { points: [spotOn(plane, new Vector3(...at))] };
}
