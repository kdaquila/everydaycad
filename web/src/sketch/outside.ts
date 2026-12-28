import { Vector3 } from "three";

import type { EcadDocument, Position, Sketch } from "@/format";
import { stepsIn } from "@/model/names";
import { isOnlyCounted } from "@/model/selection";
import type { Outside, OutsideShape } from "@/server/messages";
import type { Edge, Face, Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument } from "@/state/file";

import { placeOf, useBuilt } from "./built";
import { type Plane, planeOf } from "./plane";

/* What a sketch can be tied to outside itself: the edges and faces of parts that earlier steps made. */

/** Whether a constraint or dimension means something outside its sketch by this name. */
export const isOutside = (id: string) => id.includes("/");

/** After the name of an edge that is projected, for all of it with its ends. */
export const WHOLE = "|whole";

/** How far an edge may rise, for its size, and still lie flat. These numbers are rounded ones. */
const LEVEL = 1e-5;
const tidy = (value: number) => Math.round(value * 1e4) / 1e4 + 0;

/** A line that points to the right, or straight up, as an angle needs to know which way it goes. */
function pointing(a: Position, b: Position): OutsideShape {
  const [across, up] = [b[0] - a[0], b[1] - a[1]];
  const isUpright = Math.abs(across) <= LEVEL * Math.abs(up);
  return { points: (isUpright ? up : across) < 0 ? [b, a] : [a, b] };
}

/** The middle of a circle through three points. */
function middleOf(a: Vector3, b: Vector3, c: Vector3) {
  const [u, v] = [b.clone().sub(a), c.clone().sub(a)];
  const out = u.clone().cross(v);
  const size = 2 * out.lengthSq();
  if (!size) return undefined;
  return a
    .clone()
    .addScaledVector(v.clone().cross(out), u.lengthSq() / size)
    .addScaledVector(u.clone().cross(out), -v.lengthSq() / size);
}

const pointsAlong = ({ line }: Edge) =>
  Array.from({ length: line.length / 3 }, (_, index) => new Vector3().fromArray(line, index * 3));

/**
 * What an edge is to a sketch on this plane, as `seen_from` in the engine has it: a line, the point
 * where it goes through, or a circle. The engine works it out again from the exact edge.
 */
export function seenFrom(plane: Plane, edge: Edge): OutsideShape | undefined {
  const { radius } = edge;
  const points = pointsAlong(edge).map((point) => point.sub(plane.at));
  const spot = (at: Vector3): Position => [tidy(at.dot(plane.x)), tidy(at.dot(plane.y))];
  const height = (at: Vector3) => at.dot(plane.out);
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return undefined;
  if (points.length === 2) {
    const [low, high] = [height(first), height(last)];
    if (Math.abs(high - low) <= LEVEL * first.distanceTo(last))
      return pointing(spot(first), spot(last));
    const part = low / (low - high);
    // It may end before it gets there.
    return part < -LEVEL || part > 1 + LEVEL
      ? undefined
      : { points: [spot(first.clone().lerp(last, part))] };
  }
  if (radius === undefined) return undefined;
  if (points.some((at) => Math.abs(height(at) - height(first)) > LEVEL * (radius + 1)))
    return undefined;
  const at = (part: number) => points[Math.floor((points.length - 1) * part)]!;
  const middle = middleOf(at(0), at(0.35), at(0.7));
  return middle && { points: [spot(middle)], radius };
}

/** An edge that looks shorter than this stands up from the sketch, in millimeters. */
const SEEN_LEAST = 1e-4;

/**
 * All of an edge as it is seen from straight above this plane, as `all_of` in the engine has it: the
 * ends of a line, the ends of a curve with its handles in between, a circle, or the center, start and
 * end of an arc, going counter-clockwise. Or why a sketch can't have it.
 */
export function wholeFrom(plane: Plane, edge: Edge): OutsideShape | string {
  const spot = (at: Vector3): Position => {
    const way = at.clone().sub(plane.at);
    return [tidy(way.dot(plane.x)), tidy(way.dot(plane.y))];
  };
  const along = pointsAlong(edge).map(spot);
  const [first, last] = [along[0], along.at(-1)];
  if (!first || !last) return "That edge can't be found.";
  if (edge.radius !== undefined) {
    const flat = seenFrom(plane, edge);
    const center = flat?.points[0];
    if (!flat || !center) return "Seen from this sketch, that round edge isn't round.";
    if (edge.closed) return flat;
    const turn = ([x, y]: Position) => Math.atan2(y - center[1], x - center[0]);
    const after = (at: Position) => (turn(at) - turn(first) + 4 * Math.PI) % (2 * Math.PI);
    const isBack = after(along[Math.floor(along.length / 2)]!) > after(last);
    return { ...flat, points: isBack ? [center, last, first] : [center, first, last] };
  }
  const size = Math.max(...along.map(([x, y]) => Math.hypot(x - first[0], y - first[1])));
  if (size < SEEN_LEAST)
    return "That edge stands straight up from this sketch, so it is only a point.";
  const [across, up] = [last[0] - first[0], last[1] - first[1]];
  const length = Math.hypot(across, up);
  const off = along.map(([x, y]) => Math.abs(across * (y - first[1]) - up * (x - first[0])));
  // The places along it are rounded ones.
  const isStraight = Math.max(...off) <= Math.max(LEVEL * size, 2e-4) * length;
  if (length > SEEN_LEAST && isStraight) return pointing(first, last);
  if (!edge.poles) return "That edge is a kind of curve that a sketch can't have.";
  const [a, b, c, d] = edge.poles.map((pole) => spot(new Vector3(...pole)));
  return { points: [a!, b!, c!, d!] };
}

