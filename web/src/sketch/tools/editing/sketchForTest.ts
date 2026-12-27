import type { Position, Sketch } from "@/format";
import { newFile } from "@/state/edits";

type Shape = Sketch["shapes"][number];

/** A sketch with these points, by id, and shapes. */
export const sketchForTest = (
  points: Record<string, Position>,
  shapes: Shape[],
  rest: Partial<Sketch> = {},
): Sketch => ({
  id: "sketch-1",
  name: "Sketch 1",
  kind: "sketch",
  on: "XY",
  points: Object.entries(points).map(([id, at]) => ({ id, at })),
  shapes,
  constraints: [],
  dimensions: [],
  ...rest,
});

export const line = (id: string, start: string, end: string): Shape => ({
  id,
  kind: "line",
  start,
  end,
});

export const placesOf = (sketch: Sketch) => new Map(sketch.points.map(({ id, at }) => [id, at]));

export const fileWith = (sketch: Sketch) => {
  const { documents, ...file } = newFile("Document 1");
  return { ...file, documents: [{ ...documents[0]!, steps: [sketch] }] };
};
