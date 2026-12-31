import { useMemo } from "react";

import type { Position, Sketch } from "@/format";
import { cancelBringing, clickEnd, patchBringing } from "@/sketch/bringing/bringing";
import { BRING, intoFile, intoSketch, placingOf, useBringing } from "@/sketch/bringing/state";
import { lengthOf, minus } from "@/sketch/handles";
import { useEye } from "@/sketch/eye";
import { eyeWithin, finely } from "@/sketch/fine";
import { type DrawnLine, linesOf } from "@/sketch/lines";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { useSketch } from "@/sketch/state";
import { emptyFile, type Linework, middleOf, sizeOf, withLines } from "@/state/linework";
import { Dot } from "@/view/Parts";
import { WideLine } from "@/view/WideLine";
import { WideSegments } from "@/view/WideSegments";

/* A drawing from a file that isn't in the sketch yet, and measuring a known length on it. */

const { getState: get } = useBringing;

/** How near a click has to be to a point of the drawing to mean that one, in pixels. */
const REACH = 10;
/** How big the lines are worked out, whatever their unit is. The view scales them from there. */
const DRAWN_SIZE = 100;

const EMPTY: Sketch = {
  id: "preview",
  name: "Preview",
  kind: "sketch",
  on: "XY",
  points: [],
  shapes: [],
  constraints: [],
  dimensions: [],
};

/** Its lines around 0, 0, and how many times too big those are. */
function linesFrom(lines: Linework) {
  const by = DRAWN_SIZE / Math.max(...sizeOf(lines));
  const [x, y] = middleOf(lines);
  const { sketch } = withLines(emptyFile, EMPTY, lines, { scale: by, shift: [-x * by, -y * by] });
  const drawn = linesOf(sketch, {
    points: new Map(sketch.points.map(({ id, at }) => [id, at])),
    radii: new Map(
      sketch.shapes.flatMap((shape) => (shape.kind === "circle" ? [[shape.id, shape.radius]] : [])),
    ),
  });
  return { drawn, by };
}

/** All of it as pieces with two points each. */
const piecesOf = (drawn: DrawnLine[]) =>
  new Float32Array(
    drawn.flatMap((line) =>
      line.points.slice(1).flatMap((to, index) => [...line.points[index]!, 0, ...to, 0]),
    ),
  );

/** The end or center of something in the drawing near the mouse, or else where the mouse is. */
function placeAt({ exact, pixel }: Spot): Position | undefined {
  const { draft } = get();
  if (!draft) return undefined;
  const placing = placingOf(draft);
  const at = intoFile(exact, placing);
  const { points, shapes } = draft.lines;
  let best = { off: (REACH * pixel) / placing.scale, at };
  for (const shape of shapes) {
    const ends = shape.kind === "circle" ? [shape.center] : [shape.start, shape.end];
    if (shape.kind === "arc") ends.push(shape.center);
    for (const end of ends) {
      const off = lengthOf(minus(points[end]!, at));
      if (off < best.off) best = { off, at: points[end]! };
    }
  }
  return best.at;
}

function Hint() {
  const ends = useBringing((state) => state.draft?.ends);
  if (!ends)
    return "Check the size, and press Import or Enter to put it in the sketch. Esc cancels.";
  return ends.length < 2
    ? `Click ${ends.length ? "the other place" : "two places on it that you know the distance between"}.`
    : "Type how far apart those really are, and press Enter.";
}

function Preview() {
  const draft = useBringing((state) => state.draft);
  const isConstruction = useSketch((state) => state.isConstruction);
  const lines = draft?.lines;
  const made = useMemo(() => lines && linesFrom(lines), [lines]);
  const eye = useEye();
  const placing = draft && placingOf(draft);
  const [x, y] = placing ? intoSketch(middleOf(draft.lines), placing) : [0, 0];
  const scale = draft && made ? draft.scale / made.by : 1;
  const fine = made && finely(made.drawn, eye && eyeWithin(eye, [x, y], scale));
  const pieces = useMemo(() => fine && piecesOf(fine), [fine]);
  if (!draft || !placing || !pieces) return null;
  const ends = draft.ends?.map((at) => intoSketch(at, placing)) ?? [];
  return (
    <>
      <group position={[x, y, 0]} scale={scale}>
        <WideSegments points={pieces} color="hovered" width={2} isDashed={isConstruction} />
      </group>
      {ends.length > 1 && (
        <WideLine points={ends.flatMap((at) => [...at, 0])} color="selected" width={2} onTop />
      )}
      {ends.map((at) => (
        <Dot key={at.join()} at={[...at, 0]} color="selected" size={10} />
      ))}
    </>
  );
}

const cursor = (now: string) => {
  const { element } = useSketch.getState();
  if (element) element.style.cursor = now;
};

export const tools: DrawingTool[] = [
  {
    id: BRING,
    isPicking: true,
    Hint,
    Preview,
    press(spot) {
      const at = get().draft?.ends && placeAt(spot);
      if (!at) return false;
      clickEnd(at);
      return true;
    },
    move: () => cursor(get().draft?.ends ? "crosshair" : ""),
    doubleClick: () => {},
    escape() {
      if (get().draft?.ends) patchBringing({ ends: undefined });
      else cancelBringing();
      return true;
    },
    leave() {
      cursor("");
      useBringing.setState({ draft: undefined });
    },
  },
];
