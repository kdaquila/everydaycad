import { create } from "zustand";

import type { EcadFile, Position, Sketch } from "@/format";
import { tryRules } from "@/sketch/adding";
import { isAxis } from "@/sketch/axes";
import { minus, plus } from "@/sketch/handles";
import { lostIn } from "@/sketch/lost";
import { useSolving } from "@/sketch/solving";
import { openSketch, useSketch } from "@/sketch/state";
import { onNewItemIds } from "@/sketch/tools/editing/editing";
import { finder } from "@/sketch/where";
import { solvedIn } from "@/sketch/built";
import { withSides } from "@/sketch/whichSide";
import { useServer } from "@/server/store";
import { newItemId, toSize, valueProblem } from "@/state/edits";
import { changeSketch } from "@/state/file";
import { say } from "@/state/window";
import { inchesIn, plainSize } from "@/units/formula";
import { lengthsNow } from "@/units/now";
import { forFile, inField } from "@/units/typing";

import { type Dimension, type Draft, draftAt, short, spanOf, switched, tidy } from "./geometry";

/* Typing a size, for a new dimension or one that is there, and moving labels. */

export interface Box {
  /** Which dimension it changes. Without one, it is new. */
  id?: string;
  draft: Draft;
  typed: string;
  /** What was in it to begin with. */
  start: string;
  /** How big that is, if it is only a number, as the field may show it less exactly. */
  exact?: number;
  /** Why that can't be used. The box then stays open. */
  problem?: string;
  /** How often it was refused, as each time the keyboard goes back to the field. */
  refusals: number;
  /** Whether ⌀ was pressed, so that more than the size is different. */
  isSwitched?: boolean;
  /** Whether the engine is trying it. */
  isBusy?: boolean;
}

interface Sizing {
  /** What the Dimension tool measures so far, and where the mouse would put the label. */
  picks: string[];
  mouse?: Position;
  box?: Box;
  /** A label on its way to another place, which is saved once it is let go. */
  moving?: { id: string; label: Position };
}

export const useSizing = create<Sizing>(() => ({ picks: [] }));
const { getState: get, setState: set } = useSizing;

const dimensionIn = (sketch: Sketch | undefined, id: string | undefined) =>
  sketch?.dimensions.find((each) => each.id === id);

/** The dimension that is being placed, or typed in for the first time. */
export function newDraft(sketch: Sketch, { picks, mouse, box }: Sizing): Draft | undefined {
  if (box) return box.id ? undefined : box.draft;
  return mouse && draftAt(picks, finder(sketch), mouse);
}

/**
 * This as a diameter, or not any more, with its label where it was. Two things only have a diameter
 * if one of them is a construction line or an axis, which it goes around.
 */
export function switchedIn(sketch: Sketch, draft: Draft): Draft | undefined {
  const isGuide = (id: string) =>
    isAxis(id) ||
    sketch.shapes.some((each) => each.id === id && each.kind === "line" && each.construction);
  const next = switched(draft, isGuide);
  if (!next?.label) return next;
  const find = finder(sketch);
  const [was, is] = [spanOf(draft, find), spanOf(next, find)];
  if (!was || !is) return next;
  return { ...next, label: tidy(plus(next.label, minus(was.middle, is.middle))) };
}

// The box

/** A size as the field shows it, and what goes into the file for it. In mm that is the same. */
function startWith(kind: Draft["kind"], value: Dimension["value"]): Pick<Box, "typed" | "exact"> {
  const lengths = lengthsNow();
  const isInches = kind !== "angle" && lengths.isInches;
  if (typeof value !== "number") return { typed: isInches ? inField(value, lengths) : value };
  return isInches ? { typed: lengths.size(value), exact: value } : { typed: String(short(value)) };
}

/** What goes into the file for what is typed. */
function textOf({ typed, start, exact, draft }: Box) {
  if (exact !== undefined && typed.trim() === start) return lengthsNow().asTyped(exact);
  return draft.kind === "angle" ? typed : forFile(typed);
}

const open = (box: Pick<Box, "id" | "draft" | "typed" | "exact">) =>
  set({ picks: [], mouse: undefined, box: { ...box, start: box.typed, refusals: 0 } });

/** Asks for the size of a new dimension, starting with what it is now. */
export function askNew(sketch: Sketch, draft: Draft) {
  const size = spanOf(draft, finder(sketch))?.size;
  if (size !== undefined) open({ draft, ...startWith(draft.kind, size) });
}

