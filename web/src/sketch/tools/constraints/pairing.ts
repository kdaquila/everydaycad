import type { EcadFile, Position, Sketch } from "@/format";
import { BOTH_FIXED, isAxis, isFixed, whyNotAxis } from "@/sketch/axes";
import { solvedIn } from "@/sketch/built";
import { readMarker } from "@/sketch/markers";
import { edgeCalled, isOutside } from "@/sketch/outside";
import { endsAt, partnerOf, typeOf } from "@/sketch/handles";
import type { Constraint } from "@/sketch/rules";
import { withSides } from "@/sketch/whichSide";
import { whyNotType, withoutOwnPoints } from "@/sketch/tools/editing/reshape";
import { newItemId } from "@/state/edits";

/* What each constraint can hold, and which one comes out of what is picked. */

/** A "curve" is one with handles, or a conic. */
export type Kind = "point" | "line" | "round" | "curve";

/** Something picked for a constraint. */
export interface Pick {
  id: string;
  kind: Kind;
  /** Whether a line was picked at its middle. */
  isMiddle?: boolean;
}

export type ToolId =
  | "coincident"
  | "level"
  | "tangent"
  | "equal"
  | "parallel"
  | "perpendicular"
  | "symmetric"
  | "regular";

type WithoutId<Each> = Each extends unknown ? Omit<Each, "id"> : never;
export type NewRule = WithoutId<Constraint>;

/**
 * What the picks so far come to: finished, or why not, or nothing if there is more to pick. A curve
 * goes on smoothly from another thing by the type of the point they share, so that takes no constraint.
 * Two ends become one point, which takes none either.
 */
export type Outcome =
  | { rules: NewRule[] }
  | { problem: string }
  | { smooth: string }
  | { join: [string, string] }
  | undefined;

/** What an id is to a constraint. */
export function kindOf(sketch: Sketch, id: string): Kind | undefined {
  if (id === "origin" || sketch.points.some((point) => point.id === id)) return "point";
  if (isAxis(id)) return "line";
  if (isOutside(id)) {
    const shape = edgeCalled(sketch, id);
    if (!shape) return undefined;
    if (shape.radius !== undefined) return "round";
    return shape.points.length === 2 ? "line" : "point";
  }
  const shape = sketch.shapes.find((each) => each.id === id);
  if (shape?.kind === "line") return "line";
  if (!shape) return undefined;
  return shape.kind === "circle" || shape.kind === "arc" ? "round" : "curve";
}

export const pickOf = (sketch: Sketch, id: string): Pick | undefined => {
  const kind = kindOf(sketch, id);
  return kind && { id, kind };
};

const pair = (kind: "coincident" | "midpoint" | "tangent" | "equal", a: string, b: string) =>
  ({ kind, items: [a, b] }) satisfies NewRule;

/** The point that a circle, arc or round edge is around. Outside there is no point to name. */
function centerOf(sketch: Sketch, id: string) {
  const shape = sketch.shapes.find((each) => each.id === id);
  return shape?.kind === "circle" || shape?.kind === "arc" ? shape.center : undefined;
}

function coincident(sketch: Sketch, picks: Pick[]): Outcome {
  const [a, b] = picks;
  if (!a || !b) return undefined;
  const [point, other] = a.kind === "point" ? [a, b] : [b, a];
  if (point.kind === "point") {
    if (other.kind === "line" && other.isMiddle)
      return { rules: [pair("midpoint", point.id, other.id)] };
    const areEnds = [point, other].every(({ id }) => endsAt(sketch, id).length);
    if (areEnds) return { join: [a.id, b.id] };
    return { rules: [pair("coincident", point.id, other.id)] };
  }
  if (a.kind === "line" && b.kind === "line") {
    if (a.isMiddle)
      return { problem: "The middle of a line goes with a point. Press Esc to start over." };
    return { rules: [pair("coincident", a.id, b.id)] };
  }
  if (a.kind === "curve" || b.kind === "curve")
    return { problem: "Only a point can be put on a curve. To let them touch, use Tangent." };
  if (a.kind === "round" && b.kind === "round") {
    const centers = [centerOf(sketch, a.id), centerOf(sketch, b.id)];
    // The engine knows the centers of round edges, but they have no name.
    if (!centers[0] || !centers[1]) return { rules: [pair("coincident", a.id, b.id)] };
    if (centers[0] === centers[1]) return { problem: "These share a center already." };
    return { rules: [pair("coincident", centers[0], centers[1])] };
  }
  const [round, line] = a.kind === "round" ? [a, b] : [b, a];
  const center = centerOf(sketch, round.id);
  if (line.isMiddle && center) return { rules: [pair("midpoint", center, line.id)] };
  return {
    problem: "To put a circle on a line, click its center. To let them touch, use Tangent.",
  };
}

