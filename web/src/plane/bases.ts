import { useMemo } from "react";
import { Vector3 } from "three";

import type { EcadDocument, PartPlace, Sketch } from "@/format";
import { fits } from "@/model/fits";
import { describe, stepsIn } from "@/model/names";
import { notHidden, useHidingNow } from "@/hiding/look";
import { places, shownParts, usePlaces } from "@/model/open";
import { isOnlyCounted, type Picked } from "@/model/selection";
import { placingOf, pointIn, wayIn } from "@/move/placing";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { placeOf, solvedIn } from "@/sketch/built";
import { ORIGIN_PLANES, type Plane, planeOf, toSpace } from "@/sketch/plane";
import { baseDocument } from "@/saving/made";
import { homeOf } from "@/state/belonging";
import { isMarker } from "@/state/edits";
import { currentDocument, sketchIn, useCurrentDocument } from "@/state/file";

import { edgePlane, endsOf, linePlane } from "./lean";
import { edgeLine, type Line, middlePlane, upward } from "./maths";
import type { Base, Kind, Taken } from "./state";

/* What planes, axes, points and coordinate systems can be measured from, and where that is. */

/** A plane that a step made, or the x and y of a UCS. */
export interface MadePlane {
  /** What the file calls it, such as pin-plane/plane. */
  on: string;
  id: string;
  name: string;
  part?: string;
  plane: Plane;
}

/** A plane of a part, where that part is now. */
export function placedPlane({ at, x, y, out }: Plane, place: PartPlace | undefined): Plane {
  if (!place) return { at, x, y, out };
  const placing = placingOf(place);
  const [ownX, ownY, ownOut] = [x, y, out].map((way) => wayIn(placing, way));
  return { at: pointIn(placing, at), x: ownX!, y: ownY!, out: ownOut! };
}

/** Every plane and UCS in the document that the engine could place, where the parts are now. */
export function madePlanes(
  document: EcadDocument | undefined = currentDocument(),
  solids: Solids | null = useServer.getState().solids,
  partAt = places(),
): MadePlane[] {
  const built = [...(solids?.planes ?? []), ...(solids?.ucs ?? [])];
  const found = new Map(built.map(({ id, plane }) => [id, plane]));
  return (document?.steps ?? []).flatMap((step) => {
    const plane = step.kind === "plane" || step.kind === "ucs" ? found.get(step.id) : undefined;
    if (!plane) return [];
    const { id, name, part, kind } = step;
    return [
      { on: `${id}/${kind}`, id, name, part, plane: placedPlane(planeOf(plane), partAt(part)) },
    ];
  });
}

/** The same, where the steps drew them, which is where a sketch goes. */
export const drawnPlanes = () => madePlanes(undefined, undefined, () => undefined);

/** Those to pick from, so not those of a hidden part. */
export function useMadePlanes() {
  const document = useCurrentDocument();
  const solids = useServer((state) => state.solids);
  const partAt = usePlaces();
  const hiding = useHidingNow();
  return useMemo(
    () => notHidden(madePlanes(document, solids, partAt), hiding),
    [document, solids, partAt, hiding],
  );
}

/** An axis that a step made. */
export interface MadeAxis {
  on: string;
  id: string;
  line: Line;
}

/** Every axis in the document that the engine could place. */
export function madeAxes(
  document: EcadDocument | undefined = currentDocument(),
  solids: Solids | null = useServer.getState().solids,
  partAt = places(),
): (MadeAxis & { part?: string })[] {
  const built = new Map(solids?.axes?.map((axis) => [axis.id, axis]));
  return (document?.steps ?? []).flatMap((step) => {
    const found = step.kind === "axis" ? built.get(step.id) : undefined;
    if (!found) return [];
    const placing = placingOf(partAt(step.part));
    const line = {
      at: pointIn(placing, new Vector3(...found.at)),
      way: wayIn(placing, new Vector3(...found.way)),
    };
    return [{ on: `${step.id}/axis`, id: step.id, part: step.part, line }];
  });
}

