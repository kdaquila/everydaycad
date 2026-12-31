import type { Position, Sketch } from "@/format";
import { visibleSolids } from "@/section/shown";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { axisNear } from "@/sketch/axes";
import { solvedIn } from "@/sketch/built";
import { lengthOf, minus } from "@/sketch/handles";
import { linesOf } from "@/sketch/lines";
import { edgeCalled, isOutside, partsToTie, whyNotTie, WHOLE } from "@/sketch/outside";
import { flat } from "@/sketch/Planes";
import { withProjected } from "@/sketch/projecting";
import { useOpenSketch, useSketch } from "@/sketch/state";
import type { Spot } from "@/sketch/tools";
import { currentDocument, openFile } from "@/state/file";
import { lensOf, pixelIn } from "@/view/lens";
import { Dot } from "@/view/Parts";
import { pick as pickThing } from "@/view/pick";
import { WideLine } from "@/view/WideLine";

import { itemUnder, LINE_REACH } from "../editing/editing";
import { type Kind, type Pick, pickOf } from "./pairing";

/* Finding and showing what is picked for a constraint or dimension. */

/** The middle of a line counts within this many pixels. */
const MIDDLE_REACH = 9;

function middleOf(sketch: Sketch, id: string): Position | undefined {
  const line = sketch.shapes.find((shape) => shape.id === id);
  const { points } = solvedIn(sketch);
  const ends =
    line?.kind === "line"
      ? [points.get(line.start), points.get(line.end)]
      : isOutside(id)
        ? edgeCalled(sketch, id)?.points
        : undefined;
  const [a, b] = ends ?? [];
  return a && b && [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/**
 * What the mouse is on, of these kinds. Those of the sketch win over edges of parts, and those over
 * the axes, which can be clicked somewhere else too. Faces come last, as they are big. With
 * `hasMiddles`, the middle of a line is something else than the line.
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
  const thing = outsideUnder(sketch, spot);
  const outside = thing && pickOf(sketch, thing.name);
  const found = outside && fits(outside) ? withMiddle(outside) : undefined;
  const axis = axisNear(spot.exact, LINE_REACH * spot.pixel);
  if (axis && kinds.includes("line") && (!found || thing?.kind === "face"))
    return { id: axis, kind: "line" } satisfies Pick;
  return found;
}

/** The edge under the mouse, and why this sketch can't have it if that is so. */
export function edgeUnder(
  sketch: Sketch,
  spot: Spot,
): { name: string; problem?: string } | undefined {
  const { element } = useSketch.getState();
  if (!element) return undefined;
  const thing = outsideUnder(sketch, spot);
  if (thing?.kind === "edge") return { name: thing.name };
  const { x, y } = pixelIn(element, spot.event);
  const other = pickThing(visibleSolids(), lensOf(element), x, y, true, false);
  const problem = other?.kind === "edge" && whyNotTie(currentDocument(), sketch, other.name);
  return other && problem ? { name: other.name, problem } : undefined;
}

/** The parts without edges that the sketch can't be tied to. Worked out again only for new ones. */
let known:
  | { solids: unknown; seen: Solid[]; sketch: string; parts: ReturnType<typeof partsToTie> }
  | undefined;

/** The edge under the mouse, or the face if it stands straight up from the sketch. */
function outsideUnder(sketch: Sketch, { event }: Spot) {
  const { element } = useSketch.getState();
  const { solids } = useServer.getState();
  if (!element || !solids) return undefined;
  const seen = visibleSolids(); // A section view can be moved meanwhile.
  const isKnown =
    known?.solids === solids &&
    known.sketch === sketch.id &&
    known.seen.length === seen.length &&
    known.seen.every((solid, index) => solid === seen[index]);
  if (!known || !isKnown)
    known = { solids, seen, sketch: sketch.id, parts: partsToTie(seen, sketch) };
  const { x, y } = pixelIn(element, event);
  const thing = pickThing(known.parts, lensOf(element), x, y, true, false);
  if (thing?.kind === "face" && whyNotTie(currentDocument(), sketch, thing.name)) return undefined;
  return thing;
}

/** What is outside the sketch isn't drawn with it, so this lights it up, and middles too. The axes are. */
export function Lit({ picks, hovered }: { picks: Pick[]; hovered?: Pick }) {
  const sketch = useOpenSketch();
  if (!sketch) return null;
  const all = [
    ...picks.map((pick) => ({ pick, color: "selected" })),
    ...(hovered ? [{ pick: hovered, color: "hovered" }] : []),
  ];
  return all.map(({ pick, color }) => {
    const middle = pick.isMiddle && middleOf(sketch, pick.id);
    const shape = isOutside(pick.id) ? edgeCalled(sketch, pick.id) : undefined;
    const [at, end] = shape?.points ?? [];
    return (
      <group key={`${pick.id} ${color}`}>
        {middle && <Dot at={[...middle, 0]} color={color} size={12} />}
        {pick.id === "origin" && <Dot at={[0, 0, 0]} color={color} size={14} />}
        {at && end && <WideLine points={flat([at, end])} color={color} width={3} onTop />}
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

/** The same for all of an edge, as it would be projected. */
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