/** Asks for another size of a dimension that is there. */
export function askAgain(id: string) {
  const sketch = openSketch();
  const dimension = dimensionIn(sketch, id);
  if (!sketch || !dimension) return;
  if (lostIn(sketch, dimension)) {
    say(
      "What this measures to is gone. Select it, and Pick again in the panel ties it to something else.",
    );
    return;
  }
  const { value, kind, items, reverse, label } = dimension;
  open({ id, draft: { kind, items, reverse, label }, ...startWith(kind, value) });
}

export function typeSize(typed: string) {
  const { box } = get();
  if (box && !box.isBusy) set({ box: { ...box, typed, problem: undefined } });
}

export const dropBox = () => set({ box: undefined });

/** The same dimension as a diameter, or not. A number that nobody typed changes with it. */
export function switchBox() {
  const { box } = get();
  const sketch = openSketch();
  const draft = box && sketch && switchedIn(sketch, box.draft);
  if (!box || box.isBusy || !draft) return;
  const size =
    box.exact ?? (draft.kind === "angle" ? toSize(box.typed) : plainSize(forFile(box.typed)));
  const by = draft.kind === "diameter" ? 2 : 0.5;
  const isUntouched = box.typed === box.start && typeof size === "number";
  const { typed, exact } = isUntouched ? startWith(draft.kind, size * by) : box;
  const start = isUntouched ? typed : box.start;
  const isSwitched = !box.isSwitched;
  set({ box: { ...box, draft, typed, exact, start, isSwitched, problem: undefined } });
}

const isTouched = ({ typed, start }: Box) => typed.trim() !== start;

function whyNotSize(kind: Draft["kind"], typed: string) {
  const size = kind === "angle" ? toSize(typed) : plainSize(typed);
  if (typeof size !== "number") return valueProblem(typed);
  if (kind === "angle")
    return size > 0 && size < 360 ? undefined : "An angle is between 0 and 360 degrees.";
  if (kind === "horizontal" || kind === "vertical")
    return size >= 0 ? undefined : "This can't be less than 0.";
  return size > 0 ? undefined : "This has to be more than 0.";
}

/** The sketch with this size in it. In one that is there, the rest stays as it is by now. */
export function withSize(
  sketch: Sketch,
  file: EcadFile,
  { id, draft, isSwitched }: Pick<Box, "id" | "draft" | "isSwitched">,
  value: Dimension["value"],
): Sketch {
  if (!id) {
    const { kind, items, reverse, label } = draft;
    const added = {
      id: newItemId(file, sketch, "d"),
      kind,
      items,
      value,
      ...(reverse && { reverse }),
      ...(label && { label }),
    };
    // It goes to the side where it is shown now.
    return withSides(
      { ...sketch, dimensions: [...sketch.dimensions, added] },
      solvedIn(sketch).points,
      [added.id],
    );
  }
  return {
    ...sketch,
    dimensions: sketch.dimensions.map((each) =>
      each.id === id ? { ...each, ...(isSwitched && switchedIn(sketch, each)), value } : each,
    ),
  };
}

/**
 * An angle counts its label from where its lines cross. That can be far away, and then it moves a
 * lot with a new size. So the label stays where it was instead.
 */
function withLabelKept(solved: Sketch, before: Sketch, { id, draft }: Pick<Box, "id" | "draft">) {
  const now = id ? dimensionIn(solved, id) : solved.dimensions.at(-1);
  if (now?.kind !== "angle" || !now.label) return solved;
  const [was, is] = [spanOf({ ...draft, ...now }, finder(before)), spanOf(now, finder(solved))];
  if (!was || !is) return solved;
  const label = tidy(plus(now.label, minus(was.middle, is.middle)));
  return {
    ...solved,
    dimensions: solved.dimensions.map((each) => (each === now ? { ...each, label } : each)),
  };
}

const refused = (box: Box, problem: string): Box => ({
  ...box,
  problem,
  refusals: box.refusals + 1,
  isBusy: false,
});

