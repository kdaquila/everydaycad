import { useMemo } from "react";
import { create } from "zustand";

import type { EcadFile, Position, Sketch } from "@/format";
import { usePreview } from "@/model/preview";
import type { OutlineEdge, SketchPlace, SketchShape } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { sketchIn } from "@/state/file";

import { ORIGIN_PLANES, type Plane, planeOf } from "./plane";

/** The rho of a parabola. */
const PARABOLA = 0.5;

/** The last file that the engine built, and its sketches as they came out. */
export interface Built {
  file: EcadFile | null;
  sketches: Map<string, SketchShape>;
  /** The open sketch as it was solved since, which is quicker than building everything. */
  looked?: { sketch: Sketch; place: SketchPlace };
}

/** The answer of the engine that this is from. */
let answer: ReturnType<typeof useServer.getState>["solids"] = null;

export const useBuilt = create<Built>(() => ({ file: null, sketches: new Map() }));

const sketchesOf = ({ sketches }: Solids) => new Map(sketches.map((each) => [each.id, each]));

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
  useBuilt.setState({ file, sketches: sketchesOf(solids) });
}
useServer.subscribe(keepUp);
keepUp();

/** The sketches as the view shows them, which move along with a part that is previewed. */
export function useShownBuilt(): Built {
  const built = useBuilt();
  const preview = usePreview((state) => state.preview);
  return useMemo(
    () => (preview ? { file: preview.file, sketches: sketchesOf(preview.solids) } : built),
    [built, preview],
  );
}

/** A sketch as it was built, and as it was in that file. */
function lastBuilt({ file, sketches }: Built, id: string) {
  const shape = sketches.get(id);
  for (const document of shape && file ? file.documents : []) {
    const source = sketchIn(document, id);
    if (shape && source) return { shape, source };
  }
  return undefined;
}

/** Where everything in a sketch was last solved to be, and the sketch that this was worked out from. */
function lastSolved(built: Built, id: string): { source: Sketch; at: SketchPlace } | undefined {
  if (built.looked?.sketch.id === id)
    return { source: built.looked.sketch, at: built.looked.place };
  const last = lastBuilt(built, id);
  return last && { source: last.source, at: last.shape };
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

export type Solved = ReturnType<typeof workOut>;
const known = new WeakMap<Sketch, { built: Built; solved: Solved }>();

/**
 * Where the points of a sketch are and how big its circles are. That is as the engine solved them,
 * except for what has been moved or added since. Many things ask this in each frame of a drag, so
 * the last answer is remembered.
 */
export function solvedIn(sketch: Sketch, built: Built = useBuilt.getState()): Solved {
  const last = known.get(sketch);
  if (last?.built === built) return last.solved;
  const solved = workOut(sketch, built);
  known.set(sketch, { built, solved });
  return solved;
}

function workOut(sketch: Sketch, built: Built) {
  const last = lastSolved(built, sketch.id);
  const starts = new Map(last?.source.points.map(({ id, at }) => [id, at]));
  const points = new Map(
    sketch.points.map(({ id, at }) => {
      const start = starts.get(id);
      const solved = last?.at.points[id];
      return [id, solved && start && isAt(start, at) ? solved : at];
    }),
  );
  const sizes = new Map(
    last?.source.shapes.map((shape) => [shape.id, shape.kind === "circle" ? shape.radius : 0]),
  );
  const radii = new Map(
    sketch.shapes.flatMap((shape) => {
      if (shape.kind !== "circle") return [];
      const solved = last?.at.radii[shape.id];
      const isSame = sizes.get(shape.id) === shape.radius;
      return [[shape.id, solved !== undefined && isSame ? solved : shape.radius]];
    }),
  );
  const formulas = new Map(
    last?.source.shapes.map((shape) => [shape.id, shape.kind === "conic" && shape.rho]),
  );
  const rhos = new Map(
    sketch.shapes.flatMap((shape) => {
      if (shape.kind !== "conic") return [];
      if (typeof shape.rho === "number") return [[shape.id, shape.rho]];
      // A new formula is only worked out once the engine has answered. Until then it keeps its shape.
      const before = formulas.get(shape.id);
      const old = typeof before === "number" ? before : PARABOLA;
      return [[shape.id, last?.at.rhos?.[shape.id] ?? old]];
    }),
  );
  return { points, radii, rhos };
}
