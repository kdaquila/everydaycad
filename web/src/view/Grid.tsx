import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import { BufferGeometry, Color, Float32BufferAttribute, type Group } from "three";

import { gridStep } from "./orbit";
import { themeColor } from "./themeColor";
import { useView } from "./view";

/** Grid squares from the middle to the edge. Every tenth line is stronger. */
const REACH = 100;
const PIECE = 10;

/** Lines in short pieces that fade with their distance from the middle, so no edge shows. */
function fadingGrid() {
  const [fine, strong] = [new Color(themeColor("grid")), new Color(themeColor("grid-strong"))];
  const points: number[] = [];
  const colors: number[] = [];
  const add = (x: number, y: number, { r, g, b }: Color) => {
    points.push(x, y, 0);
    colors.push(r, g, b, Math.max(0, 1 - Math.hypot(x, y) / REACH));
  };
  for (let line = -REACH; line <= REACH; line++) {
    const color = line % 10 ? fine : strong;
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

/**
 * A ground grid that changes size with the zoom and follows the view. It lies a hair below zero, so
 * lines drawn on the ground cover it.
 */
export function Grid() {
  const group = useRef<Group>(null);
  const geometry = useMemo(() => fadingGrid(), []);

  useFrame(() => {
    const { target, distance } = useView.getState().pose;
    const step = gridStep(distance);
    const snap = (value: number) => Math.round(value / step / 10) * step * 10;
    group.current?.scale.setScalar(step);
    group.current?.position.set(snap(target.x), snap(target.y), -step * 0.02);
  });

  return (
    <group ref={group}>
      <lineSegments geometry={geometry} renderOrder={-1}>
        <lineBasicMaterial vertexColors transparent depthWrite={false} />
      </lineSegments>
    </group>
  );
}