/** Uses what is typed. If that can't be, the box stays, and says why. */
export async function keepBox() {
  const { box } = get();
  if (!box || box.isBusy) return;
  const before = dimensionIn(openSketch(), box.id);
  if (before && !isTouched(box) && !box.isSwitched) {
    dropBox();
    return;
  }
  const { draft } = box;
  const typed = textOf(box);
  const wrong = whyNotSize(draft.kind, typed);
  if (wrong) {
    set({ box: refused(box, wrong) });
    return;
  }
  set({ box: { ...box, isBusy: true, problem: undefined } });
  const problem = await tryRules((sketch, file) => withSize(sketch, file, box, toSize(typed)), {
    finish: (solved, was) => withLabelKept(solved, was, box),
  });
  const now = get().box;
  if (!now?.isBusy) {
    // It was put away meanwhile.
    if (problem) say(problem);
  } else if (problem) set({ box: refused(now, problem) });
  else dropBox();
}

/** Esc keeps what was typed, as in every field. What can't be used goes, and so does what nobody typed in. */
export function escapeBox() {
  const { box } = get();
  if (!box || box.isBusy) return;
  if (box.problem || !isTouched(box)) dropBox();
  else void keepBox();
}

// Labels

/** Puts a label where it was dragged to. */
export function dropLabel() {
  const { moving } = get();
  const sketch = openSketch();
  set({ moving: undefined });
  if (!moving || !sketch) return;
  const { id, label } = moving;
  changeSketch(sketch.id, (now) => ({
    ...now,
    dimensions: now.dimensions.map((each) => (each.id === id ? { ...each, label } : each)),
  }));
}

/** Lets the app find a place for a label again. */
export function resetLabel(id: string) {
  const sketch = openSketch();
  if (sketch)
    changeSketch(sketch.id, (now) => ({
      ...now,
      dimensions: now.dimensions.map((each) => {
        const { label: _, ...rest } = each;
        return each.id === id ? rest : each;
      }),
    }));
}

/** Shows this dimension as a diameter, or not. A number changes with it, and a formula does too. */
export function switchKind(id: string) {
  const sketch = openSketch();
  const dimension = dimensionIn(sketch, id);
  const draft = sketch && dimension && switchedIn(sketch, dimension);
  if (!draft) return;
  const { value } = dimension;
  const isDouble = draft.kind === "diameter";
  const by = isDouble ? 2 : 0.5;
  const next =
    typeof value === "number"
      ? value * by
      : inchesIn(value) !== undefined
        ? toSize(lengthsNow().asTyped((plainSize(value) ?? 0) * by))
        : `(${value}) ${isDouble ? "*" : "/"} 2`;
  // It is still as big, so there is nothing to try.
  changeSketch(sketch.id, (now, file) =>
    withSize(now, file, { id, draft, isSwitched: true }, next),
  );
}

// Keeping up with the file

const reset = () => set(useSizing.getInitialState(), true);

useSketch.subscribe((now, before) => {
  // From one sketch straight to another is the same one with a new id.
  if (now.open?.id !== before.open?.id && !(now.open && before.open)) reset();
});

const swap = <Items extends string[]>(items: Items, follow: (id: string) => string) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- There are as many as before.
  items.map(follow) as Items;

onNewItemIds((follow) => {
  const { picks, box, moving } = get();
  set({
    picks: picks.map(follow),
    box: box && {
      ...box,
      ...(box.id && { id: follow(box.id) }),
      draft: { ...box.draft, items: swap(box.draft.items, follow) },
    },
    moving: moving && { ...moving, id: follow(moving.id) },
  });
});

/** Undo and others can take away what this is about, or the unit that a size was typed in. */
useServer.subscribe((now, before) => {
  if (now.file === before.file) return;
  const { picks, box, moving } = get();
  if (!picks.length && !box && !moving) return;
  const sketch = openSketch();
  if (!sketch) return;
  const find = finder(sketch);
  const isThere = (id: string) => Boolean(find(id));
  if (picks.some((id) => !isThere(id))) set({ picks: picks.filter(isThere) });
  if (moving && !dimensionIn(sketch, moving.id)) set({ moving: undefined });
  if (!box) return;
  const isGone = box.id ? !dimensionIn(sketch, box.id) : !box.draft.items.every(isThere);
  if (isGone || now.file?.unit !== before.file?.unit) dropBox();
});

/** What clashes with the size in the box is old news once the box is gone. */
useSizing.subscribe((now, before) => {
  if (before.box?.problem && !now.box?.problem && useSolving.getState().holding.length)
    useSolving.setState({ holding: [] });
});
