import { Vector3 } from "three";

import type { EcadDocument, Position, Sketch } from "@/format";
import { stepsIn } from "@/model/names";
import { isOnlyCounted } from "@/model/selection";
import type { Outside, OutsideShape } from "@/server/messages";
import type { Edge, Face, Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument } from "@/state/file";

import { placeOf, useBuilt } from "./built";
import { readMarker, seenAsMarker } from "./markers";
import { alongIn, drawnCalled, isBefore, kindCalled } from "./others";
import { partsBefore } from "./partBefore";
import { type Plane, planeOf } from "./plane";
import {
  quarterNames,
  quartersOf,
  readQuarter,
  type Ring,
  TILTED,
  whichQuarter,
  wholeRing,
} from "./quarters";
import { IN_PIECES, readSide, sideCalled, type Stretch } from "./sides";
import { tidySpot } from "./snap";

/*
 * What a sketch can be tied to outside itself: the edges, faces and corners of parts that earlier steps
 * made, their planes, axes, points and coordinate systems, and the points and shapes of earlier sketches.
 */

/** Whether a constraint or dimension means something outside its sketch by this name. */
export const isOutside = (id: string) => id.includes("/");

/** After the name of an edge or line that is projected, for all of it with its ends. */
export const WHOLE = "|whole";

/** How far an edge may rise, for its size, and still lie flat. These numbers are rounded ones. */
const LEVEL = 1e-5;
/** How far a drawn point can be off, for how far away it is, as those are 32-bit numbers. */
const DRAWN = 2e-7;
const tidy = (value: number) => Math.round(value * 1e4) / 1e4 + 0;
/** The same as `LEVEL` for a line of a sketch, which has its exact numbers here. As in the engine. */
const EXACTLY = 1e-6;

/** An edge of a part, or a shape or point of a sketch, by where it is. */
export interface Along {
  /** From one end to the other. Something straight has two, and a point one. */
  points: Vector3[];
  /** Of a circle or an arc. */
  center?: Vector3;
  radius?: number;
  closed?: boolean;
  conic?: { points: Vector3[]; rho: number };
  /** Of a whole circle or ellipse. */
  ring?: Ring;
  /** The ends of a curve with its handles in between. */
  poles?: Vector3[];
  /** Whether these are not rounded to draw them. */
  isExact?: boolean;
}

const levelOf = ({ isExact }: Along) => (isExact ? EXACTLY : LEVEL);

/** Straight onto the plane. */
const spotOn =
  (plane: Plane, { isExact }: Along) =>
  (at: Vector3): Position => {
    const way = at.clone().sub(plane.at);
    const spot: Position = [way.dot(plane.x), way.dot(plane.y)];
    return isExact ? spot : [tidy(spot[0]), tidy(spot[1])];
  };

/** A line that points to the right, or straight up, as an angle needs to know which way it goes. */
function pointing(a: Position, b: Position): OutsideShape {
  const [across, up] = [b[0] - a[0], b[1] - a[1]];
  const isUpright = Math.abs(across) <= LEVEL * Math.abs(up);
  return { points: (isUpright ? up : across) < 0 ? [b, a] : [a, b] };
}

const pointsAlong = ({ line }: Edge) =>
  Array.from({ length: line.length / 3 }, (_, index) => new Vector3().fromArray(line, index * 3));

const vectors = (places: [number, number, number][]) => places.map((at) => new Vector3(...at));

const alongEdge = (edge: Edge): Along => ({
  points: pointsAlong(edge),
  center: edge.center && new Vector3(...edge.center),
  radius: edge.radius,
  closed: edge.closed,
  conic: edge.conic && { points: vectors(edge.conic.points), rho: edge.conic.rho },
  poles: edge.poles && vectors(edge.poles),
  ring: edge.ring && ringOf(edge.ring, edge.radius !== undefined),
});

function ringOf({ center, long, short }: NonNullable<Edge["ring"]>, isCircle: boolean): Ring {
  const [at, one, other] = vectors([center, long, short]);
  return { center: at!, long: one!, short: other!, isCircle };
}

