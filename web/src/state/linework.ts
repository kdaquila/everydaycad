import type { EcadFile, Position, Sketch } from "@/format";

import { itemIds } from "./edits";

/*
 * Drawings from DXF and SVG files in a sketch. The engine reads the files. `linework.py` does the rest
 * the same way in Python, and `edits.python.test.ts` compares them.
 */

type Shape = Sketch["shapes"][number];
type Drawn = { start: number; end: number };

/** A shape in a file, with numbers from 0 for its points. */
export type FoundShape =
  | ({ kind: "line" } & Drawn)
  | ({ kind: "arc"; center: number } & Drawn)
  | { kind: "circle"; center: number; radius: number }
  | ({ kind: "curve"; start_handle: Position; end_handle: Position } & Drawn)
  | ({ kind: "conic"; corner: number; rho: number } & Drawn);

/** What the server found in a file, in the file's own unit. */
export interface Linework {
  name: string;
  points: Position[];
  /** Which points curves go through smoothly. */
  smooth: number[];
  shapes: FoundShape[];
  /** The lowest and highest x and y: x, y, x, y. */
  box: [number, number, number, number];
  /** Nothing if the file doesn't say. */
  unit: Unit | null;
  /** The unit, or what is most likely. */
  likely: Unit;
  /** Whether it makes sense to leave it where the file has it. */
  keeps_place: boolean;
  warnings: string[];
}

/** How many mm each is. A px is what browsers take it for, 96 to the inch. */
export const UNITS = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
  px: 25.4 / 96,
  pt: 25.4 / 72,
};
export type Unit = keyof typeof UNITS;

/** In mm. Outside of these it is the unit that is wrong. */
export const [SMALLEST, LARGEST] = [0.1, 1e6];

export const sizeOf = ({ box: [x0, y0, x1, y1] }: Linework): Position => [x1 - x0, y1 - y0];
export const middleOf = ({ box: [x0, y0, x1, y1] }: Linework): Position => [
  (x0 + x1) / 2,
  (y0 + y1) / 2,
];

/** For ids where nothing else is. */
export const emptyFile: EcadFile = { version: 1, variables: [], documents: [] };

/** How a drawing goes into a sketch: first times `scale`, and then moved. */
export interface Placing {
  scale: number;
  shift: Position;
}

/** Rounds to six digits, just as Python does. */
const tidy = (value: number) => Number(value.toFixed(6)) + 0;

/** The same name for a drawing, or with a number after it if that is taken. */
export function freeName(taken: ReadonlySet<string | undefined>, name: string) {
  let free = name;
  for (let number = 2; taken.has(free); number++) free = `${name} ${number}`;
  return free;
}

/** Adds everything to a sketch, as one drawing. Gives back the ids of its shapes too. */
export function withLines(
  file: EcadFile,
  sketch: Sketch,
  lines: Linework,
  { scale, shift }: Placing,
): { sketch: Sketch; ids: string[] } {
  const newId = itemIds(file, sketch);
  const drawing = freeName(new Set(sketch.shapes.map((shape) => shape.drawing)), lines.name);
  const smooth = new Set(lines.smooth);
  const sized = ([x, y]: Position): Position => [tidy(x * scale), tidy(y * scale)];
  const points = lines.points.map(([x, y], index): Sketch["points"][number] => ({
    id: newId("p"),
    at: [tidy(x * scale + shift[0]), tidy(y * scale + shift[1])],
    ...(smooth.has(index) && { type: "smooth" }),
  }));
  const point = (index: number) => points[index]!.id;
  const shapes = lines.shapes.map((shape): Shape => {
    if (shape.kind === "circle")
      return {
        id: newId("o"),
        drawing,
        kind: "circle",
        center: point(shape.center),
        radius: tidy(shape.radius * scale),
      };
    const ends = { drawing, start: point(shape.start), end: point(shape.end) };
    switch (shape.kind) {
      case "line":
        return { id: newId("l"), ...ends, kind: "line" };
      case "arc":
        return { id: newId("a"), ...ends, kind: "arc", center: point(shape.center) };
      case "curve":
        return {
          id: newId("s"),
          ...ends,
          kind: "curve",
          start_handle: sized(shape.start_handle),
          end_handle: sized(shape.end_handle),
        };
      default:
        return {
          id: newId("k"),
          ...ends,
          kind: "conic",
          corner: point(shape.corner),
          rho: Number(shape.rho.toFixed(9)),
        };
    }
  });
  return {
    sketch: {
      ...sketch,
      points: [...sketch.points, ...points],
      shapes: [...sketch.shapes, ...shapes],
    },
    ids: shapes.map(({ id }) => id),
  };
}

/** The drawings that are held as one piece, each with the ids of its shapes. */
export function drawingsIn(sketch: Sketch): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const { id, drawing } of sketch.shapes) {
    if (drawing === undefined) continue;
    const ids = found.get(drawing);
    if (ids) ids.push(id);
    else found.set(drawing, [id]);
  }
  return found;
}

/** Makes all shapes of a drawing loose, so that each can be changed and moved by itself. */
export const letGo = (sketch: Sketch, name: string): Sketch => ({
  ...sketch,
  shapes: sketch.shapes.map((shape) => {
    if (shape.drawing !== name) return shape;
    const { drawing: _, ...loose } = shape;
    return loose;
  }),
});
