import { EVERY, PATHS } from "@/extrude/state";
import type { EcadDocument, Sketch, Step } from "@/format";
import { type HidingNow, notHidden } from "@/hiding/look";
import { without } from "@/hiding/steps";
import type { Picked } from "@/model/selection";
import {
  areasFrom,
  isMarker,
  makesSolid,
  mentionedBy,
  namesIn,
  outlinesOf,
  sketchesOf,
} from "@/state/edits";

const sketchIn = (on: string) => on.split("/")[0]!;

/**
 * The sketches that a sweep or an array goes along lines of, that a loft starts or ends in a point of, or
 * that an array has copies at the points of.
 */
function pathsOf(step: Step): string[] {
  if (step.kind === "sweep")
    return step.path.kind === "along" ? step.path.items.map(({ on }) => sketchIn(on)) : [];
  if (step.kind === "loft")
    return step.sections.flatMap((each) => (each.kind === "point" ? [sketchIn(each.at.on)] : []));
  if (step.kind !== "array") return [];
  if (step.shape.kind === "points") return [step.shape.sketch];
  return step.shape.kind === "curve" ? step.shape.path.map(({ on }) => sketchIn(on)) : [];
}

/** Whether another step was made from a sketch. */
const isOutline = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some((step) => sketchesOf(step).includes(id)) ?? false;

/** Whether another step was made from a sketch, or along it. */
export const isUsed = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some((step) => sketchesOf(step).includes(id) || pathsOf(step).includes(id)) ??
  false;

/** The sketches that these steps were made from, or along. */
const usedIn = (steps: Step[]) =>
  new Set(steps.flatMap((step) => [...sketchesOf(step), ...pathsOf(step)]));

const started = new WeakMap<EcadDocument, Map<string | undefined, ReadonlySet<string>>>();

/**
 * The sketches, planes, axes, points and coordinate systems that don't show at first: sketches that
 * something was made from, and the others inside a part once something uses them. `open` is the open
 * sketch. See `isShown`.
 */
export function hiddenAtFirst(document: EcadDocument, open?: string): ReadonlySet<string> {
  const known = started.get(document) ?? new Map<string | undefined, ReadonlySet<string>>();
  const there = known.get(open);
  if (there) return there;
  const { steps } = document;
  const at = open === undefined ? -1 : steps.findIndex(({ id }) => id === open);
  const [used, before] = [usedIn(steps), at < 0 ? undefined : usedIn(steps.slice(0, at))];
  const users = new Map<string, Set<string>>();
  for (const step of steps)
    for (const name of namesIn(step)) users.set(name, (users.get(name) ?? new Set()).add(step.id));
  const hidden = new Set(
    steps.flatMap((step, index) => {
      const { id, kind, part } = step;
      const isOut =
        kind === "sketch"
          ? (index < at ? before! : used).has(id)
          : isMarker(step) &&
            part !== undefined &&
            [...(users.get(`${id}/${kind}`) ?? [])].some((user) => user !== id);
      return isOut ? [id] : [];
    }),
  );
  started.set(document, known.set(open, hidden));
  return hidden;
}

/**
 * Whether a plane, axis, point or UCS is measured from its lines, a revolve, a helix or an array goes by
 * one, or another sketch is tied to them.
 */
export const holdsOthers = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some(
    (step) =>
      (step.kind === "sketch" &&
        step.id !== id &&
        namesIn(step).some((name) => name.startsWith(`${id}/`))) ||
      (isMarker(step) && namesIn(step.place).some((name) => name.startsWith(`${id}/`))) ||
      (step.kind === "revolve" && step.axis.startsWith(`${id}/`)) ||
      (step.kind === "array" && "axis" in step.shape && step.shape.axis?.startsWith(`${id}/`)) ||
      (step.kind === "sweep" && step.path.kind === "helix" && step.path.axis.startsWith(`${id}/`)),
  ) ?? false;

const listed = (steps: Step[]) => steps.map(({ name }) => name).join(" and ");
const need = (steps: Step[]) => (steps.length > 1 ? "need" : "needs");

interface Lost {
  placed: Step[];
  emptied: Step[];
  others: Step[];
}
const NONE: Lost = { placed: [], emptied: [], others: [] };

