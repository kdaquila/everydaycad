import { memo, useMemo } from "react";

import { useHidingNow } from "@/hiding/look";
import { useDeleting } from "@/deleting/state";
import { keptByArray, useArray } from "@/array/state";
import { keptSketches, useExtrude } from "@/extrude/state";
import { keptByLoft, useLoft } from "@/loft/state";
import { keptForPipe, useQuick } from "@/quick/state";
import type { Position, Sketch } from "@/format";
import { isSame } from "@/isSame";
import { usePlaces } from "@/model/open";
import { useSelection } from "@/model/selection";
import { placedPlane, useMadePlanes } from "@/plane/bases";
import { useBaseDocument } from "@/saving/made";
import { homeOf } from "@/state/belonging";
import { useBox } from "@/view/box";
import { Dot } from "@/view/Parts";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";
import { WideSegments } from "@/view/WideSegments";

import { AXES, type AxisId } from "./axes";
import { type Built, type Place, placeOf, solvedIn, useBuilt, useShownBuilt } from "./built";
import { useFinely } from "./eye";
import { type DrawnLine, edgeLine, linesOf } from "./lines";
import { RoundLine } from "./RoundLine";
import { loosePoints } from "./pickClosed";
import { PictureView } from "./PictureView";
import type { Plane } from "./plane";
import { AXIS_COLORS, flat, OnPlane, Planes } from "./Planes";
import { useRattle } from "./rattle";
import { itemsOfRule } from "./rules";
import { isShown } from "./shown";
import { useSolving } from "./solving";
import { useOpenSketch, useSketch } from "./state";
import { toolCalled } from "./tools";
import { useEditing } from "./tools/editing/editing";
import { usePiece } from "./tools/editing/piece";
import { pointsOf } from "./tools/editing/reshape";

// The sketches themselves

function Lines({
  sketch,
  built,
  colorOf,
  width,
}: {
  sketch: Sketch;
  built: Built;
  colorOf: (id: string) => string;
  width: number;
}) {
  const lines = useFinely(useMemo(() => linesOf(sketch, solvedIn(sketch, built)), [sketch, built]));
  const { loose, held } = useMemo(() => {
    const ofDrawing = new Set(sketch.shapes.flatMap(({ id, drawing }) => (drawing ? [id] : [])));
    const isHeld = ({ id, isConstruction }: DrawnLine) => ofDrawing.has(id) && !isConstruction;
    return {
      loose: lines
        .filter((line) => !isHeld(line))
        .map((line) => ({ ...line, flat: flat(line.points) })),
      held: lines.filter(isHeld),
    };
  }, [sketch, lines]);
  return (
    <>
      {held.length > 0 && <HeldLines lines={held} colorOf={colorOf} width={width} />}
      {loose.map(({ id, flat: points, isConstruction }) => (
        <Line
          key={id}
          points={points}
          color={colorOf(id)}
          width={isConstruction ? 1.25 : width}
          isDashed={isConstruction}
          onTop
        />
      ))}
    </>
  );
}

/** The lines of imported drawings, all of one color in one go. There can be thousands. */
function HeldLines(props: { lines: DrawnLine[]; colorOf: (id: string) => string; width: number }) {
  const { lines, colorOf, width } = props;
  const colors = useMemo(() => {
    const found = new Map<string, Position[]>();
    for (const { id, points } of lines) {
      const color = colorOf(id);
      const pieces = found.get(color) ?? [];
      found.set(color, pieces);
      for (const [index, to] of points.entries()) if (index) pieces.push(points[index - 1]!, to);
    }
    return [...found].map(([color, pieces]) => ({ color, points: new Float32Array(flat(pieces)) }));
  }, [lines, colorOf]);
  return colors.map(({ color, points }) => (
    <WideSegments key={color} points={points} color={color} width={width} />
  ));
}

/** What the points of a held drawing look like when they show. */
const SHOWS = new Set(["hovered", "selected", "error"]);

/** The points that only held drawings have. Hundreds of dots would hide the drawing itself. */
function useQuiet({ shapes }: Sketch) {
  return useMemo(() => {
    const quiet = new Set(shapes.flatMap((shape) => (shape.drawing ? pointsOf(shape) : [])));
    for (const shape of shapes)
      if (!shape.drawing) for (const id of pointsOf(shape)) quiet.delete(id);
    return quiet;
  }, [shapes]);
}

