import type { LevelConstraint, PairConstraint, Position, Shape, Sketch } from "@/format";

import { tidy, tidySpot } from "../../snap";

/** Where a click landed. With an id it is on that point of the sketch, and uses it. */
export interface Corner {
  at: Position;
  id?: string;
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

  /** Counter-clockwise from start to end. */
  arc(center: string, start: string, end: string) {
    return this.#add({ id: this.#newId("a"), kind: "arc", center, start, end });
  }

  circle(center: string, radius: number, isConstruction = false) {
    return this.#add({
      id: this.#newId("o"),
      kind: "circle",
      center,
      radius: tidy(radius),
      ...(isConstruction && { construction: true }),
    });
  }

  /** Keeps a line level or upright. */
  level(kind: LevelConstraint["kind"], line: string) {
    this.#sketch.constraints.push({ id: this.#newId("c"), kind, items: [line] });
  }

  tie(kind: PairConstraint["kind"], a: string, b: string) {
    this.#sketch.constraints.push({ id: this.#newId("c"), kind, items: [a, b] });
  }

  #add(shape: Shape) {
    this.#sketch.shapes.push(shape);
    return shape.id;
  }
}
