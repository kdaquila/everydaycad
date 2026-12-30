import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import { Vector3 } from "three";

import { commandOf, runCommand } from "@/commands/commands";
import { ToolButton } from "@/pieces/ToolButton";

import { axes, type Pose } from "./orbit";
import { letGo } from "./pivot";
import { onDrag, orbitBy } from "./useMouse";
import { face, useView } from "./view";

const HALF = 29;
type Triple = readonly [x: number, y: number, z: number];

/** Each side, with the directions its text runs in: `across` to the right and `up` to the top. */
const SIDES = [
  { name: "Front", out: [0, -1, 0], across: [1, 0, 0], up: [0, 0, 1], shade: 0.89 },
  { name: "Back", out: [0, 1, 0], across: [-1, 0, 0], up: [0, 0, 1], shade: 0.78 },
  { name: "Right", out: [1, 0, 0], across: [0, 1, 0], up: [0, 0, 1], shade: 0.8 },
  { name: "Left", out: [-1, 0, 0], across: [0, -1, 0], up: [0, 0, 1], shade: 0.86 },
  { name: "Top", out: [0, 0, 1], across: [1, 0, 0], up: [0, 1, 0], shade: 1 },
  { name: "Bottom", out: [0, 0, -1], across: [1, 0, 0], up: [0, -1, 0], shade: 0.75 },
] as const;

const AXES = [
  { name: "X", color: "bg-axis-x text-axis-x", along: [1, 0, 0], beside: ["Front", "Bottom"] },
  { name: "Y", color: "bg-axis-y text-axis-y", along: [0, 1, 0], beside: ["Left", "Bottom"] },
  { name: "Z", color: "bg-axis-z text-axis-z", along: [0, 0, 1], beside: ["Front", "Left"] },
] as const;

/** A 3 by 3 grid of the directions on one side: its middle, four edges and four corners. */
const cellsOf = ({ out, across, up }: (typeof SIDES)[number]) =>
  [1, 0, -1].flatMap((row) =>
    [-1, 0, 1].map((column): Triple => {
      const at = (axis: 0 | 1 | 2) => out[axis] + across[axis] * column + up[axis] * row;
      return [at(0), at(1), at(2)];
    }),
  );

const nameOf = ([x, y, z]: Triple) =>
  [
    z && (z > 0 ? "Top" : "Bottom"),
    y && (y > 0 ? "Back" : "Front"),
    x && (x > 0 ? "Right" : "Left"),
  ]
    .filter(Boolean)
    .join(" ");

const minus = (vector: Triple) => vector.map((value) => -value);

function Faces() {
  // An edge shows on two sides and a corner on three. All of them light up together.
  const [hovered, setHovered] = useState("");
  return SIDES.map((side) => {
    const matrix = [side.across, minus(side.up), side.out, side.out.map((value) => value * HALF)];
    return (
      <div
        key={side.name}
        className="absolute grid grid-cols-[19%_62%_19%] grid-rows-[19%_62%_19%] outline outline-cube-edge bg-cube backface-hidden"
        style={{
          inset: -HALF,
          transform: `matrix3d(${matrix.map((column, index) => [...column, index === 3 ? 1 : 0]).join()})`,
          filter: `brightness(${side.shade})`,
        }}
      >
        {cellsOf(side).map((direction) => {
          const name = nameOf(direction);
          return (
            <button
              key={name}
              type="button"
              // The same views have shortcuts, so the keyboard needn't walk through 54 of these.
              tabIndex={-1}
              aria-label={name}
              className={cn(
                "flex items-center justify-center text-small font-semibold text-cube-text",
                hovered === name && "bg-cube-hover",
              )}
              onPointerEnter={() => setHovered(name)}
              onPointerLeave={() => setHovered("")}
              onClick={() => face(...direction)}
            >
              {name === side.name && name}
            </button>
          );
        })}
      </div>
    );
  });
}

function AxisLine({ axis, pose }: { axis: (typeof AXES)[number]; pose: Pose }) {
  const { right, up, back } = axes(pose);
  const start = new Vector3(-1.04, -1.04, -1.04);
  const along = new Vector3(...axis.along);
  const onScreen = (length: number) => {
    const point = start.clone().addScaledVector(along, length).multiplyScalar(HALF);
    return { x: point.dot(right), y: -point.dot(up) };
  };
  const [from, to, label] = [onScreen(0), onScreen(2.75), onScreen(3.15)];
  const isInFront = SIDES.some(
    (side) =>
      (axis.beside as readonly string[]).includes(side.name) &&
      new Vector3(...side.out).dot(back) > 0.02,
  );
  const isEndOn = Math.abs(along.dot(back)) > 0.97;
  return (
    <div className={cn("pointer-events-none absolute", isInFront && "z-10")}>
      <div
        className={cn("absolute -top-px h-0.5 origin-left", axis.color)}
        style={{
          width: Math.hypot(to.x - from.x, to.y - from.y),
          transform: `translate(${from.x}px, ${from.y}px) rotate(${Math.atan2(to.y - from.y, to.x - from.x)}rad)`,
        }}
      />
      {!isEndOn && (
        <span
          className={cn("absolute bg-transparent! text-small font-semibold", axis.color)}
          style={{ transform: `translate(${label.x}px, ${label.y}px) translate(-50%, -50%)` }}
        >
          {axis.name}
        </span>
      )}
    </div>
  );
}

/** Shows which way the view faces. Click a face, edge or corner to look from there, or drag to turn. */
export function ViewCube() {
  const pose = useView((view) => view.pose);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return undefined;
    // There is nothing under the mouse here, so it turns around the middle.
    return onDrag(ref.current, (dx, dy) => orbitBy(dx, dy), letGo);
  }, []);

  const { right, up, back } = axes(pose);
  const columns = (["x", "y", "z"] as const).map((axis) => [right[axis], -up[axis], back[axis], 0]);
  const home = commandOf("home");
  return (
    <section
      ref={ref}
      aria-label="View cube"
      className="isolate group relative size-33 cursor-grab touch-none"
    >
      <div className="absolute z-20 opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
        <div className="overflow-hidden rounded-control bg-well">
          <ToolButton
            compact
            icon={home.icon}
            name={home.name}
            shortcut={home.keys?.[0]}
            onClick={() => runCommand(home)}
          />
        </div>
      </div>
      <div className="absolute top-1/2 left-1/2">
        {AXES.map((axis) => (
          <AxisLine key={axis.name} axis={axis} pose={pose} />
        ))}
        <div
          className="absolute transform-3d"
          style={{ transform: `matrix3d(${columns.join()},0,0,0,1)` }}
        >
          <Faces />
        </div>
      </div>
    </section>
  );
}
