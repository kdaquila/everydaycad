import { create } from "zustand";

import type { EcadFile, Position, Sketch } from "@/format";
import type { OutlineEdge, SketchShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { sketchIn } from "@/state/file";

import { ORIGIN_PLANES, type Plane, planeOf } from "./plane";

/** The last file that the engine built, and its sketches as they came out. */
interface Built {
  file: EcadFile | null;
  sketches: Map<string, SketchShape>;
}

/** The answer of the engine that this is from. */
let answer: ReturnType<typeof useServer.getState>["solids"] = null;

export const useBuilt = create<Built>(() => ({ file: null, sketches: new Map() }));

function keepUp() {
  const { file, solids, saved, isBuilding } = useServer.getState();
  // Otherwise the solids are of an older version, where the same id can be another sketch.
  if (!solids && useBuilt.getState().file) {
    // Another file was opened, where the same id can be another sketch.
    useBuilt.setState(useBuilt.getInitialState(), true);
  }
  if (!solids || !saved || isBuilding) return;
  if (file === useBuilt.getState().file && solids === answer) return;
  answer = solids;
  useBuilt.setState({ file, sketches: new Map(solids.sketches.map((each) => [each.id, each])) });
}
useServer.subscribe(keepUp);
keepUp();

/** A sketch as it was built, and as it was in that file. */
function lastBuilt({ file, sketches }: Built, id: string) {
  const shape = sketches.get(id);
  for (const document of shape && file ? file.documents : []) {
    const source = sketchIn(document, id);
    if (shape && source) return { shape, source };
  }
  return undefined;
}

export interface Place {
  plane: Plane;
  /** Around the face it is on. */
  outline: OutlineEdge[];
}

/** Where a sketch lies, unless its face is gone or hasn't been built yet. */
export function placeOf(sketch: Sketch, built: Built = useBuilt.getState()): Place | undefined {
  const origin = ORIGIN_PLANES[sketch.on];
  if (origin) return { plane: origin, outline: [] };
  const last = lastBuilt(built, sketch.id);
  if (last?.source.on !== sketch.on) return undefined;
  return { plane: planeOf(last.shape.plane), outline: last.shape.outline };
}

const isAt = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1];

/**
 * Where the points of a sketch are and how big its circles are. That is as the engine solved them,
 * except for what has been moved or added since.
 */
export function solvedIn(sketch: Sketch, built: Built = useBuilt.getState()) {
  const last = lastBuilt(built, sketch.id);
  const starts = new Map(last?.source.points.map(({ id, at }) => [id, at]));
  const points = new Map(
    sketch.points.map(({ id, at }) => {
      const start = starts.get(id);
      const solved = last?.shape.points[id];
      return [id, solved && start && isAt(start, at) ? solved : at];
    }),
  );
  const sizes = new Map(
    last?.source.shapes.map((shape) => [shape.id, shape.kind === "circle" ? shape.radius : 0]),
  );
  const radii = new Map(
    sketch.shapes.flatMap((shape) => {
      if (shape.kind !== "circle") return [];
      const solved = last?.shape.radii[shape.id];
      const isSame = sizes.get(shape.id) === shape.radius;
      return [[shape.id, solved !== undefined && isSame ? solved : shape.radius]];
    }),
  );
  return { points, radii };
}