/**
 * What a face is to a sketch on this plane, as `seen_as_face` in the engine has it: a line or a
 * circle, if it stands straight up from it.
 */
export function seenAsFace(
  plane: Plane,
  { edges, faces }: Solid,
  face: Face,
): OutsideShape | undefined {
  const index = faces.indexOf(face);
  const around = edges.filter((edge) => edge.faces.includes(index));
  if (face.axis) {
    const isUpright = new Vector3(...face.axis).cross(plane.out).length() <= LEVEL;
    const rim = around.find(({ radius, line }) => radius !== undefined && line.length > 9);
    const points = rim && pointsAlong(rim);
    if (!isUpright || !points || face.radius === undefined) return undefined;
    const at = (part: number) => points[Math.floor((points.length - 1) * part)]!;
    const center = middleOf(at(0), at(0.35), at(0.7))?.sub(plane.at);
    return (
      center && {
        points: [[tidy(center.dot(plane.x)), tidy(center.dot(plane.y))]],
        radius: face.radius,
      }
    );
  }
  if (!face.plane) return undefined;
  const { out, at } = planeOf(face.plane);
  if (Math.abs(out.dot(plane.out)) > LEVEL) return undefined;
  const way = plane.out.clone().cross(out);
  const foot = plane.at.clone().addScaledVector(out, at.clone().sub(plane.at).dot(out));
  const reach = around.flatMap(pointsAlong).map((point) => point.sub(foot).dot(way));
  if (!reach.length) return undefined;
  const spot = (far: number): Position => {
    const point = foot.clone().addScaledVector(way, far).sub(plane.at);
    return [tidy(point.dot(plane.x)), tidy(point.dot(plane.y))];
  };
  return pointing(spot(Math.min(...reach)), spot(Math.max(...reach)));
}

/** Why a sketch can't be tied to an edge or face, or nothing. */
export function whyNotTie(document: EcadDocument | undefined, sketch: Sketch, name: string) {
  if (isOnlyCounted(name)) return "Several things have this name, so it wouldn't be found again.";
  const steps = document?.steps.map(({ id }) => id) ?? [];
  const here = steps.indexOf(sketch.id);
  // Otherwise the sketch would need itself to be built first.
  const makers = stepsIn(name).map((id) => steps.indexOf(id ?? ""));
  return makers.every((step) => step >= 0 && step < here)
    ? undefined
    : "That is made after this sketch. Only what is made before it can hold it.";
}

/** The parts with only those edges that this sketch can be tied to. */
export function partsToTie(parts: Solid[], sketch: Sketch): Solid[] {
  const document = currentDocument();
  return parts.map((part) => ({
    ...part,
    edges: part.edges.filter(({ name }) => !whyNotTie(document, sketch, name)),
  }));
}

/** An edge or face of a part, as the sketch sees it. With `WHOLE` after its name it is all of an edge. */
export function edgeCalled(sketch: Sketch, name: string): OutsideShape | undefined {
  const built = useBuilt.getState().sketches.get(sketch.id)?.outside[name];
  if (built) return built;
  const place = placeOf(sketch);
  if (!place) return undefined;
  const isWhole = name.endsWith(WHOLE);
  const plain = isWhole ? name.slice(0, -WHOLE.length) : name;
  for (const part of useServer.getState().solids?.parts ?? []) {
    const edge = part.edges.find((each) => each.name === plain);
    if (edge && !isWhole) return seenFrom(place.plane, edge);
    if (edge) {
      const whole = wholeFrom(place.plane, edge);
      return typeof whole === "string" ? undefined : whole;
    }
    const face = part.faces.find((each) => each.name === name);
    if (face) return seenAsFace(place.plane, part, face);
  }
  return undefined;
}

/** Why all of an edge can't be a shape of this sketch, or nothing. */
export function whyNotWhole(sketch: Sketch, name: string) {
  const place = placeOf(sketch);
  const parts = useServer.getState().solids?.parts ?? [];
  const edge = parts.flatMap(({ edges }) => edges).find((each) => each.name === name);
  if (!place || !edge) return "That edge can't be found.";
  const whole = wholeFrom(place.plane, edge);
  return typeof whole === "string" ? whole : undefined;
}

type Rule = Sketch["constraints"][number] | Sketch["dimensions"][number];

const isProjected = (rule: Rule) => rule.kind === "projected";

/** Everything outside that a sketch is tied to, for as far as it is still there. */
export function outsideOf(sketch: Sketch): Outside {
  const names = [...sketch.constraints, ...sketch.dimensions].flatMap((rule: Rule): string[] => [
    ...rule.items,
    ...("about" in rule ? [rule.about] : []),
    // Once a piece is trimmed off, it is only on the line of the edge.
    ...(isProjected(rule) ? [rule.items[1] + WHOLE] : []),
  ]);
  return Object.fromEntries(
    [...new Set(names.filter(isOutside))].flatMap((name) => {
      const shape = edgeCalled(sketch, name);
      return shape ? [[name, shape]] : [];
    }),
  );
}