/** Whether something is drawn more level than upright. */
function isLevel(a: Position, b: Position) {
  return Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
}

const kindAt = (a: Position, b: Position) =>
  isLevel(a, b) ? ("horizontal" as const) : ("vertical" as const);

function level(sketch: Sketch, picks: Pick[]): Outcome {
  const { points } = solvedIn(sketch);
  const at = (id: string): Position => points.get(id) ?? [0, 0];
  const lines = picks.filter(({ kind }) => kind === "line");
  if (lines.length) {
    return {
      rules: lines.flatMap(({ id }): NewRule[] => {
        const line = sketch.shapes.find((each) => each.id === id);
        if (line?.kind !== "line") return [];
        return [{ kind: kindAt(at(line.start), at(line.end)), items: [id] }];
      }),
    };
  }
  const [first, second, ...rest] = picks;
  if (!first || !second) return undefined;
  const place = ({ id }: Pick) => edgeCalled(sketch, id)?.points[0] ?? at(id);
  const kind = kindAt(place(first), place(second));
  return { rules: [second, ...rest].map(({ id }) => ({ kind, items: [first.id, id] })) };
}

/** The first one with each of the others. */
function chain(kind: "equal" | "parallel" | "perpendicular" | "tangent", picks: Pick[]): Outcome {
  const [first, ...rest] = picks;
  if (!first || !rest.length) return undefined;
  return { rules: rest.map(({ id }) => ({ kind, items: [first.id, id] })) };
}

/** The points where both of these end. */
export function sharedEnds(sketch: Sketch, a: string, b: string) {
  const [one, other] = [a, b].map((id) => {
    const shape = sketch.shapes.find((each) => each.id === id);
    return shape && shape.kind !== "circle" ? [shape.start, shape.end] : [];
  });
  return one!.filter((point) => other!.includes(point));
}

/** The point where a curve and one other thing meet, and nothing else does. As `joined_at` in Python. */
function joinedAt(sketch: Sketch, a: string, b: string) {
  for (const [id, other] of [
    [a, b],
    [b, a],
  ]) {
    const shape = sketch.shapes.find((each) => each.id === id);
    if (shape?.kind !== "curve") continue;
    for (const side of ["start", "end"] as const)
      if (partnerOf(sketch, { shape, side })?.shape.id === other) return shape[side];
  }
  return undefined;
}

function tangent(sketch: Sketch, picks: Pick[]): Outcome {
  const [a, b] = picks;
  if (!a || !b) return undefined;
  const point = joinedAt(sketch, a.id, b.id);
  if (point !== undefined) {
    const type = typeOf(sketch, point);
    if (type !== "corner" && type !== "free")
      return { problem: "These go on smoothly from each other already." };
    const problem = whyNotType(sketch, point, "smooth");
    return problem ? { problem } : { smooth: point };
  }
  if (a.kind === "curve" && b.kind === "curve" && !sharedEnds(sketch, a.id, b.id).length)
    return {
      problem: "Two curves can only be tangent where they meet. Join their ends first.",
    };
  return chain("tangent", picks);
}

function symmetric(picks: Pick[]): Outcome {
  const [a, b, about] = picks;
  return a && b && about
    ? { rules: [{ kind: "symmetric", items: [a.id, b.id], about: about.id }] }
    : undefined;
}

/** The lines around a closed shape, in order, starting with this one. */
export function around(
  sketch: Sketch,
  id: string,
): [string, string, string, ...string[]] | undefined {
  const lines = sketch.shapes.filter((shape) => shape.kind !== "circle");
  const first = lines.find((shape) => shape.id === id);
  if (first?.kind !== "line") return undefined;
  const found = [first.id];
  let [now, at] = [first, first.end];
  while (at !== first.start) {
    const next = lines.filter(
      (shape) => shape.id !== now.id && (shape.start === at || shape.end === at),
    );
    const [only] = next;
    if (next.length !== 1 || only?.kind !== "line" || found.includes(only.id)) return undefined;
    found.push(only.id);
    at = only.start === at ? only.end : only.start;
    now = only;
  }
  const [a, b, c, ...rest] = found;
  return a && b && c ? [a, b, c, ...rest] : undefined;
}