/** The steps that can't work any more without the shapes that a sketch had. */
function withoutShapes(was: Sketch, document: EcadDocument | undefined): Lost {
  const steps = document?.steps ?? [];
  const now = steps.find(({ id }) => id === was.id);
  const left = now?.kind === "sketch" ? now.shapes : [];
  const points = now?.kind === "sketch" ? now.points : [];
  const kept = new Set([...left, ...points].map(({ id }) => id));
  // An edge between two sides is named after a point.
  const gone = [...was.shapes, ...was.points].map(({ id }) => id).filter((id) => !kept.has(id));
  if (!gone.length) return NONE;
  const pushes = steps.flatMap((step) =>
    makesSolid(step) && sketchesOf(step).includes(was.id) ? [step] : [],
  );
  const isEmpty = !left.some((shape) => !shape.construction);
  const emptied = pushes.filter((step) => isEmpty && !areasFrom(step, was.id));
  // Lines are named after the sketch, and the faces and edges they make after the step.
  const homes = [was.id, ...pushes.flatMap(({ id, kind }) => (kind === "loft" ? [] : [id]))];
  const lost = [
    `(${homes.join("|")})/(${gone.join("|")})(?![\\w-])`,
    // On a loft they say which outline as well, as in vase/l1(s2).
    ...pushes.flatMap((step) =>
      step.kind === "loft"
        ? outlinesOf(step)
            .filter(({ sketch }) => sketch === was.id)
            .map(({ id }) => `${step.id}/(${gone.join("|")})\\(${id}[-)]`)
        : [],
    ),
    // Nothing that these made is there any more.
    ...emptied.map(({ id }) => `${id}/`),
  ];
  const names = new RegExp(`["& (+](${lost.join("|")})`);
  const around = new Set(gone.flatMap((id) => [id, `-${id}`]));
  const users = steps.filter((step) => {
    if (step.id === was.id || emptied.some(({ id }) => id === step.id)) return false;
    if (areasFrom(step, was.id)?.some((area) => area.around.some((id) => around.has(id))))
      return true;
    if (step.kind === "loft" && mentionedBy(step, was.id).some((id) => around.has(id))) return true;
    return names.test(JSON.stringify({ ...step, name: "", description: "" }));
  });
  const placed = users.filter((step) => isMarker(step));
  return { placed, emptied, others: users.filter((step) => !isMarker(step)) };
}

/** Their ids. */
export const whoLost = (was: Sketch, document: EcadDocument | undefined) => {
  const { placed, emptied, others } = withoutShapes(was, document);
  return [...placed, ...emptied, ...others].map(({ id }) => id);
};

/** What can't work any more without the shapes that a sketch had, and hasn't in this document. */
export function sayWhatLost(was: Sketch, document: EcadDocument | undefined): string {
  const { placed, emptied, others } = withoutShapes(was, document);
  const use = emptied.some(({ kind }) => kind !== "extrude") ? "use" : "push";
  return [
    placed.length && `${listed(placed)} ${need(placed)} something else to be measured from now.`,
    emptied.length &&
      `${listed(emptied)} ${emptied.length > 1 ? "have" : "has"} nothing left to ${use} in ${was.name}.`,
    others.length &&
      `${listed(others)} ${need(others)} something that this took away. Pick it again.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The document as it would be with this in place of the sketch. */
export const whatIf = (after: Sketch, document: EcadDocument | undefined) =>
  document && {
    ...document,
    steps: document.steps.map((step) => (step.id === after.id ? after : step)),
  };

/** The same, about a change that isn't made yet. */
export const whatLostBy = (after: Sketch, was: Sketch, document: EcadDocument | undefined) =>
  document ? sayWhatLost(was, whatIf(after, document)) : "";

/**
 * Whether a sketch that isn't open is in the view: its eye is open, it is selected, or the tool that is
 * open needs its lines. At first that is so while nothing was made from it. `kept` is from
 * `keptSketches`. Those of a hidden part only show if they are asked for by name. While a later sketch is
 * open, that can be tied to this one, so it goes by what was made before that one. One that is made after
 * the marker in the Steps panel never shows.
 */
export function isShown(
  sketch: Sketch,
  document: EcadDocument,
  selected: Picked[],
  kept: string | undefined,
  hiding: HidingNow,
  open?: string,
) {
  const { id } = sketch;
  if (hiding.leftOut.has(id)) return false;
  const names = kept?.split(" ") ?? [];
  if (names.includes(id) || selected.some(({ kind, name }) => kind === "step" && name === id))
    return true;
  if (!notHidden([sketch], hiding).length) return false;
  return (
    hiding.eyes.has(id) ||
    names.includes(EVERY) ||
    (names.includes(PATHS) && !isOutline(id, document)) ||
    !hiddenAtFirst(without(document, hiding.leftOut), open).has(id)
  );
}
