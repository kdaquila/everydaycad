import { useState } from "react";
import { DoubleSide } from "three";

import { useExtrude } from "@/extrude/state";
import { useShownParts } from "@/model/open";
import { useSelection } from "@/model/selection";
import { usePlane } from "@/plane/state";
import { useSketch } from "@/sketch/state";
import { useWindow } from "@/state/window";

import { themeColor } from "./themeColor";
import { AXIS_SIZE, PLANE_SIZE } from "./view";
import { WideLine } from "./WideLine";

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
  { color: "axis-x", points: [0, 0, 0, AXIS_SIZE, 0, 0] },
  { color: "axis-y", points: [0, 0, 0, 0, AXIS_SIZE, 0] },
  { color: "axis-z", points: [0, 0, 0, 0, 0, AXIS_SIZE] },
];

function Plane({ name, rotation }: (typeof PLANES)[number]) {
  const [isUnderMouse, setHovered] = useState(false);
  const isCovered = useSelection((state) => state.hovered !== null);
  const isHovered = isUnderMouse && !isCovered;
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

/** The axes, and the planes to start on. Those would only be in the way once there are parts. */
export function Origin() {
  const isEmpty = useShownParts().length === 0;
  // Then these are drawn in a way that suits it.
  const isSketching = useSketch((state) => state.isPicking || state.open !== undefined);
  const draft = usePlane((state) => state.draft);
  const isExtruding = useExtrude((state) => state.draft !== undefined);
  if (isSketching || (draft && !draft.picks.some(Boolean))) return null;
  return (
    <>
      {isEmpty &&
        !draft &&
        !isExtruding &&
        PLANES.map((plane) => <Plane key={plane.name} {...plane} />)}
      {AXES.map((axis) => (
        <WideLine key={axis.color} width={3} {...axis} />
      ))}
    </>
  );
}
