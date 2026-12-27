import { type ReactNode, useMemo } from "react";
import { DoubleSide } from "three";

import type { Position, Sketch } from "@/format";
import { useSelection } from "@/model/selection";
import { useCurrentDocument } from "@/state/file";
import { Dot } from "@/view/Parts";
import { axes } from "@/view/orbit";
import { themeColor } from "@/view/themeColor";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import { type Place, placeOf, solvedIn, useBuilt } from "./built";
import { linesOf } from "./lines";
import { planeSquares, type PlaneSquare } from "./originPlanes";
import { type Plane, turnOnto } from "./plane";
import { useOpenSketch, useSketch } from "./state";
import { toolCalled } from "./tools";
import { useEditing } from "./tools/editing/editing";

const AXIS_COLORS = ["axis-x", "axis-y", "axis-z"];

const flat = (points: Position[]) => points.flatMap(([x, y]) => [x, y, 0]);

/** Holds things drawn in a sketch's x and y. */
function OnPlane({ plane, children }: { plane: Plane; children: ReactNode }) {
  return (
    <group position={plane.at} quaternion={turnOnto(plane)}>
      {children}
    </group>
  );
}

// Picking a plane

const cornersOf = ({ near: [a, b], far: [c, d] }: PlaneSquare): Position[] => [
  [a, b],
  [c, b],
  [c, d],
  [a, d],
  [a, b],
];

function Square({ square, isAimed }: { square: PlaneSquare; isAimed: boolean }) {
  const { plane, near, far } = square;
  return (
    <OnPlane plane={plane}>
      <mesh position={[(near[0] + far[0]) / 2, (near[1] + far[1]) / 2, 0]} renderOrder={1}>
        <planeGeometry args={[Math.abs(far[0] - near[0]), Math.abs(far[1] - near[1])]} />
        <meshBasicMaterial
          color={themeColor(isAimed ? "plane-edge" : "plane")}
          opacity={isAimed ? 0.8 : 0.45}
          transparent
          depthTest={false}
          side={DoubleSide}
        />
      </mesh>
      <WideLine
        points={flat(cornersOf(square))}
        color={isAimed ? "light" : "plane-edge"}
        width={isAimed ? 2.5 : 1.25}
        onTop
      />
    </OnPlane>
  );
}

/** How long the axes are beside those squares, as a part of the distance from the camera. */
const AXIS_BESIDE = 0.19;

function Planes() {
  const pose = useView((view) => view.pose);
  const towards = axes(pose).back.toArray();
  const aimed = useSketch((state) => state.aimed);
  return (
    <>
      {planeSquares(pose).map((square) => (
        <Square key={square.on} square={square} isAimed={square.on === aimed} />
      ))}
      {towards.map((way, index) => {
        const end = [0, 0, 0].with(index, (way < 0 ? -1 : 1) * AXIS_BESIDE * pose.distance);
        const color = AXIS_COLORS[index]!;
        return <WideLine key={color} points={[0, 0, 0, ...end]} color={color} width={3} onTop />;
      })}
      <Dot at={[0, 0, 0]} color="light" size={12} />
    </>
  );
}

// The sketches themselves

function Lines({
  sketch,
  colorOf,
  width,
}: {
  sketch: Sketch;
  colorOf: (id: string) => string;
  width: number;
}) {
  const built = useBuilt();
  const lines = useMemo(
    () =>
      linesOf(sketch, solvedIn(sketch, built)).map((line) => ({
        ...line,
        flat: flat(line.points),
      })),
    [sketch, built],
  );
  return lines.map(({ id, flat: points, isConstruction }) => (
    <WideLine
      key={id}
      points={points}
      color={colorOf(id)}
      width={isConstruction ? 1.25 : width}
      isDashed={isConstruction}
      onTop
    />
  ));
}

/** The color of the document's axis that a direction is closest to. */
function axisColor(direction: Plane["x"]) {
  const parts = direction.toArray().map(Math.abs);
  return AXIS_COLORS[parts.indexOf(Math.max(...parts))]!;
}

const AXIS_LENGTH = 1000;

/** The origin and the outline of the face, in colors that your own lines never have. */
function References({ place: { plane, outline } }: { place: Place }) {
  const edges = useMemo(() => outline.map(({ points }) => flat(points)), [outline]);
  // Neighboring edges share a corner, and can run in either direction.
  const corners = new Map<string, [number, number, number]>(
    outline
      .flatMap(({ points, center }) => (center ? [center] : points.length === 2 ? points : []))
      .map(([x, y]) => [`${x.toFixed(4)} ${y.toFixed(4)}`, [x, y, 0]]),
  );
  return (
    <>
      <WideLine
        points={[-AXIS_LENGTH, 0, 0, AXIS_LENGTH, 0, 0]}
        color={axisColor(plane.x)}
        width={1.25}
        onTop
      />
      <WideLine
        points={[0, -AXIS_LENGTH, 0, 0, AXIS_LENGTH, 0]}
        color={axisColor(plane.y)}
        width={1.25}
        onTop
      />
      {edges.map((points) => (
        <WideLine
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

/** The color of each point and shape of the open sketch: what the mouse does with it wins. */
function useColors() {
  const { selected, hovered, doomed } = useEditing();
  return (id: string) => {
    if (doomed.includes(id)) return "error";
    if (selected.includes(id)) return "selected";
    return hovered === id ? "hovered" : "loose";
  };
}

function OpenSketch({ sketch: saved, place }: { sketch: Sketch; place: Place }) {
  const built = useBuilt();
  const sketch = useEditing((state) => state.moving) ?? saved;
  const colorOf = useColors();
  const Preview = toolCalled(useSketch((state) => state.tool))?.Preview;
  const { points } = useMemo(() => solvedIn(sketch, built), [sketch, built]);
  return (
    <OnPlane plane={place.plane}>
      <References place={place} />
      <Lines sketch={sketch} colorOf={colorOf} width={3} />
      {[...points].map(([id, [x, y]]) => (
        <Dot key={id} at={[x, y, 0]} color={colorOf(id)} size={12} />
      ))}
      {Preview && <Preview />}
    </OnPlane>
  );
}

/** Sketches that nothing has been made from yet, and those that are selected. */
function OtherSketches() {
  const document = useCurrentDocument();
  const built = useBuilt();
  const selected = useSelection((state) => state.selected);
  const openId = useSketch((state) => state.open?.id);
  if (!document) return null;
  const used = new Set(document.steps.map((step) => step.kind === "extrude" && step.sketch));
  const chosen = new Set(selected.map(({ kind, name }) => kind === "step" && name));
  return document.steps.map((step) => {
    if (step.kind !== "sketch" || step.id === openId) return null;
    if (used.has(step.id) && !chosen.has(step.id)) return null;
    const place = placeOf(step, built);
    if (!place) return null;
    return (
      <OnPlane key={step.id} plane={place.plane}>
        <Lines
          sketch={step}
          colorOf={() => (chosen.has(step.id) ? "selected" : "held")}
          width={2}
        />
      </OnPlane>
    );
  });
}

/** Everything about sketches in the 3D view. */
export function SketchView() {
  const isPicking = useSketch((state) => state.isPicking);
  const place = useSketch((state) => state.open?.place);
  const sketch = useOpenSketch();
  return (
    <>
      <OtherSketches />
      {isPicking && <Planes />}
      {sketch && place && <OpenSketch sketch={sketch} place={place} />}
    </>
  );
}
