import { Box3, Sphere, Vector3 } from "three";

import type { Position, Sketch, Step } from "@/format";
import { seenDocument } from "@/hiding/leftOut";
import { isMadeBy, isThreadedBy, type Picked, useSelection } from "@/model/selection";
import { madeAxes, madePlanes, madePoints, shownPlane } from "@/plane/bases";
import { visibleSolids } from "@/section/shown";
import type { Solid } from "@/server/shapes";
import { solvedIn } from "@/sketch/built";
import { linesOf } from "@/sketch/lines";
import { type Plane, toSpace } from "@/sketch/plane";
import { itemsOfRule } from "@/sketch/rules";
import { openSketch, useSketch } from "@/sketch/state";
import { useEditing } from "@/sketch/tools/editing/editing";
import { usePiece } from "@/sketch/tools/editing/piece";
import { wholeOf } from "@/state/combining";
import { currentDocument } from "@/state/file";
import { isOfParts, originalsOf } from "@/state/repeating";
import { say } from "@/state/window";

import { fit } from "./orbit";
import { spotPlace } from "./pick";
import { boxOfAll, flyTo, heading, useView, zoomToFit } from "./view";

/* Takes the view to what is selected, from the side it is seen from already. */

/**
 * How much there is to see around something small, as a part of the size of what it is on, and at most
 * in millimeters. Without it, a corner or a short edge would fill the view with nothing.
 */
const AROUND = 0.25;
const MOST_AROUND = 10;

/** Something to look at. */
interface Sight {
  points: Vector3[];
  /** The view shows at least this far around it. */
  around: number;
}

const radiusOf = (box: Box3) => (box.isEmpty() ? 0 : box.getBoundingSphere(new Sphere()).radius);

/** So much around something on a thing of this size. A single point has no size to go by. */
const aroundOn = (points: Vector3[]) =>
  Math.min(radiusOf(new Box3().setFromPoints(points)) * AROUND || MOST_AROUND, MOST_AROUND);

const pointsIn = (numbers: ArrayLike<number>) =>
  Array.from({ length: numbers.length / 3 }, (_, index) =>
    new Vector3().fromArray(numbers, index * 3),
  );

/** The corners of the triangles of these faces. */
const pointsOf = ({ positions, triangles }: Solid, faces: Solid["faces"]) =>
  faces.flatMap(({ start, triangles: count }) =>
    Array.from(triangles.subarray(start * 3, (start + count) * 3), (corner) =>
      new Vector3().fromArray(positions, corner * 3),
    ),
  );

const wholePart = (solids: Solid[], part: string): Sight[] => {
  const document = seenDocument();
  // One that a combine used up is a piece of another part now.
  const id = document ? wholeOf(document, part) : part;
  return solids
    .filter((solid) => solid.id === id)
    .map((solid) => ({ points: pointsOf(solid, solid.faces), around: 0 }));
};

const inSpace = (plane: Plane, points: Position[]) => points.map((at) => toSpace(plane, at));

const drawnIn = (sketch: Sketch) => [
  ...linesOf(sketch).flatMap(({ points }) => points),
  ...solvedIn(sketch).points.values(),
];

function ofStep(step: Step | undefined, solids: Solid[]): Sight[] {
  if (!step) return [];
  if (step.kind === "sketch") {
    const plane = shownPlane(step);
    const points = plane ? inSpace(plane, drawnIn(step)) : [];
    return [{ points, around: aroundOn(points) }];
  }
  const document = currentDocument();
  // Its copies are parts of their own, also those of the arrays in it.
  if (document && isOfParts(step))
    return originalsOf(document, { repeats: [step.id] }).flatMap((id) => wholePart(solids, id));
  // Those are drawn as big at any distance, so what they are among says how much to show.
  const made = [
    ...madePlanes().map(({ id, plane }) => ({ id, at: plane.at })),
    ...madeAxes().map(({ id, line }) => ({ id, at: line.at })),
    ...madePoints(),
  ].filter(({ id }) => id === step.id);
  if (made.length) return made.map(({ at }) => ({ points: [at], around: radiusOf(boxOfAll()) }));
  const faces = solids.flatMap((solid) => {
    const points = pointsOf(
      solid,
      solid.faces.filter((face) => isMadeBy(step.id, face) || isThreadedBy(step.id, face)),
    );
    return points.length ? [{ points, around: aroundOn(pointsIn(solid.positions)) }] : [];
  });
  // Nothing may be left of what it made, but it is still a step of that part.
  if (faces.length || !("part" in step) || step.part === undefined) return faces;
  return wholePart(solids, step.part);
}

