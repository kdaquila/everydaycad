import type { EcadDocument, EcadFile, PathItem, Size } from "@/format";
import { useServer } from "@/server/store";
import { addArray, changeArray, type Repeated, toSize, valueProblem } from "@/state/edits";
import { nextName } from "@/state/file";
import { settled } from "@/state/removing";
import { type ArrayShape, type ArrayStep, withSkip } from "@/state/repeating";
import { plainSize } from "@/units/formula";
import { lengthsNow } from "@/units/now";

import type { Draft, ShapeKind } from "./state";

/* What the choices in the panel come to, and what the file would be with them. */

export const SHAPES: { id: ShapeKind; name: string; does: string }[] = [
  { id: "line", name: "Line", does: "In a row." },
  { id: "circle", name: "Circle", does: "Around an axis, each turned along." },
  { id: "curve", name: "Curve", does: "Along lines, curves or edges." },
  { id: "transform", name: "Transform", does: "Each moved and turned from the one before." },
  { id: "points", name: "Points", does: "At the points of a sketch that nothing is drawn with." },
];

/** What the panel starts with, before anything is picked. */
const START = {
  kind: "line",
  way: "axis",
  axis: "X",
  count: "3",
  distance: "20",
  goesBy: "count",
  by: ["20", "0", "0"],
  toLast: false,
  bothWays: false,
  reverse: false,
  angle: "",
  turn: "30",
  path: [],
  align: true,
  skip: [],
} satisfies Partial<Draft>;

/** The same, with round sizes in the unit of the file. */
export function startNow(): typeof START {
  const distance = lengthsNow().usual(20);
  return { ...START, distance, by: [distance, "0", "0"] };
}

const texts = (by: readonly Size[] | undefined): [string, string, string] => {
  const [x = 0, y = 0, z = 0] = by ?? [];
  return [String(x), String(y), String(z)];
};

/** What the panel shows for the shape of an array that is in the file. */
function drawn(shape: ArrayShape): Partial<Draft> {
  const sizes = {
    ...("count" in shape && shape.count !== undefined && { count: String(shape.count) }),
    ...("distance" in shape &&
      shape.distance !== undefined && { distance: String(shape.distance) }),
    ...("reverse" in shape && { reverse: shape.reverse ?? false }),
    ...("both_ways" in shape && { bothWays: shape.both_ways ?? false }),
  };
  switch (shape.kind) {
    case "line":
      return {
        ...sizes,
        way: shape.by ? "by" : "axis",
        ...(shape.axis !== undefined && { axis: shape.axis }),
        ...(shape.by && { by: texts(shape.by) }),
        toLast: shape.to_last ?? false,
      };
    case "circle":
      return {
        ...sizes,
        axis: shape.axis,
        goesBy: shape.count === undefined ? "distance" : "count",
        angle: shape.angle === undefined ? "" : String(shape.angle),
      };
    case "curve":
      return {
        ...sizes,
        path: [...shape.path],
        goesBy: shape.count === undefined ? "distance" : "count",
        align: shape.align ?? true,
      };
    case "transform":
      return {
        ...sizes,
        by: texts(shape.by),
        axis: shape.axis,
        turn: String(shape.angle ?? START.turn),
      };
    default:
      return { sketch: shape.sketch, first: shape.first };
  }
}

export const draftOf = (step: ArrayStep, documentId: string): Draft => ({
  ...startNow(),
  ...drawn(step.shape),
  kind: step.shape.kind,
  id: step.id,
  before: step,
  documentId,
  of: step.part === undefined ? "parts" : "steps",
  part: step.part,
  repeats: [...(step.repeats ?? [])],
  parts: [...(step.parts ?? [])],
  skip: [...(step.skip ?? [])],
  isTouched: false,
});

// What is still missing

/** Each size, and whether it has to be more than 0. */
type Field = "count" | "distance" | "angle" | "turn" | "x" | "y" | "z";

const WHOLE = "The count has to be a whole number, 1 or more.";
const ODD = "Both ways needs an odd count, such as 3 or 5.";

/** Whether it has two ends, so that the original can be in the middle. */
export const canGoBothWays = ({ kind, angle }: Draft) =>
  kind === "line" || (kind === "circle" && angle.trim() !== "");

export const goesBothWays = (draft: Draft) => draft.bothWays && canGoBothWays(draft);

/** What choosing one or both ways changes. There is only a middle one if the count is odd. */
export function inWays({ count }: Draft, bothWays: boolean): Partial<Draft> {
  const many = plainSize(count);
  const isEven = many !== undefined && many > 0 && many % 2 === 0;
  return { bothWays, ...(bothWays && isEven && { count: String(many + 1) }) };
}

export const textOf = (draft: Draft, field: Field) =>
  field === "x" || field === "y" || field === "z"
    ? draft.by[field === "x" ? 0 : field === "y" ? 1 : 2]
    : draft[field];

/** What is wrong with a size as it was typed. Formulas are for the engine to check. */
export function sizeProblem(draft: Draft, field: Field) {
  const typed = textOf(draft, field);
  if (field === "angle" && !typed.trim()) return undefined;
  const value = plainSize(typed);
  const wrong = valueProblem(typed);
  if (wrong || value === undefined) return wrong;
  if (field === "count") {
    if (value < 1 || !Number.isInteger(value)) return WHOLE;
    return goesBothWays(draft) && value % 2 === 0 ? ODD : undefined;
  }
  return (field === "distance" || field === "angle") && value <= 0
    ? "It has to be more than 0."
    : undefined;
}

