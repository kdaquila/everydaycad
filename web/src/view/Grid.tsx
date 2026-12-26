import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import type { Group } from "three";

import { gridStep } from "./orbit";
import { themeColor } from "./themeColor";
import { useView } from "./view";

/** A ground grid that changes size with the zoom and follows the view. It lies a hair below zero, so lines drawn on the ground cover it. */
export function Grid() {
  const group = useRef<Group>(null);

  useFrame(() => {
    const { target, distance } = useView.getState().pose;
    const step = gridStep(distance);
    const snap = (value: number) => Math.round(value / step / 10) * step * 10;
    group.current?.scale.setScalar(step);
    group.current?.position.set(snap(target.x), snap(target.y), -step * 0.02);
  });

  const [fine, strong] = [themeColor("grid"), themeColor("grid-strong")];
  // Both are as wide as 80 steps. Three draws them upright, so they are laid flat.
  return (
    <group ref={group}>
      <gridHelper args={[80, 80, fine, fine]} rotation-x={Math.PI / 2} />
      <gridHelper args={[80, 8, strong, strong]} rotation-x={Math.PI / 2} />
    </group>
  );
}
