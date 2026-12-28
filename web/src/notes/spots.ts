import { Line3, Vector3 } from "three";

import type { NoteSpot } from "@/format";
import { fits } from "@/model/fits";
import { isOnlyCounted, type Picked } from "@/model/selection";
import type { Edge, Face, Solid } from "@/server/shapes";
import type { Spotted } from "@/view/pick";

/*
 * Turning a click into a spot that can be found again. `engine/src/everydaycad/spots.py` has the same
 * rules, and finds where it is after each rebuild.
 */

/** How far apart an edge's end and its corner can be, as they come in different precisions. */
const SAME = 1e-3;

/** What a spot can be measured from. */
interface Start {
  name: string;
  at: Vector3;
  faces: number[];
  /** How far the click is from it. */
  off: number;
}

/** The points of an edge, as they are drawn. */
const pointsOf = ({ line }: Edge) =>
  Array.from({ length: line.length / 3 }, (_, index) => new Vector3().fromArray(line, index * 3));

/** The place on an edge that is nearest to a point: how far that is, and how far along the edge. */
function nearestOn(edge: Edge, point: Vector3) {
  const points = pointsOf(edge);
  let [off, along, length] = [Infinity, 0, 0];
  points.slice(1).forEach((end, index) => {
    const piece = new Line3(points[index], end);
    const share = piece.closestPointToPointParameter(point, true);
    const distance = piece.at(share, new Vector3()).distanceTo(point);
    if (distance < off) [off, along] = [distance, length + share * piece.distance()];
    length += piece.distance();
  });
  // A curve is drawn with straight pieces, which are a little shorter.
  return { off, along: length ? (along / length) * edge.length : 0 };
}

/** The nearest corner or full circle beside a face or edge whose name fits nothing else. */
function nearestStart({ corners, edges, faces }: Solid, thing: Edge | number, point: Vector3) {
  const circles = edges.filter((edge) => edge.closed && edge.center);
  const real = corners.filter((corner) => !corner.on_seam);
  const places: Start[] = real.map(({ name, at, faces: meeting }) => {
    const place = new Vector3(...at);
    return { name, at: place, faces: meeting, off: place.distanceTo(point) };
  });
  if (typeof thing === "number") {
    for (const edge of circles) {
      const { off } = nearestOn(edge, point);
      places.push({ name: edge.name, at: new Vector3(...edge.center!), faces: edge.faces, off });
    }
  }
  const isBeside = ({ at, faces: around }: Start) => {
    if (typeof thing === "number") return around.includes(thing);
    const line = pointsOf(thing);
    const ends = [line[0]!, line.at(-1)!];
    return (
      thing.faces.every((face) => around.includes(face)) &&
      ends.some((end) => end.distanceTo(at) < SAME)
    );
  };
  const isSure = ({ name }: Start) =>
    !isOnlyCounted(name) &&
    [...real, ...circles].filter((each) => fits(name, each, faces)).length === 1;
  return places
    .filter(isBeside)
    .toSorted((a, b) => a.off - b.off)
    .find(isSure);
}

const rounded = (value: number, digits = 3) => Number(value.toFixed(digits)) + 0;

/** What shows how a face has turned: where a flat one faces, or the axis of a cylinder. */
function facingOf({ plane, axis }: Face) {
  if (plane) return new Vector3(...plane.x).cross(new Vector3(...plane.y));
  return axis && new Vector3(...axis);
}

/** A spot where something was clicked, or why there can't be one. */
export function makeSpot({ thing, place }: Spotted, solid: Solid): NoteSpot | string {
  const { kind, part, name } = thing;
  if (kind === "part") return PICK_SPOT;
  if (isOnlyCounted(name))
    return `Another ${kind} looks just like this one, so a note couldn't tell them apart. Pick another.`;
  const all: NoteSpot = { part, kind, on: name };
  if (kind === "corner") return all;
  if (kind === "edge") {
    const edge = solid.edges.find((each) => each.name === name);
    const start = edge && !edge.closed ? nearestStart(solid, edge, place) : undefined;
    if (!edge || !start) return all;
    const { along } = nearestOn(edge, place);
    const [first, last] = [pointsOf(edge)[0]!, pointsOf(edge).at(-1)!];
    const isFromEnd = last.distanceTo(start.at) < first.distanceTo(start.at);
    const offset = rounded(isFromEnd ? edge.length - along : along);
    return { ...all, measured_from: start.name, offset: [offset] };
  }
  const index = solid.faces.findIndex((face) => face.name === name);
  const facing = solid.faces[index] && facingOf(solid.faces[index]);
  const start = facing && nearestStart(solid, index, place);
  if (!start) return all;
  const { x, y, z } = place.clone().sub(start.at);
  return {
    ...all,
    measured_from: start.name,
    offset: [rounded(x), rounded(y), rounded(z)],
    facing: [rounded(facing.x, 6), rounded(facing.y, 6), rounded(facing.z, 6)],
  };
}

export const PICK_SPOT = "Click a face, edge or corner.";

/** What a spot is on now, if its name still fits exactly one thing. */
export function thingAt({ part, kind, on }: NoteSpot, solid: Solid | undefined): Picked | null {
  if (!solid) return null;
  const list = { face: solid.faces, edge: solid.edges, corner: solid.corners }[kind];
  const [found, ...others] = list.filter((each) => fits(on, each, solid.faces));
  return found && !others.length ? { kind, part, name: found.name } : null;
}
