import { create } from "zustand";

import type { Curve, EcadFile, Line, Position, Sketch } from "@/format";
import { isSame } from "@/isSame";
import { solvedIn } from "@/sketch/built";
import { endsAt, lengthOf, NOTHING, type Places, spanOf, times, typeOf } from "@/sketch/handles";
import { openSketch, useSketch } from "@/sketch/state";
import { newItemId } from "@/state/edits";
import { changeSketch } from "@/state/file";

import { onNewItemIds } from "./editing";
import { changePoint, keepHandles, setHandle, smoothHandle, tidySpot } from "./reshape";

/* The line that the pen is drawing. Everything clicked so far is in the file already. */

/** Where a click lands: on a point that is there, or on a new one. */
export interface Landing {
  at: Position;
  id?: string;
  /** How far the mouse was dragged from there, which makes it a curve. */
  pull?: Position;
}

export interface From {
  id: string;
  /** The handle that the next curve starts with. */
  out?: Position;
}

/** How many lines of the same sort end here, as construction lines and others don't count for each other. */
const drawnAt = (sketch: Sketch, id: string, isConstruction: boolean) =>
  endsAt(sketch, id).filter(({ shape }) => (shape.construction === true) === isConstruction).length;

/**
 * Adds what one click of the pen draws, as a construction line if you want. Gives back the point it
 * landed on too.
 */
export function place(
  file: EcadFile,
  sketch: Sketch,
  places: Places,
  from: From | undefined,
  { at, id: landed, pull }: Landing,
  isConstruction = false,
): { sketch: Sketch; id: string; added?: string } {
  let next = sketch;
  // Undo or another program can take the point away while the button is down.
  const id = sketch.points.some((point) => point.id === landed) ? landed : undefined;
  const isPulled = pull !== undefined && lengthOf(pull) > NOTHING;
  const isNew = id === undefined;
  const to = id ?? newItemId(file, sketch, "p");
  if (isNew) {
    const point = { id: to, at: tidySpot(at), ...(isPulled && { type: "symmetric" as const }) };
    next = { ...sketch, points: [...sketch.points, point] };
  }
  if (!from || from.id === to) {
    const isBare = isPulled && !endsAt(next, to).length;
    return { sketch: isBare ? changePoint(next, to, { type: "symmetric" }) : next, id: to };
  }

  // An automatic point between two lines has no handles once there is a third.
  for (const each of [from.id, to])
    if (typeOf(next, each) === "automatic" && drawnAt(next, each, isConstruction) === 2)
      next = keepHandles(next, places, each);

  const all = new Map([...places, [to, places.get(to) ?? tidySpot(at)]]);
  const ends = isNew ? [] : endsAt(next, to);
  const partner = ends.length === 1 ? ends[0] : undefined;
  const type = typeOf(next, to);
  const span = spanOf(all, {
    shape: { id: "", kind: "line", start: from.id, end: to },
    side: "end",
  });
  const back = partner ? smoothHandle(next, all, type, partner, span) : ([0, 0] as Position);
  const isBent =
    isPulled ||
    lengthOf(from.out ?? [0, 0]) > NOTHING ||
    lengthOf(back) > NOTHING ||
    typeOf(next, from.id) === "automatic" ||
    type === "automatic";
  if (!isBent) {
    // A construction line is no use on another line, but the other way around it is.
    const isThere = next.shapes.some(
      ({ kind, ...shape }) =>
        kind === "line" &&
        "start" in shape &&
        (isConstruction || !shape.construction) &&
        [shape.start, shape.end].toSorted().join() === [from.id, to].toSorted().join(),
    );
    if (isThere) return { sketch: next, id: to };
    const line: Line = {
      id: newItemId(file, next, "l"),
      kind: "line",
      start: from.id,
      end: to,
      ...(isConstruction && { construction: true }),
    };
    return { sketch: { ...next, shapes: [...next.shapes, line] }, id: to, added: line.id };
  }
  const curve: Curve = {
    id: newItemId(file, next, "s"),
    kind: "curve",
    start: from.id,
    end: to,
    ...(from.out && lengthOf(from.out) > NOTHING && { start_handle: tidySpot(from.out) }),
    ...(!isPulled && lengthOf(back) > NOTHING && { end_handle: tidySpot(back) }),
    ...(isConstruction && { construction: true }),
  };
  next = { ...next, shapes: [...next.shapes, curve] };
  if (isPulled) next = setHandle(next, all, curve.id, "end", times(pull, -1));
  return { sketch: next, id: to, added: curve.id };
}