/** Every point in the document that a step made and the engine could place. */
export function madePoints(
  document: EcadDocument | undefined = currentDocument(),
  solids: Solids | null = useServer.getState().solids,
  partAt = places(),
) {
  const built = new Map(solids?.points?.map(({ id, at }) => [id, at]));
  return (document?.steps ?? []).flatMap((step) => {
    const found = step.kind === "point" ? built.get(step.id) : undefined;
    if (!found) return [];
    const at = pointIn(placingOf(partAt(step.part)), new Vector3(...found));
    return [{ on: `${step.id}/point`, id: step.id, part: step.part, at }];
  });
}

/** The document's own axes. */
export const ORIGIN_AXES: Record<string, Line> = {
  X: { at: new Vector3(), way: new Vector3(1, 0, 0) },
  Y: { at: new Vector3(), way: new Vector3(0, 1, 0) },
  Z: { at: new Vector3(), way: new Vector3(0, 0, 1) },
};

/** The point or shape of a sketch in a name such as row/l1. */
export function itemIn(on: string, document = currentDocument()) {
  const [id, item, ...more] = on.split("/");
  const sketch = more.length ? undefined : sketchIn(document, id);
  const shape = sketch?.shapes.find((each) => each.id === item);
  const point = sketch?.points.find((each) => each.id === item);
  return sketch && (shape || point) ? { sketch, shape, point } : undefined;
}

/** The plane of a sketch where the view has it, which is along with its part. */
export function shownPlane(sketch: Sketch): Plane | undefined {
  const place = placeOf(sketch);
  return place && placedPlane(place.plane, places()(homeOf(sketch, baseDocument())));
}

/** Where a line such as row/l1 is: the plane of its sketch, and its ends in there. */
export function lineAt(on: string) {
  const { sketch, shape } = itemIn(on) ?? {};
  const place = sketch && shownPlane(sketch);
  if (!place || shape?.kind !== "line") return undefined;
  const { points } = solvedIn(sketch);
  const [start, end] = [points.get(shape.start), points.get(shape.end)];
  return start && end ? { plane: place, start, end } : undefined;
}

/** The center of a circle or arc such as row/c1, or a point such as row/p1. */
function dotAt(on: string) {
  const { sketch, shape, point } = itemIn(on) ?? {};
  const place = sketch && shownPlane(sketch);
  const id = shape && "center" in shape ? shape.center : point?.id;
  const at = place && id !== undefined ? solvedIn(sketch).points.get(id) : undefined;
  return place && at && { at: toSpace(place, at), way: place.out.clone() };
}

/** The only thing that a name fits, with its place in the list. */
function only<Thing extends object>(
  name: string,
  things: Thing[],
  { faces }: Solid,
  sides: (thing: Thing) => { names?: string[]; faces?: number[]; beside: number[] },
) {
  const found = things.flatMap((thing, index) => (fits(name, sides(thing), faces) ? [index] : []));
  return found.length === 1 ? found[0] : undefined;
}

const faceCalled = (name: string, solid: Solid) => only(name, solid.faces, solid, (face) => face);
const edgeCalled = (name: string, solid: Solid) => only(name, solid.edges, solid, (edge) => edge);

/** The first answer that a part in the view gives. */
function inParts<Answer>(ask: (solid: Solid) => Answer | undefined) {
  for (const { solid } of shownParts()) {
    const answer = ask(solid);
    if (answer !== undefined) return answer;
  }
  return undefined;
}

const faceAt = (name: string) =>
  inParts((solid) => {
    const index = faceCalled(name, solid);
    return index === undefined ? undefined : solid.faces[index];
  });
const edgeAt = (name: string) =>
  inParts((solid) => {
    const index = edgeCalled(name, solid);
    return index === undefined ? undefined : solid.edges[index];
  });

/** Whether a name is of a sketch line or an edge. Some edges go by a point, such as plate/p1. */
export const isLine = (on: string) =>
  sketchIn(currentDocument(), on.split("/")[0]) !== undefined ||
  on.includes(" & ") ||
  edgeAt(on) !== undefined;

/** The lines that show which face or edge was picked: the edge, or all of those around the face. */
export const outlineOf = (on: string): Float32Array[] =>
  inParts((solid) => {
    const face = faceCalled(on, solid);
    if (face !== undefined)
      return solid.edges.filter(({ faces }) => faces.includes(face)).map(({ line }) => line);
    const edge = edgeCalled(on, solid);
    return edge === undefined ? undefined : [solid.edges[edge]!.line];
  }) ?? [];