/** Where something is that is selected in the view or the list, as far as it can be seen. */
function sightsOf({ kind, part, name }: Picked, solids: Solid[]): Sight[] {
  const document = currentDocument();
  if (kind === "part") return wholePart(solids, part);
  if (kind === "origin") return [{ points: [new Vector3()], around: radiusOf(boxOfAll()) }];
  if (kind === "step")
    return ofStep(
      seenDocument()?.steps.find(({ id }) => id === name),
      solids,
    );
  if (kind === "joint" || kind === "rigid_group") {
    const list = kind === "joint" ? document?.joints : document?.rigid_groups;
    const parts = list?.find(({ id }) => id === name)?.parts ?? [];
    return parts.flatMap((id) => wholePart(solids, id));
  }
  const solid = solids.find(({ id }) => id === part);
  if (!solid) return [];
  const isIt = (each: { name: string }) => each.name === name;
  const points = {
    face: () => pointsOf(solid, solid.faces.filter(isIt)),
    // A section view can leave more than one piece of it.
    edge: () => solid.edges.filter(isIt).flatMap(({ line }) => pointsIn(line)),
    corner: () => solid.corners.filter(isIt).map(({ at }) => new Vector3(...at)),
    spot: () => [new Vector3(...(spotPlace(solid, name) ?? []))],
  }[kind]();
  return [{ points, around: aroundOn(pointsIn(solid.positions)) }];
}

/** Where the things are that are selected in the open sketch, with what a constraint or size is about. */
function inSketch(sketch: Sketch, plane: Plane, selected: string[]): Sight[] {
  const ids = new Set(selected.flatMap((id) => [id, ...itemsOfRule(sketch, id)]));
  const { piece } = usePiece.getState();
  const cut = piece?.cut && ids.delete(piece.id) ? piece.cut.piece : [];
  const lines = linesOf(sketch).filter(({ id }) => ids.has(id));
  const points = [...solvedIn(sketch).points].flatMap(([id, at]) => (ids.has(id) ? [at] : []));
  const origin: Position[] = ids.has("origin") ? [[0, 0]] : [];
  const at = [...cut, ...origin, ...lines.flatMap((line) => line.points), ...points];
  return [{ points: inSpace(plane, at), around: aroundOn(inSpace(plane, drawnIn(sketch))) }];
}

/** With nothing selected it shows everything, as Zoom to fit does. */
export function zoomToSelection() {
  const { open } = useSketch.getState();
  const sketch = openSketch();
  const items = open && sketch ? useEditing.getState().selected : [];
  // Rows of the list can still be selected beside an open sketch.
  const things = items.length ? [] : useSelection.getState().selected;
  const solids = things.length ? visibleSolids() : [];
  const sights =
    open && sketch && items.length
      ? inSketch(sketch, open.place.plane, items)
      : things.flatMap((thing) => sightsOf(thing, solids));
  const seen = sights.filter(({ points }) => points.length);
  if (seen.length) {
    const box = new Box3().setFromPoints(seen.flatMap(({ points }) => points));
    const around = Math.max(...seen.map((sight) => sight.around));
    flyTo(fit(heading().pose, box, useView.getState().aspect, around));
    return;
  }
  zoomToFit();
  if (items.length || things.length)
    say("What is selected isn't in the view, so this shows everything.");
}