/** One click of the pen, and what it added. Without that, it landed on what was there already. */
export interface Click {
  /** The point it landed on. */
  id: string;
  isNew?: boolean;
  /** The line or curve that it drew to there. */
  line?: string;
  /** What was there already and looks different since, such as a curve with another handle. */
  changed?: Changes;
}

type Change<Item> = { was: Item; now: Item };
interface Changes {
  points: Change<Sketch["points"][number]>[];
  shapes: Change<Sketch["shapes"][number]>[];
}

/** What is in both and isn't the same. */
const compare = <Item extends { id: string }>(old: Item[], items: Item[]) =>
  items.flatMap((now) => {
    const was = old.find(({ id }) => id === now.id);
    return was && !isSame(was, now) ? [{ was, now }] : [];
  });

const changesIn = (before: Sketch, after: Sketch): Changes => ({
  points: compare(before.points, after.points),
  shapes: compare(before.shapes, after.shapes),
});

const reverse = <Item>(items: Item[], changes: Change<Item>[]) =>
  items.map((item) =>
    changes.reduceRight((each, { was, now }) => (isSame(each, now) ? was : each), item),
  );

/** Puts back what a click changed, except what was changed again since. */
export function putBack(sketch: Sketch, { changed }: Click): Sketch {
  if (!changed) return sketch;
  return {
    ...sketch,
    points: reverse(sketch.points, changed.points),
    shapes: reverse(sketch.shapes, changed.shapes),
  };
}

/** An item with other ids for itself and its points. */
function withIds<Item extends object>(item: Item, follow: (id: string) => string): Item {
  const ids = Object.entries(item).flatMap(([field, value]) =>
    ["id", "start", "end", "center", "corner"].includes(field)
      ? [[field, follow(String(value))]]
      : [],
  );
  return { ...item, ...Object.fromEntries(ids) };
}

interface Pen {
  /** The clicks so far. Undo can take their points away again, and redo bring them back. */
  clicks: Click[];
  /** Where the button went down, while it is held. */
  pressed?: Landing;
  /** Where the next click would land. */
  aim?: Landing;
}

export const usePen = create<Pen>(() => ({ clicks: [] }));
const { getState: get, setState: set } = usePen;

/**
 * Handles that start the next curve, which the file has no place for until that is drawn. They go
 * by what the point is like, so that undoing a change to the point brings back the right one.
 */
const waiting = new Map<string, Position>();

function keyOf(sketch: Sketch, id: string) {
  const { at, type } = sketch.points.find((point) => point.id === id) ?? {};
  return JSON.stringify([sketch.id, id, type, at]);
}

/** The line goes on from your own point, also when someone else added one with the same id. */
onNewItemIds((follow) => {
  const { clicks, pressed, aim } = get();
  const moveAll = <Item extends object>(changes: Change<Item>[]) =>
    changes.map(({ was, now }) => ({ was: withIds(was, follow), now: withIds(now, follow) }));
  const move = (landing: Landing) =>
    landing.id === undefined ? landing : { ...landing, id: follow(landing.id) };
  set({
    clicks: clicks.map(({ id, line, changed, ...click }) => ({
      ...click,
      id: follow(id),
      ...(line && { line: follow(line) }),
      ...(changed && {
        changed: { points: moveAll(changed.points), shapes: moveAll(changed.shapes) },
      }),
    })),
    ...(pressed && { pressed: move(pressed) }),
    ...(aim && { aim: move(aim) }),
  });
  const handles = [...waiting];
  waiting.clear();
  for (const [key, handle] of handles) {
    const [sketch, id, ...rest]: string[] = JSON.parse(key);
    waiting.set(JSON.stringify([sketch, follow(id ?? ""), ...rest]), handle);
  }
});

