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
import { tidySpot } from "./snap";

/* What a sketch can be tied to outside itself: the edges and faces of parts that earlier steps made. */

/** Whether a constraint or dimension means something outside its sketch by this name. */
export const isOutside = (id: string) => id.includes("/");

/** After the name of an edge that is projected, for all of it with its ends. */
export const WHOLE = "|whole";

/** How far an edge may rise, for its size, and still lie flat. These numbers are rounded ones. */
const LEVEL = 1e-5;
/** How far a drawn point can be off, for how far away it is, as those are 32-bit numbers. */
const DRAWN = 2e-7;
const tidy = (value: number) => Math.round(value * 1e4) / 1e4 + 0;

/** A line that points to the right, or straight up, as an angle needs to know which way it goes. */
function pointing(a: Position, b: Position): OutsideShape {
  const [across, up] = [b[0] - a[0], b[1] - a[1]];
  const isUpright = Math.abs(across) <= LEVEL * Math.abs(up);
  return { points: (isUpright ? up : across) < 0 ? [b, a] : [a, b] };
}

const pointsAlong = ({ line }: Edge) =>
  Array.from({ length: line.length / 3 }, (_, index) => new Vector3().fromArray(line, index * 3));

/** The center of a round edge. The engine sends that itself, so it is exact. */
function centerOf(plane: Plane, { center }: Edge): Position | undefined {
  if (!center) return undefined;
  const way = new Vector3(...center).sub(plane.at);
  return tidySpot([way.dot(plane.x), way.dot(plane.y)]);
}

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
  const center = centerOf(plane, edge);
  if (radius === undefined || !center) return undefined;
  // Next to its center, as a very short arc is nearly level by itself however it leans.
  const middle = new Vector3(...edge.center!);
  const level = height(middle.clone().sub(plane.at));
  const limit = LEVEL * (radius + 1) + DRAWN * (middle.length() + radius);
  if (points.some((at) => Math.abs(height(at) - level) > limit)) return undefined;
  return { points: [center], radius };
}

/** All of a conic edge. However it leans, it is one with the same rho. Nothing if it is seen from its side. */
function conicFrom(plane: Plane, { conic }: Edge): OutsideShape | undefined {
  if (!conic) return undefined;
  // The engine sends these, so they are exact, and rounding could make a very short one straight.
  const [a, c, b] = conic.points.map((point): Position => {
    const way = new Vector3(...point).sub(plane.at);
    return [way.dot(plane.x), way.dot(plane.y)];
  });
  const [across, up] = [b![0] - a![0], b![1] - a![1]];
  const beside = Math.abs(across * (c![1] - a![1]) - up * (c![0] - a![0]));
  if (beside <= LEVEL * (across ** 2 + up ** 2)) return undefined;
  return { points: [a!, c!, b!], rho: conic.rho };
}

/** An edge that looks shorter than this stands up from the sketch, in millimeters. */
const SEEN_LEAST = 1e-4;

/**
 * All of an edge as it is seen from straight above this plane, as `all_of` in the engine has it: the
 * ends of a line, the ends of a curve with its handles in between, the start, corner and end of a conic,
 * a circle, or the center, start and end of an arc, going counter-clockwise. Or why a sketch can't have it.
 */
export function wholeFrom(plane: Plane, edge: Edge): OutsideShape | string {
  const spot = (at: Vector3): Position => {
    const way = at.clone().sub(plane.at);
    return [tidy(way.dot(plane.x)), tidy(way.dot(plane.y))];
  };
  const along = pointsAlong(edge).map(spot);
  const [first, last] = [along[0], along.at(-1)];
  if (!first || !last) return "That edge can't be found.";
  const { radius } = edge;
  if (radius !== undefined) {
    const flat = seenFrom(plane, edge);
    const center = flat?.points[0];
    if (!flat || !center)
      return conicFrom(plane, edge) ?? "Seen from this sketch, that round edge isn't round.";
    if (edge.closed) return flat;
    const turn = ([x, y]: Position) => Math.atan2(y - center[1], x - center[0]);
    const after = (at: Position) => (turn(at) - turn(first) + 4 * Math.PI) % (2 * Math.PI);
    const isBack = after(along[Math.floor(along.length / 2)]!) > after(last);
    // Exactly on the circle. These can't move, so the engine can't solve an arc that isn't.
    const onCircle = (at: Position): Position => [
      center[0] + radius * Math.cos(turn(at)),
      center[1] + radius * Math.sin(turn(at)),
    ];
    const [start, end] = isBack ? [last, first] : [first, last];
    return { ...flat, points: [center, onCircle(start), onCircle(end)] };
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
  const conic = conicFrom(plane, edge);
  if (conic) return conic;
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
    const center = rim && centerOf(plane, rim);
    if (!isUpright || !center || face.radius === undefined) return undefined;
    return { points: [center], radius: face.radius };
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