/** During a drag most lines and points stay where they are, and aren't made again. */
const Line = memo(WideLine, isSame);
const PointDot = memo(Dot, isSame);

/** The color of the document's axis that a direction is closest to. */
function axisColor(direction: Plane["x"]) {
  const parts = direction.toArray().map(Math.abs);
  return AXIS_COLORS[parts.indexOf(Math.max(...parts))]!;
}

/** How far the axes go each way: well out of the view. It only changes when that doubles. */
const useAxisLength = ({ at }: Plane) =>
  useView(({ pose: { target, distance } }) => {
    const reach = target.distanceTo(at) + distance * 10;
    return 1000 * 2 ** Math.max(0, Math.ceil(Math.log2(reach / 1000)));
  });

function Axis({ id, plane, look }: { id: AxisId; plane: Plane; look: string }) {
  const length = useAxisLength(plane);
  const [x, y] = AXES[id].way;
  const points = useMemo(
    () => [-x * length, -y * length, 0, x * length, y * length, 0],
    [x, y, length],
  );
  // Nothing can loosen or hold it, so it has its own color for that.
  const isLit = look === "selected" || look === "hovered";
  const color = isLit ? look : axisColor(x ? plane.x : plane.y);
  return <WideLine points={points} color={color} width={isLit ? 3 : 1.25} onTop />;
}

/** The origin, the axes and the outline of the face, in colors that your own lines never have. */
function References({
  place: { plane, outline },
  colorOf,
}: {
  place: Place;
  colorOf: (id: string) => string;
}) {
  const edges = useMemo(() => outline.map(edgeLine), [outline]);
  // Neighboring edges share a corner, and can run in either direction.
  const corners = new Map<string, [number, number, number]>(
    outline
      .flatMap(({ points, center }) => (center ? [center] : points.length === 2 ? points : []))
      .map(([x, y]) => [`${x.toFixed(4)} ${y.toFixed(4)}`, [x, y, 0]]),
  );
  return (
    <>
      <Axis id="x-axis" plane={plane} look={colorOf("x-axis")} />
      <Axis id="y-axis" plane={plane} look={colorOf("y-axis")} />
      {edges.map((points) => (
        <RoundLine
          key={points.join()}
          points={points}
          color="reference"
          width={2.5}
          isDashed
          onTop
        />
      ))}
      {[...corners].map(([key, at]) => (
        <Dot key={key} at={at} color="reference" size={8} />
      ))}
      <Dot at={[0, 0, 0]} color="origin" />
    </>
  );
}

/** What a constraint or dimension holds lights up with it. */
const withItems = (sketch: Sketch, ids: string[]) =>
  new Set(ids.flatMap((id) => [id, ...itemsOfRule(sketch, id)]));

/** The color of each point and shape of the open sketch: what the mouse does with it wins. */
function useColors(sketch: Sketch) {
  const { selected, hovered, doomed, moves } = useEditing();
  // Only the piece is selected then, and `PieceLine` draws that.
  const cut = usePiece(({ piece }) => piece?.cut && piece.id);
  const solved = useSolving((state) => state.sketch);
  const problem = useSolving((state) => state.problem);
  const loose = useSolving((state) => state.loose);
  const swaying = useRattle((state) => state.moves);
  const boxed = useBox((state) => state.items);
  return useMemo(() => {
    const chosen = withItems(
      sketch,
      selected.filter((id) => id !== cut),
    );
    const aimed = withItems(sketch, hovered ? [hovered] : []);
    const moving = new Set([...moves, ...swaying]);
    // What was only just drawn isn't held by anything yet, as far as anyone knows.
    const known = new Set(solved && [...solved.points, ...solved.shapes].map(({ id }) => id));
    return (id: string) => {
      if (doomed.includes(id)) return "error";
      if (chosen.has(id)) return "selected";
      if (aimed.has(id) || boxed.has(id)) return "hovered";
      if (moving.has(id)) return "moving";
      return known.has(id) && !problem && !loose.has(id) ? "held" : "loose";
    };
  }, [sketch, selected, cut, hovered, doomed, moves, swaying, solved, problem, loose, boxed]);
}

