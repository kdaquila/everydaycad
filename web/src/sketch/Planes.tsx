import type { ReactNode } from "react";
import { DoubleSide } from "three";

import type { Position } from "@/format";
import { usePointed } from "@/hiding/pointed";
import { AXIS_NAMES } from "@/model/origin";
import { Dot } from "@/view/Parts";
import { axes } from "@/view/orbit";
import { themeColor } from "@/view/themeColor";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import { type OnMade, planeSquares, type PlaneSquare } from "./originPlanes";
import { type Plane, turnOnto } from "./plane";

/* Planes to pick from, and things that are drawn on one. */

export const AXIS_COLORS = ["axis-x", "axis-y", "axis-z"];

export const flat = (points: Position[]) => points.flatMap(([x, y]) => [x, y, 0]);

/** Holds things drawn in a sketch's x and y. */
export function OnPlane({ plane, children }: { plane: Plane; children: ReactNode }) {
  return (
    <group position={plane.at} quaternion={turnOnto(plane)}>
      {children}
    </group>
  );
}

const cornersOf = ({ near: [a, b], far: [c, d] }: PlaneSquare): Position[] => [
  [a, b],
  [c, b],
  [c, d],
  [a, d],
  [a, b],
];

/** How a square looks: its color, how solid that is, and the color and width of its outline. */
const LOOKS = {
  plain: ["plane", 0.45, "plane-edge", 1.25],
  aimed: ["plane-edge", 0.8, "light", 2.5],
  /** While it isn't what you are working on. */
  faint: ["plane", 0.22, "plane-edge", 1.25],
  selected: ["selected", 0.45, "selected", 2.5],
  doomed: ["error", 0.45, "error", 2.5],
} as const;

export function Square({ square, look }: { square: PlaneSquare; look: keyof typeof LOOKS }) {
  const { plane, near, far } = square;
  const [color, opacity, edge, width] = LOOKS[look];
  return (
    <OnPlane plane={plane}>
      <mesh position={[(near[0] + far[0]) / 2, (near[1] + far[1]) / 2, 0]} renderOrder={1}>
        <planeGeometry args={[Math.abs(far[0] - near[0]), Math.abs(far[1] - near[1])]} />
        <meshBasicMaterial
          color={themeColor(color)}
          opacity={opacity}
          transparent
          depthTest={false}
          side={DoubleSide}
        />
      </mesh>
      <WideLine points={flat(cornersOf(square))} color={edge} width={width} onTop />
    </OnPlane>
  );
}

/** How long the axes are beside those squares, as a part of the distance from the camera. */
const AXIS_BESIDE = 0.19;

/** The planes of the origin and the ones that steps made, to pick one. */
export function Planes({ aimed, made }: { aimed?: string; made: OnMade[] }) {
  const pose = useView((view) => view.pose);
  const towards = axes(pose).back.toArray();
  // It can also be the mouse in the list that is on one.
  const pointed = usePointed((state) => state.pointed?.name);
  const isAimed = (on: string) => on === aimed || on.split("/")[0] === pointed;
  return (
    <>
      {planeSquares(pose, made).map((square) => (
        <Square key={square.on} square={square} look={isAimed(square.on) ? "aimed" : "plain"} />
      ))}
      {towards.map((way, index) => {
        const end = [0, 0, 0].with(index, (way < 0 ? -1 : 1) * AXIS_BESIDE * pose.distance);
        const color = AXIS_COLORS[index]!;
        const isHot = isAimed(AXIS_NAMES[index]!);
        return (
          <WideLine
            key={color}
            points={[0, 0, 0, ...end]}
            color={isHot ? "hovered" : color}
            width={isHot ? 5 : 3}
            onTop
          />
        );
      })}
      <Dot at={[0, 0, 0]} color={isAimed("origin") ? "hovered" : "light"} size={12} />
    </>
  );
}
