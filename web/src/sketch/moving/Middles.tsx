import { useMemo } from "react";
import { DoubleSide, Shape, Vector2 } from "three";

import type { Position, Sketch } from "@/format";
import { useBuilt } from "@/sketch/built";
import { useEditing } from "@/sketch/tools/editing/editing";
import { themeColor } from "@/view/themeColor";

import { closedShapes, type Closed, fillings, otherAreas } from "./closed";
import { useMoving } from "./state";

/** How each filling looks: its color, and how solid that is. */
const LOOKS = {
  plain: ["light", 0.08],
  aimed: ["hovered", 0.16],
  selected: ["selected", 0.2],
} as const;

function Filling({ outline, look }: { outline: Position[]; look: keyof typeof LOOKS }) {
  const shape = useMemo(() => new Shape(outline.map(([x, y]) => new Vector2(x, y))), [outline]);
  const [color, opacity] = LOOKS[look];
  return (
    <mesh renderOrder={0}>
      <shapeGeometry args={[shape]} />
      <meshBasicMaterial
        color={themeColor(color)}
        opacity={opacity}
        transparent
        depthTest={false}
        depthWrite={false}
        side={DoubleSide}
      />
    </mesh>
  );
}

const isAll = ({ ids }: Closed, those: string[] | undefined) =>
  those !== undefined && ids.every((id) => those.includes(id));

/** The filled middles of closed shapes, to drag them by. They lie under the lines. */
export function Middles({ sketch, isMoving }: { sketch: Sketch; isMoving: boolean }) {
  const built = useBuilt();
  const aimed = useMoving((state) => state.aimed);
  const selected = useEditing((state) => state.selected);
  const { filled, all } = useMemo(
    () => ({
      filled: fillings(sketch, isMoving),
      all: [...closedShapes(sketch), ...(isMoving ? [] : otherAreas(sketch))],
      // Not used here, but where things are and which areas there are comes from it.
      built,
    }),
    [sketch, isMoving, built],
  );
  return (
    <>
      {filled.map((shape) => (
        <Filling key={shape.ids.join()} outline={shape.outline} look="plain" />
      ))}
      {all.map((shape) => {
        const look = isAll(shape, selected)
          ? "selected"
          : isAll(shape, aimed)
            ? "aimed"
            : undefined;
        return look && <Filling key={shape.ids.join()} outline={shape.outline} look={look} />;
      })}
    </>
  );
}