/** The open sketch as it is on screen: swaying, being dragged, or just as it is saved. */
export function useShown(saved: Sketch): Sketch {
  const moving = useEditing((state) => state.moving);
  return useRattle((state) => state.shown) ?? moving ?? saved;
}

function OpenSketch({ sketch: saved, place }: { sketch: Sketch; place: Place }) {
  const built = useBuilt();
  const sketch = useShown(saved);
  const colorOf = useColors(saved);
  const Preview = toolCalled(useSketch((state) => state.tool))?.Preview;
  const { points } = useMemo(() => solvedIn(sketch, built), [sketch, built]);
  const quiet = useQuiet(saved);
  return (
    <OnPlane plane={place.plane}>
      <PictureView sketch={saved} />
      <References place={place} colorOf={colorOf} />
      <Lines sketch={sketch} built={built} colorOf={colorOf} width={3} />
      {[...points].map(([id, [x, y]]) => {
        const color = colorOf(id);
        if (quiet.has(id) && !SHOWS.has(color)) return null;
        return <PointDot key={id} at={[x, y, 0]} color={color} size={12} />;
      })}
      {Preview && <Preview />}
    </OnPlane>
  );
}

/** Always the same functions, or the lines of a big drawing would be made again whenever something lights up. */
const ALL = {
  error: () => "error",
  selected: () => "selected",
  hovered: () => "hovered",
  held: () => "held",
};

/** What is drawn of a sketch that isn't open. The mouse on one of them doesn't draw the others again. */
const Closed = memo(function Closed(props: {
  sketch: Sketch;
  built: Built;
  look: keyof typeof ALL;
  isAimed: boolean;
}) {
  const { sketch, built, look, isAimed } = props;
  const { points } = solvedIn(sketch, built);
  return (
    <>
      <Lines sketch={sketch} built={built} colorOf={ALL[look]} width={isAimed ? 3 : 2} />
      {loosePoints(sketch).map((id) => {
        const [x, y] = points.get(id)!;
        return <PointDot key={id} at={[x, y, 0]} color={look} size={isAimed ? 11 : 9} />;
      })}
    </>
  );
});

/** Sketches that nothing has been made from yet, and those that a tool needs. */
function OtherSketches() {
  // While a tool is open, it can go on to pick from what it was made of.
  const document = useBaseDocument();
  const built = useShownBuilt();
  const selected = useSelection((state) => state.selected);
  const aimed = useSelection(({ hovered }) =>
    hovered?.kind === "step" ? hovered.name : undefined,
  );
  const forExtrude = useExtrude(keptSketches);
  const forLoft = useLoft(keptByLoft);
  const forPipe = useQuick(keptForPipe);
  const forArray = useArray(keptByArray);
  const kept = forExtrude ?? forLoft ?? forArray ?? forPipe;
  const openId = useSketch((state) => state.open?.id);
  const doomed = useDeleting((state) => state.doomed);
  const partAt = usePlaces();
  const hiding = useHidingNow();
  if (!document) return null;
  const chosen = new Set(selected.map(({ kind, name }) => kind === "step" && name));
  return document.steps.map((step) => {
    if (step.kind !== "sketch" || step.id === openId) return null;
    if (!doomed.has(step.id) && !isShown(step, document, selected, kept, hiding, openId))
      return null;
    const place = placeOf(step, built);
    if (!place) return null;
    const isAimed = step.id === aimed;
    const own = chosen.has(step.id) ? "selected" : isAimed ? "hovered" : "held";
    const look = doomed.has(step.id) ? "error" : own;
    return (
      <OnPlane key={step.id} plane={placedPlane(place.plane, partAt(homeOf(step, document)))}>
        <Closed sketch={step} built={built} look={look} isAimed={isAimed} />
      </OnPlane>
    );
  });
}

/** Everything about sketches in the 3D view. */
export function SketchView() {
  const isPicking = useSketch((state) => state.isPicking);
  const aimed = useSketch((state) => state.aimed);
  const made = useMadePlanes();
  const place = useSketch((state) => state.open?.place);
  const sketch = useOpenSketch();
  return (
    <>
      <OtherSketches />
      {isPicking && <Planes aimed={aimed} made={made} />}
      {sketch && place && <OpenSketch sketch={sketch} place={place} />}
    </>
  );
}
