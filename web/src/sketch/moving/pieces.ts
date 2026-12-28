import type { EcadFile, Position, Sketch } from "@/format";
import type { TurnFix } from "@/server/messages";
import { solvedIn } from "@/sketch/built";
import { spanOf } from "@/sketch/dimensions/geometry";
import { handleField, minus, plus } from "@/sketch/handles";
import { keepMirrored } from "@/sketch/mirroring";
import { finder } from "@/sketch/where";
import {
  itemsOf,
  pointsOf,
  tidySpot,
  tiedTo,
  withDrawings,
  writeDown,
} from "@/sketch/tools/editing/reshape";
import { itemIds } from "@/state/edits";
import { drawingsIn, freeName } from "@/state/linework";

/* Changes to some of a sketch as one piece. `copying.py` and `turning.py` do the same in Python. */

type Constraint = Sketch["constraints"][number];
type Dimension = Sketch["dimensions"][number];

/** These points and shapes, and all the points that the shapes are drawn with. */
export function withPoints(sketch: Sketch, items: string[]) {
  const shapes = sketch.shapes.filter(({ id }) => items.includes(id));
  return new Set([...items, ...shapes.flatMap(pointsOf)]);
}

/** What of these can move: points and shapes, and not constraints. */
export const movable = (sketch: Sketch, ids: string[]) => {
  const there = new Set([...sketch.points, ...sketch.shapes].map(({ id }) => id));
  return ids.filter((id) => there.has(id));
};

/** What of these can be copied: whole shapes, and points that aren't part of one. */
export const copyable = (sketch: Sketch, ids: string[]) => {
  const used = new Set(sketch.shapes.flatMap(pointsOf));
  return movable(sketch, ids).filter((id) => !used.has(id));
};

/**
 * Adds a copy of these, moved by this much. Constraints and dimensions that are all about them come
 * along. Ties to anything else don't, and neither do names. It can go into another sketch of the same
 * file. Gives back that one, and the new id for each old one.
 */
export function withCopy(
  file: EcadFile,
  before: Sketch,
  items: string[],
  by: Position,
  into?: Sketch,
): { sketch: Sketch; ids: ReadonlyMap<string, string> } {
  // Constraints can hold the original somewhere else than where it was written down.
  const solved = solvedIn(before);
  const sketch = keepMirrored(writeDown(before, solved, tiedTo(before, items)), solved.points);
  const target = into ?? sketch;
  const mine = withPoints(sketch, items);
  for (const rule of sketch.constraints)
    if (rule.kind === "polygon" && rule.center && rule.items.every((id) => mine.has(id)))
      mine.add(rule.center);
  const newId = itemIds(file, target);
  const ids = new Map<string, string>();
  const follow = (old: string) => {
    const id = newId(old.replace(/\d+$/, ""));
    ids.set(old, id);
    return id;
  };
  const now = (old: string) => ids.get(old) ?? old;

  // A drawing that is copied whole is one piece again. Some of it is loose.
  const names = new Map<string, string>();
  const taken = new Set(target.shapes.map(({ drawing }) => drawing));
  for (const [name, all] of drawingsIn(sketch)) {
    if (!all.every((id) => items.includes(id))) continue;
    const free = freeName(taken, name);
    taken.add(free);
    names.set(name, free);
  }

  const points = sketch.points
    .filter(({ id }) => mine.has(id))
    .map((point) => ({ ...point, id: follow(point.id), at: tidySpot(plus(point.at, by)) }));
  const shapes = sketch.shapes
    .filter(({ id }) => items.includes(id))
    .map((shape) => {
      const { name: _, drawing: was, ...own } = shape;
      const drawing = was === undefined ? undefined : names.get(was);
      const rest = drawing === undefined ? own : { ...own, drawing };
      const id = follow(shape.id);
      if (rest.kind === "circle") return { ...rest, id, center: now(rest.center) };
      const ends = { id, start: now(rest.start), end: now(rest.end) };
      if (rest.kind === "conic") return { ...rest, ...ends, corner: now(rest.corner) };
      return rest.kind === "arc"
        ? { ...rest, ...ends, center: now(rest.center) }
        : { ...rest, ...ends };
    });
  const isAll = (ends: string[]) => ends.every((id) => ids.has(id));
  /** With its new ids. Everything else about it stays the same. */
  const followed = <Rule extends Constraint | Dimension>(rule: Rule): Rule => {
    const copy = structuredClone(rule);
    copy.id = follow(rule.id);
    copy.items.forEach((id, index) => (copy.items[index] = now(id)));
    return copy;
  };
  const constraints = sketch.constraints.flatMap((rule) => {
    if (!isAll(rule.items) || (rule.kind === "symmetric" && !ids.has(rule.about))) return [];
    const copy = followed(rule);
    if (copy.kind === "symmetric") copy.about = now(copy.about);
    if (copy.kind === "polygon" && copy.center) copy.center = now(copy.center);
    return [copy];
  });
  const dimensions = sketch.dimensions.filter(({ items: ends }) => isAll(ends)).map(followed);
  return {
    sketch: {
      ...target,
      points: [...target.points, ...points],
      shapes: [...target.shapes, ...shapes],
      constraints: [...target.constraints, ...constraints],
      dimensions: [...target.dimensions, ...dimensions],
    },
    ids,
  };
}