/** Where something flat is, or a line to lean from. Nothing if it is gone or not built yet. */
export function frameOf({ on, face }: Base): Plane | undefined {
  if (ORIGIN_PLANES[on]) return ORIGIN_PLANES[on];
  const made = madePlanes().find((each) => each.on === on);
  if (made) return made.plane;
  const line = lineAt(on);
  if (line) return linePlane(line.plane, line.start, line.end);
  if (!face) {
    const plane = faceAt(on)?.plane;
    return plane && planeOf(plane);
  }
  return inParts((solid) => {
    const [side, edge] = [faceCalled(face, solid), edgeCalled(on, solid)];
    return side === undefined || edge === undefined ? undefined : edgePlane(solid, edge, side);
  });
}

/** The axis of a round face, halfway along it, and how far out the face is. */
export function cylinderAt(on: string) {
  const { axis, center, radius } = faceAt(on) ?? {};
  if (!axis || !center || radius === undefined) return undefined;
  return { line: { at: new Vector3(...center), way: upward(new Vector3(...axis)) }, radius };
}

/** Where something straight is, and which way it points. The middle of an edge, line or round face. */
export function straightAt(on: string): Line | undefined {
  if (ORIGIN_AXES[on]) return ORIGIN_AXES[on];
  const axis = madeAxes().find((each) => each.on === on);
  if (axis) return axis.line;
  const made = madePlanes().find((each) => each.on === on);
  if (made) return { at: made.plane.at, way: made.plane.out };
  const line = lineAt(on);
  if (line) {
    const [start, end] = [toSpace(line.plane, line.start), toSpace(line.plane, line.end)];
    return { at: start.clone().lerp(end, 0.5), way: end.sub(start).normalize() };
  }
  if (itemIn(on)) return dotAt(on);
  const edge = edgeAt(on);
  return edge ? edgeLine(edge) : cylinderAt(on)?.line;
}

/** The point that stands for something straight or round: halfway along it, or its center. */
export function middleOf(on: string): Base {
  const edge = edgeAt(on);
  const isStraight = edge ? endsOf(edge) !== undefined : itemIn(on)?.shape?.kind === "line";
  return { as: "spot", at: isStraight ? "middle" : "center", on };
}

/** The middle between two flat faces, as far along it as their own middles are. */
export function halfwayAt(one: string, two: string): Plane | undefined {
  const [first, second] = [frameOf({ as: "flat", on: one }), frameOf({ as: "flat", on: two })];
  const [a, b] = [one, two].map((on) => spotOf({ as: "spot", at: "center", on }));
  if (!first || !second || !a || !b) return undefined;
  const middle = middlePlane(first, second);
  const at = a.clone().lerp(b, 0.5);
  return {
    ...middle,
    at: at.addScaledVector(middle.out, middle.at.clone().sub(at).dot(middle.out)),
  };
}

/** Where a point is. */
export function spotOf({ on, at }: Base): Vector3 | undefined {
  if (on === "origin") return new Vector3();
  if (at === "middle") return straightAt(on)?.at;
  if (at === "center") {
    const center = faceAt(on)?.center;
    return center ? new Vector3(...center) : straightAt(on)?.at;
  }
  if (at === "corner") {
    const corner = inParts((solid) => {
      const index = only(on, solid.corners, solid, (each) => each);
      return index === undefined ? undefined : solid.corners[index];
    });
    return corner && new Vector3(...corner.at);
  }
  const made = [
    ...madePoints(),
    ...madePlanes().map(({ on: name, plane }) => ({ on: name, at: plane.at })),
  ];
  return made.find((each) => each.on === on)?.at ?? dotAt(on)?.at;
}

/** What a direction goes by: something flat, or else something straight. */
export const directionAt = (base: Base) =>
  // The file doesn't say which it is, and a round face looks like a flat one there.
  (base.as === "flat" ? frameOf(base) : undefined) ?? straightAt(base.on);

/** Whether the view has it, so that a preview can be drawn. */
export const isInView = (base: Base) =>
  (base.as === "spot" ? spotOf(base) : directionAt(base)) !== undefined;

/** The flat faces beside an edge that have a name of their own. */
function flatSides(solid: Solid, edge: Solid["edges"][number]) {
  return edge.faces
    .map((index) => solid.faces[index])
    .filter((face) => face?.plane && !isOnlyCounted(face.name))
    .map((face) => face!.name);
}