function regular(sketch: Sketch, [pick]: Pick[]): Outcome {
  if (!pick) return undefined;
  const items = around(sketch, pick.id);
  if (!items)
    return { problem: "Polygon needs a closed shape of straight lines, each joined to the next." };
  if (sketch.constraints.some((rule) => rule.kind === "polygon" && rule.items.includes(pick.id)))
    return { problem: "The sketch holds that already." };
  return { rules: [{ kind: "polygon", items }] };
}

const EVERY: Kind[] = ["point", "line", "round", "curve"];

/** Which kinds can be picked next, or none if these can't go together. */
export function wanted(tool: ToolId, picks: Pick[]): Kind[] {
  const [first, second] = picks;
  switch (tool) {
    case "coincident":
      if (first?.kind === "curve") return ["point"];
      return first && first.kind !== "point" ? ["point", "line", "round"] : EVERY;
    case "level":
      return first ? ["point"] : ["line", "point"];
    case "tangent":
      return first?.kind === "line" ? ["round", "curve"] : ["round", "line", "curve"];
    case "equal":
      return first ? [first.kind] : ["line", "round"];
    case "parallel":
    case "perpendicular":
    case "regular":
      return ["line"];
    default:
      if (first && second) return ["line"];
      return first ? [first.kind] : ["point", "line", "round"];
  }
}

/** What the tools that can't take just any line would make. */
const PICKY: Partial<Record<ToolId, Constraint["kind"]>> = {
  level: "horizontal",
  regular: "polygon",
  symmetric: "symmetric",
  equal: "equal",
};

/** Why this tool can't take one more pick, if that is an axis or a plane. */
export function whyNotPick(tool: ToolId, picks: Pick[], { id, kind: seenAs }: Pick) {
  if (tool === "symmetric" && picks.length > 1) return undefined;
  const kind = PICKY[tool];
  // An axis of a step can also go through the sketch, and then it is a point.
  const isEndless = () => isAxis(id) || (seenAs === "line" && readMarker(id) !== undefined);
  return kind ? whyNotAxis({ kind, items: [id] }, isEndless) : undefined;
}

/** The constraints that these picks make. */
export function outcomeOf(tool: ToolId, sketch: Sketch, picks: Pick[]): Outcome {
  if (picks.length > 1 && picks.every(({ id }) => isFixed(id))) return { problem: BOTH_FIXED };
  switch (tool) {
    case "coincident":
      return coincident(sketch, picks);
    case "level":
      return level(sketch, picks);
    case "symmetric":
      return symmetric(picks);
    case "regular":
      return regular(sketch, picks);
    case "tangent":
      return tangent(sketch, picks);
    default:
      return chain(tool, picks);
  }
}

/** The same for what is selected already, if all of it fits. More than two are fine where that makes sense. */
export function outcomeOfSelected(tool: ToolId, sketch: Sketch, selected: string[]): Outcome {
  const items = withoutOwnPoints(sketch, selected);
  const picks = items.flatMap((id) => pickOf(sketch, id) ?? []);
  if (!picks.length || picks.length < items.length) return undefined;
  if (tool === "regular") {
    const loop = around(sketch, picks[0]!.id);
    return loop && picks.every(({ id }) => loop.includes(id))
      ? outcomeOf(tool, sketch, picks)
      : undefined;
  }
  const kinds = new Set(picks.map(({ kind }) => kind));
  if (tool === "level") {
    const areFine = kinds.size === 1 && (kinds.has("line") || picks.length > 1);
    return areFine ? outcomeOf(tool, sketch, picks) : undefined;
  }
  const many = tool === "equal" || tool === "parallel";
  if (picks.length < 2 || (!many && picks.length > (tool === "symmetric" ? 3 : 2)))
    return undefined;
  for (const [index, pick] of picks.entries())
    if (!wanted(tool, picks.slice(0, index)).includes(pick.kind)) return undefined;
  return outcomeOf(tool, sketch, picks);
}

/** The sketch with these in it. */
export function withRules(sketch: Sketch, file: EcadFile, rules: NewRule[]): Sketch {
  let next = sketch;
  const ids: string[] = [];
  for (const rule of rules) {
    const id = newItemId(file, next, "c");
    ids.push(id);
    next = { ...next, constraints: [...next.constraints, { id, ...rule }] };
  }
  // A tangent goes to the side where it is shown now.
  return withSides(next, solvedIn(sketch), ids);
}
