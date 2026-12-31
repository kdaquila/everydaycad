import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  type Group,
  type LineSegments,
} from "three";

import { ORIGIN_PLANES, toSketch, toSpace, turnOnto } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { gridNow } from "@/units/now";

import { themeColor } from "./themeColor";
import { useView } from "./view";

/** Grid squares from the middle to the edge. */
const REACH = 100;
const PIECE = 10;

/** Lines in short pieces that fade with their distance from the middle, so no edge shows. */
function fadingGrid(strongEach: number) {
  const [fine, strong] = [new Color(themeColor("grid")), new Color(themeColor("grid-strong"))];
  const points: number[] = [];
  const colors: number[] = [];
  const add = (x: number, y: number, { r, g, b }: Color) => {
    points.push(x, y, 0);
    colors.push(r, g, b, Math.max(0, 1 - Math.hypot(x, y) / REACH));
  };
  for (let line = -REACH; line <= REACH; line++) {
    const color = line % strongEach ? fine : strong;
    for (let start = -REACH; start < REACH; start += PIECE) {
      add(line, start, color);
      add(line, start + PIECE, color);
      add(start, line, color);
      add(start + PIECE, line, color);
    }
  }
  return new BufferGeometry()
    .setAttribute("position", new Float32BufferAttribute(points, 3))
    .setAttribute("color", new Float32BufferAttribute(colors, 4));
}

/** One for each number of squares between strong lines. It is ten, and other numbers with inches. */
const grids = new Map<number, BufferGeometry>();
function gridWith(strongEach: number) {
  const grid = grids.get(strongEach) ?? fadingGrid(strongEach);
  grids.set(strongEach, grid);
  return grid;
}

/**
 * A grid that follows the view. Its size does too, unless someone chose one. It is on the ground, a hair below
 * zero, so lines drawn there cover it. While sketching it is in the sketch, over the parts.
 */
export function Grid() {
  const group = useRef<Group>(null);
  const sketch = useSketch((state) => state.open?.place.plane);
  const plane = sketch ?? ORIGIN_PLANES.XY!;
  const lines = useRef<LineSegments>(null);

  useFrame(() => {
    const { target, distance } = useView.getState().pose;
    const { square, usual, strong } = gridNow(distance);
    const snap = (value: number) => Math.round(value / square / strong) * square * strong;
    if (lines.current) lines.current.geometry = gridWith(strong);
    group.current?.scale.setScalar(square);
    const [x, y] = toSketch(plane, target);
    const middle = toSpace(plane, [snap(x), snap(y)]);
    // By the zoom, as a hair of a large square would be too much from close by.
    group.current?.position.copy(middle).addScaledVector(plane.out, -usual * 0.02);
  });

  return (
    <group ref={group} quaternion={turnOnto(plane)}>
      <lineSegments ref={lines} geometry={gridWith(10)} renderOrder={-1} dispose={null}>
        <lineBasicMaterial vertexColors transparent depthWrite={false} depthTest={!sketch} />
      </lineSegments>
    </group>
  );
}
