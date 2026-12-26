import { useEffect, useMemo } from "react";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";

import { themeColor } from "./themeColor";

interface Props {
  points: number[] | Float32Array;
  /** A name from theme.css. */
  color: string;
  width: number;
  /** Draws it over everything, even what is in front of it. */
  onTop?: boolean;
}

/** A line with a width in pixels, which plain WebGL lines can't have. */
export function WideLine({ points, color, width, onTop = false }: Props) {
  const line = useMemo(() => {
    const geometry = new LineGeometry().setPositions(points);
    const material = new LineMaterial({
      color: themeColor(color),
      linewidth: width,
      depthTest: !onTop,
      transparent: onTop,
      // An edge of a part that lies on the same line is drawn in front.
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    return Object.assign(new Line2(geometry, material), { renderOrder: onTop ? 1 : 0 });
  }, [points, color, width, onTop]);
  useEffect(
    () => () => {
      line.geometry.dispose();
      line.material.dispose();
    },
    [line],
  );
  return <primitive object={line} />;
}
