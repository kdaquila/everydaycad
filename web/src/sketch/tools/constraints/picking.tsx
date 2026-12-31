import { Vector3 } from "three";

import type { Position, Sketch } from "@/format";
import { notHidden } from "@/hiding/look";
import { madeAxes, madePlanes, madePoints } from "@/plane/bases";
import { ends as axisEnds, UCS } from "@/plane/looks";
import { offLine, pixelOf, shownSketches } from "@/plane/pickBase";
import type { Cut } from "@/section/cut";
import { cutNow, visibleParts, visibleSolids } from "@/section/shown";
import type { OutsideShape } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { axisNear } from "@/sketch/axes";
import { placeOf, solvedIn } from "@/sketch/built";
import { lengthOf, minus } from "@/sketch/handles";
import { linesOf } from "@/sketch/lines";
import { cornersOf, squareAt, squareOf } from "@/sketch/originPlanes";
import {
  edgeCalled,
  isOutside,
  partsToTie,
  piecesOf,
  seenFrom,
  whyNotCorner,
  whyNotDrawn,
  whyNotMarker,
  whyNotTie,
  whyNotWhole,
  WHOLE,
} from "@/sketch/outside";
import { toSketch, toSpace } from "@/sketch/plane";
import { flat } from "@/sketch/Planes";
import { withProjected } from "@/sketch/projecting";
import { sidesOf, type Stretch } from "@/sketch/sides";
import { useOpenSketch, useSketch } from "@/sketch/state";
import type { Spot } from "@/sketch/tools";
import { middle as halfway } from "@/sketch/where";
import { currentDocument, openFile } from "@/state/file";
import { lensOf, pixelIn } from "@/view/lens";
import { Dot } from "@/view/Parts";
import {
  CORNER_REACH,
  EDGE_REACH,
  type Lens,
  pick as pickThing,
  rayAt,
  screenOf,
} from "@/view/pick";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import { itemUnder, LINE_REACH } from "../editing/editing";
import { type Kind, type Pick, pickOf } from "./pairing";

/* Finding and showing what is picked for a constraint or dimension. */

/** The middle of a line counts within this many pixels. */
const MIDDLE_REACH = 9;

