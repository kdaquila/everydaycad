import type { LevelConstraint, PairConstraint, Position, Shape, Sketch } from "@/format";

import { tidy, tidySpot } from "../../snap";
import type { Touchable } from "./touching";

/** Where a click landed. With an id it is on that point of the sketch, and uses it. */
export interface Corner {
  at: Position;
  id?: string;
  /** Where the mouse really was, for what doesn't go by the grid. */
  exact?: Position;
  /** The line, arc or circle that was clicked, for a shape that touches it. */
  on?: { id: string; shape: Touchable };
  /** The lines and arcs that end here, and which way they would go on, for an arc that does. */
  goesOn?: { id: string; way: Position }[];
  /** How far the mouse went around the first place, counter-clockwise from the second, in radians. */
  turned?: number;
}

/** A sketch that a shape is being added to. Nothing in the sketch it starts from changes. */
export class Draft {
  readonly #sketch: Sketch;
  readonly #newId: (prefix: string) => string;

  readonly #usesPoints: boolean;

  /**
   * `newId` gives an id that isn't used yet, such as p1 for "p". `usesPoints` says whether a click on
   * a point uses that one.
   */
  constructor(sketch: Sketch, newId: (prefix: string) => string, usesPoints = true) {
    this.#newId = newId;
    this.#usesPoints = usesPoints;
    this.#sketch = {
      ...sketch,
      points: [...sketch.points],
      shapes: [...sketch.shapes],
      constraints: [...sketch.constraints],
    };
  }

  get sketch(): Sketch {
    return this.#sketch;
  }

  /** The point that was clicked, or a new one. Undo may have taken away the one that was there. */
  point({ at, id }: Corner) {
    if (this.#usesPoints && id && this.#sketch.points.some((point) => point.id === id)) return id;
    const made = this.#newId("p");
    this.#sketch.points.push({ id: made, at: tidySpot(at) });
    return made;
  }

  line(start: string, end: string) {
    return this.#add({ id: this.#newId("l"), kind: "line", start, end });
  }

  /** A line that only guides others. */
  guide(start: string, end: string) {
    return this.#add({ id: this.#newId("l"), kind: "line", start, end, construction: true });
  }

  /** Counter-clockwise from start to end. */
  arc(center: string, start: string, end: string) {
    return this.#add({ id: this.#newId("a"), kind: "arc", center, start, end });
  }

  conic(start: string, end: string, corner: string, rho: number) {
    return this.#add({ id: this.#newId("k"), kind: "conic", start, end, corner, rho });
  }

  circle(center: string, radius: number) {
    return this.#add({ id: this.#newId("o"), kind: "circle", center, radius: tidy(radius) });
  }

  /** Keeps a line level or upright. */
  level(kind: LevelConstraint["kind"], line: string) {
    this.#sketch.constraints.push({ id: this.#newId("c"), kind, items: [line] });
  }

  tie(kind: PairConstraint["kind"], a: string, b: string) {
    this.#sketch.constraints.push({ id: this.#newId("c"), kind, items: [a, b] });
  }

  /**
   * Keeps three or more lines a polygon with equal sides and corners. They have to go around it in
   * order, each sharing a point with the next. It can still move, turn and change size.
   */
  regular(lines: readonly string[], center?: string) {
    const [a, b, c, ...rest] = lines;
    if (!a || !b || !c) return;
    this.#sketch.constraints.push({
      id: this.#newId("c"),
      kind: "polygon",
      items: [a, b, c, ...rest],
      ...(center && { center }),
    });
  }

  #add(shape: Shape) {
    this.#sketch.shapes.push(shape);
    return shape.id;
  }
}