// What a click can mean

/** The rest that something can be taken as, apart from what comes first. */
const taken = (part: string | undefined, [first, ...or]: [Base, ...Base[]]): Taken => ({
  ...first,
  ...(part !== undefined && { part }),
  ...(or.length > 0 && { or }),
});

/** XY, XZ or YZ. For a UCS it is also the place where the document's own 0, 0 is. */
export const pickOrigin = (kind: Kind, on: string): Taken => {
  if (on === "origin") return { as: "spot", at: "point", on };
  if (ORIGIN_AXES[on])
    return taken(undefined, [
      { as: "straight", on },
      ...(kind === "ucs" ? [{ as: "spot", at: "point", on: "origin" } satisfies Base] : []),
    ]);
  return taken(undefined, [
    { as: "flat", on },
    ...(kind === "ucs" ? [{ as: "spot", at: "point", on: "origin" } satisfies Base] : []),
  ]);
};

/** What another step made, by its name. */
export function pickMade(kind: Kind, on: string, part?: string): Taken {
  const spot: Base = { as: "spot", at: "point", on };
  if (on.endsWith("/point")) return taken(part, [spot]);
  if (on.endsWith("/axis")) return taken(part, [{ as: "straight", on }]);
  const flat: Base = { as: "flat", on };
  if (on.endsWith("/plane")) return taken(part, kind === "ucs" ? [flat, spot] : [flat]);
  return taken(
    part,
    kind === "point" ? [spot, flat, { as: "straight", on }] : [flat, spot, { as: "straight", on }],
  );
}

/** A point or shape of a sketch, or nothing if this kind has no use for it. */
export function pickInSketch(kind: Kind, on: string, part?: string): Taken | undefined {
  const { shape, point } = itemIn(on) ?? {};
  if (point) return taken(part, [{ as: "spot", at: "point", on }]);
  if (shape?.kind === "line") return straightPick(kind, part, { as: "line", on });
  return shape && "center" in shape ? roundPick(kind, part, on) : undefined;
}

/** An edge or a line: a direction, or the point halfway. */
function straightPick(kind: Kind, part: string | undefined, line: Base): Taken {
  const middle: Base = { as: "spot", at: "middle", on: line.on };
  if (kind === "point") return taken(part, [middle, line]);
  return taken(part, kind === "ucs" ? [line, middle] : [line]);
}

/** A round edge or a circle: the line through its center, or the center. */
function roundPick(kind: Kind, part: string | undefined, on: string): Taken {
  const [line, center]: Base[] = [
    { as: "straight", on },
    { as: "spot", at: "center", on },
  ];
  return taken(part, kind === "point" ? [center!, line!] : [line!, center!]);
}

/** Something that was picked in the view or the list, or why it can't be. */
export function pickOf(kind: Kind, thing: Picked): Taken | string {
  const { part, name } = thing;
  const step = currentDocument()?.steps.find(({ id }) => id === name);
  if (thing.kind === "origin") return pickOrigin(kind, name);
  if (thing.kind === "step")
    return isMarker(step) ? pickMade(kind, `${name}/${step.kind}`, step.part) : PICK[kind];
  const solid = shownParts().find((shown) => shown.solid.id === part)?.solid;
  if (thing.kind === "corner")
    return isOnlyCounted(name) ? TWINS : taken(part, [{ as: "spot", at: "corner", on: name }]);
  if (thing.kind === "face") {
    const face = solid?.faces.find((each) => each.name === name);
    if (!face) return PICK[kind];
    if (isOnlyCounted(name)) return TWINS;
    const flat: Base = { as: "flat", on: name };
    const center: Base = { as: "spot", at: "center", on: name };
    if (face.plane) return taken(part, kind === "ucs" ? [flat, center] : [flat]);
    if (!face.axis) return "That face isn't flat, and it isn't part of a cylinder either.";
    const round: Base = { as: "round", on: name };
    if (kind === "point") return taken(part, [center, round]);
    return taken(part, kind === "ucs" ? [round, center] : [round]);
  }
  const edge = thing.kind === "edge" ? solid?.edges.find((each) => each.name === name) : undefined;
  if (!solid || !edge) return PICK[kind];
  if (isOnlyCounted(name)) return TWINS;
  if (!endsOf(edge))
    return edge.center ? roundPick(kind, part, name) : "That edge is neither straight nor round.";
  const faces = flatSides(solid, edge);
  if (kind !== "plane") return straightPick(kind, part, { as: "line", on: name });
  // Without a flat side, a plane can only be square to it.
  return faces[0]
    ? straightPick(kind, part, { as: "line", on: name, face: faces[0], faces })
    : taken(part, [{ as: "straight", on: name }]);
}