/** The center of something round. The engine sends that itself, so it is exact. */
function centerOf(plane: Plane, { center, isExact }: Along): Position | undefined {
  if (!center) return undefined;
  const way = center.clone().sub(plane.at);
  const spot: Position = [way.dot(plane.x), way.dot(plane.y)];
  return isExact ? spot : tidySpot(spot);
}

/**
 * What an edge is to a sketch on this plane, as `seen_from` in the engine has it: a line, the point
 * where it goes through, or a circle. A round one that is seen from its side is a line. The engine works it out again from the exact edge.
 */
export const seenFrom = (plane: Plane, edge: Edge) => seenAlong(plane, alongEdge(edge));

export function seenAlong(plane: Plane, along: Along): OutsideShape | undefined {
  const { points, radius } = along;
  const spot = spotOn(plane, along);
  const level = levelOf(along);
  const height = (at: Vector3) => at.clone().sub(plane.at).dot(plane.out);
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return undefined;
  if (points.length === 1) return { points: [spot(first)] };
  if (points.length === 2) {
    const [low, high] = [height(first), height(last)];
    if (Math.abs(high - low) <= level * first.distanceTo(last))
      return pointing(spot(first), spot(last));
    const part = low / (low - high);
    // It may end before it gets there.
    return part < -level || part > 1 + level
      ? undefined
      : { points: [spot(first.clone().lerp(last, part))] };
  }
  const center = centerOf(plane, along);
  if (radius === undefined || !center) return undefined;
  // Next to its center, as a very short arc is nearly level by itself however it leans.
  const middle = along.center!;
  const limit = along.isExact
    ? level * radius
    : level * (radius + 1) + DRAWN * (middle.length() + radius);
  if (points.some((at) => Math.abs(height(at) - height(middle)) > limit))
    return fromItsSide(plane, along);
  return { points: [center], radius };
}

/** Which way a circle or an arc faces, as well as can be told from the points along it. */
function facing({ points, center, conic }: Along) {
  // The engine sends these exactly. Very short arcs have them, and need that the most.
  if (conic) {
    const [a, c, b] = conic.points;
    return a!.clone().sub(c!).cross(b!.clone().sub(c!)).normalize();
  }
  const from = points[0]!.clone().sub(center!);
  return points
    .map((at) => from.clone().cross(at.clone().sub(center!)))
    .reduce((best, it) => (it.lengthSq() > best.lengthSq() ? it : best))
    .normalize();
}

/**
 * The line that a circle or an arc looks like if it stands straight up from the plane, as
 * `from_its_side` in the engine has it. It is as long as the edge looks, which can be more than from
 * one end to the other.
 */
function fromItsSide(plane: Plane, along: Along): OutsideShape | undefined {
  const { points, center, radius, closed } = along;
  if (!center || !radius) return undefined;
  const out = facing(along);
  const isRounded = !along.isExact && !along.conic;
  const limit =
    levelOf(along) + (isRounded ? (2 * DRAWN * (center.length() + radius)) / radius : 0);
  if (Math.abs(out.dot(plane.out)) > limit) return undefined;
  const way = plane.out.clone().cross(out).normalize();
  const up = out.clone().cross(way);
  const turnOf = (at: Vector3) => {
    const there = at.clone().sub(center);
    return Math.atan2(there.dot(up), there.dot(way));
  };
  let last = turnOf(points[0]!);
  const turns = [last];
  for (const at of points.slice(1)) {
    const step = turnOf(at) - last;
    turns.push((last += step - 2 * Math.PI * Math.round(step / (2 * Math.PI))));
  }
  const [low, high] = [Math.min(...turns), Math.max(...turns)];
  const reach = [Math.cos(turns[0]!) * radius, Math.cos(last) * radius];
  // It is farthest one way at 0, and the other way half a turn on.
  for (let half = Math.ceil(low / Math.PI); half * Math.PI <= high; half++)
    reach.push(half % 2 ? -radius : radius);
  const [from, to] = closed ? [-radius, radius] : [Math.min(...reach), Math.max(...reach)];
  if (to - from < SEEN_LEAST) return undefined;
  const spot = spotOn(plane, along);
  const at = (far: number) => spot(center.clone().addScaledVector(way, far));
  return pointing(at(from), at(to));
}

