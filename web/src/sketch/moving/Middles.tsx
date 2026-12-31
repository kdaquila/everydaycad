import { useMemo } from "react";
import { DoubleSide, Shape, Vector2 } from "three";

import type { Position, Sketch } from "@/format";
import { useBuilt } from "@/sketch/built";
import { useEye } from "@/sketch/eye";
import { useEditing } from "@/sketch/tools/editing/editing";
import { themeColor } from "@/view/themeColor";

import {
  closedShapes,
  type Closed,
  crossingParts,
  fillings,
  otherAreas,
  outermost,
} from "./closed";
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

const isAll = ({ ids }: Closed, those: ReadonlySet<string>) => ids.every((id) => those.has(id));

/** The filled middles of closed shapes, to drag them by. They lie under the lines. */
export function Middles({ sketch, isMoving }: { sketch: Sketch; isMoving: boolean }) {
  const built = useBuilt();
  const eye = useEye();
  const aimedAt = useMoving((state) => state.aimed);
  const chosen = useEditing((state) => state.selected);
  const aimed = useMemo(() => new Set(aimedAt), [aimedAt]);
  const selected = useMemo(() => new Set(chosen), [chosen]);
  const { filled, inner, all } = useMemo(
    () => ({
      filled: fillings(sketch, isMoving, eye),
      inner: outermost(sketch, eye),
      all: [...closedShapes(sketch, eye), ...(isMoving ? crossingParts : otherAreas)(sketch, eye)],
      // Not used here, but where things are and which areas there are comes from it.
      built,
    }),
    [sketch, isMoving, eye, built],
  );
  return (
    <>
      {filled.map((shape) => (
        <Filling key={shape.key} outline={shape.outline} look="plain" />
      ))}
      {all.map((shape) => {
        // What is in a selected shape is in its filling already.
        const outer = inner.get(shape);
        if (outer && isAll(outer, selected) && isAll(shape, selected)) return null;
        const look = isAll(shape, selected)
          ? "selected"
          : isAll(shape, aimed)
            ? "aimed"
            : undefined;
        return look && <Filling key={shape.key} outline={shape.outline} look={look} />;
      })}
    </>
  );
}
