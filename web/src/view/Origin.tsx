import { useEffect, useMemo, useState } from "react";
import { DoubleSide } from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";

import { useWindow } from "@/state/window";

import { themeColor } from "./themeColor";
import { PLANE_SIZE } from "./view";

const NEAR = PLANE_SIZE * 0.08;
const FAR = PLANE_SIZE;
const corners = [
  [NEAR, NEAR],
  [FAR, NEAR],
  [FAR, FAR],
  [NEAR, FAR],
  [NEAR, NEAR],
] as const;

/** Turns that lay a flat square onto each plane, on the positive side of both its axes. */
const PLANES = [
  { name: "XY plane", rotation: [0, 0, 0] },
  { name: "XZ plane", rotation: [Math.PI / 2, 0, 0] },
  { name: "YZ plane", rotation: [Math.PI / 2, 0, Math.PI / 2, "ZYX"] },
] as const;

const outline = corners.flatMap(([x, y]) => [x, y, 0]);
const AXES = [
  { color: "axis-x", points: [0, 0, 0, FAR * 1.3, 0, 0] },
  { color: "axis-y", points: [0, 0, 0, 0, FAR * 1.3, 0] },
  { color: "axis-z", points: [0, 0, 0, 0, 0, FAR * 1.3] },
];

/** A line with a width in pixels, which plain WebGL lines can't have. */
function WideLine({ points, color, width }: { points: number[]; color: string; width: number }) {
  const line = useMemo(() => {
    const geometry = new LineGeometry().setPositions(points);
    return new Line2(geometry, new LineMaterial({ color: themeColor(color), linewidth: width }));
  }, [points, color, width]);
  useEffect(
    () => () => {
      line.geometry.dispose();
      line.material.dispose();
    },
    [line],
  );
  return <primitive object={line} />;
}

function Plane({ name, rotation }: (typeof PLANES)[number]) {
  const [isHovered, setHovered] = useState(false);
  const hover = (now: boolean) => {
    setHovered(now);
    useWindow.setState({ hovered: now ? name : "" });
  };
  return (
    <group rotation={[...rotation]}>
      <mesh
        position={[(NEAR + FAR) / 2, (NEAR + FAR) / 2, 0]}
        onPointerOver={(event) => {
          event.stopPropagation();
          hover(true);
        }}
        onPointerOut={() => hover(false)}
      >
        <planeGeometry args={[FAR - NEAR, FAR - NEAR]} />
        <meshBasicMaterial
          color={themeColor(isHovered ? "plane-edge" : "plane")}
          opacity={isHovered ? 0.5 : 0.22}
          transparent
          depthWrite={false}
          side={DoubleSide}
        />
      </mesh>
      <WideLine points={outline} color="plane-edge" width={isHovered ? 2.5 : 1.25} />
    </group>
  );
}

export function Origin() {
  return (
    <>
      {PLANES.map((plane) => (
        <Plane key={plane.name} {...plane} />
      ))}
      {AXES.map((axis) => (
        <WideLine key={axis.color} width={3} {...axis} />
      ))}
    </>
  );
}
