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
/** Later ones are drawn over earlier ones, as neighbors share lines. */
const ORDER: Look[] = ["blocked", "plain", "chosen", "aimed", "chosenAimed"];

const corners = (outline: Position[]) => outline.map(([x, y]) => new Vector2(x, y));

function Area({ area, look }: { area: AreaShape; look: Look }) {
  const { shape, lines } = useMemo(() => {
    const [outside = [], ...holes] = area.outlines;
    const shape = new Shape(corners(outside));
    shape.holes.push(...holes.map((hole) => new Path(corners(hole))));
    const lines = area.outlines.map((outline) => flat([...outline, ...outline.slice(0, 1)]));
    return { shape, lines };
  }, [area]);
  const [color, opacity, edge, width] = LOOKS[look];
  return (
    <>
      <mesh renderOrder={1}>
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
        <WideLine key={points.join()} points={points} color={edge} width={width} onTop />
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
  const drawn = areas.map((area, index) => ({ area, index, look: lookOf(area) }));
  return (
    <OnPlane plane={planeOf(place)}>
      {drawn
        .toSorted((a, b) => ORDER.indexOf(a.look) - ORDER.indexOf(b.look))
        .map(({ area, index, look }) => (
          <Area key={index} area={area} look={look} />
        ))}
    </OnPlane>
  );
}
