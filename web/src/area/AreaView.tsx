import { useMemo } from "react";
import { DoubleSide, Path, Shape, Vector2 } from "three";

import type { Position } from "@/format";
import type { AreaShape } from "@/server/messages";
import { useBuilt } from "@/sketch/built";
import { planeOf } from "@/sketch/plane";
import { flat, OnPlane } from "@/sketch/Planes";
import { themeColor } from "@/view/themeColor";
import { WideLine } from "@/view/WideLine";

import { useAreasOf } from "./areas";
import { useOutlines } from "./drawn";
import { isChosen } from "./mode";
import { useAreas } from "./state";

/** How an area looks: its color, how solid that is, and the color and width of the lines around it. */
const LOOKS = {
  plain: ["light", 0.14, "held", 1.5],
  aimed: ["hovered", 0.6, "hovered", 3],
  chosen: ["selected", 0.6, "selected", 3],
  /** Clicking it leaves it out. */
  chosenAimed: ["selected", 0.85, "hovered", 3],
  /** It can't be picked. */
  blocked: ["unavailable", 0.35, "held", 1.5],
} as const;

type Look = keyof typeof LOOKS;
/** Later ones go over earlier ones, as neighbors share lines. */
const ORDER: Look[] = ["blocked", "plain", "chosen", "aimed", "chosenAimed"];

const corners = (outline: Position[]) => outline.map(([x, y]) => new Vector2(x, y));

export function Area({ area, sketch, look }: { area: AreaShape; sketch: string; look: Look }) {
  const outlines = useOutlines(area, sketch);
  const { shape, lines } = useMemo(() => {
    const [outside = [], ...holes] = outlines;
    const filled = new Shape(corners(outside));
    filled.holes.push(...holes.map((hole) => new Path(corners(hole))));
    const around = outlines.map((outline) => flat([...outline, ...outline.slice(0, 1)]));
    return { shape: filled, lines: around };
  }, [outlines]);
  const [color, opacity, edge, width] = LOOKS[look];
  const order = 1 + ORDER.indexOf(look);
  return (
    <>
      <mesh renderOrder={order}>
        <shapeGeometry args={[shape]} />
        <meshBasicMaterial
          color={themeColor(color)}
          opacity={opacity}
          transparent
          depthTest={false}
          side={DoubleSide}
        />
      </mesh>
      {lines.map((points) => (
        <WideLine
          key={points.join()}
          points={points}
          color={edge}
          width={width}
          order={order}
          onTop
        />
      ))}
    </>
  );
}

/** The areas to pick from, over everything else. */
export function AreaView() {
  const { picking, aimed } = useAreas();
  const place = useBuilt((state) => state.sketches.get(picking?.sketch ?? "")?.plane);
  const areas = useAreasOf(picking?.sketch);
  if (!picking || !place) return null;
  const lookOf = (area: AreaShape): Look => {
    if (area.problem) return "blocked";
    if (isChosen(area, picking)) return area === aimed ? "chosenAimed" : "chosen";
    return area === aimed ? "aimed" : "plain";
  };
  return (
    <OnPlane plane={planeOf(place)}>
      {areas.map((area, index) => (
        <Area key={index} area={area} sketch={picking.sketch} look={lookOf(area)} />
      ))}
    </OnPlane>
  );
}