/** The clicks whose points are still there. The last one is where the next line starts. */
export function clicksIn(sketch: Sketch, { clicks }: Pen) {
  const there = new Set(sketch.points.map(({ id }) => id));
  return clicks.filter(({ id }) => there.has(id));
}

export const clickedIn = (sketch: Sketch, pen: Pen) => clicksIn(sketch, pen).map(({ id }) => id);

/** Where the next line starts, and the handle it starts with. */
export function fromIn(sketch: Sketch, places: Places, pen: Pen): From | undefined {
  const id = clickedIn(sketch, pen).at(-1);
  if (!id) return undefined;
  const type = typeOf(sketch, id);
  const ends = endsAt(sketch, id);
  const [partner] = ends;
  if (ends.length === 1 && partner && (type === "symmetric" || type === "smooth"))
    return { id, out: smoothHandle(sketch, places, type, partner, spanOf(places, partner)) };
  const out =
    type === "corner" || type === "automatic" ? undefined : waiting.get(keyOf(sketch, id));
  return { id, ...(out && { out }) };
}

export const isDrawing = () => {
  const sketch = openSketch();
  return Boolean(sketch && clickedIn(sketch, get()).length);
};

/** Whether a click on this point closes the shape. */
export function closes(sketch: Sketch, pen: Pen, id: string | undefined) {
  const clicked = clickedIn(sketch, pen);
  if (id === undefined || clicked[0] !== id || clicked.at(-1) === id) return false;
  // Two points with only a straight line between them have nothing to close yet.
  return clicked.length > 2 || endsAt(sketch, id).some(({ shape }) => shape.kind === "curve");
}

export function forget() {
  waiting.clear();
  set({ clicks: [], pressed: undefined, aim: undefined });
}

export const startFrom = (id: string) => set({ clicks: [{ id }], pressed: undefined });

/** Goes on from the point before the last one. */
export const goBack = (sketch: Sketch) => set({ clicks: clicksIn(sketch, get()).slice(0, -1) });

/** Puts what was clicked in the file, as one step to undo. */
export function finishClick(landing: Landing) {
  const sketch = openSketch();
  set({ pressed: undefined });
  if (!sketch) return;
  const places = solvedIn(sketch).points;
  const from = fromIn(sketch, places, get());
  const { id, pull } = landing;
  const isClosing = closes(sketch, get(), id);
  if (from && from.id === id) {
    // Once more on the last point: a click stops the curve there, and a drag starts a new one.
    const isBare = !endsAt(sketch, id).length;
    if (!pull && !from.out) return;
    const type = isBare && pull ? ("symmetric" as const) : ("free" as const);
    const isAutomatic = typeOf(sketch, id) === "automatic";
    let changed: Changes = { points: [], shapes: [] };
    changeSketch(sketch.id, (now) => {
      const next = changePoint(isAutomatic ? keepHandles(now, places, id) : now, id, { type });
      changed = changesIn(now, next);
      return next;
    });
    // It goes with the click that got there, so that both are taken back together.
    const clicks = clicksIn(sketch, get());
    const last = clicks.at(-1);
    if (last) {
      const both = {
        points: [...(last.changed?.points ?? []), ...changed.points],
        shapes: [...(last.changed?.shapes ?? []), ...changed.shapes],
      };
      set({ clicks: [...clicks.slice(0, -1), { ...last, changed: both }] });
    }
  } else {
    let click: Click | undefined;
    changeSketch(sketch.id, (now, file) => {
      const placed = place(file, now, places, from, landing, useSketch.getState().isConstruction);
      const isNew = !now.points.some((point) => point.id === placed.id);
      const changed = changesIn(now, placed.sketch);
      click = { id: placed.id, isNew, changed, ...(placed.added && { line: placed.added }) };
      return placed.sketch;
    });
    if (isClosing) {
      forget();
      return;
    }
    if (click) set({ clicks: [...clicksIn(sketch, get()), click] });
  }
  const now = openSketch();
  const last = get().clicks.at(-1)?.id;
  if (!now || !last) return;
  if (pull) waiting.set(keyOf(now, last), pull);
  else waiting.delete(keyOf(now, last));
}
