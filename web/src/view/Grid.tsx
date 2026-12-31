import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  type Group,
  type LineSegments,
} from "three";

import { useServer } from "@/server/store";
import { ORIGIN_PLANES, toSketch, toSpace, turnOnto } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { gridNow } from "@/units/now";
import { useSettings } from "@/units/settings";

import { themeColor } from "./themeColor";
import { useView } from "./view";

/** Grid squares from the middle to the edge, and more of them for a small size that someone chose. */
const [REACH, FAR_REACH] = [100, 250];
/** How far the grid has to go, as a part of the distance, or it would be a small patch. */
const LEAST_REACH = 1.1;
/** How many pieces there are to a line. */
const PIECES = 20;

/** Lines in short pieces that fade with their distance from the middle, so no edge shows. */
function fadingGrid(strongEach: number, reach: number) {
  const piece = (2 * reach) / PIECES;
  const [fine, strong] = [new Color(themeColor("grid")), new Color(themeColor("grid-strong"))];
  const points: number[] = [];
  const colors: number[] = [];
  const add = (x: number, y: number, { r, g, b }: Color) => {
    points.push(x, y, 0);
    colors.push(r, g, b, Math.max(0, 1 - Math.hypot(x, y) / reach));
  };
  for (let line = -reach; line <= reach; line++) {
    const color = line % strongEach ? fine : strong;
    for (let start = -reach; start < reach; start += piece) {
      add(line, start, color);
      add(line, start + piece, color);
      add(start, line, color);
      add(start + piece, line, color);
    }
  }
  return new BufferGeometry()
    .setAttribute("position", new Float32BufferAttribute(points, 3))
    .setAttribute("color", new Float32BufferAttribute(colors, 4));
}

/** One for each number of squares between strong lines, which is ten for most sizes, and each reach. */
const grids = new Map<string, BufferGeometry>();
function gridWith(strongEach: number, reach: number) {
  const key = `${strongEach} ${reach}`;
  const grid = grids.get(key) ?? fadingGrid(strongEach, reach);
  grids.set(key, grid);
  return grid;
}

/**
 * A grid that follows the view. Its size does too, unless someone chose one. It is on the ground,
 * a hair below zero, so lines drawn there cover it. While sketching it is in the sketch, over the
 * parts.
 */
export function Grid() {
  const group = useRef<Group>(null);
  const sketch = useSketch((state) => state.open?.place.plane);
  const plane = sketch ?? ORIGIN_PLANES.XY!;
  const lines = useRef<LineSegments>(null);
  // Moving the view asks for a new picture by itself, but these don't.
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    const stops = [useSettings, useServer].map((store) => store.subscribe(() => invalidate()));
    return () => stops.forEach((stop) => stop());
  }, [invalidate]);

  useFrame(() => {
    const { target, distance } = useView.getState().pose;
    const { square, usual, strong } = gridNow(distance);
    const snap = (value: number) => Math.round(value / square / strong) * square * strong;
    const reach = square * REACH < distance * LEAST_REACH ? FAR_REACH : REACH;
    if (lines.current) lines.current.geometry = gridWith(strong, reach);
    group.current?.scale.setScalar(square);
    const [x, y] = toSketch(plane, target);
    const middle = toSpace(plane, [snap(x), snap(y)]);
    // By the zoom, as a hair of a large square would be too much from close by.
    group.current?.position.copy(middle).addScaledVector(plane.out, -usual * 0.02);
  });

  return (
    <group ref={group} quaternion={turnOnto(plane)}>
      <lineSegments ref={lines} geometry={gridWith(10, REACH)} renderOrder={-1} dispose={null}>
        <lineBasicMaterial vertexColors transparent depthWrite={false} depthTest={!sketch} />
      </lineSegments>
    </group>
  );
}