/**
 * Turns the handles of curves along with these, by an angle in degrees, and the labels of their
 * dimensions. Where two handles have to stay in line, the one of a curve that stays behind turns too.
 * All of a drawing turns if some of it does.
 */
export function turnAlong(sketch: Sketch, items: string[], degrees: number): Sketch {
  const mine = withPoints(sketch, withDrawings(sketch, items));
  const inLine = new Set(
    sketch.points
      .filter(({ id, type }) => mine.has(id) && (type === "symmetric" || type === "smooth"))
      .map(({ id }) => id),
  );
  const angle = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const turned = ([x, y]: Position) => tidySpot([cos * x - sin * y, sin * x + cos * y]);
  return {
    ...sketch,
    dimensions: sketch.dimensions.map((size) => {
      const isLevel = size.kind === "horizontal" || size.kind === "vertical";
      if (!size.label || isLevel || !size.items.every((id) => mine.has(id))) return size;
      return { ...size, label: turned(size.label) };
    }),
    shapes: sketch.shapes.map((shape) => {
      if (shape.kind !== "curve") return shape;
      const next = { ...shape };
      for (const side of ["start", "end"] as const) {
        const handle = shape[handleField(side)];
        if (!handle || !(mine.has(shape.id) || inLine.has(shape[side]))) continue;
        next[handleField(side)] = turned(handle);
      }
      return next;
    }),
  };
}

/** Makes the changes that let something turn, with everything where it is shown now. */
export function withFix(file: EcadFile, sketch: Sketch, fix: TurnFix): Sketch {
  const newId = itemIds(file, sketch);
  const find = finder(sketch);
  /** Its label stays where it is, though that counts from another middle. */
  const remeasured = (
    size: Dimension,
    { kind, items, reverse }: Pick<Dimension, "kind" | "items" | "reverse">,
  ): Dimension => {
    const { reverse: _, ...rest } = size;
    const next = { ...rest, kind, items, ...(reverse && { reverse }) };
    const [was, is] = [spanOf(size, find), spanOf(next, find)];
    if (!size.label || !was || !is) return next;
    return { ...next, label: tidySpot(plus(size.label, minus(was.middle, is.middle))) };
  };
  const gone = new Set(fix.remove);
  const changed = new Map(fix.change.map((size) => [size.id, size]));
  const rules = [...sketch.constraints, ...sketch.dimensions];
  const touched = rules.filter(({ id }) => gone.has(id) || changed.has(id)).flatMap(itemsOf);
  return writeDown(
    {
      ...sketch,
      constraints: [
        ...sketch.constraints.filter(({ id }) => !gone.has(id)),
        ...fix.add.map(({ kind, items }) => ({ id: newId("c"), kind, items })),
      ],
      dimensions: sketch.dimensions
        .filter(({ id }) => !gone.has(id))
        .map((size) => {
          const now = changed.get(size.id);
          return now ? remeasured(size, now) : size;
        }),
    },
    solvedIn(sketch),
    tiedTo(sketch, touched),
  );
}