/** The sizes that this kind of array has now. */
export function fieldsOf({ kind, way, goesBy, axis }: Draft): Field[] {
  if (kind === "line") return ["count", ...(way === "axis" ? ["distance" as const] : XYZ)];
  if (kind === "circle") return [goesBy, "angle"];
  if (kind === "curve") return [goesBy];
  if (kind === "transform") return ["count", ...XYZ, ...(axis ? ["turn" as const] : [])];
  return [];
}
const XYZ: Field[] = ["x", "y", "z"];

export const isEmpty = ({ of, repeats, parts }: Draft) =>
  of === "steps" ? !repeats.length : !repeats.length && !parts.length;

export const ASK_WHAT = {
  steps: "Click what to repeat: something that adds to the part, or a cut.",
  parts: "Click the parts to repeat.",
};

/** What the next click is for, for the bottom of the window. */
export function askFor(draft: Draft): string {
  const { picking, of, kind, path } = draft;
  if (picking === "what")
    return isEmpty(draft)
      ? ASK_WHAT[of]
      : `Click more ${of === "steps" ? "features" : "parts"}, or a copy to skip it. Enter closes the panel.`;
  if (picking === "axis")
    return kind === "line"
      ? "Click an edge, a line or an axis to go along."
      : "Click a round face, an edge or an axis to go around.";
  if (picking === "path")
    return path.length
      ? "Click more, or one of them to take it out."
      : "Click lines, curves or edges to go along.";
  if (picking === "point") return "Click the point of the sketch where the original is.";
  return "Click a copy to skip it, or to bring it back. Enter closes the panel.";
}

/** What still has to be chosen, or nothing when that is all of it. */
export function whyNotReady(draft: Draft): string | undefined {
  const { kind, way, axis, path, first, sketch } = draft;
  if (isEmpty(draft)) return ASK_WHAT[draft.of];
  if (kind === "line" && way === "axis" && !axis) return "Pick what it goes along.";
  if (kind === "circle" && !axis) return "Pick what it goes around.";
  if (kind === "curve" && !path.length) return "Pick what it goes along.";
  if (kind === "points" && (!sketch || !first)) return "Click the point where the original is.";
  return fieldsOf(draft)
    .map((field) => sizeProblem(draft, field))
    .find(Boolean);
}

const sizes = ([x, y, z]: Draft["by"]): [Size, Size, Size] => [toSize(x), toSize(y), toSize(z)];

function shapeOf(draft: Draft): ArrayShape | undefined {
  const { kind, way, axis, goesBy, angle, path, align, sketch, first } = draft;
  const count = toSize(draft.count);
  const distance = toSize(draft.distance);
  const bothWays = goesBothWays(draft);
  const ways = bothWays ? { both_ways: true } : draft.reverse && { reverse: true };
  const reverse = draft.reverse && { reverse: true };
  const many = goesBy === "count" ? { count } : { distance };
  if (kind === "line") {
    const toLast = draft.toLast && { to_last: true };
    if (way === "by")
      return { kind, count, by: sizes(draft.by), ...toLast, ...(bothWays && { both_ways: true }) };
    return axis === undefined ? undefined : { kind, count, axis, distance, ...ways, ...toLast };
  }
  if (kind === "circle") {
    const part = angle.trim() ? { angle: toSize(angle) } : {};
    return axis === undefined ? undefined : { kind, axis, ...many, ...part, ...ways };
  }
  if (kind === "curve") {
    const [start, ...others] = path;
    const items: [PathItem, ...PathItem[]] | undefined = start && [start, ...others];
    return items && { kind, path: items, ...many, ...(!align && { align }), ...reverse };
  }
  if (kind === "transform") {
    const turn = axis !== undefined && { axis, angle: toSize(draft.turn) };
    const by = sizes(draft.by);
    return { kind, count, ...((by.some(Boolean) || !turn) && { by }), ...turn };
  }
  return sketch !== undefined && first !== undefined ? { kind, sketch, first } : undefined;
}

const some = (ids: string[]) => {
  const [first, ...others] = ids;
  return first === undefined ? undefined : ([first, ...others] satisfies Repeated["parts"]);
};

function chosenIn(draft: Draft): Repeated | undefined {
  const shape = shapeOf(draft);
  const isOfSteps = draft.of === "steps";
  if (!shape || (isOfSteps && draft.part === undefined)) return undefined;
  const repeats = some(draft.repeats);
  const parts = isOfSteps ? undefined : some(draft.parts);
  const array: Repeated = {
    ...(isOfSteps && { part: draft.part }),
    ...(repeats && { repeats }),
    ...(parts && { parts }),
    shape,
  };
  return withSkip(array, draft.skip);
}

/** What the file would be with this, and which step it is there. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  const chosen = whyNotReady(draft) ? undefined : chosenIn(draft);
  if (!chosen) return undefined;
  const { placed = [] } = useServer.getState().solids ?? {};
  // Whole parts are repeated from where they are, also if joints put them there.
  const there = draft.of === "parts" ? settled(file, document.id, placed) : file;
  if (draft.id) return { file: changeArray(there, draft.id, chosen), step: draft.id };
  const next = addArray(there, document.id, { ...chosen, name: nextName(document, "Array") });
  const step = next.documents.find(({ id }) => id === document.id)?.steps.at(-1)?.id ?? "";
  return { file: next, step };
}