function middleOf(sketch: Sketch, id: string): Position | undefined {
  const line = sketch.shapes.find((shape) => shape.id === id);
  const { points } = solvedIn(sketch);
  const outside = isOutside(id) ? edgeCalled(sketch, id) : undefined;
  if (outside?.endless) return undefined;
  const [a, b] =
    line?.kind === "line"
      ? [points.get(line.start), points.get(line.end)]
      : (outside?.points ?? []);
  return a && b && [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/**
 * What the mouse is on, of these kinds. Those of the sketch win over those of other sketches and what
 * steps made for reference, which are drawn over the parts. Then come corners and edges of parts, and
 * those win over the axes, which can be clicked somewhere else too. Planes and faces come last, as they
 * are big. With `hasMiddles`, the middle of a line is something else than the line.
 */
export function pickUnder(sketch: Sketch, spot: Spot, kinds: Kind[], hasMiddles = false) {
  const fits = (pick: Pick | undefined) => pick && kinds.includes(pick.kind);
  const withMiddle = (pick: Pick): Pick => {
    const middle = hasMiddles && pick.kind === "line" && middleOf(sketch, pick.id);
    return middle && lengthOf(minus(middle, spot.exact)) < MIDDLE_REACH * spot.pixel
      ? { ...pick, isMiddle: true }
      : pick;
  };
  // At the end of a line, a tool that only takes lines should find the line.
  const hit = itemUnder(sketch, spot, kinds.includes("point"));
  const isAtOrigin = lengthOf(spot.exact) < MIDDLE_REACH * spot.pixel;
  // Points win over the lines they lie on, and the origin is one.
  if (hit?.kind !== "point" && kinds.includes("point") && isAtOrigin)
    return { id: "origin", kind: "point" } satisfies Pick;
  const inside = hit && pickOf(sketch, hit.id);
  if (inside && fits(inside)) return withMiddle(inside);
  const usable = (names: string[]) =>
    names.flatMap((name) => {
      const pick = whyNotTie(currentDocument(), sketch, name) ? undefined : pickOf(sketch, name);
      return pick && fits(pick) ? [pick] : [];
    });
  const [drawn] = usable(drawnUnder(spot, { hasMarkers: true }));
  if (drawn) return withMiddle(drawn);
  const thing = outsideUnder(sketch, spot, kinds.includes("point"));
  const outside = thing && pickOf(sketch, thing.name);
  const found = outside && fits(outside) ? withMiddle(outside) : undefined;
  if (found && thing?.kind !== "face") return found;
  const [plane] = usable(planesUnder(spot));
  if (plane) return plane;
  const axis = axisNear(spot.exact, LINE_REACH * spot.pixel);
  if (axis && kinds.includes("line")) return { id: axis, kind: "line" } satisfies Pick;
  return found;
}

/** The names of what is within reach, the nearest first. */
const near = (things: { name: string; off: number }[], reach: number) =>
  things
    .filter(({ off }) => off < reach)
    .toSorted((a, b) => a.off - b.off)
    .map(({ name }) => name);

/**
 * What is under the mouse in other sketches, by name, and of what steps made for reference the points,
 * coordinate systems and axes. Points come first, and then what is nearest.
 */
function drawnUnder(
  { event }: Spot,
  { hasPoints = true, hasMarkers = false }: { hasPoints?: boolean; hasMarkers?: boolean } = {},
): string[] {
  const { element } = useSketch.getState();
  if (!element) return [];
  const { x, y } = pixelIn(element, event);
  const lens = lensOf(element);
  const shown = shownSketches();
  const points = shown.flatMap(({ sketch, plane }) =>
    [...solvedIn(sketch).points].map(([id, at]) => {
      const pixel = pixelOf(toSpace(plane, at), lens);
      return { name: `${sketch.id}/${id}`, off: Math.hypot(pixel.x - x, pixel.y - y) };
    }),
  );
  const lines = shown.flatMap(({ sketch, plane }) =>
    linesOf(sketch).map(({ id, points: along }) => {
      const pixels = along.map((at) => pixelOf(toSpace(plane, at), lens));
      const off = pixels.slice(1).map((pixel, index) => offLine(x, y, pixels[index]!, pixel));
      return { name: `${sketch.id}/${id}`, off: Math.min(...off) };
    }),
  );
  if (hasMarkers) {
    const frames = madePlanes().filter(({ on }) => on.endsWith("/ucs"));
    const spots = [...madePoints(), ...frames.map((each) => ({ ...each, at: each.plane.at }))];
    for (const { on: name, at } of notHidden(spots)) {
      const pixel = pixelOf(at, lens);
      points.push({ name, off: Math.hypot(pixel.x - x, pixel.y - y) });
    }
    const { distance } = useView.getState().pose;
    for (const { on: name, line } of notHidden(madeAxes())) {
      const [a, b] = axisEnds(line, distance).map((at) => pixelOf(at, lens));
      lines.push({ name, off: offLine(x, y, a!, b!) });
    }
  }
  return [...(hasPoints ? near(points, CORNER_REACH) : []), ...near(lines, EDGE_REACH)];
}

/** The planes that steps made whose square is under the mouse. Seen from the side, those are only lines. */
function planesUnder({ event }: Spot): string[] {
  const { element } = useSketch.getState();
  if (!element) return [];
  const { x, y } = pixelIn(element, event);
  const lens = lensOf(element);
  const { pose } = useView.getState();
  const planes = notHidden(madePlanes()).filter(({ on }) => on.endsWith("/plane"));
  const borders = planes.map((each) => {
    const pixels = cornersOf(squareOf(each, pose.distance)).map((at) =>
      pixelOf(toSpace(each.plane, at), lens),
    );
    const off = pixels.slice(1).map((pixel, index) => offLine(x, y, pixels[index]!, pixel));
    return { name: each.on, off: Math.min(...off) };
  });
  const inside = squareAt(pose, rayAt(lens, x, y), planes, []);
  return [...near(borders, EDGE_REACH), ...(inside === undefined ? [] : [inside])];
}

const ONLY_ITS_POINT =
  "A sketch can only use the point in the middle of a coordinate system. For a line, make an axis of your own there with Axis.";

/** Whether the mouse is on one of the three directions of a coordinate system. */
function isOnUcs({ event }: Spot) {
  const { element } = useSketch.getState();
  if (!element) return false;
  const { x, y } = pixelIn(element, event);
  const lens = lensOf(element);
  const reach = UCS * useView.getState().pose.distance;
  return notHidden(madePlanes()).some(({ on, plane }) => {
    if (!on.endsWith("/ucs")) return false;
    const from = pixelOf(plane.at, lens);
    return [plane.x, plane.y, plane.out].some((way) => {
      const to = pixelOf(plane.at.clone().addScaledVector(way, reach), lens);
      return offLine(x, y, from, to) < EDGE_REACH;
    });
  });
}

const ONLY_A_POINT =
  "That axis goes through the sketch, so it is only a point here. Pick something straight.";

/**
 * Why a constraint or dimension can't use what is under the mouse outside the sketch, or nothing. `kinds` is
 * what the tool can take.
 */
export function whyNotUnder(
  sketch: Sketch,
  spot: Spot,
  kinds: Kind[] = ["point"],
): string | undefined {
  if (itemUnder(sketch, spot)) return undefined;
  const document = currentDocument();
  const whyNot = (name: string) =>
    whyNotTie(document, sketch, name) ?? whyNotDrawn(sketch, name) ?? whyNotMarker(sketch, name);
  const [name] = drawnUnder(spot, { hasMarkers: true });
  if (name !== undefined) {
    const isPoint = name.endsWith("/axis") && edgeCalled(sketch, name)?.points.length === 1;
    const isWanted = kinds.includes("point") || !kinds.includes("line");
    return whyNot(name) ?? (isPoint && !isWanted ? ONLY_A_POINT : undefined);
  }
  if (isOnUcs(spot)) return ONLY_ITS_POINT;
  const { element } = useSketch.getState();
  const { x, y } = element ? pixelIn(element, spot.event) : { x: 0, y: 0 };
  const thing = element && pickThing(visibleSolids(), lensOf(element), x, y, true);
  const problem = thing?.kind === "corner" && whyNotCorner(document, sketch, thing.name);
  if (problem) return problem;
  const [plane] = planesUnder(spot);
  return plane === undefined ? undefined : whyNot(plane);
}

/** The edge or line of another sketch under the mouse, and why this sketch can't have it if that is so. */
export function edgeUnder(
  sketch: Sketch,
  spot: Spot,
): { name: string; problem?: string } | undefined {
  const { element } = useSketch.getState();
  if (!element) return undefined;
  // With nothing else there, a click on a point says that it isn't a line.
  const drawn = [...drawnUnder(spot, { hasPoints: false }), ...drawnUnder(spot)].map((name) => ({
    name,
    problem: whyNotTie(currentDocument(), sketch, name) ?? whyNotWhole(sketch, name),
  }));
  const usable = drawn.find(({ problem }) => problem === undefined);
  if (usable) return usable;
  const thing = outsideUnder(sketch, spot);
  if (thing?.kind === "edge" || thing?.kind === "side") return { name: thing.name };
  if (drawn[0]) return drawn[0];
  const { x, y } = pixelIn(element, spot.event);
  const other = pickThing(visibleSolids(), lensOf(element), x, y, true, false);
  const problem = other?.kind === "edge" && whyNotTie(currentDocument(), sketch, other.name);
  return other && problem ? { name: other.name, problem } : undefined;
}

/** The side lines that the sketch could be tied to, as far as a section view leaves them. */
function sidesToTie(sketch: Sketch): { name: string; stretches: Stretch[] }[] {
  const plane = placeOf(sketch)?.plane;
  if (!plane) return [];
  const document = currentDocument();
  const cut = cutNow();
  return visibleParts().flatMap(({ whole }) =>
    whole.faces.flatMap((face) =>
      sidesOf(plane, whole, face)
        .filter(({ name }) => !whyNotTie(document, sketch, name))
        .map(({ name, stretches }) => ({
          name,
          stretches: cut ? stretches.flatMap((each) => cutStretch(each, cut)) : stretches,
        })),
    ),
  );
}

/** What is left of a straight line where a section view cuts. */
function cutStretch([from, to]: Stretch, { at, out }: Cut): Stretch[] {
  const [a, b] = [from.clone().sub(at).dot(out), to.clone().sub(at).dot(out)];
  if (a >= 0 && b >= 0) return [];
  if (a <= 0 && b <= 0) return [[from, to]];
  const crossing = from.clone().lerp(to, a / (a - b));
  return [a < 0 ? [from, crossing] : [crossing, to]];
}

/** The side line that is nearest to the mouse, if one is in reach. */
function sideUnder(sides: ReturnType<typeof sidesToTie>, lens: Lens, x: number, y: number) {
  const { cut } = screenOf(lens);
  const all = sides.flatMap(({ name, stretches }) =>
    stretches.flatMap(([from, to]) => {
      const ends = cut(from, to);
      return ends ? [{ name, off: offLine(x, y, ...ends) }] : [];
    }),
  );
  return near(all, EDGE_REACH)[0];
}

/** The parts without edges that the sketch can't be tied to. Worked out again only for new ones. */
let known:
  | {
      solids: unknown;
      seen: Solid[];
      sketch: string;
      plane?: string;
      parts: ReturnType<typeof partsToTie>;
      sides: ReturnType<typeof sidesToTie>;
    }
  | undefined;

/** Two places in a sketch closer than this, in millimeters, are the same one. */
const SAME = 1e-3;

/**
 * An edge that goes through the sketch right at a corner, as those that stand up from it do. It is the same
 * place, and an edge goes by fewer faces than a corner, so its name lasts longer.
 */
function edgeAtCorner(
  sketch: Sketch,
  parts: Solid[],
  { part, name }: { part: string; name: string },
) {
  const plane = placeOf(sketch)?.plane;
  const solid = parts.find(({ id }) => id === part);
  const corner = solid?.corners.find((each) => each.name === name);
  if (!plane || !solid || !corner) return undefined;
  const at = new Vector3(...corner.at);
  const [x, y] = toSketch(plane, at);
  return solid.edges.find((edge) => {
    const ends = [0, edge.line.length - 3].map((from) => new Vector3().fromArray(edge.line, from));
    if (!ends.some((end) => end.distanceTo(at) < SAME)) return false;
    const seen = seenFrom(plane, edge);
    const [spot, more] = seen?.points ?? [];
    const isPoint = spot && !more && seen?.radius === undefined;
    return isPoint && Math.hypot(spot[0] - x, spot[1] - y) < SAME;
  });
}

/**
 * The corner or edge under the mouse, or else the side line, or the face if it stands straight up from
 * the sketch.
 */
function outsideUnder(sketch: Sketch, { event }: Spot, hasCorners = false) {
  const { element } = useSketch.getState();
  const { solids } = useServer.getState();
  if (!element || !solids) return undefined;
  const seen = visibleSolids(); // A section view can be moved meanwhile.
  const place = placeOf(sketch)?.plane;
  // It is another object each time.
  const plane = place && [place.at, place.out].flatMap((each) => each.toArray()).join();
  const isKnown =
    known?.plane === plane &&
    known?.solids === solids &&
    known.sketch === sketch.id &&
    known.seen.length === seen.length &&
    known.seen.every((solid, index) => solid === seen[index]);
  if (!known || !isKnown)
    known = {
      solids,
      seen,
      sketch: sketch.id,
      plane,
      parts: partsToTie(seen, sketch),
      sides: sidesToTie(sketch),
    };
  const { x, y } = pixelIn(element, event);
  const lens = lensOf(element);
  const thing = pickThing(known.parts, lens, x, y, true, hasCorners);
  if (thing?.kind === "corner") {
    const edge = edgeAtCorner(sketch, known.parts, thing);
    return edge ? { kind: "edge" as const, name: edge.name } : thing;
  }
  const side = thing?.kind === "edge" ? undefined : sideUnder(known.sides, lens, x, y);
  if (side !== undefined) return { kind: "side" as const, name: side };
  if (thing?.kind === "face" && whyNotTie(currentDocument(), sketch, thing.name)) return undefined;
  return thing;
}

/** Where to draw something outside. What goes on forever is as long as an axis is drawn. */
function asDrawn(shape: OutsideShape, distance: number): Position[] {
  const [a, b] = shape.points;
  if (!b || !shape.endless) return shape.points;
  const line = { at: new Vector3(...halfway(a, b), 0), way: new Vector3(...minus(b, a), 0) };
  line.way.normalize();
  return axisEnds(line, distance).map(({ x, y }): Position => [x, y]);
}

/** What is outside the sketch isn't drawn with it, so this lights it up, and middles too. The axes are. */
export function Lit({ picks, hovered }: { picks: Pick[]; hovered?: Pick }) {
  const sketch = useOpenSketch();
  const distance = useView((view) => view.pose.distance);
  if (!sketch) return null;
  const all = [
    ...picks.map((pick) => ({ pick, color: "selected" })),
    ...(hovered ? [{ pick: hovered, color: "hovered" }] : []),
  ];
  return all.map(({ pick, color }) => {
    const middle = pick.isMiddle && middleOf(sketch, pick.id);
    const shape = isOutside(pick.id) ? edgeCalled(sketch, pick.id) : undefined;
    const [at, end] = (shape && asDrawn(shape, distance)) ?? [];
    const lines = at && end ? (piecesOf(sketch, pick.id) ?? [[at, end]]) : [];
    return (
      <group key={`${pick.id} ${color}`}>
        {middle && <Dot at={[...middle, 0]} color={color} size={12} />}
        {pick.id === "origin" && <Dot at={[0, 0, 0]} color={color} size={14} />}
        {lines.map((line, index) => (
          <WideLine key={index} points={flat(line)} color={color} width={3} onTop />
        ))}
        {at && !end && shape?.radius === undefined && (
          <Dot at={[...at, 0]} color={color} size={12} />
        )}
        {at && shape?.radius !== undefined && (
          <WideLine points={flat(circle(at, shape.radius))} color={color} width={3} onTop />
        )}
      </group>
    );
  });
}

/** The same for all of an edge or line, as it would be projected. */
export function LitEdge({ name, isDashed }: { name: string; isDashed?: boolean }) {
  const sketch = useOpenSketch();
  const seen = sketch && edgeCalled(sketch, name + WHOLE);
  const file = openFile();
  if (!seen || !file) return null;
  const empty = { ...sketch, points: [], shapes: [], constraints: [], dimensions: [] };
  const { points, shapes } = withProjected(file, empty, name, seen).sketch;
  const places = new Map(points.map(({ id, at }) => [id, at]));
  const drawn = linesOf({ ...empty, points, shapes }, { points: places, radii: new Map() });
  return drawn.map((line) => (
    <WideLine
      key={line.id}
      points={flat(line.points)}
      color="hovered"
      width={3}
      onTop
      isDashed={isDashed}
    />
  ));
}

const circle = ([x, y]: Position, radius: number) =>
  Array.from({ length: 65 }, (_, index): Position => {
    const angle = (index / 64) * 2 * Math.PI;
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
  });