export const PICK: Record<Kind, string> = {
  plane:
    "Pick what to measure from: a plane, a flat or round face, an edge, a line, or three points.",
  axis: "Pick an edge, a line, something round, two points or two flat faces.",
  point: "Pick a corner, a point, an edge, something round or a flat face.",
  ucs: "Pick where it goes: a corner, a point, an edge, a face or something round.",
};
const TWINS =
  "Something else looks just like this, so the file couldn't tell them apart. Pick another.";

/** The faces to choose from for an edge that is in the file already. */
export function sidesOf({ on, face }: Base) {
  if (!face) return undefined;
  for (const { solid } of shownParts()) {
    const [edge, own] = [edgeCalled(on, solid), faceCalled(face, solid)];
    if (edge === undefined || own === undefined) continue;
    // The name in the file still means this one, so it stays as it is.
    return flatSides(solid, solid.edges[edge]!).map((name) =>
      name === solid.faces[own]!.name ? face : name,
    );
  }
  return [face];
}

/** Whether the steps that it names are still there, and the line or point if it is one. */
export function isInFile(
  { on, face = "" }: Pick<Base, "on" | "face">,
  document = currentDocument(),
) {
  const ids = new Set(document?.steps.map(({ id }) => id));
  if (!stepsIn(`${on} ${face}`).every((id) => ids.has(id ?? ""))) return false;
  const isOnSketch = sketchIn(document, on.split("/")[0]) !== undefined;
  return !isOnSketch || itemIn(on, document) !== undefined;
}

/** Whether something was made by this step or a later one, so that the step can't be based on it. */
export function isAfter({ on, face = "" }: Pick<Base, "on" | "face">, id: string | undefined) {
  const steps = currentDocument()?.steps ?? [];
  const own = steps.findIndex((step) => step.id === id);
  if (own < 0) return false;
  return stepsIn(`${on} ${face}`).some(
    (name) => steps.findIndex((step) => step.id === name) >= own,
  );
}

const SHAPES = { line: "Line", circle: "Circle", arc: "Arc", curve: "Curve", conic: "Conic curve" };

/** Whether it is on a face, an edge or a corner. */
function kindOf({ as = "flat", at, on, face }: Partial<Base> & { on: string }) {
  const isEdge = face !== undefined || (as === "spot" ? at === "middle" : as !== "flat");
  const isRoundEdge = at === "center" && on.includes(" & ");
  return at === "corner" ? "corner" : (isEdge && as !== "round") || isRoundEdge ? "edge" : "face";
}

/** The face, edge or corner that a pick is on, for the view to light up. A sketch has none. */
export const thingOf = (
  pick: (Partial<Base> & { on: string }) | undefined,
  document: EcadDocument | undefined,
): Picked | undefined =>
  pick?.on.includes("/") && !itemIn(pick.on, document)
    ? { kind: kindOf(pick), part: pick.part ?? "", name: pick.on }
    : undefined;

/** What to call it, such as "Top of Base", "Line of Row" or "Center of Top of Base". */
export function nameOf(
  { as = "flat", at, on, face, part = "" }: Partial<Base> & { on: string },
  document: EcadDocument | undefined,
) {
  if (on === "origin") return "Origin";
  if (ORIGIN_PLANES[on]) return `${on} plane`;
  if (ORIGIN_AXES[on]) return `${on} axis`;
  const { sketch, shape } = itemIn(on, document) ?? {};
  const kind = kindOf({ as, at, on, face });
  const name = sketch
    ? `${shape ? (shape.name ?? SHAPES[shape.kind]) : "Point"} of ${sketch.name}`
    : describe({ kind, part, name: on }, document);
  if (as !== "spot" || (at !== "middle" && at !== "center")) return name;
  // "Between Base and Hole" doesn't go after "of".
  const it = name.replace(/^Between /, "the edge between ");
  return `${at === "middle" ? "Middle" : "Center"} of ${it}`;
}
