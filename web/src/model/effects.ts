import type { EcadDocument } from "@/format";
import type { PlaneShape, Problem, SketchShape } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";

/*
 * What a change did to the steps that it wasn't about, by comparing two rebuilds. `effects.py` does
 * the same for the Python API.
 */

export interface Effects {
  /** Steps that are somewhere else now: sketches, planes, axes, points and coordinate systems. */
  moved: string[];
  /** Parts with another shape now, such as one with an extrude that goes up to a face that moved. */
  reshaped: string[];
  /** What is wrong now and wasn't before, also with copies of its parts. */
  broken: Problem[];
}

const SAME = 1e-5; // mm, and for directions. Less than this is rounding.
const SOLVED = 1e-4; // mm. The solver doesn't come closer than this every time.

type Place = readonly [number, number, number];

const isApart = (a: Place, b: Place) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > SAME;

const isOtherPlane = ({ plane: a }: PlaneShape, { plane: b }: PlaneShape) =>
  isApart(a.at, b.at) || isApart(a.x, b.x) || isApart(a.y, b.y);

/** Its plane, or its points or circles on that, as when it is tied to an edge that moved. */
const isOtherSketch = (a: SketchShape, b: SketchShape) =>
  isOtherPlane(a, b) ||
  Object.entries(a.points).some(([id, [x, y]]) => {
    const now = b.points[id];
    return now && Math.hypot(now[0] - x, now[1] - y) > SOLVED;
  }) ||
  Object.entries(a.radii).some(
    ([id, radius]) => Math.abs((b.radii[id] ?? radius) - radius) > SOLVED,
  );

type AxisPlace = { at: Place; way: Place };

/** An axis goes on for ever, so sliding along itself changes nothing. */
function isOtherLine(a: AxisPlace, b: AxisPlace) {
  const [x, y, z] = [b.at[0] - a.at[0], b.at[1] - a.at[1], b.at[2] - a.at[2]];
  const [u, v, w] = a.way;
  return isApart(a.way, b.way) || Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) > SAME;
}

/** The ids of the things in both lists that are different. */
function different<Thing extends { id: string }>(
  before: Thing[] = [],
  after: Thing[] = [],
  isOther: (a: Thing, b: Thing) => boolean,
) {
  const was = new Map(before.map((thing) => [thing.id, thing]));
  return after.flatMap((thing) => {
    const old = was.get(thing.id);
    return old && isOther(old, thing) ? [thing.id] : [];
  });
}

/** The lowest and highest x, y and z of a part. */
function boxOf({ positions }: Solid) {
  const [low, high] = [
    [Infinity, Infinity, Infinity],
    [-Infinity, -Infinity, -Infinity],
  ];
  positions.forEach((value, index) => {
    const way = index % 3;
    low[way] = Math.min(low[way]!, value);
    high[way] = Math.max(high[way]!, value);
  });
  return [...low, ...high];
}

/**
 * A part that only moved along with what it is on keeps its volume. One that goes up to something can
 * change without that, so there the outside counts too.
 */
function isReshaped(was: Solid, now: Solid, reaches: boolean) {
  if (was === now || was.key === now.key) return false;
  if (Math.abs(was.volume - now.volume) > Math.max(1e-4, 1e-7 * was.volume)) return true;
  if (!reaches) return false;
  const before = boxOf(was);
  return boxOf(now).some((value, index) => Math.abs(value - before[index]!) > 1e-4);
}

/**
 * What is different in this document, which is the one from after the change. `parts` are those whose
 * shape was changed on purpose, which counts for their copies too, and `sketch` is the one whose lines were.
 */
export function compareBuilds(
  before: Solids,
  after: Solids,
  document: EcadDocument,
  parts: ReadonlySet<string> = new Set(),
  sketch?: string,
): Effects {
  const moved = new Set([
    ...different(before.sketches, after.sketches, isOtherSketch),
    ...different(before.planes, after.planes, isOtherPlane),
    ...different(before.ucs, after.ucs, isOtherPlane),
    ...different<AxisPlace & { id: string }>(before.axes, after.axes, isOtherLine),
    ...different(before.points, after.points, (a, b) => isApart(a.at, b.at)),
  ]);
  const reaching = new Set(
    document.steps.flatMap((step) =>
      step.kind === "extrude" && (step.extent.kind === "next" || step.extent.kind === "face")
        ? [step.part]
        : [],
    ),
  );
  const reshaped = new Set(
    different(before.parts, after.parts, (was, now) => isReshaped(was, now, reaching.has(now.id))),
  );
  // Copies follow their original, so nobody has to be told that they changed as well.
  const meant = new Set(parts);
  for (let size = -1; size !== meant.size;) {
    ({ size } = meant);
    for (const step of document.steps)
      if (step.kind === "insert" && meant.has(step.original)) meant.add(step.part);
  }
  const known = new Set(before.problems.map(spotOf));
  return {
    moved: document.steps.map(({ id }) => id).filter((id) => id !== sketch && moved.has(id)),
    reshaped: document.parts.map(({ id }) => id).filter((id) => reshaped.has(id) && !meant.has(id)),
    broken: after.problems.filter(
      (each) => each.where.startsWith("documents/") && !known.has(spotOf(each)),
    ),
  };
}

/**
 * The place to know a problem again by. A fillet or chamfer that can't be made says it at the size
 * or at an edge, whichever is the way out, and that can change.
 */
export const spotOf = ({ where, choices }: Problem) =>
  choices?.length ? where : where.replace(/^(documents\/[^/]+\/steps\/[^/]+\/groups)\/.*/, "$1");

/** The id of the step that a problem is about, if it is about one. */
export const stepOf = ({ where }: Problem) => /^documents\/[^/]+\/steps\/([^/]+)/.exec(where)?.[1];

/** The joint that a problem is about. */
export const jointOf = ({ where }: Problem) =>
  /^documents\/[^/]+\/joints\/([^/]+)/.exec(where)?.[1];

/** The rigid group that a problem is about. */
export const rigidGroupOf = ({ where }: Problem) =>
  /^documents\/[^/]+\/rigid_groups\/([^/]+)/.exec(where)?.[1];