/** All of a conic edge. However it leans, it is one with the same rho. Nothing if it is seen from its side. */
function conicFrom(plane: Plane, { conic }: Along): OutsideShape | undefined {
  if (!conic) return undefined;
  // The engine sends these, so they are exact, and rounding could make a very short one straight.
  const [a, c, b] = conic.points.map((point): Position => {
    const way = point.clone().sub(plane.at);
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
export const wholeFrom = (plane: Plane, edge: Edge) => wholeAlong(plane, alongEdge(edge));

export function wholeAlong(plane: Plane, thing: Along): OutsideShape | string {
  const spot = spotOn(plane, thing);
  const along = thing.points.map(spot);
  const [first, last] = [along[0], along.at(-1)];
  if (!first || !last) return "That can't be found.";
  if (along.length === 1)
    return "Only lines, circles, arcs and curves can be projected. Use Coincident for a point.";
  if (thing.ring) {
    const whole = wholeRing(plane, thing.ring);
    if (typeof whole === "string") return whole;
    const [a, b] = whole.points.map((at) => (thing.isExact ? at : tidySpot(at)));
    return b ? pointing(a!, b) : { ...whole, points: [a!] };
  }
  const { radius } = thing;
  if (radius !== undefined) {
    const flat = seenAlong(plane, thing);
    const center = flat?.points[0];
    if (!flat || !center)
      return conicFrom(plane, thing) ?? "Seen from this sketch, that isn't round.";
    if (thing.closed || flat.radius === undefined) return flat;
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
  if (size < SEEN_LEAST) return "That stands straight up from this sketch, so it is only a point.";
  const [across, up] = [last[0] - first[0], last[1] - first[1]];
  const length = Math.hypot(across, up);
  const off = along.map(([x, y]) => Math.abs(across * (y - first[1]) - up * (x - first[0])));
  // The places along an edge are rounded ones.
  const limit = Math.max(levelOf(thing) * size, thing.isExact ? 0 : 2e-4);
  const isStraight = Math.max(...off) <= limit * length;
  if (length > SEEN_LEAST && isStraight) return pointing(first, last);
  const conic = conicFrom(plane, thing);
  if (conic) return conic;
  if (!thing.poles) return "That is a kind of curve that a sketch can't have.";
  const [a, b, c, d] = thing.poles.map(spot);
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
    const center = rim && centerOf(plane, alongEdge(rim));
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

/** A side line, from where it starts to where it ends. All of its pieces are on that one line. */
function seenAsSide(plane: Plane, stretches: Stretch[]): OutsideShape {
  const spot = spotOn(plane, { points: [] });
  return pointing(spot(stretches[0]![0]), spot(stretches.at(-1)![1]));
}

function sideNow(sketch: Sketch, name: string) {
  const side = readSide(name);
  const plane = side && placeOf(sketch)?.plane;
  const parts = useServer.getState().solids?.parts ?? [];
  return plane && sideCalled(plane, parts, side);
}

/** The pieces of a side line, for the sketch to show only what there is of it. */
export function piecesOf(sketch: Sketch, name: string): Position[][] | undefined {
  const plane = placeOf(sketch)?.plane;
  const spot = plane && spotOn(plane, { points: [] });
  return spot && sideNow(sketch, name)?.map((stretch) => stretch.map(spot));
}

/** Why a sketch can't be tied to something, by when that is made, or nothing. */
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

/**
 * Whether this is the name of a corner, by the faces that meet there. Where only two do, it is the name of
 * the edge between them, and so that is what it means to a sketch. As `is_corner` in the engine.
 */
export const isCorner = (name: string) => name.split("[")[0]!.split(" & ").length > 2;

const NO_CORNER =
  "Only two faces meet in that corner, so it has the same name as their edge. Put a point of your own there with Point, and use that.";

/** Why a sketch can't be tied to this corner of a part, or nothing. */
export const whyNotCorner = (document: EcadDocument | undefined, sketch: Sketch, name: string) =>
  whyNotTie(document, sketch, name) ?? (isCorner(name) ? undefined : NO_CORNER);

/** The parts with only those edges and corners that this sketch can be tied to. */
export function partsToTie(parts: Solid[], sketch: Sketch): Solid[] {
  const document = currentDocument();
  return parts.map((part) => ({
    ...part,
    edges: part.edges.filter(({ name }) => !whyNotTie(document, sketch, name)),
    corners: part.corners.filter(({ name }) => !whyNotCorner(document, sketch, name)),
  }));
}

/** Something in an earlier sketch, if this is the name of that. */
function drawnBefore(sketch: Sketch, name: string) {
  const document = currentDocument();
  const found = drawnCalled(document, name);
  return found && isBefore(document, found.other.id, sketch.id) ? found : undefined;
}

/**
 * An edge, face or corner of a part, something in an earlier sketch, or a plane, axis, point or UCS, as
 * the sketch sees it. With `WHOLE` after its name it is all of an edge or line.
 */
export function edgeCalled(sketch: Sketch, name: string): OutsideShape | undefined {
  const built = useBuilt.getState().sketches.get(sketch.id)?.outside[name];
  if (built) return built;
  const place = placeOf(sketch);
  if (!place) return undefined;
  const isWhole = name.endsWith(WHOLE);
  const plain = isWhole ? name.slice(0, -WHOLE.length) : name;
  if (readQuarter(plain)) return isWhole ? quarterCalled(sketch, plain) : undefined;
  const drawn = drawnBefore(sketch, plain);
  const along = drawn && alongIn(drawn.other, drawn.item);
  if (along && !isWhole) return seenAlong(place.plane, along);
  if (along) {
    const whole = wholeAlong(place.plane, along);
    return typeof whole === "string" ? undefined : whole;
  }
  if (readMarker(plain)) {
    const seen = isWhole ? undefined : seenAsMarker(place.plane, plain);
    return typeof seen === "string" ? undefined : seen;
  }
  if (readSide(plain)) {
    const stretches = sideNow(sketch, plain);
    if (!stretches || (isWhole && stretches.length > 1)) return undefined;
    return seenAsSide(place.plane, stretches);
  }
  // What is projected is as it was where the sketch is made.
  const before = partsBefore(sketch.id);
  const parts = isWhole ? before : [...(useServer.getState().solids?.parts ?? []), ...before];
  for (const part of parts) {
    const edge = part.edges.find((each) => each.name === plain);
    if (edge && !isWhole) return seenFrom(place.plane, edge);
    if (edge) {
      const whole = wholeFrom(place.plane, edge);
      return typeof whole === "string" ? undefined : whole;
    }
    const face = part.faces.find((each) => each.name === name);
    if (face) return seenAsFace(place.plane, part, face);
    const corner = isCorner(name) && part.corners.find((each) => each.name === name);
    if (corner)
      return seenAlong(place.plane, { points: [new Vector3(...corner.at)], isExact: true });
  }
  return undefined;
}

/** An edge of a part as it was where the sketch is made, or a line of an earlier sketch. */
function alongCalled(sketch: Sketch, name: string): Along | undefined {
  const drawn = drawnBefore(sketch, name);
  if (drawn) return alongIn(drawn.other, drawn.item);
  for (const { edges } of partsBefore(sketch.id)) {
    const edge = edges.find((each) => each.name === name);
    if (edge) return alongEdge(edge);
  }
  return undefined;
}

/** The whole circle or ellipse that has this name, if it is tilted as this sketch sees it. */
function tiltedCalled(sketch: Sketch, name: string): { plane: Plane; ring: Ring } | undefined {
  const plane = placeOf(sketch)?.plane;
  const ring = plane && alongCalled(sketch, name)?.ring;
  return ring && wholeRing(plane, ring) === TILTED ? { plane, ring } : undefined;
}

const facesOf = (edge: string) => edge.split(" & ").toSorted().join(" & ");

/** Whether two names say the same edge, whichever of its faces comes first. */
export const isSameEdge = (a: string, b: string) => facesOf(a) === facesOf(b);

/** A quarter of a tilted circle, as `quarter` in the engine has it. */
function quarterCalled(sketch: Sketch, name: string): OutsideShape | undefined {
  const { edge, toward } = readQuarter(name)!;
  const tilted = tiltedCalled(sketch, edge);
  if (!tilted) return undefined;
  const quarters = quartersOf(tilted.plane, tilted.ring);
  const found = whichQuarter(quarters, toward);
  // Two names of one circle can end up at the same quarter of it. Only the first one has that.
  for (const { kind, items } of sketch.constraints) {
    if (kind !== "projected") continue;
    if (items[1] === name) break;
    const other = readQuarter(items[1]);
    if (!found || !other || !isSameEdge(other.edge, edge)) continue;
    const isMine = sketch.constraints.some((it) => it.kind === kind && it.items[1] === name);
    if (isMine && whichQuarter(quarters, other.toward) === found) return undefined;
  }
  return found?.seen;
}

/** The four quarters of a circle or ellipse that is tilted as this sketch sees it, with their names. */
export function quartersCalled(sketch: Sketch, name: string) {
  const tilted = tiltedCalled(sketch, name);
  if (!tilted) return undefined;
  const { plane, ring } = tilted;
  const names = quarterNames(plane, ring, name);
  return quartersOf(plane, ring).map((quarter, index) => ({ name: names[index]!, quarter }));
}

/** What to project for all of an edge or line: itself, or its four quarters if it is a tilted circle. */
export const namesToProject = (sketch: Sketch, name: string) =>
  quartersCalled(sketch, name)?.map((each) => each.name) ?? [name];

/** Why a constraint or dimension can't use something in an earlier sketch, or nothing. */
export function whyNotDrawn(sketch: Sketch, name: string) {
  const drawn = drawnBefore(sketch, name);
  if (!drawn || edgeCalled(sketch, name)) return undefined;
  const kind = kindCalled(drawn);
  if (kind === "curve" || kind === "conic")
    return "A curve of another sketch can only be projected. Use Project, and then what that gives.";
  if (kind === "line")
    return "That line ends before it gets to this sketch, and doesn't lie along it.";
  return "Seen from this sketch, that isn't round.";
}

/** Why all of an edge or line can't be in this sketch, or nothing. */
export function whyNotWhole(sketch: Sketch, name: string) {
  const place = placeOf(sketch);
  const drawn = drawnBefore(sketch, name);
  const along = drawn && alongIn(drawn.other, drawn.item);
  if (place && along) {
    return whyNotAll(wholeAlong(place.plane, along));
  }
  if (readSide(name)) {
    const stretches = sideNow(sketch, name);
    if (!stretches) return "That can't be found.";
    return stretches.length > 1 ? IN_PIECES : undefined;
  }
  const edge = partsBefore(sketch.id)
    .flatMap(({ edges }) => edges)
    .find((each) => each.name === name);
  if (!place || !edge) return "That can't be found.";
  return whyNotAll(wholeFrom(place.plane, edge));
}

/** The same for what `wholeFrom` says. A tilted circle can come in, as four. */
export const whyNotAll = (whole: OutsideShape | string) =>
  typeof whole === "string" && whole !== TILTED ? whole : undefined;

/** Why a plane isn't a line here, or nothing. */
export function whyNotMarker(sketch: Sketch, name: string) {
  const plane = placeOf(sketch)?.plane;
  const seen = plane && seenAsMarker(plane, name);
  return typeof seen === "string" ? seen : undefined;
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
  const plane = placeOf(sketch)?.plane;
  const axes: Pick<OutsideShape, "axes"> = plane
    ? { axes: [plane.x.toArray(), plane.y.toArray()] }
    : {};
  return Object.fromEntries(
    [...new Set(names.filter(isOutside))].flatMap((name) => {
      const shape = edgeCalled(sketch, name);
      return shape ? [[name, { ...shape, ...axes }]] : [];
    }),
  );
}
